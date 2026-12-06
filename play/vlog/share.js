// 함께 나누기 (PIN 방) — 같은 6자리 번호를 아는 사람끼리 사진을 나누고, 이모지·한마디를 사진 위에 남긴다.
// 서버는 Firebase(Firestore + 익명 로그인)를 쓴다. 연결 정보가 없으면 기능만 꺼지고 앱은 그대로 동작한다.
// Firebase 코드는 '함께 나누기'를 실제로 쓸 때만 내려받는다(처음 열 때 속도·오프라인 사용에 영향 없음).
(function () {
  const FB_BASE = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const KEEP_DAYS = 7; // 서버 보관 기간 (Firestore TTL 정책을 expireAt 에 걸어 두면 자동 삭제)
  const MAX_POSTS = 60;
  const MAX_REACTS = 800;
  // 함께 로그 사진은 '서로 무얼 하는지' 알아볼 정도면 충분하다: 360p (긴 변 640, 짧은 변 360 이하)
  const MAX_LONG_EDGE = 640;
  const MAX_SHORT_EDGE = 360;
  const PHOTO_QUALITY = 0.6;
  const MAX_DATAURL_CHARS = 150000; // 보통 10~25KB. 문서 한도(1MB)보다 훨씬 작게
  const MAX_MSG = 40;
  const EMOJIS = ['❤️', '👍', '😂', '😮', '👏', '🥰'];

  // 사진 크기: 긴 변 960 / 짧은 변 540 중 더 작게 줄이는 쪽, 키우지는 않는다
  function fitSize(w, h) {
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    const scale = Math.min(1, MAX_LONG_EDGE / long, MAX_SHORT_EDGE / short);
    return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
  }

  async function roomIdFromPin(pin) {
    if (!(window.crypto && crypto.subtle)) throw new Error('NO_CRYPTO');
    const data = new TextEncoder().encode('haru-vlog-room-v1:' + pin);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 40);
  }

  const S = {
    fb: null, app: null, auth: null, db: null,
    uid: null, roomId: null,
    unsubPosts: null, unsubReacts: null,
    posts: [], reacts: [], reactsReady: false,
    handlers: { posts: [], reacts: [], error: [] }
  };

  function isConfigured() {
    const c = window.HARU_FIREBASE_CONFIG;
    return Boolean(c && c.projectId && c.apiKey);
  }

  function emit(evt, payload) {
    (S.handlers[evt] || []).slice().forEach((fn) => {
      try { fn(payload); } catch (_) {}
    });
  }

  function on(evt, fn) {
    if (!S.handlers[evt]) S.handlers[evt] = [];
    S.handlers[evt].push(fn);
    return () => {
      S.handlers[evt] = S.handlers[evt].filter((f) => f !== fn);
    };
  }

  async function loadFirebase() {
    if (S.fb) return S.fb;
    const [appM, authM, fsM] = await Promise.all([
      import(FB_BASE + 'firebase-app.js'),
      import(FB_BASE + 'firebase-auth.js'),
      import(FB_BASE + 'firebase-firestore.js')
    ]);
    S.app = appM.initializeApp(window.HARU_FIREBASE_CONFIG);
    S.auth = authM.getAuth(S.app);
    S.db = fsM.getFirestore(S.app);
    S.fb = { appM, authM, fsM };
    return S.fb;
  }

  // 익명 로그인: 이름·비밀번호 없이 기기마다 고유 번호가 생긴다 (내 사진·내 반응만 지울 수 있게 하는 용도)
  async function ensureSignedIn() {
    const { authM } = await loadFirebase();
    if (typeof S.auth.authStateReady === 'function') await S.auth.authStateReady();
    if (!S.auth.currentUser) await authM.signInAnonymously(S.auth);
    S.uid = S.auth.currentUser.uid;
    return S.uid;
  }

  function stopListening() {
    if (S.unsubPosts) S.unsubPosts();
    if (S.unsubReacts) S.unsubReacts();
    S.unsubPosts = null;
    S.unsubReacts = null;
  }

  async function connect(pin) {
    if (!isConfigured()) throw new Error('NOT_CONFIGURED');
    if (!/^\d{6}$/.test(String(pin))) throw new Error('BAD_PIN');
    const roomId = await roomIdFromPin(String(pin));
    if (S.roomId === roomId && S.unsubPosts) return roomId;
    stopListening();
    S.posts = [];
    S.reacts = [];
    S.reactsReady = false;
    await ensureSignedIn();
    S.roomId = roomId;
    const { fsM } = S.fb;
    const base = (name) => fsM.collection(S.db, 'rooms', roomId, name);
    S.unsubPosts = fsM.onSnapshot(
      fsM.query(base('posts'), fsM.orderBy('ts', 'desc'), fsM.limit(MAX_POSTS)),
      (snap) => {
        S.posts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        emit('posts');
      },
      (err) => emit('error', err)
    );
    S.unsubReacts = fsM.onSnapshot(
      fsM.query(base('reacts'), fsM.orderBy('ts', 'desc'), fsM.limit(MAX_REACTS)),
      (snap) => {
        const fresh = [];
        if (S.reactsReady) {
          snap.docChanges().forEach((c) => {
            if (c.type === 'added') fresh.push({ id: c.doc.id, ...c.doc.data() });
          });
        }
        S.reacts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        S.reactsReady = true;
        emit('reacts', fresh);
      },
      (err) => emit('error', err)
    );
    return roomId;
  }

  function disconnect() {
    stopListening();
    S.roomId = null;
    S.posts = [];
    S.reacts = [];
    S.reactsReady = false;
    emit('posts');
    emit('reacts', []);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('IMG_LOAD'));
      img.src = src;
    });
  }

  // 폰 안에서만 줄인다 (서버에서 따로 가공하지 않음)
  async function shrinkPhoto(src) {
    const img = await loadImage(src);
    const { w, h } = fitSize(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    let q = PHOTO_QUALITY;
    let dataUrl = canvas.toDataURL('image/jpeg', q);
    while (dataUrl.length > MAX_DATAURL_CHARS && q > 0.3) {
      q -= 0.1;
      dataUrl = canvas.toDataURL('image/jpeg', q);
    }
    return { dataUrl, w, h };
  }

  function expireAt(ts) {
    return S.fb.fsM.Timestamp.fromMillis(ts + KEEP_DAYS * 24 * 3600 * 1000);
  }

  // 사진 한 장 올리기 (사진만: 글·소리는 올리지 않는다). 같은 사진을 다시 올려도 같은 자리에 덮어쓴다.
  async function publishPhoto(imageDataUrl, meta) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const { fsM } = S.fb;
    const shrunk = await shrinkPhoto(imageDataUrl);
    const ts = meta.ts || Date.now();
    const id = `${S.uid}_${ts}`;
    await fsM.setDoc(fsM.doc(S.db, 'rooms', S.roomId, 'posts', id), {
      authorId: S.uid,
      name: String(meta.name || '').slice(0, 10),
      color: meta.color || '#2E4560',
      img: shrunk.dataUrl,
      w: shrunk.w,
      h: shrunk.h,
      ts,
      expireAt: expireAt(ts)
    });
    return id;
  }

  async function deletePost(postId) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const { fsM } = S.fb;
    await fsM.deleteDoc(fsM.doc(S.db, 'rooms', S.roomId, 'posts', postId));
  }

  // 이모지 누르기/다시 누르면 취소 (사람마다 이모지별 1개)
  async function toggleEmoji(postId, emoji, name) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const idx = EMOJIS.indexOf(emoji);
    if (idx < 0) return;
    const { fsM } = S.fb;
    const id = `e~${postId}~${S.uid}~${idx}`;
    const ref = fsM.doc(S.db, 'rooms', S.roomId, 'reacts', id);
    if (S.reacts.some((r) => r.id === id)) {
      await fsM.deleteDoc(ref);
    } else {
      const ts = Date.now();
      await fsM.setDoc(ref, {
        postId, authorId: S.uid, name: String(name || '').slice(0, 10),
        kind: 'emoji', emoji, ts, expireAt: expireAt(ts)
      });
    }
  }

  async function sendMessage(postId, text, name) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_MSG);
    if (!clean) return false;
    const { fsM } = S.fb;
    const ts = Date.now();
    await fsM.setDoc(fsM.doc(S.db, 'rooms', S.roomId, 'reacts', `m~${postId}~${S.uid}~${ts}`), {
      postId, authorId: S.uid, name: String(name || '').slice(0, 10),
      kind: 'msg', text: clean, ts, expireAt: expireAt(ts)
    });
    return true;
  }

  async function deleteReact(reactId) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const { fsM } = S.fb;
    await fsM.deleteDoc(fsM.doc(S.db, 'rooms', S.roomId, 'reacts', reactId));
  }

  // 화면에 보여 줄 쉬운 한국어 오류 문구
  function explainError(err) {
    const code = String((err && (err.code || err.message)) || '');
    if (code.includes('NOT_CONFIGURED')) return '함께 나누기가 아직 연결되지 않았어요. 강사님께 알려 주세요.';
    if (code.includes('BAD_PIN')) return '방 번호는 숫자 6자리예요.';
    if (code.includes('NO_CRYPTO')) return '이 주소(https)에서만 쓸 수 있어요.';
    if (code.includes('operation-not-allowed') || code.includes('admin-restricted')) return '서버에서 익명 로그인이 꺼져 있어요. 강사님께 알려 주세요.';
    if (code.includes('permission-denied')) return '서버 규칙에서 막혔어요. 강사님께 알려 주세요.';
    if (code.includes('network') || code.includes('unavailable') || code.includes('Failed to fetch') || code.includes('import')) {
      return '인터넷에 연결되어 있는지 확인해 주세요.';
    }
    return '잠시 뒤에 다시 해 주세요. (' + code.slice(0, 40) + ')';
  }

  window.HaruShare = {
    EMOJIS, MAX_MSG, KEEP_DAYS,
    isConfigured, connect, disconnect, on, explainError,
    publishPhoto, deletePost, toggleEmoji, sendMessage, deleteReact,
    getUid: () => S.uid,
    getRoomId: () => S.roomId,
    isJoined: () => Boolean(S.roomId && S.unsubPosts),
    getPosts: () => S.posts,
    getReacts: () => S.reacts,
    _fitSize: fitSize,
    _roomIdFromPin: roomIdFromPin
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.HaruShare;
})();
