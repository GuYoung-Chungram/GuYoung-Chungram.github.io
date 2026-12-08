// 함께 로그 (PIN 방) — 같은 6자리 번호를 아는 사람끼리 사진을 나누고, 이모지·한마디를 사진 위에 남긴다.
// 서버는 Supabase(익명 로그인 + 함수(RPC) + 실시간 알림)를 쓴다. 연결 정보가 없으면 기능만 꺼지고 앱은 그대로 동작한다.
// Supabase 코드는 '함께 로그'를 실제로 쓸 때만 내려받는다(처음 열 때 속도·오프라인 사용에 영향 없음).
(function () {
  const SB_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
  const KEEP_DAYS = 1; // 나누는 기간: 그날(오늘) 로그만. 서버는 만든 지 2일이 지난 것을 새 사진이 올라올 때 정리
  // 함께 로그 사진은 '서로 무얼 하는지' 알아볼 정도면 충분하다: 360p (긴 변 640, 짧은 변 360 이하)
  const MAX_LONG_EDGE = 640;
  const MAX_SHORT_EDGE = 360;
  const PHOTO_QUALITY = 0.6;
  const MAX_DATAURL_CHARS = 140000; // 서버 한도 150000 보다 작게. 보통 10~25KB
  const MAX_MSG = 40;
  const POLL_MS = 60000; // 실시간 알림을 놓쳤을 때를 위한 느린 확인(바뀐 것만 받으므로 가볍다)
  const CACHE_PREFIX = 'haru-share-cache-v2:'; // 폰에 저장해 두었다가 다시 접속하면 바뀐 것만 받는다
  let OVERLAP_MS = 3000; // 서버 시각 오차 대비 살짝 겹쳐 받기(같은 id는 덮어쓰므로 중복 없음)
  const EMOJIS = ['❤️', '👍', '😂', '😮', '👏', '🥰'];

  // 사진 크기: 긴 변 640 / 짧은 변 360 중 더 작게 줄이는 쪽, 키우지는 않는다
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

  function dayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  const S = {
    sb: null, uid: null, roomId: null, channel: null, day: '',
    posts: new Map(), reacts: new Map(), curP: 0, curR: 0, ready: false,
    imgPending: new Set(), imgGone: new Set(),
    syncing: null, again: false, refreshTimer: null, pollTimer: null,
    handlers: { posts: [], reacts: [], error: [] }
  };

  function isConfigured() {
    const c = window.HARU_SUPABASE_CONFIG;
    return Boolean(c && c.url && c.anonKey);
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

  async function loadClient() {
    if (S.sb) return S.sb;
    const cfg = window.HARU_SUPABASE_CONFIG;
    const mod = await import(SB_CDN);
    S.sb = mod.createClient(cfg.url, cfg.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true },
      realtime: { params: { eventsPerSecond: 10 } }
    });
    return S.sb;
  }

  // 익명 로그인: 이름·비밀번호 없이 기기마다 고유 번호가 생긴다 (내 사진·내 반응만 지울 수 있게 하는 용도)
  async function ensureSignedIn() {
    const sb = await loadClient();
    const { data } = await sb.auth.getSession();
    if (data && data.session && data.session.user) {
      S.uid = data.session.user.id;
      return S.uid;
    }
    const res = await sb.auth.signInAnonymously();
    if (res.error) throw res.error;
    S.uid = res.data.user.id;
    return S.uid;
  }

  async function rpc(name, args) {
    const { data, error } = await S.sb.rpc(name, args);
    if (error) throw error;
    return data;
  }

  // ---- 폰 저장(방·날짜별 1칸). 오늘 것만 두고, 다른 날·다른 방 것은 지운다.
  function cacheKey() { return CACHE_PREFIX + S.roomId; }

  function cacheClean() {
    try {
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith(CACHE_PREFIX) && k !== cacheKey()) localStorage.removeItem(k);
      });
    } catch (_) {}
  }

  function cacheSave() {
    if (!S.roomId) return;
    const base = { day: S.day, curP: S.curP, curR: S.curR, reacts: [...S.reacts.values()] };
    const posts = [...S.posts.values()];
    try {
      localStorage.setItem(cacheKey(), JSON.stringify(Object.assign({ posts }, base)));
    } catch (_) {
      try { // 자리가 모자라면 사진 본문은 빼고 저장(사진은 필요할 때 다시 받는다)
        localStorage.setItem(cacheKey(), JSON.stringify(Object.assign({ posts: posts.map((p) => Object.assign({}, p, { img: null })) }, base)));
      } catch (_2) {}
    }
  }

  function cacheLoad() {
    S.posts = new Map();
    S.reacts = new Map();
    S.curP = 0;
    S.curR = 0;
    try {
      const j = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
      if (j && j.day === S.day) {
        (j.posts || []).forEach((p) => S.posts.set(p.id, p));
        (j.reacts || []).forEach((r) => S.reacts.set(r.id, r));
        S.curP = j.curP || 0;
        S.curR = j.curR || 0;
      } else if (j) {
        localStorage.removeItem(cacheKey());
      }
    } catch (_) {}
  }

  // 날짜가 바뀌었으면(자정 지남) 어제 것은 내려놓고 오늘 것을 새로 시작한다
  function rollDayIfNeeded() {
    const today = dayKey(Date.now());
    if (S.day === today) return false;
    S.day = today;
    S.posts = new Map();
    S.reacts = new Map();
    S.curP = 0;
    S.curR = 0;
    S.imgGone.clear();
    cacheSave();
    return true;
  }

  // ---- 서버와 맞추기: '마지막으로 받은 이후 바뀐 것'만 받는다 (처음 접속·재접속·알림 모두 같은 길)
  async function syncOnce() {
    if (!S.roomId) return;
    const rolled = rollDayIfNeeded();
    const since = (c) => Math.max(0, c - OVERLAP_MS);
    const [prow, rrow] = await Promise.all([
      rpc('haru_sync_posts', { p_room: S.roomId, p_day: S.day, p_since: since(S.curP) }),
      rpc('haru_sync_reacts', { p_room: S.roomId, p_day: S.day, p_since: since(S.curR) })
    ]);
    let postsChanged = rolled;
    (prow || []).forEach((r) => {
      S.curP = Math.max(S.curP, Number(r.upd));
      if (r.gone) {
        if (S.posts.delete(r.id)) postsChanged = true;
        S.imgGone.delete(r.id);
        return;
      }
      const old = S.posts.get(r.id);
      const next = { id: r.id, authorId: r.author, name: r.name, color: r.color, w: r.w, h: r.h, ts: Number(r.ts), img: old ? old.img : null };
      if (!old || old.name !== next.name || old.color !== next.color || old.w !== next.w || old.h !== next.h) postsChanged = true;
      S.posts.set(r.id, next);
    });
    const fresh = [];
    let reactsChanged = rolled;
    (rrow || []).forEach((r) => {
      S.curR = Math.max(S.curR, Number(r.upd));
      if (r.gone) {
        if (S.reacts.delete(r.id)) reactsChanged = true;
        return;
      }
      const had = S.reacts.has(r.id);
      const item = { id: r.id, postId: r.post_id, authorId: r.author, name: r.name, kind: r.kind, emoji: r.emoji, text: r.text, ts: Number(r.ts) };
      S.reacts.set(r.id, item);
      reactsChanged = true;
      if (!had && S.ready && r.author !== S.uid) fresh.push(item);
    });
    // 글이 사라졌으면 그 글의 반응도 정리(서버에서 이미 gone 처리되지만 폰에서도 바로 맞춘다)
    S.reacts.forEach((r, id) => { if (!S.posts.has(r.postId)) { S.reacts.delete(id); reactsChanged = true; } });
    S.ready = true;
    cacheSave();
    if (postsChanged) emit('posts');
    if (reactsChanged) emit('reacts', fresh);
    void fetchMissingImgs();
  }

  // 한 번에 하나씩만 맞춘다(겹쳐 요청이 오면 끝난 뒤 한 번 더)
  function sync() {
    if (S.syncing) {
      S.again = true;
      return S.syncing;
    }
    S.syncing = (async () => {
      try {
        do {
          S.again = false;
          await syncOnce();
        } while (S.again);
      } finally {
        S.syncing = null;
      }
    })();
    return S.syncing;
  }

  // 사진 본문은 폰에 없는 것만, 12장씩
  async function fetchMissingImgs() {
    if (!S.roomId) return;
    const ids = [...S.posts.values()]
      .filter((p) => !p.img && !S.imgPending.has(p.id) && !S.imgGone.has(p.id))
      .slice(0, 12)
      .map((p) => p.id);
    if (!ids.length) return;
    ids.forEach((id) => S.imgPending.add(id));
    try {
      const rows = (await rpc('haru_get_imgs', { p_room: S.roomId, p_ids: ids })) || [];
      const got = new Set();
      rows.forEach((r) => {
        const p = S.posts.get(r.id);
        if (p) p.img = r.img;
        got.add(r.id);
      });
      ids.forEach((id) => { if (!got.has(id)) S.imgGone.add(id); });
      cacheSave();
      emit('posts');
    } catch (e) {
      emit('error', e);
    } finally {
      ids.forEach((id) => S.imgPending.delete(id));
    }
    void fetchMissingImgs();
  }

  function scheduleRefresh() {
    if (S.refreshTimer) return;
    S.refreshTimer = setTimeout(async () => {
      S.refreshTimer = null;
      try { await sync(); } catch (e) { emit('error', e); }
    }, 350);
  }

  // 내가 바꾼 뒤 같은 방 사람들에게 "바뀌었어요" 알림 (내용은 보내지 않고, 받은 쪽이 바뀐 것만 새로 읽는다)
  function notify(kind) {
    try {
      if (S.channel) S.channel.send({ type: 'broadcast', event: 'changed', payload: { kind } });
    } catch (_) {}
  }

  function stopListening() {
    if (S.pollTimer) clearInterval(S.pollTimer);
    S.pollTimer = null;
    if (S.refreshTimer) clearTimeout(S.refreshTimer);
    S.refreshTimer = null;
    if (S.channel && S.sb) {
      try { S.sb.removeChannel(S.channel); } catch (_) {}
    }
    S.channel = null;
  }

  function resetState() {
    S.posts = new Map();
    S.reacts = new Map();
    S.curP = 0;
    S.curR = 0;
    S.ready = false;
    S.imgGone.clear();
    S.imgPending.clear();
  }

  // 방 입장 확인: 'create'(새 방) / 'join'(있는 방에만) / 'rejoin'(저장된 번호로 다시 연결)
  // 서버에 방 확인 함수가 아직 없으면(SQL 미실행) 다시 연결(rejoin)만 그대로 통과시켜 기존 방이 끊기지 않게 한다
  async function enterRoom(roomId, mode) {
    try {
      const r = await rpc('haru_enter_room', { p_room: roomId, p_mode: mode });
      if (r === 'none') throw new Error('ROOM_NONE');
      if (r === 'taken') throw new Error('ROOM_TAKEN');
      return r;
    } catch (e) {
      const m = String((e && (e.code || '')) + ' ' + (e && e.message || ''));
      if (mode === 'rejoin' && (m.includes('PGRST202') || /could not find the function/i.test(m))) return 'joined';
      throw e;
    }
  }

  async function connect(pin, mode) {
    if (!isConfigured()) throw new Error('NOT_CONFIGURED');
    if (!/^\d{6}$/.test(String(pin))) throw new Error('BAD_PIN');
    const roomId = await roomIdFromPin(String(pin));
    if (S.roomId === roomId && S.channel) return roomId;
    stopListening();
    resetState();
    await ensureSignedIn();
    await enterRoom(roomId, mode || 'rejoin');
    S.roomId = roomId;
    S.day = dayKey(Date.now());
    cacheClean();
    cacheLoad(); // 폰에 저장해 둔 오늘 것이 있으면 먼저 보여 주고, 바뀐 것만 받는다
    if (S.posts.size) emit('posts');
    try {
      await sync();
    } catch (e) {
      S.roomId = null;
      throw e;
    }
    S.channel = S.sb
      .channel('haru-room-' + roomId, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'changed' }, () => scheduleRefresh())
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') emit('error', new Error('realtime ' + status));
      });
    S.pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      scheduleRefresh();
    }, POLL_MS);
    // 화면으로 돌아왔을 때도 바뀐 것만 한 번 맞춘다
    if (typeof document !== 'undefined' && !S.visBound) {
      S.visBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && S.roomId) scheduleRefresh();
      });
    }
    return roomId;
  }

  // 방 번호 자동 추천: 쉬운 번호(000000, 123456, 같은 숫자 반복, 연속 숫자)는 빼고 무작위로 뽑는다
  function randomPin() {
    for (let i = 0; i < 50; i++) {
      const a = new Uint32Array(1);
      crypto.getRandomValues(a);
      const pin = String(100000 + (a[0] % 900000));
      if (/^(\d)\1{5}$/.test(pin)) continue;
      if ('0123456789'.includes(pin) || '9876543210'.includes(pin)) continue;
      return pin;
    }
    return '480213';
  }

  // 새 방 만들기: 비어 있는 번호를 서버에서 확인하며 뽑는다(겹치면 다시). 만들어진 번호를 돌려준다.
  async function createRoom() {
    if (!isConfigured()) throw new Error('NOT_CONFIGURED');
    for (let i = 0; i < 8; i++) {
      const pin = randomPin();
      try {
        await connect(pin, 'create');
        return pin;
      } catch (e) {
        if (String(e && e.message).includes('ROOM_TAKEN')) continue;
        throw e;
      }
    }
    throw new Error('ROOM_TAKEN');
  }

  function disconnect() {
    const key = S.roomId ? cacheKey() : null;
    stopListening();
    S.roomId = null;
    resetState();
    try { if (key) localStorage.removeItem(key); } catch (_) {}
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

  // 사진 한 장 올리기 (사진만: 글·소리는 올리지 않는다). 같은 사진을 다시 올려도 같은 자리에 덮어쓴다.
  // 나누는 것은 '오늘'의 로그뿐이다.
  async function publishPhoto(imageDataUrl, meta) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const ts = meta.ts || Date.now();
    const day = dayKey(ts);
    if (day !== dayKey(Date.now())) throw new Error('NOT_TODAY');
    const shrunk = await shrinkPhoto(imageDataUrl);
    const id = `${S.uid}_${ts}`;
    await rpc('haru_put_post', {
      p_room: S.roomId, p_day: day, p_id: id,
      p_name: String(meta.name || '').slice(0, 10), p_color: meta.color || '#2E4560',
      p_img: shrunk.dataUrl, p_w: shrunk.w, p_h: shrunk.h, p_ts: ts
    });
    // 내 폰에는 이미 있으니 본문을 다시 받지 않는다
    S.posts.set(id, { id, authorId: S.uid, name: String(meta.name || '').slice(0, 10), color: meta.color || '#2E4560', w: shrunk.w, h: shrunk.h, ts, img: shrunk.dataUrl });
    S.imgGone.delete(id);
    await sync();
    cacheSave();
    emit('posts');
    notify('posts');
    return id;
  }

  async function deletePost(postId) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    await rpc('haru_delete_post', { p_room: S.roomId, p_id: postId });
    S.posts.delete(postId);
    S.reacts.forEach((r, id) => { if (r.postId === postId) S.reacts.delete(id); });
    cacheSave();
    emit('posts');
    emit('reacts', []);
    await sync();
    notify('posts');
  }

  // 이모지 누르기/다시 누르면 취소 (사람마다 이모지별 1개 — 같은 행을 켜고 끈다)
  async function toggleEmoji(postId, emoji, name) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const idx = EMOJIS.indexOf(emoji);
    if (idx < 0) return;
    const id = `e~${postId}~${S.uid}~${idx}`;
    if (S.reacts.has(id)) {
      await rpc('haru_delete_react', { p_room: S.roomId, p_id: id });
      S.reacts.delete(id);
    } else {
      await rpc('haru_put_react', {
        p_room: S.roomId, p_id: id, p_post_id: postId, p_name: String(name || '').slice(0, 10),
        p_kind: 'emoji', p_emoji: emoji, p_text: null, p_ts: Date.now()
      });
    }
    await sync();
    emit('reacts', []);
    notify('reacts');
  }

  async function sendMessage(postId, text, name) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_MSG);
    if (!clean) return false;
    const ts = Date.now();
    await rpc('haru_put_react', {
      p_room: S.roomId, p_id: `m~${postId}~${S.uid}~${ts}`, p_post_id: postId,
      p_name: String(name || '').slice(0, 10), p_kind: 'msg', p_emoji: null, p_text: clean, p_ts: ts
    });
    await sync();
    notify('reacts');
    return true;
  }

  async function deleteReact(reactId) {
    if (!S.roomId) throw new Error('NOT_JOINED');
    await rpc('haru_delete_react', { p_room: S.roomId, p_id: reactId });
    S.reacts.delete(reactId);
    await sync();
    emit('reacts', []);
    notify('reacts');
  }

  // 화면에 보여 줄 쉬운 한국어 오류 문구
  function explainError(err) {
    const code = String((err && (err.code || '')) || '');
    const msg = String((err && (err.message || err)) || '');
    const all = code + ' ' + msg;
    if (all.includes('NOT_CONFIGURED')) return '함께 로그가 아직 연결되지 않았어요. 강사님께 알려 주세요.';
    if (all.includes('BAD_PIN')) return '방 번호는 숫자 6자리예요.';
    if (all.includes('ROOM_NONE')) return '없는 방 번호예요. 번호를 다시 확인하거나, 번호를 알려 준 분께 물어보세요.';
    if (all.includes('ROOM_TAKEN')) return '번호를 만들지 못했어요. 한 번 더 눌러 주세요.';
    if (all.includes('NO_CRYPTO')) return '이 주소(https)에서만 쓸 수 있어요.';
    if (all.includes('anonymous_provider_disabled') || /anonymous sign-ins are disabled/i.test(msg)) {
      return '서버에서 익명 로그인이 꺼져 있어요. 강사님께 알려 주세요.';
    }
    if (all.includes('over_request_rate_limit') || all.includes('over_email_send_rate_limit') || /rate limit|too many/i.test(msg) || err && err.status === 429) {
      return '한꺼번에 접속이 몰렸어요. 1~2분 뒤에 다시 해 주세요.';
    }
    if (all.includes('PGRST202') || /could not find the function/i.test(msg)) {
      return '서버 설정(SQL)이 아직 안 되어 있어요. 강사님께 알려 주세요.';
    }
    if (all.includes('42501') || /permission denied|row-level security/i.test(msg)) return '서버 규칙에서 막혔어요. 강사님께 알려 주세요.';
    if (all.includes('bad image')) return '사진이 너무 커서 올리지 못했어요.';
    if (all.includes('no such post')) return '이 사진은 이미 사라졌어요.';
    if (all.includes('NOT_TODAY')) return '오늘 찍은 사진만 함께 나눌 수 있어요.';
    if (/failed to fetch|network|timeout|import|load failed/i.test(msg)) return '인터넷에 연결되어 있는지 확인해 주세요.';
    return '잠시 뒤에 다시 해 주세요. (' + msg.slice(0, 40) + ')';
  }

  window.HaruShare = {
    EMOJIS, MAX_MSG, KEEP_DAYS,
    isConfigured, connect, createRoom, disconnect, on, explainError,
    publishPhoto, deletePost, toggleEmoji, sendMessage, deleteReact,
    getUid: () => S.uid,
    getRoomId: () => S.roomId,
    isJoined: () => Boolean(S.roomId && S.channel),
    getDay: () => S.day,
    getPosts: () => [...S.posts.values()].sort((a, b) => b.ts - a.ts),
    getReacts: () => [...S.reacts.values()].sort((a, b) => b.ts - a.ts),
    _setOverlap: (ms) => { OVERLAP_MS = ms; },
    _fitSize: fitSize,
    _roomIdFromPin: roomIdFromPin
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.HaruShare;
})();
