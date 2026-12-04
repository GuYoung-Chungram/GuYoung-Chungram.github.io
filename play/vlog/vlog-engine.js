// 하루 브이로그 영상 합성 및 재생 엔진 (V-1 ~ V-10)
class VlogEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    // 그림 좌표는 1280x720 기준 그대로 두고, 실제 영상은 스마트폰 시청용 540p(960x540)로 만든다
    // (화질을 바꾸려면 OUTPUT_HEIGHT만 바꾸면 된다: 360 / 540 / 720)
    this.width = 1280;
    this.height = 720;
    const OUTPUT_HEIGHT = 540;
    this.outScale = OUTPUT_HEIGHT / this.height;
    this.canvas.width = Math.round(this.width * this.outScale);
    this.canvas.height = OUTPUT_HEIGHT;
    this.ctx.setTransform(this.outScale, 0, 0, this.outScale, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.animFrame = null;
    this.isPlaying = false;
    this.audioElements = [];
    this.audioNodes = [];
    this.lastBgmFile = null;
  }

  // ---------------------------------------------------------
  // 배경음악 (bgm 폴더 음원을 랜덤으로 골라 영상에 함께 입힌다)
  // ---------------------------------------------------------

  // 버튼을 누른 그 순간(사용자 동작 안)에 불러야 소리가 막히지 않는다
  static unlockAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!VlogEngine.audioCtx) {
      try {
        VlogEngine.audioCtx = new Ctx();
      } catch (_) {
        return null;
      }
    }
    if (VlogEngine.audioCtx.state === 'suspended') {
      VlogEngine.audioCtx.resume().catch(() => {});
    }
    return VlogEngine.audioCtx;
  }

  // 오디오 시계가 진짜로 흐르는지 확인한다.
  // 영상을 지우거나 완성본(동영상)을 재생한 뒤에는 폰이 오디오 재생기를 멈춰 두는 경우가 있는데,
  // 이때 시계가 0초에 얼어붙어 '0%에서 멈춤'이 생겼다. 얼어 있으면 새 재생기로 바꾼다.
  static async ensureAudioRunning() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const isTicking = async (c) => {
      if (!c || c.state === 'closed') return false;
      if (c.state !== 'running') {
        try {
          await Promise.race([c.resume(), wait(700)]);
        } catch (_) {}
      }
      if (c.state !== 'running') return false;
      const t1 = c.currentTime;
      await wait(160);
      return c.currentTime > t1;
    };
    let ctx = VlogEngine.unlockAudio();
    if (!ctx) return null;
    if (await isTicking(ctx)) return ctx;
    try {
      ctx.close();
    } catch (_) {}
    VlogEngine.audioCtx = null;
    ctx = VlogEngine.unlockAudio();
    if (ctx && (await isTicking(ctx))) return ctx;
    return null; // 소리 없이라도 영상은 끝까지 만든다
  }

  pickRandomBgm(excludeFile) {
    const list = window.HARU_BGM_LIST || [];
    if (list.length === 0) return null;
    const pool = list.length > 1 ? list.filter((t) => t.file !== excludeFile) : list;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  async loadBgmBuffer(track) {
    const ctx = VlogEngine.unlockAudio();
    if (!ctx || !track) return null;
    // 디코딩된 배경음악은 한 곡에 약 55MB. 여러 곡이 쌓이면 아이폰이 앱을 끄므로 지금 쓰는 한 곡만 보관한다
    VlogEngine.bgmCache = VlogEngine.bgmCache || {};
    if (VlogEngine.bgmCache[track.file]) return VlogEngine.bgmCache[track.file];
    VlogEngine.bgmCache = {};
    try {
      const res = await fetch(`./bgm/${encodeURIComponent(track.file)}`);
      if (!res.ok) return null;
      const data = await res.arrayBuffer();
      const buffer = await this.decodeAudio(ctx, data);
      VlogEngine.bgmCache = { [track.file]: buffer };
      return buffer;
    } catch (_) {
      return null;
    }
  }

  decodeAudio(ctx, arrayBuffer) {
    // 사파리 구버전은 콜백 방식만 지원
    return new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (p && p.then) p.then(resolve, reject);
    });
  }

  async decodeDataUrlAudio(dataUrl) {
    const ctx = VlogEngine.unlockAudio();
    if (!ctx || !dataUrl) return null;
    try {
      const res = await fetch(dataUrl);
      const data = await res.arrayBuffer();
      return await this.decodeAudio(ctx, data);
    } catch (_) {
      return null;
    }
  }

  // 배경음악 + 현장음을 한 번에 예약한다. 녹화용 오디오 트랙도 함께 돌려준다.
  startAudioGraph(timeline, withRecording) {
    const ctx = VlogEngine.audioCtx;
    if (!ctx || ctx.state === 'closed') return null;

    const t0 = ctx.currentTime + 0.08;
    const total = timeline.totalDuration;
    const master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
    this.audioNodes.push(master);

    let recordDest = null;
    if (withRecording && ctx.createMediaStreamDestination) {
      try {
        recordDest = ctx.createMediaStreamDestination();
        master.connect(recordDest);
      } catch (_) {
        recordDest = null;
      }
    }

    const BGM_LEVEL = 0.5;
    const DUCK_LEVEL = 0.14;
    const bgmBuffer = timeline.bgm && timeline.bgm.buffer;
    if (bgmBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = bgmBuffer;
      src.loop = bgmBuffer.duration < total + 1;
      const gain = ctx.createGain();
      const g = gain.gain;
      // 1초 동안 서서히 커지고, 끝나기 1.5초 전부터 서서히 작아진다
      g.setValueAtTime(0.0001, t0);
      g.exponentialRampToValueAtTime(BGM_LEVEL, t0 + 1.0);

      // 현장음이 있는 컷에서는 배경음악을 낮춰 현장 소리가 잘 들리게 한다
      timeline.scenes
        .filter((sc) => sc.type === 'cut' && (sc.audioBuffer || sc.cut.audioDataUrl))
        .forEach((sc) => {
          const a = t0 + Math.max(1.0, sc.startTime);
          const len = sc.audioBuffer ? Math.min(sc.audioBuffer.duration, 3) : 2;
          if (a + len > t0 + total - 1.5) return;
          g.setValueAtTime(BGM_LEVEL, a - 0.25);
          g.linearRampToValueAtTime(DUCK_LEVEL, a);
          g.setValueAtTime(DUCK_LEVEL, a + len);
          g.linearRampToValueAtTime(BGM_LEVEL, a + len + 0.4);
        });

      const fadeStart = Math.max(1.0, total - 1.5);
      g.setValueAtTime(BGM_LEVEL, t0 + fadeStart);
      g.exponentialRampToValueAtTime(0.0001, t0 + total);

      src.connect(gain);
      gain.connect(master);
      src.start(t0);
      src.stop(t0 + total + 0.05);
      this.audioNodes.push(src, gain);
    }

    // 현장음 예약 재생 (V-7)
    timeline.scenes.forEach((sc) => {
      if (sc.type !== 'cut' || !sc.audioBuffer) return;
      const src = ctx.createBufferSource();
      src.buffer = sc.audioBuffer;
      const gain = ctx.createGain();
      gain.gain.value = 1;
      src.connect(gain);
      gain.connect(master);
      src.start(t0 + sc.startTime);
      sc.audioTriggered = true; // 예약했으므로 렌더 루프에서 다시 틀지 않는다
      this.audioNodes.push(src, gain);
    });

    return {
      t0,
      audioTrack: recordDest ? recordDest.stream.getAudioTracks()[0] || null : null
    };
  }

  stopAudioGraph() {
    this.audioNodes.forEach((n) => {
      try {
        if (n.stop) n.stop();
      } catch (_) {}
      try {
        n.disconnect();
      } catch (_) {}
    });
    this.audioNodes = [];
  }

  // 오디오 시계가 돌고 있으면 그 시계로 화면을 맞춘다 (소리와 그림이 어긋나지 않게)
  makeClock(audio) {
    const ctx = VlogEngine.audioCtx;
    const startPerf = performance.now();
    const perfSec = () => (performance.now() - startPerf) / 1000;
    if (!(audio && ctx && ctx.state === 'running')) return perfSec;

    let useAudio = true;
    let lastAudio = null;
    let lastAdvance = performance.now();
    let offset = 0;
    return () => {
      if (useAudio) {
        const a = ctx.currentTime - audio.t0;
        const now = performance.now();
        if (a !== lastAudio) {
          lastAudio = a;
          lastAdvance = now;
        }
        if (ctx.state === 'running' && now - lastAdvance < 500) return Math.max(0, a);
        // 오디오 시계가 멈췄다 → 멈춘 지점부터 일반 시계로 계속 진행 (절대 0%에서 서지 않게)
        useAudio = false;
        offset = Math.max(0, lastAudio || 0) - perfSec();
      }
      return Math.max(0, perfSec() + offset);
    };
  }

  stop() {
    this.isPlaying = false;
    if (this._abortPending) {
      const abort = this._abortPending;
      this._abortPending = null;
      abort();
    }
    if (this.animFrame) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
    }
    this.audioElements.forEach((a) => {
      try {
        a.pause();
        a.currentTime = 0;
      } catch (_) {}
    });
    this.audioElements = [];
    this.stopAudioGraph();
  }

  formatKoreanDateFull(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const days = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
    return `${y}년 ${m}월 ${d}일 ${days[dt.getDay()]}`;
  }

  formatKoreanTime(timestamp, timeZone) {
    try {
      return new Intl.DateTimeFormat('ko-KR', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: timeZone || undefined
      }).format(new Date(timestamp));
    } catch (_) {
      const d = new Date(timestamp);
      const h = d.getHours();
      const m = String(d.getMinutes()).padStart(2, '0');
      const ampm = h < 12 ? '오전' : '오후';
      const h12 = h % 12 || 12;
      return `${ampm} ${h12}:${m}`;
    }
  }

  async loadImage(src) {
    if (!src) return null;
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  // 타임라인 구성 (V-4 첫 장면 2초 + 각 컷 2초/긴 글 3초 + V-8 0.3초 겹침)
  async buildTimeline(dateStr, cuts, settings) {
    const overlap = 0.6; // V-8: 사진이 천천히 넘어가도록 0.6초 부드러운 겹침
    // 영상 속 글씨도 앱과 같은 Pretendard로 그리도록 글꼴을 먼저 불러 둔다
    try {
      if (document.fonts && document.fonts.load) {
        await Promise.all([
          document.fonts.load('700 64px "Pretendard"', '하루'),
          document.fonts.load('500 30px "Pretendard"', '하루')
        ]);
      }
    } catch (_) {}
    const profileImg = await this.loadImage(settings.profilePhoto);
    const scenes = [];

    // 첫 장면 (V-4): 2초
    scenes.push({
      type: 'intro',
      duration: 2.0,
      startTime: 0,
      endTime: 2.0,
      profileImg,
      name: settings.name || '사용자',
      dateFullText: this.formatKoreanDateFull(dateStr),
      themeColor: settings.themeColor || '#2E4560',
      // 파스텔 바탕이면 글씨를 먹색으로
      onColor: window.getThemeInfo ? window.getThemeInfo(settings.themeColor).onColor : '#FFFFFF',
      accentColor: window.getThemeInfo ? window.getThemeInfo(settings.themeColor).accent : null
    });

    let cursor = 2.0;
    for (let i = 0; i < cuts.length; i++) {
      const cut = cuts[i];
      const img = await this.loadImage(cut.imageDataUrl);
      const audioBuffer = cut.audioDataUrl ? await this.decodeDataUrlAudio(cut.audioDataUrl) : null;
      const text = (cut.caption || '').trim();
      // 사진 한 장 4초 (기존 2초의 2배), 글이 긴 컷(18자 이상 또는 두 줄)은 6초
      const isLongText = text.length >= 18 || text.includes('\n');
      const duration = isLongText ? 6.0 : 4.0;
      const startTime = Math.max(0, cursor - overlap);
      const endTime = startTime + duration;
      cursor = endTime;

      scenes.push({
        type: 'cut',
        index: i,
        cut,
        img,
        audioBuffer,
        text,
        timeLabel: this.formatKoreanTime(
          cut.timestamp,
          settings.useLocalTimezone ? undefined : settings.fixedTimezone
        ),
        themeColor: settings.themeColor || '#2E4560',
        duration,
        startTime,
        endTime,
        audioTriggered: false
      });
    }

    return {
      scenes,
      totalDuration: cursor,
      overlap
    };
  }

  // 첫 장면 그리기 (V-4)
  drawIntroScene(ctx, scene, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;

    // 바탕색 (S-3, V-4)
    ctx.fillStyle = scene.themeColor;
    ctx.fillRect(0, 0, this.width, this.height);

    const isLightTheme = scene.onColor && scene.onColor !== '#FFFFFF';
    // 장식 테두리
    ctx.strokeStyle = isLightTheme ? 'rgba(28, 25, 21, 0.18)' : 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 4;
    ctx.strokeRect(48, 48, this.width - 96, this.height - 96);

    const centerX = this.width / 2;
    const avatarY = 250;
    const radius = 92;

    // 프로필 사진 원형 (S-1, V-4)
    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, avatarY, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();

    if (scene.profileImg) {
      const img = scene.profileImg;
      const scale = Math.max((radius * 2) / img.width, (radius * 2) / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.drawImage(img, centerX - w / 2, avatarY - h / 2, w, h);
    } else {
      ctx.fillStyle = '#FFFDF9';
      ctx.fillRect(centerX - radius, avatarY - radius, radius * 2, radius * 2);
      // 파스텔 바탕이면 같은 계열의 진한 색으로 첫 글자를 쓴다
      ctx.fillStyle = scene.accentColor || scene.themeColor;
      ctx.font = 'bold 84px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((scene.name || '나')[0], centerX, avatarY + 4);
    }
    ctx.restore();

    // 원형 흰 테두리
    ctx.beginPath();
    ctx.arc(centerX, avatarY, radius, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    // 이름과 날짜 (V-4: "정구영의 하루, 2026년 11월 11일 수요일")
    ctx.fillStyle = scene.onColor || '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 64px "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.fillText(`${scene.name}의 하루`, centerX, 435);

    ctx.font = 'bold 42px "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    ctx.fillText(scene.dateFullText, centerX, 520);

    ctx.restore();
  }

  // 컷 장면 그리기 (V-2, V-3, V-5, V-6, T-5)
  drawCutScene(ctx, scene, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = alpha;

    // 바탕 (V-3: 세로로 찍은 컷 양옆 여백은 프로필 바탕색으로 채운다)
    ctx.fillStyle = scene.themeColor;
    ctx.fillRect(0, 0, this.width, this.height);

    const img = scene.img;
    if (img) {
      const isPortrait = img.height > img.width;
      if (!isPortrait) {
        // V-2: 가로로 찍은 컷은 화면을 가득 채운다
        const scale = Math.max(this.width / img.width, this.height / img.height);
        const drawW = img.width * scale;
        const drawH = img.height * scale;
        const dx = (this.width - drawW) / 2;
        const dy = (this.height - drawH) / 2;
        ctx.drawImage(img, dx, dy, drawW, drawH);
      } else {
        // V-3: 세로로 찍은 컷은 잘라내지 않고 전체가 보이도록 줄여 가운데에 놓는다
        const scale = Math.min(this.width / img.width, this.height / img.height);
        const drawW = img.width * scale;
        const drawH = img.height * scale;
        const dx = (this.width - drawW) / 2;
        const dy = (this.height - drawH) / 2;

        // 사진 가장자리 구분선
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fillRect(dx - 4, 0, drawW + 8, this.height);
        ctx.drawImage(img, dx, dy, drawW, drawH);
      }
    }

    // V-5: 각 컷의 구석(우측 상단)에 찍은 시각을 작게 표시한다
    const timeText = scene.timeLabel;
    ctx.font = 'bold 30px "Pretendard", "Apple SD Gothic Neo", sans-serif';
    const timeMetrics = ctx.measureText(timeText);
    const padX = 20;
    const boxW = timeMetrics.width + padX * 2;
    const boxH = 52;
    const boxX = this.width - boxW - 28;
    const boxY = 26;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    this.roundRect(ctx, boxX, boxY, boxW, boxH, 12);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(timeText, boxX + boxW / 2, boxY + boxH / 2 + 1);

    // T-2, T-5, V-6: 글을 넣은 컷은 아래쪽에 어두운 바탕 띠 + 큰 흰색 자막 표시 (최대 2줄)
    if (scene.text) {
      const lines = this.wrapSubtitleLines(scene.text, 22);
      const barHeight = lines.length > 1 ? 156 : 104;
      const barY = this.height - barHeight;

      ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
      ctx.fillRect(0, barY, this.width, barHeight);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 42px "Pretendard", "Apple SD Gothic Neo", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      if (lines.length === 1) {
        ctx.fillText(lines[0], this.width / 2, barY + barHeight / 2 + 2);
      } else {
        ctx.fillText(lines[0], this.width / 2, barY + 50);
        ctx.fillText(lines[1], this.width / 2, barY + 108);
      }
    }

    ctx.restore();
  }

  wrapSubtitleLines(text, maxCharsPerLine = 20) {
    const manualLines = text.split('\n').map((s) => s.trim()).filter(Boolean);
    if (manualLines.length >= 2) {
      return [manualLines[0].slice(0, 22), manualLines[1].slice(0, 22)];
    }
    const single = manualLines[0] || '';
    if (single.length <= maxCharsPerLine) return [single];
    // 띄어쓰기 기준 두 줄 나눔
    let splitIdx = single.lastIndexOf(' ', maxCharsPerLine);
    if (splitIdx <= 4) splitIdx = maxCharsPerLine;
    const line1 = single.slice(0, splitIdx).trim();
    const line2 = single.slice(splitIdx).trim();
    return [line1, line2];
  }

  roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // 특정 시각(t초) 프레임을 캔버스에 렌더링 (V-8 0.3초 디졸브 겹침 반영)
  renderFrameAt(timeline, t, triggerAudio = false) {
    const { scenes, overlap } = timeline;
    this.ctx.clearRect(0, 0, this.width, this.height);

    const activeScenes = scenes.filter((s) => t >= s.startTime && t <= s.endTime + 0.05);
    if (activeScenes.length === 0 && scenes.length > 0) {
      const last = scenes[scenes.length - 1];
      this.drawScene(last, 1);
      return;
    }

    for (let i = 0; i < activeScenes.length; i++) {
      const scene = activeScenes[i];
      let alpha = 1;
      // 이전 장면과 겹치는 첫 0.3초 동안 부드럽게 페이드인 (V-8)
      if (scene.startTime > 0 && t - scene.startTime < overlap) {
        alpha = Math.max(0, Math.min(1, (t - scene.startTime) / overlap));
      }
      this.drawScene(scene, alpha);

      // V-7: 마이크를 켜고 찍은 컷은 현장 소리가 나온다
      if (
        triggerAudio &&
        scene.type === 'cut' &&
        !scene.audioTriggered &&
        scene.cut.audioDataUrl &&
        t >= scene.startTime
      ) {
        scene.audioTriggered = true;
        this.playCutAudio(scene.cut.audioDataUrl);
      }
    }
  }

  drawScene(scene, alpha) {
    if (scene.type === 'intro') {
      this.drawIntroScene(this.ctx, scene, alpha);
    } else {
      this.drawCutScene(this.ctx, scene, alpha);
    }
  }

  playCutAudio(audioDataUrl) {
    try {
      const audio = new Audio(audioDataUrl);
      this.audioElements.push(audio);
      audio.play().catch(() => {});
    } catch (_) {}
  }

  // 브이로그 영상 생성 + 녹화 (V-1 ~ V-10) + 배경음악 랜덤 입히기
  // options.bgmTrack: 특정 곡을 쓰고 싶을 때 / 비우면 bgm 폴더에서 랜덤으로 고른다
  async generateVlog(dateStr, cuts, settings, onProgress, options = {}) {
    this.stop();
    const audioCtx = await VlogEngine.ensureAudioRunning();
    const timeline = await this.buildTimeline(dateStr, cuts, settings);
    const totalDuration = timeline.totalDuration;

    // 배경음악 고르기 (지난번과 같은 곡은 피한다)
    const track = options.bgmTrack || this.pickRandomBgm(this.lastBgmFile);
    const bgmBuffer = track ? await this.loadBgmBuffer(track) : null;
    timeline.bgm = bgmBuffer ? { track, buffer: bgmBuffer } : null;
    if (timeline.bgm) this.lastBgmFile = track.file;

    // 첫 프레임 미리 그리기
    this.renderFrameAt(timeline, 0, false);

    const audio = audioCtx ? this.startAudioGraph(timeline, true) : null;

    // 영상 + 소리를 함께 녹화
    let mimeType = 'video/webm';
    let stream = null;
    if (typeof MediaRecorder !== 'undefined' && this.canvas.captureStream) {
      try {
        stream = this.canvas.captureStream(30);
        if (audio && audio.audioTrack) stream.addTrack(audio.audioTrack);
      } catch (_) {
        stream = null;
      }
      const hasAudio = !!(stream && stream.getAudioTracks().length);
      const candidates = hasAudio
        ? [
            'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
            'video/mp4',
            'video/webm;codecs=vp9,opus',
            'video/webm;codecs=vp8,opus',
            'video/webm'
          ]
        : ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
      for (const c of candidates) {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) {
          mimeType = c;
          break;
        }
      }
    }

    return new Promise((resolve) => {
      let recorder = null;
      const chunks = [];
      let finished = false;
      const finish = (blob, aborted = false) => {
        if (finished) return;
        finished = true;
        this._abortPending = null;
        if (aborted) {
          try {
            if (recorder && recorder.state !== 'inactive') recorder.stop();
          } catch (_) {}
          this.stopAudioGraph();
        }
        if (stream) {
          try {
            stream.getTracks().forEach((t) => t.stop());
          } catch (_) {}
        }
        if (audio && audio.audioTrack) {
          try {
            audio.audioTrack.stop();
          } catch (_) {}
        }
        resolve({
          aborted,
          blob,
          mimeType: mimeType.split(';')[0],
          timeline,
          totalDuration,
          bgmTrack: timeline.bgm ? timeline.bgm.track : null
        });
      };

      if (stream) {
        try {
          recorder = new MediaRecorder(stream, {
            mimeType,
            videoBitsPerSecond: 1500000, // 540p 사진 영상에 충분한 화질
            audioBitsPerSecond: 128000
          });
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) chunks.push(e.data);
          };
          recorder.start(100);
        } catch (_) {
          recorder = null;
        }
      }

      this._abortPending = () => finish(null, true);
      this.isPlaying = true;
      const clock = this.makeClock(audio);

      const step = () => {
        if (!this.isPlaying) return;
        const elapsed = clock();
        const pct = Math.min(100, Math.round((elapsed / totalDuration) * 100));
        if (onProgress) onProgress(pct, elapsed, totalDuration);

        this.renderFrameAt(timeline, Math.min(elapsed, totalDuration), true);

        if (elapsed < totalDuration) {
          this.animFrame = requestAnimationFrame(step);
          return;
        }
        this.isPlaying = false;
        if (onProgress) onProgress(100, totalDuration, totalDuration);

        if (recorder && recorder.state !== 'inactive') {
          const done = () => {
            this.stopAudioGraph();
            finish(new Blob(chunks, { type: mimeType.split(';')[0] }));
          };
          recorder.onstop = done;
          // 일부 갤럭시 폰은 녹화 종료 신호가 오지 않는다 → 3초 뒤 모은 데이터로 마무리
          setTimeout(done, 3000);
          try {
            recorder.stop();
          } catch (_) {
            this.stopAudioGraph();
            finish(null);
          }
        } else {
          this.stopAudioGraph();
          finish(null);
        }
      };

      this.animFrame = requestAnimationFrame(step);
    });
  }

  // 만들어진 브이로그 다시 재생 (같은 배경음악으로)
  async playTimeline(timeline, onTick, onEnded) {
    this.stop();
    VlogEngine.unlockAudio();
    timeline.scenes.forEach((s) => {
      s.audioTriggered = false;
    });
    const audio = this.startAudioGraph(timeline, false);
    this.isPlaying = true;
    const clock = this.makeClock(audio);
    const total = timeline.totalDuration;

    const loop = () => {
      if (!this.isPlaying) return;
      const elapsed = clock();
      this.renderFrameAt(timeline, Math.min(elapsed, total), true);
      if (onTick) onTick(Math.min(elapsed, total), total);

      if (elapsed < total) {
        this.animFrame = requestAnimationFrame(loop);
      } else {
        this.isPlaying = false;
        this.stopAudioGraph();
        if (onEnded) onEnded();
      }
    };
    this.animFrame = requestAnimationFrame(loop);
  }
}

window.VlogEngine = VlogEngine;

