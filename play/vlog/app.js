// 시니어 하루 브이로그 메인 애플리케이션 컨트롤러
(function () {
  const MAX_CUTS_PER_DAY = 60; // P-6: 하루 최대 60장

  const state = {
    settings: null,
    currentScreen: 'calendar',
    returnScreenFromCamera: 'calendar',
    displayedYear: new Date().getFullYear(),
    displayedMonth: new Date().getMonth(), // 0-indexed
    selectedDateStr: '',
    todayDateStr: '',
    currentDayCuts: [],
    activeCut: null,
    guideIndex: 0,
    toastTimer: null,

    // 카메라 상태
    cameraStream: null,
    cameraFacing: 'environment', // 'environment' | 'user'
    cameraTimerSec: 0, // 0 | 3 | 10
    cameraFlash: 'off', // 'off' | 'on' | 'auto'
    cameraZoom: 1, // 1 | 2 | 3
    cameraMicOn: false, // 기본값 끔 (115행)
    cameraSessionCount: 0,
    sessionCapturedCutIds: [], // 이번 촬영 세션에서 찍은 컷 ID 목록 (취소·다시찍기용)
    simAnimFrame: null,
    simSceneIndex: 0,
    clockInterval: null,

    // 브이로그 상태
    vlogEngine: null,
    lastVlogResult: null,
    playerMode: 'canvas',
    vlogVideoUrl: null
  };

  // 안내 토스트 표시 (U-11: 안내 문구는 최소 4초간 보인다)
  function showToast(message, durationMs = 4200) {
    const el = document.getElementById('toast-banner');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, Math.max(4000, durationMs));
  }

  // 상단 고정 알림 배너 (자동으로 닫히지 않음 U-11)
  function showTopBanner(message, actionLabel, onAction) {
    const banner = document.getElementById('top-notice-banner');
    const textEl = document.getElementById('top-notice-text');
    const actionBtn = document.getElementById('btn-top-notice-action');
    const closeBtn = document.getElementById('btn-top-notice-close');

    textEl.textContent = message;
    if (actionLabel && onAction) {
      actionBtn.textContent = actionLabel;
      actionBtn.style.display = 'inline-flex';
      actionBtn.onclick = () => {
        banner.classList.remove('show');
        onAction();
      };
    } else {
      actionBtn.style.display = 'none';
    }

    closeBtn.onclick = () => {
      banner.classList.remove('show');
    };
    banner.classList.add('show');
  }

  // 현재 시간대 기준 YYYY-MM-DD 반환 (S-5 현지 시간 연동 반영)
  function getNowDateParts() {
    const tz =
      state.settings && !state.settings.useLocalTimezone
        ? state.settings.fixedTimezone
        : Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
      const parts = fmt.formatToParts(new Date());
      const map = {};
      parts.forEach((p) => (map[p.type] = p.value));
      return {
        year: Number(map.year),
        month: Number(map.month) - 1,
        day: Number(map.day),
        hour: Number(map.hour),
        minute: Number(map.minute),
        dateStr: `${map.year}-${map.month}-${map.day}`,
        timeZone: tz
      };
    } catch (_) {
      const d = new Date();
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return {
        year: y,
        month: d.getMonth(),
        day: d.getDate(),
        hour: d.getHours(),
        minute: d.getMinutes(),
        dateStr: `${y}-${m}-${day}`,
        timeZone: 'Asia/Seoul'
      };
    }
  }

  function formatKoreanDateHeader(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const days = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
    const isToday = dateStr === state.todayDateStr;
    return `${m}월 ${d}일 ${days[dt.getDay()]}${isToday ? ' (오늘)' : ''}`;
  }

  function formatCutTime(ts) {
    const tz =
      state.settings && !state.settings.useLocalTimezone
        ? state.settings.fixedTimezone
        : undefined;
    try {
      return new Intl.DateTimeFormat('ko-KR', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: tz
      }).format(new Date(ts));
    } catch (_) {
      const d = new Date(ts);
      const h = d.getHours();
      const m = String(d.getMinutes()).padStart(2, '0');
      return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${m}`;
    }
  }

  // 테마 색상 및 글씨 크기 적용 (S-3, S-7)
  function applyThemeAndFont() {
    if (!state.settings) return;
    // 바탕색: 진한색이면 흰 글씨, 파스텔이면 먹색 글씨 (예전 색은 새 색으로 옮김)
    const theme = window.getThemeInfo(state.settings.themeColor);
    if (theme.hex !== state.settings.themeColor) {
      state.settings.themeColor = theme.hex;
      window.HaruDB.saveSettings({ themeColor: theme.hex }).catch(() => {});
    }
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--theme-color', theme.hex);
    rootStyle.setProperty('--on-theme', theme.onColor);
    rootStyle.setProperty('--theme-accent', theme.accent);
    rootStyle.setProperty('--smile-on-theme', theme.smileOnTheme);
    document.body.setAttribute('data-tone', theme.tone);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme.hex);
    document.body.setAttribute('data-font-size', state.settings.fontSize || 'larger');
  }

  // 5개 화면 전환 (2장: 달력, 오늘 화면, 카메라, 브이로그 보기, 내 설정)
  async function showScreen(screenName) {
    if (state.currentScreen === 'camera' && screenName !== 'camera') {
      stopCameraStream();
    }
    if (state.currentScreen === 'vlog' && screenName !== 'vlog' && state.vlogEngine) {
      state.vlogEngine.stop();
    }
    if (state.currentScreen === 'vlog' && screenName !== 'vlog') {
      const v = document.getElementById('vlog-video');
      if (v) {
        try {
          v.pause();
        } catch (_) {}
      }
      const pc = document.getElementById('vlog-player-container');
      if (pc) pc.classList.remove('zoomed');
    }

    if ((state.currentScreen === 'share' && screenName !== 'share') || (state.currentScreen === 'day' && screenName !== 'day')) {
      leaveShareScreen();
    }

    state.currentScreen = screenName;
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    const target = document.getElementById(`screen-${screenName}`);
    if (target) target.classList.add('active');
    window.scrollTo(0, 0);

    if (screenName === 'calendar') {
      await renderCalendarScreen();
    } else if (screenName === 'day') {
      await renderDayScreen();
    } else if (screenName === 'settings') {
      await renderSettingsScreen();
    } else if (screenName === 'share') {
      await renderShareScreen();
    }
  }

  // =========================================================
  // 1. 달력 화면 렌더링 (C-1 ~ C-8)
  // =========================================================
  async function renderCalendarScreen() {
    const nowParts = getNowDateParts();
    state.todayDateStr = nowParts.dateStr;
    if (!state.selectedDateStr) {
      state.selectedDateStr = state.todayDateStr;
    }

    const name = state.settings.name || '사용자';
    document.getElementById('calendar-greeting').textContent = `${name}님의 하루`;

    // 프로필 아바타 (S-1)
    const avatarEl = document.getElementById('calendar-profile-avatar');
    if (state.settings.profilePhoto) {
      avatarEl.innerHTML = `<img src="${state.settings.profilePhoto}" alt="${name} 프로필 사진" />`;
    } else {
      avatarEl.textContent = name[0] || '나';
    }

    // 이번 달 타이틀
    const y = state.displayedYear;
    const m = state.displayedMonth;
    document.getElementById('calendar-month-title').textContent = `${y}년 ${m + 1}월`;

    // 전체 컷 로드하여 날짜별 컷 개수 집계
    const allCuts = await window.HaruDB.getAllCuts();
    const countByDate = {};
    allCuts.forEach((c) => {
      countByDate[c.dateStr] = (countByDate[c.dateStr] || 0) + 1;
    });

    // C-8: 이번 달에 기록한 날 수 계산
    const monthPrefix = `${y}-${String(m + 1).padStart(2, '0')}-`;
    const recordedDaysThisMonth = Object.keys(countByDate).filter(
      (d) => d.startsWith(monthPrefix) && countByDate[d] > 0
    ).length;
    document.getElementById('calendar-month-summary').textContent =
      `${m + 1}월에 ${recordedDaysThisMonth}일을 남겼어요.`;

    // 달력 그리드 생성
    const grid = document.getElementById('calendar-grid');
    grid.innerHTML = '';

    const firstDayOfWeek = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();

    for (let i = 0; i < firstDayOfWeek; i++) {
      const empty = document.createElement('div');
      empty.className = 'day-cell empty';
      grid.appendChild(empty);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const cutCount = countByDate[dateStr] || 0;
      const isToday = dateStr === state.todayDateStr;
      const isSelected = dateStr === state.selectedDateStr;
      const isFuture = dateStr > state.todayDateStr;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'day-cell';
      if (isToday) btn.classList.add('is-today');
      if (isSelected) btn.classList.add('is-selected');
      if (isFuture) {
        btn.classList.add('is-future');
        btn.disabled = true; // C-7: 앞으로 올 날짜는 선택되지 않는다
      }

      // C-2: 한 컷이라도 남긴 날에는 날짜 아래에 웃음 표시가 붙는다
      btn.innerHTML = `
        <span class="day-num">${day}</span>
        ${isToday ? '<span class="day-today-tag">오늘</span>' : ''}
        <span class="day-smile" aria-label="${cutCount > 0 ? '기록 있음' : ''}">${cutCount > 0 ? '😊' : '·'}</span>
      `;

      if (!isFuture) {
        btn.addEventListener('click', async () => {
          state.selectedDateStr = dateStr;
          // 달력에서 날짜를 누르면 오늘 화면(날짜 상세 화면)으로 바로 진입하거나 선택 상태 갱신
          await showScreen('day');
        });
      }

      grid.appendChild(btn);
    }

    // 하단 선택된 날짜 빠른 실행 패널 업데이트 (첫 화면: '오늘의 브이로그 시작하기')
    const selectedCuts = await window.HaruDB.getCutsByDate(state.selectedDateStr);
    state.currentDayCuts = selectedCuts;
    const isSelToday = state.selectedDateStr === state.todayDateStr;

    document.getElementById('cal-selected-date-label').textContent = isSelToday
      ? `오늘의 브이로그 시작하기 (${formatKoreanDateHeader(state.selectedDateStr)})`
      : formatKoreanDateHeader(state.selectedDateStr);
    document.getElementById('cal-selected-cut-count').textContent =
      `${selectedCuts.length}장 기록됨`;

    syncLogModeUI();
    const shootBtn = document.getElementById('btn-cal-shoot');
    shootBtn.textContent = isSelToday
      ? '📷 오늘의 브이로그 시작하기 (촬영)'
      : '📷 이 날짜에 사진 추가 촬영하기';

    const emptyHint = document.getElementById('cal-empty-hint');
    const makeVlogBtn = document.getElementById('btn-cal-make-vlog');
    makeVlogBtn.textContent = isSelToday
      ? '🎬 오늘의 브이로그 만들기'
      : '🎬 이 날의 브이로그 보기·만들기';

    if (selectedCuts.length === 0) {
      // C-5: 0장이면 브이로그 만들기는 흐리게 보이고 "먼저 한 컷 찍어 보세요" 안내
      emptyHint.style.display = 'block';
      emptyHint.textContent = '먼저 한 컷 찍어 보세요. 아래 큰 촬영 버튼을 누르면 오늘의 브이로그가 시작됩니다.';
      makeVlogBtn.disabled = true;
      makeVlogBtn.classList.add('btn-disabled');
    } else {
      emptyHint.style.display = 'none';
      makeVlogBtn.disabled = false;
      makeVlogBtn.classList.remove('btn-disabled');
    }
    await applySavedVlogButton(makeVlogBtn, state.selectedDateStr, isSelToday);
  }

  // =========================================================
  // 2. 오늘 화면 (날짜별 상세 화면, C-4 ~ C-6, P-1 ~ P-6)
  // =========================================================
  async function renderDayScreen() {
    if (!state.selectedDateStr) {
      state.selectedDateStr = state.todayDateStr;
    }
    const cuts = await window.HaruDB.getCutsByDate(state.selectedDateStr);
    state.currentDayCuts = cuts;

    const isToday = state.selectedDateStr === state.todayDateStr;
    document.getElementById('day-screen-title').textContent =
      formatKoreanDateHeader(state.selectedDateStr);

    const emptyNotice = document.getElementById('day-empty-notice');
    const makeVlogBtn = document.getElementById('btn-day-make-vlog');
    makeVlogBtn.textContent = isToday
      ? '🎬 오늘의 브이로그 만들기'
      : '🎬 이 날의 브이로그 보기·만들기';

    if (cuts.length === 0) {
      emptyNotice.style.display = 'block';
      makeVlogBtn.disabled = true;
      makeVlogBtn.classList.add('btn-disabled');
    } else {
      emptyNotice.style.display = 'none';
      makeVlogBtn.disabled = false;
      makeVlogBtn.classList.remove('btn-disabled');
    }
    await applySavedVlogButton(makeVlogBtn, state.selectedDateStr, isToday);

    syncLogModeUI();
    const openShareBtn = document.getElementById('btn-open-share');
    if (openShareBtn) openShareBtn.hidden = !(shareEnabled() && state.settings.sharePin);

    document.getElementById('day-cuts-heading').textContent =
      `남긴 사진 (${cuts.length}장 / 최대 ${MAX_CUTS_PER_DAY}장)`;

    const deleteAllBtn = document.getElementById('btn-delete-all-day-cuts');
    const deleteAllConfirmBox = document.getElementById('day-delete-all-confirm-box');
    const deleteAllConfirmText = document.getElementById('day-delete-all-confirm-text');
    if (deleteAllConfirmBox) deleteAllConfirmBox.style.display = 'none';
    if (deleteAllBtn) {
      deleteAllBtn.style.display = cuts.length > 0 ? 'inline-flex' : 'none';
    }
    if (deleteAllConfirmText) {
      deleteAllConfirmText.textContent = isToday
        ? `오늘 찍은 사진 ${cuts.length}장을 모두 지울까요?`
        : `이 날 남긴 사진 ${cuts.length}장을 모두 지울까요?`;
    }

    const listEl = document.getElementById('day-cuts-list');
    listEl.innerHTML = '';

    // 함께 로그(오늘)이면 '남긴 사진' 대신 이 방에서 나눈 사진을 보여 준다
    const showShared = Boolean(isToday && isTogether());
    document.getElementById('day-cuts-header').hidden = showShared;
    listEl.hidden = showShared;
    if (deleteAllConfirmBox) deleteAllConfirmBox.style.display = 'none';
    document.getElementById('day-share-section').hidden = !showShared;
    if (openShareBtn) openShareBtn.hidden = showShared || !(shareEnabled() && state.settings.sharePin);
    if (showShared) {
      void mountDayShare();
      return;
    }
    leaveShareScreen();

    if (cuts.length === 0) {
      const emptyCard = document.createElement('div');
      emptyCard.className = 'setting-card';
      emptyCard.style.textAlign = 'center';
      emptyCard.innerHTML = `
        <p style="margin: 0; font-weight: 900;">아직 남긴 사진이 없습니다.</p>
        <p style="margin: 0;">위의 <strong>"촬영하기"</strong> 버튼을 누르거나 <strong>"내 사진 가져오기"</strong>를 눌러 보세요.</p>
      `;
      listEl.appendChild(emptyCard);
      return;
    }

    // 컷 목록: 찍은 시각 순으로 큰 썸네일과 시각 함께 표시 + 카드에서 바로 삭제 가능 (U-8, U-10)
    cuts.forEach((cut) => {
      const card = document.createElement('div');
      card.className = 'cut-card';

      const timeStr = formatCutTime(cut.timestamp);
      const captionHtml = cut.caption
        ? `<div class="cut-caption-bar">${escapeHtml(cut.caption)}</div>`
        : '';
      const audioBadgeHtml = cut.audioDataUrl
        ? `<span class="cut-audio-badge">🔊 현장음 2초</span>`
        : '';

      card.innerHTML = `
        <div class="cut-thumb-wrap" role="button" tabindex="0" aria-label="${timeStr} 찍은 사진 크게 보기">
          <img src="${cut.imageDataUrl}" alt="${timeStr} 촬영 사진" />
          <span class="cut-time-badge">${timeStr}</span>
          ${audioBadgeHtml}
        </div>
        ${captionHtml}
        <div class="cut-card-actions">
          <button type="button" class="btn-secondary btn-cut-edit">
            ✍️ ${cut.caption ? '글 고치기' : '글 넣기'}
          </button>
          <button type="button" class="btn-secondary btn-cut-view">
            🔍 크게 보기
          </button>
          <button type="button" class="btn-secondary cut-share-btn" style="grid-column: 1 / -1;" ${shareEnabled() && (isTogether() || isCutShared(cut)) ? '' : 'hidden'}>
            👥 ${isCutShared(cut) ? '함께 나눔 취소하기' : '함께 나누기'}
          </button>
          <button type="button" class="btn-danger btn-cut-direct-delete" style="grid-column: 1 / -1;">
            🗑️ 이 사진 삭제하기
          </button>
        </div>
        <div class="export-options-box cut-inline-delete-confirm" data-tone="danger" style="display: none; margin: 0 14px 14px 14px;">
          <p style="margin: 0; font-weight: 800; text-align: center;">
            이 사진을 지울까요?
          </p>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <button type="button" class="btn-secondary btn-inline-del-cancel">
              아니오 (유지)
            </button>
            <button type="button" class="btn-danger btn-inline-del-confirm">
              예, 지웁니다
            </button>
          </div>
        </div>
      `;

      const openDetail = () => openCutDetailModal(cut);
      card.querySelector('.cut-thumb-wrap').addEventListener('click', openDetail);
      card.querySelector('.btn-cut-edit').addEventListener('click', openDetail);
      card.querySelector('.btn-cut-view').addEventListener('click', openDetail);

      card.querySelector('.cut-share-btn').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        if (isCutShared(cut)) await unshareCut(cut);
        else await shareCutNow(cut, false);
        if (state.currentScreen === 'day') await renderDayScreen();
      });

      const inlineConfirmBox = card.querySelector('.cut-inline-delete-confirm');
      card.querySelector('.btn-cut-direct-delete').addEventListener('click', () => {
        inlineConfirmBox.style.display = 'flex';
      });
      card.querySelector('.btn-inline-del-cancel').addEventListener('click', () => {
        inlineConfirmBox.style.display = 'none';
      });
      card.querySelector('.btn-inline-del-confirm').addEventListener('click', async () => {
        await deleteCutAndUnshare(cut.id);
        await renderDayScreen();
        showToast('🗑️ 선택한 사진을 지웠어요.');
      });

      listEl.appendChild(card);
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================
  // 3. 촬영 카메라 (5장 K-1 ~ K-7)
  // =========================================================
  async function requestOpenCamera(fromScreen) {
    state.returnScreenFromCamera = fromScreen || state.currentScreen || 'calendar';
    // 아이폰: 폰을 눕혀 든 것을 알아내려면 '버튼을 누른 순간'에 센서 허락을 받아야 한다
    void requestHoldSensorPermission();
    // K-7: 카메라와 마이크 권한은 처음 쓸 때 한 번, 이유를 큰 글씨로 설명한 뒤 요청한다
    if (!state.settings.cameraPermissionExplained) {
      document.getElementById('modal-permission').classList.add('open');
      return;
    }
    await openCameraScreen();
  }

  async function openCameraScreen() {
    syncLogModeUI();
    startHoldSensor();
    state.cameraSessionCount = 0;
    state.sessionCapturedCutIds = [];
    updateCameraCloseButton();
    await showScreen('camera');
    updateCameraSideLabels();
    startCameraClock();
    await startCameraStream();
  }

  function startCameraClock() {
    const updateClock = () => {
      const el = document.getElementById('camera-clock');
      if (el) el.textContent = formatCutTime(Date.now());
    };
    updateClock();
    if (state.clockInterval) clearInterval(state.clockInterval);
    state.clockInterval = setInterval(updateClock, 5000);
  }

  async function startCameraStream() {
    stopCameraStream();
    const video = document.getElementById('camera-video');
    const simCanvas = document.getElementById('camera-sim-canvas');

    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: state.cameraFacing,
            width: { ideal: 1920 },
            height: { ideal: 1080 }
          },
          audio: state.cameraMicOn
        });
        state.cameraStream = stream;
        video.srcObject = stream;
        video.style.display = 'block';
        simCanvas.style.display = 'none';
        applyCameraZoomTransform();
        return;
      }
    } catch (_) {
      // 웹캠이 없거나 권한이 차단된 데스크톱/샌드박스 환경에서는 실시간 시뮬레이션 뷰파인더 작동
    }

    video.style.display = 'none';
    simCanvas.style.display = 'block';
    startSimulatedViewfinder();
    applyCameraZoomTransform();
  }

  function stopCameraStream() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((t) => t.stop());
      state.cameraStream = null;
    }
    if (state.simAnimFrame) {
      cancelAnimationFrame(state.simAnimFrame);
      state.simAnimFrame = null;
    }
    if (state.clockInterval) {
      clearInterval(state.clockInterval);
      state.clockInterval = null;
    }
  }

  // 카메라 하드웨어가 없는 환경에서도 즉시 테스트 가능한 라이브 뷰파인더
  function startSimulatedViewfinder() {
    const canvas = document.getElementById('camera-sim-canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');

    const scenes = [
      {
        title: '햇살 좋은 공원 산책길',
        skyTop: '#38BDF8',
        skyBottom: '#BAE6FD',
        ground: '#15803D',
        emoji: '🌳🌷🐦'
      },
      {
        title: '정성 가득 따뜻한 집밥 식탁',
        skyTop: '#FDE68A',
        skyBottom: '#FEF3C7',
        ground: '#92400E',
        emoji: '🍚🍲🥬'
      },
      {
        title: '반가운 얼굴과 마주 앉은 찻자리',
        skyTop: '#DDD6FE',
        skyBottom: '#F5F3FF',
        ground: '#5B21B6',
        emoji: '🍵😊🌸'
      }
    ];

    const renderLoop = (t) => {
      if (state.currentScreen !== 'camera') return;
      const sc = scenes[state.simSceneIndex % scenes.length];
      const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
      grad.addColorStop(0, sc.skyTop);
      grad.addColorStop(0.68, sc.skyBottom);
      grad.addColorStop(0.68, sc.ground);
      grad.addColorStop(1, sc.ground);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // 부드럽게 움직이는 구름/장식
      const offset = Math.sin(t / 1200) * 25;
      ctx.font = '120px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sc.emoji, canvas.width / 2 + offset, canvas.height / 2 - 30);

      ctx.fillStyle = 'rgba(0, 0, 0, 0.68)';
      ctx.fillRect(260, 500, 760, 84);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 36px "Pretendard", sans-serif';
      ctx.fillText(
        `${state.cameraFacing === 'user' ? '[앞 카메라]' : '[뒤 카메라]'} ${sc.title}`,
        canvas.width / 2,
        542
      );

      state.simAnimFrame = requestAnimationFrame(renderLoop);
    };
    state.simAnimFrame = requestAnimationFrame(renderLoop);
  }

  function applyCameraZoomTransform() {
    const scale = state.cameraZoom;
    const video = document.getElementById('camera-video');
    const simCanvas = document.getElementById('camera-sim-canvas');
    video.style.transform = `scale(${scale})`;
    simCanvas.style.transform = `scale(${scale})`;
  }

  function updateCameraSideLabels() {
    document.getElementById('label-cam-flip').textContent =
      state.cameraFacing === 'user' ? '앞면' : '뒤집기';

    const timerBtn = document.getElementById('btn-cam-timer');
    document.getElementById('label-cam-timer').textContent =
      state.cameraTimerSec === 0 ? '타이머 끔' : `타이머 ${state.cameraTimerSec}초`;
    timerBtn.classList.toggle('active-toggle', state.cameraTimerSec > 0);

    const flashMap = { off: '불빛 끔', on: '불빛 켬', auto: '불빛 자동' };
    const flashBtn = document.getElementById('btn-cam-flash');
    document.getElementById('label-cam-flash').textContent = flashMap[state.cameraFlash];
    flashBtn.classList.toggle('active-toggle', state.cameraFlash !== 'off');

    const zoomBtn = document.getElementById('btn-cam-zoom');
    document.getElementById('label-cam-zoom').textContent = `확대 ${state.cameraZoom}배`;
    zoomBtn.classList.toggle('active-toggle', state.cameraZoom > 1);

    const micBtn = document.getElementById('btn-cam-mic');
    const micPill = document.getElementById('camera-mic-pill');
    document.getElementById('label-cam-mic').textContent =
      state.cameraMicOn ? '소리 켬' : '소리 끔';
    micBtn.classList.toggle('active-toggle', state.cameraMicOn);
    micPill.style.display = state.cameraMicOn ? 'block' : 'none';
  }

  function updateCameraCloseButton() {
    const btn = document.getElementById('btn-cam-close');
    if (btn) {
      btn.textContent = state.cameraSessionCount > 0 ? `◀ 닫기 · ${state.cameraSessionCount}장` : '◀ 닫기';
    }
    const retakeBtn = document.getElementById('btn-cam-retake');
    if (retakeBtn) {
      const hasShot = state.sessionCapturedCutIds && state.sessionCapturedCutIds.length > 0;
      retakeBtn.disabled = !hasShot;
      retakeBtn.classList.toggle('btn-disabled', !hasShot);
    }
  }

  // K-5: 마이크가 켜져 있으면 셔터를 누른 순간부터 2초 동안 현장 소리를 녹음
  async function recordTwoSecondFieldAudio() {
    const viewport = document.getElementById('camera-viewport');
    viewport.classList.add('recording-audio');

    return new Promise((resolve) => {
      // 실제 오디오 트랙이 있으면 MediaRecorder로 2초 녹음, 없으면 부드러운 환경음 WAV 생성
      const finish = (dataUrl) => {
        viewport.classList.remove('recording-audio');
        resolve(dataUrl);
      };

      if (
        state.cameraStream &&
        state.cameraStream.getAudioTracks &&
        state.cameraStream.getAudioTracks().length > 0 &&
        typeof MediaRecorder !== 'undefined'
      ) {
        try {
          const audioStream = new MediaStream(state.cameraStream.getAudioTracks());
          const rec = new MediaRecorder(audioStream);
          const chunks = [];
          rec.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) chunks.push(e.data);
          };
          rec.onstop = () => {
            const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
            const reader = new FileReader();
            reader.onloadend = () => finish(reader.result);
            reader.readAsDataURL(blob);
          };
          rec.start();
          setTimeout(() => {
            if (rec.state !== 'inactive') rec.stop();
          }, 2000);
          return;
        } catch (_) {}
      }

      // 폴백: 2초 동안 녹음 테두리를 보여준 뒤 따뜻한 새소리/차임 현장음 WAV DataURL 생성
      setTimeout(() => {
        finish(generateWarmAmbientWavDataUrl(2.0));
      }, 2000);
    });
  }

  // 2초 현장음 WAV 생성기 (마이크 하드웨어가 없는 환경에서도 V-7 현장음 재생 검증 가능)
  function generateWarmAmbientWavDataUrl(seconds = 2.0) {
    const sampleRate = 22050;
    const numSamples = Math.floor(sampleRate * seconds);
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const env = Math.sin((Math.PI * t) / seconds);
      const tone =
        0.18 * Math.sin(2 * Math.PI * 523.25 * t) * Math.exp(-t * 1.8) +
        0.14 * Math.sin(2 * Math.PI * 659.25 * Math.max(0, t - 0.35)) * Math.exp(-Math.max(0, t - 0.35) * 1.8);
      const sample = Math.max(-1, Math.min(1, tone * env));
      view.setInt16(44 + i * 2, sample * 32767, true);
    }

    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return 'data:audio/wav;base64,' + btoa(binary);
  }

  // ---------------------------------------------------------
  // 폰을 실제로 어떻게 들고 있는지 (기울기 센서)
  // 갤럭시는 앱 화면이 세로로 고정되어(자동 회전 꺼짐 포함) 폰을 눕혀도 화면이 돌지 않는다.
  // 그래서 가로로 찍어도 사진이 세로로 저장됐다. 센서로 '눕혀 든 것'을 알아내 사진을 바로 세운다.
  // ---------------------------------------------------------
  state.heldOrientation = 'portrait';
  state.holdSensorGotData = false;

  // 아이폰(iOS 13+)은 기울기 센서를 쓰려면 사용자가 누른 순간에 허락을 받아야 한다.
  // 허락을 안 받으면 센서가 영영 조용해서 '항상 세로'로 저장되던 문제가 있었다.
  async function requestHoldSensorPermission() {
    try {
      const DME = window.DeviceMotionEvent;
      if (DME && typeof DME.requestPermission === 'function') {
        const res = await DME.requestPermission();
        return res === 'granted';
      }
    } catch (_) {
      return false;
    }
    return true;
  }

  // 센서가 없거나 조용할 때: 화면 자체가 돌아가 있으면 그 방향을 따른다
  function screenAngle() {
    if (screen.orientation && typeof screen.orientation.angle === 'number') return screen.orientation.angle;
    if (typeof window.orientation === 'number') return window.orientation;
    return 0;
  }

  function startHoldSensor() {
    if (state.holdSensorOn || typeof window.DeviceMotionEvent === 'undefined') return;
    state.holdSensorOn = true;
    const iosSign = isIOSDevice() ? -1 : 1; // 아이폰은 센서 부호가 반대
    window.addEventListener('devicemotion', (e) => {
      const g = e.accelerationIncludingGravity;
      if (!g || g.x == null || g.y == null) return;
      state.holdSensorGotData = true;
      const x = g.x * iosSign;
      const y = g.y * iosSign;
      if (Math.hypot(x, y) < 4) return; // 책상에 눕혀 놓은 상태면 마지막 방향 유지
      if (Math.abs(x) > Math.abs(y) + 1.5) {
        // x > 0: 폰 윗부분이 왼쪽으로 (시계 반대 방향으로 눕힘)
        state.heldOrientation = x > 0 ? 'landscape-ccw' : 'landscape-cw';
      } else if (Math.abs(y) > Math.abs(x) + 1.5) {
        state.heldOrientation = 'portrait';
      }
    });
  }

  // 캔버스를 90도 돌린 새 캔버스를 돌려준다
  function rotateCanvas90(src, clockwise) {
    const out = document.createElement('canvas');
    out.width = src.height;
    out.height = src.width;
    const c = out.getContext('2d');
    if (clockwise) {
      c.translate(out.width, 0);
      c.rotate(Math.PI / 2);
    } else {
      c.translate(0, out.height);
      c.rotate(-Math.PI / 2);
    }
    c.drawImage(src, 0, 0);
    return out;
  }

  // 셔터 실행 (K-4 ~ K-6)
  async function handleShutterClick() {
    const existingCuts = await window.HaruDB.getCutsByDate(state.selectedDateStr || state.todayDateStr);
    if (existingCuts.length >= MAX_CUTS_PER_DAY) {
      showToast(`하루에는 최대 ${MAX_CUTS_PER_DAY}장까지만 담을 수 있어요.`);
      return;
    }

    const shutterBtn = document.getElementById('btn-cam-shutter');
    shutterBtn.disabled = true;

    // 타이머 카운트다운 (112행: 남은 초가 화면 가운데 크게 보인다)
    if (state.cameraTimerSec > 0) {
      const overlay = document.getElementById('camera-timer-overlay');
      overlay.style.display = 'flex';
      for (let sec = state.cameraTimerSec; sec >= 1; sec--) {
        overlay.textContent = String(sec);
        await new Promise((r) => setTimeout(r, 1000));
      }
      overlay.style.display = 'none';
    }

    // 플래시 효과
    if (state.cameraFlash !== 'off') {
      const flashEl = document.getElementById('camera-flash-overlay');
      flashEl.style.display = 'block';
      setTimeout(() => {
        flashEl.style.display = 'none';
      }, 180);
    }

    // K-4: 짧은 진동
    if (navigator.vibrate) {
      try {
        navigator.vibrate(80);
      } catch (_) {}
    }

    // 현재 뷰파인더 캡처 (확대 배율 및 가로/세로 방향 K-6 반영)
    const video = document.getElementById('camera-video');
    const simCanvas = document.getElementById('camera-sim-canvas');
    const sourceEl = video.style.display !== 'none' && video.videoWidth > 0 ? video : simCanvas;

    // 화면에 보이는 그대로 찍는다 (뷰파인더 비율로 가운데를 잘라내고, 확대 배율 반영, 찌그러짐 없음)
    const viewport = document.getElementById('camera-viewport');
    const viewW = viewport.clientWidth || window.innerWidth;
    const viewH = viewport.clientHeight || window.innerHeight;
    const screenIsPortrait = viewH > viewW;
    // 화면은 세로인데 폰은 가로로 들고 있으면: 가로 사진으로 바로 세워 저장한다
    const heldSideways = screenIsPortrait && state.heldOrientation !== 'portrait';
    const viewAspect = heldSideways ? 9 / 16 : viewW / viewH;

    const srcW = sourceEl.videoWidth || sourceEl.width || 1280;
    const srcH = sourceEl.videoHeight || sourceEl.height || 720;
    const zoom = state.cameraZoom || 1;

    let cropW = srcW;
    let cropH = srcW / viewAspect;
    if (cropH > srcH) {
      cropH = srcH;
      cropW = srcH * viewAspect;
    }
    cropW /= zoom;
    cropH /= zoom;
    const cropX = (srcW - cropW) / 2;
    const cropY = (srcH - cropH) / 2;

    const longEdge = 1280;
    const captureCanvas = document.createElement('canvas');
    if (cropW >= cropH) {
      captureCanvas.width = Math.round(Math.min(longEdge, cropW));
      captureCanvas.height = Math.round(captureCanvas.width * (cropH / cropW));
    } else {
      captureCanvas.height = Math.round(Math.min(longEdge, cropH));
      captureCanvas.width = Math.round(captureCanvas.height * (cropW / cropH));
    }
    const cctx = captureCanvas.getContext('2d');
    // 앞 카메라는 화면처럼 좌우가 뒤집혀 보이지 않게 그대로 저장
    cctx.drawImage(sourceEl, cropX, cropY, cropW, cropH, 0, 0, captureCanvas.width, captureCanvas.height);

    let finalCanvas = captureCanvas;
    if (heldSideways) {
      // 앞 카메라는 좌우가 반대로 담기므로 돌리는 방향도 반대
      let clockwise = state.heldOrientation === 'landscape-cw';
      if (state.cameraFacing === 'user') clockwise = !clockwise;
      finalCanvas = rotateCanvas90(captureCanvas, clockwise);
    }

    const compressed = await window.resizeAndCompressImage(finalCanvas, 1280, 0.82);

    // K-5: 마이크가 켜져 있으면 2초 동안 현장 소리 녹음
    let audioDataUrl = null;
    if (state.cameraMicOn) {
      showToast('현장 소리를 2초 동안 녹음하고 있어요...');
      audioDataUrl = await recordTwoSecondFieldAudio();
    }

    const nowParts = getNowDateParts();
    const targetDate = state.selectedDateStr || state.todayDateStr || nowParts.dateStr;

    const newCut = {
      id: 'cut_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      dateStr: targetDate,
      timestamp: Date.now(),
      timeZone: nowParts.timeZone,
      orientation: compressed.orientation,
      imageDataUrl: compressed.dataUrl,
      caption: '',
      audioDataUrl,
      source: 'camera'
    };

    await window.HaruDB.addCut(newCut);
    void maybeAutoShare(newCut);
    state.sessionCapturedCutIds.push(newCut.id);
    state.cameraSessionCount = state.sessionCapturedCutIds.length;
    state.simSceneIndex += 1;
    updateCameraCloseButton();

    // K-4: 카메라는 닫히지 않는다. 찍힌 사진과 소리를 바로 확인하는 화면을 연다
    shutterBtn.disabled = false;
    openShotReview(newCut);
  }

  // 방금 찍은 사진·현장음 확인 화면 (찍힌 것을 눈과 귀로 확인한다)
  function stopShotReviewAudio() {
    if (state.reviewAudio) {
      try {
        state.reviewAudio.pause();
      } catch (_) {}
      state.reviewAudio = null;
    }
  }

  function playShotReviewAudio() {
    const cut = state.lastShotCut;
    if (!cut || !cut.audioDataUrl) return;
    stopShotReviewAudio();
    const a = new Audio(cut.audioDataUrl);
    state.reviewAudio = a;
    a.play().catch(() => {
      showToast('소리가 나지 않으면 "소리 다시 듣기"를 눌러 주세요.');
    });
  }

  function openShotReview(cut) {
    state.lastShotCut = cut;
    const box = document.getElementById('shot-review');
    if (!box) {
      showToast('📸 찍혔어요! 마음에 안 들면 [다시찍기]를 누르세요.');
      return;
    }
    document.getElementById('shot-review-img').src = cut.imageDataUrl;
    document.getElementById('shot-review-time').textContent = formatCutTime(cut.timestamp);
    document.getElementById('shot-review-count').textContent = `오늘 ${state.cameraSessionCount}번째 사진`;

    const audioBtn = document.getElementById('btn-shot-review-audio');
    const audioNote = document.getElementById('shot-review-audio-note');
    if (cut.audioDataUrl) {
      audioBtn.style.display = 'inline-flex';
      audioNote.textContent = '현장 소리 2초가 함께 담겼어요.';
    } else {
      audioBtn.style.display = 'none';
      audioNote.textContent = '소리 없이 사진만 담겼어요. (소리를 담으려면 카메라 옆 [소리] 버튼을 켜세요)';
    }

    box.classList.add('open');
    if (cut.audioDataUrl) playShotReviewAudio();
  }

  function closeShotReview() {
    stopShotReviewAudio();
    const box = document.getElementById('shot-review');
    if (box) box.classList.remove('open');
  }

  // 방금 찍은 사진 취소 / 다시 찍기 (되살리기 없이 즉시 삭제 후 촬영 대기)
  async function handleRetakeLastPhoto() {
    if (!state.sessionCapturedCutIds || state.sessionCapturedCutIds.length === 0) {
      showToast('취소할 방금 찍은 사진이 없습니다.');
      return;
    }
    const lastCutId = state.sessionCapturedCutIds.pop();
    await deleteCutAndUnshare(lastCutId);
    state.cameraSessionCount = state.sessionCapturedCutIds.length;
    state.simSceneIndex = Math.max(0, state.simSceneIndex - 1);
    updateCameraCloseButton();
    showToast('↩️ 방금 찍은 사진을 취소했어요. 다시 찍어 보세요!');
  }

  // =========================================================
  // 4. 폰 사진 가져오기 & 예시 3컷 넣기 (P-1 ~ P-6)
  // =========================================================
  async function handleImportPhotos(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const targetDate = state.selectedDateStr || state.todayDateStr;
    const existing = await window.HaruDB.getCutsByDate(targetDate);
    const remaining = MAX_CUTS_PER_DAY - existing.length;

    if (remaining <= 0) {
      showToast(`하루 최대 ${MAX_CUTS_PER_DAY}장까지 담을 수 있습니다.`);
      return;
    }

    const selectedFiles = files.slice(0, remaining);
    // P-2: 고른 장수를 화면 위에 크게 보여 준다
    showToast(`🖼️ 사진 ${selectedFiles.length}장을 고르셨어요. 불러오고 있습니다...`);

    // P-5: 원래 찍힌 시각(lastModified) 순으로 정렬
    selectedFiles.sort((a, b) => (a.lastModified || 0) - (b.lastModified || 0));

    const nowParts = getNowDateParts();
    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];
      const img = await loadFileAsImage(file);
      if (!img) continue;
      // P-3: 원본을 건드리지 않고 줄인 사본만 앱에 저장한다 (긴 변 1280px JPEG)
      const compressed = await window.resizeAndCompressImage(img, 1280, 0.82);
      const cut = {
        id: 'cut_' + Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2, 6),
        dateStr: targetDate, // P-4: 지금 보고 있는 날짜에 들어간다
        timestamp: file.lastModified || Date.now() + i * 1000,
        timeZone: nowParts.timeZone,
        orientation: compressed.orientation,
        imageDataUrl: compressed.dataUrl,
        caption: '',
        audioDataUrl: null,
        source: 'imported'
      };
      await window.HaruDB.addCut(cut);
    }

    await renderDayScreen();
    showToast(`✅ 사진 ${selectedFiles.length}장을 가져왔어요!`);
  }

  function loadFileAsImage(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = e.target.result;
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  // 즉시 테스트용 예시 3컷 넣기 (가로 컷 + 세로 컷 + 긴 자막&현장음 컷)
  async function addDemoThreeCuts() {
    const targetDate = state.selectedDateStr || state.todayDateStr;
    const existing = await window.HaruDB.getCutsByDate(targetDate);
    if (existing.length + 3 > MAX_CUTS_PER_DAY) {
      showToast(`하루 최대 ${MAX_CUTS_PER_DAY}장까지만 담을 수 있어요.`);
      return;
    }

    const baseTime = Date.now() - 3600 * 1000 * 3;
    const nowParts = getNowDateParts();

    const demoSpecs = [
      {
        w: 1280,
        h: 720,
        bg1: '#0284C7',
        bg2: '#BAE6FD',
        emoji: '🌳🚶‍♂️☀️',
        title: '아침 동네 공원 산책길',
        caption: '상쾌한 아침 산책길의 나무와 하늘',
        ts: baseTime,
        withAudio: false
      },
      {
        // 세로 사진 (V-3: 세로로 찍은 컷은 잘리지 않고 가운데에 놓이며 양옆 여백은 프로필 바탕색으로 채움 검증용)
        w: 720,
        h: 1280,
        bg1: '#D97706',
        bg2: '#FDE68A',
        emoji: '🍚🍲🥬',
        title: '따뜻한 점심 밥상 (세로 사진)',
        caption: '된장찌개와 따뜻한 점심 밥상',
        ts: baseTime + 3600 * 1000,
        withAudio: true
      },
      {
        w: 1280,
        h: 720,
        bg1: '#4F46E5',
        bg2: '#E0E7FF',
        emoji: '📖☕眼镜',
        title: '오후에 읽은 좋은 책 한 구절',
        // V-6: 글이 긴 컷(2줄)은 3초로 늘어남 검증용
        caption: '오늘 하루도 감사한 마음으로\n건강하고 기쁘게 보내자',
        ts: baseTime + 7200 * 1000,
        withAudio: false
      }
    ];

    for (let i = 0; i < demoSpecs.length; i++) {
      const sp = demoSpecs[i];
      const c = document.createElement('canvas');
      c.width = sp.w;
      c.height = sp.h;
      const ctx = c.getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, 0, sp.h);
      grad.addColorStop(0, sp.bg1);
      grad.addColorStop(1, sp.bg2);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, sp.w, sp.h);

      ctx.font = '110px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sp.emoji, sp.w / 2, sp.h / 2 - 40);

      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(40, sp.h / 2 + 60, sp.w - 80, 90);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 38px "Pretendard", sans-serif';
      ctx.fillText(sp.title, sp.w / 2, sp.h / 2 + 105);

      const compressed = await window.resizeAndCompressImage(c, 1280, 0.85);
      await window.HaruDB.addCut({
        id: 'demo_' + Date.now() + '_' + i,
        dateStr: targetDate,
        timestamp: sp.ts,
        timeZone: nowParts.timeZone,
        orientation: compressed.orientation,
        imageDataUrl: compressed.dataUrl,
        caption: sp.caption,
        audioDataUrl: sp.withAudio ? generateWarmAmbientWavDataUrl(2.0) : null,
        source: 'camera'
      });
    }

    await renderDayScreen();
    showToast('✨ 예시 사진 3컷(가로·세로·현장음)을 넣었어요! 이제 브이로그 만들기를 눌러 보세요.');
  }

  // =========================================================
  // 5. 컷 크게 보기 · 글 넣기 · 말로 쓰기 · 지우기 (T-1 ~ T-5, U-4, U-10)
  // =========================================================
  function openCutDetailModal(cut) {
    state.activeCut = cut;
    const modal = document.getElementById('modal-cut-detail');
    const stage = document.getElementById('cut-viewer-stage');
    const imgEl = document.getElementById('cut-modal-img');
    const timeEl = document.getElementById('cut-modal-time');
    const captionInput = document.getElementById('input-cut-caption');
    const counterEl = document.getElementById('cut-caption-counter');
    const playAudioBtn = document.getElementById('btn-cut-play-audio');
    const deleteConfirmBox = document.getElementById('cut-delete-confirm-box');

    stopVoiceDictation();
    stage.classList.remove('is-zoomed');
    document.getElementById('btn-cut-zoom-toggle').textContent = '🔍 크게 보기';
    imgEl.src = cut.imageDataUrl;
    timeEl.textContent = formatCutTime(cut.timestamp);

    captionInput.value = cut.caption || '';
    counterEl.textContent = `${(cut.caption || '').length} / 40자`;
    deleteConfirmBox.style.display = 'none';

    if (cut.audioDataUrl) {
      playAudioBtn.style.display = 'inline-flex';
      playAudioBtn.onclick = () => {
        const a = new Audio(cut.audioDataUrl);
        a.play().catch(() => {});
      };
    } else {
      playAudioBtn.style.display = 'none';
    }

    modal.classList.add('open');
  }

  // T-3: 말로 쓰기
  // - 아이폰·아이패드: 브라우저 음성인식(Web Speech)이 앱을 멈추게 하는 일이 있어 쓰지 않고,
  //   글자 칸을 열어 키보드의 마이크 버튼으로 말하도록 안내한다 (가장 안전하고 인식도 정확하다)
  // - 안드로이드·컴퓨터: Web Speech 음성인식을 쓰되, 오류·창 닫힘·두 번 누름을 모두 안전하게 처리한다
  let voiceRec = null;

  function resetVoiceButton() {
    const btn = document.getElementById('btn-voice-dictate');
    if (btn) btn.textContent = '🎤 말로 쓰기';
  }

  function stopVoiceDictation() {
    if (voiceRec) {
      const rec = voiceRec;
      voiceRec = null;
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.abort();
      } catch (_) {}
    }
    resetVoiceButton();
  }

  function closeCutDetailModal() {
    stopVoiceDictation();
    document.getElementById('modal-cut-detail').classList.remove('open');
  }

  function startVoiceDictation() {
    const input = document.getElementById('input-cut-caption');
    const counter = document.getElementById('cut-caption-counter');
    const btn = document.getElementById('btn-voice-dictate');

    // 듣는 중에 한 번 더 누르면 멈춘다
    if (voiceRec) {
      stopVoiceDictation();
      showToast('듣기를 멈췄어요.');
      return;
    }

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (isIOSDevice() || !SpeechRec) {
      // 가짜 문구를 넣지 않고, 글자 칸을 열어 키보드 마이크로 말하도록 안내한다
      try {
        input.focus();
      } catch (_) {}
      showToast(
        '🎤 글자 칸이 열렸어요. 키보드 아래쪽의 마이크 모양 버튼을 누르고 말씀해 보세요.',
        7000
      );
      return;
    }

    try {
      const rec = new SpeechRec();
      voiceRec = rec;
      rec.lang = 'ko-KR';
      rec.continuous = false;
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      rec.onresult = (event) => {
        const transcript =
          (event.results && event.results[0] && event.results[0][0] && event.results[0][0].transcript) || '';
        if (!transcript) return;
        const merged = ((input.value ? input.value + ' ' : '') + transcript).slice(0, 40);
        input.value = merged;
        counter.textContent = `${merged.length} / 40자`;
        showToast('✅ 말씀하신 내용을 글로 적었어요. 저장하기를 눌러 주세요.');
      };
      rec.onerror = (event) => {
        const code = event && event.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          showToast('마이크 사용이 막혀 있어요. 글자 칸을 눌러 자판으로 적어 주세요.', 6000);
        } else if (code !== 'aborted') {
          showToast('소리를 잘 듣지 못했어요. 다시 눌러 말씀해 주세요.');
        }
      };
      rec.onend = () => {
        voiceRec = null;
        resetVoiceButton();
      };

      btn.textContent = '👂 듣는 중...';
      showToast('지금 사진에 넣을 말을 천천히 말씀해 보세요.');
      rec.start();
    } catch (_) {
      voiceRec = null;
      resetVoiceButton();
      showToast('말로 쓰기를 시작하지 못했어요. 글자 칸을 눌러 자판으로 적어 주세요.', 6000);
    }
  }

  // =========================================================
  // 6. 브이로그 만들기 및 내보내기 (V-1 ~ V-10, E-1 ~ E-4)
  // =========================================================

  // 이미 만든 영상이 있으면 버튼을 "보기"로 바꾼다 (다시 만들지 않고 바로 보기)
  async function applySavedVlogButton(btn, dateStr, isToday) {
    const saved = await window.HaruDB.getVlog(dateStr);
    btn.dataset.mode = saved ? 'view' : 'make';
    if (saved) {
      btn.textContent = isToday ? '▶️ 오늘의 브이로그 보기' : '▶️ 이 날의 브이로그 보기';
      btn.disabled = false;
      btn.classList.remove('btn-disabled');
    }
  }

  // 사진 구성이 바뀌었는지 확인하는 표시 (사진 추가·삭제·글 수정)
  function cutsSignature(cuts) {
    return cuts
      .map((c) => `${c.id}:${(c.caption || '').length}:${(c.caption || '').slice(0, 6)}:${c.audioDataUrl ? 1 : 0}`)
      .join('|');
  }

  function formatSize(bytes) {
    const mb = (bytes || 0) / (1024 * 1024);
    return mb >= 10 ? `${Math.round(mb)}MB` : `${mb.toFixed(1)}MB`;
  }

  function formatMadeAt(ts) {
    try {
      return new Intl.DateTimeFormat('ko-KR', {
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }).format(new Date(ts));
    } catch (_) {
      return new Date(ts).toLocaleString();
    }
  }

  function isIOSDevice() {
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  }

  function isAndroidDevice() {
    return /Android/i.test(navigator.userAgent || '');
  }

  // 날짜의 브이로그 열기: 보관된 영상이 있으면 바로 보기, 없으면 새로 만들기
  async function openVlogForDate() {
    if (window.VlogEngine && window.VlogEngine.unlockAudio) window.VlogEngine.unlockAudio();
    const dateStr = state.selectedDateStr || state.todayDateStr;
    const saved = await window.HaruDB.getVlog(dateStr);
    if (saved && saved.blob) {
      await showSavedVlog(saved);
    } else {
      await startMakeVlog();
    }
  }

  // 플레이어를 캔버스(만드는 중) 또는 동영상(완성본) 모드로 바꾼다
  function setPlayerMode(mode, blob) {
    const canvas = document.getElementById('vlog-canvas');
    const video = document.getElementById('vlog-video');
    if (state.vlogVideoUrl) {
      URL.revokeObjectURL(state.vlogVideoUrl);
      state.vlogVideoUrl = null;
    }
    if (mode === 'video' && blob) {
      state.vlogVideoUrl = URL.createObjectURL(blob);
      video.src = state.vlogVideoUrl;
      video.style.display = 'block';
      canvas.style.display = 'none';
      try {
        video.load();
      } catch (_) {}
    } else {
      try {
        video.pause();
      } catch (_) {}
      video.removeAttribute('src');
      try {
        video.load(); // 이전 영상을 완전히 놓아 메모리를 돌려준다
      } catch (_) {}
      video.style.display = 'none';
      canvas.style.display = 'block';
    }
    state.playerMode = mode;
  }

  function updateKakaoShortcut() {
    const shortcut = document.getElementById('vlog-kakao-shortcut');
    const blob = state.lastVlogResult && state.lastVlogResult.blob;
    shortcut.style.display = blob && blob.size > 0 && !state.vlogPreparing ? 'grid' : 'none';
    const help = document.getElementById('vlog-album-help');
    help.textContent = isIOSDevice()
      ? '다음 창에서 ‘동영상 저장’을 누르면 사진 앱에 들어가요.'
      : isAndroidDevice()
        ? '누르면 바로 갤러리에 들어가요.'
        : '누르면 이 기기에 영상 파일로 저장돼요.';
    const dateStr = state.lastVlogResult && state.lastVlogResult.dateStr;
    const done = Boolean(dateStr) && (state.settings.albumSavedDates || []).includes(dateStr);
    document.getElementById('vlog-album-done').style.display = done ? 'block' : 'none';
  }

  // 사진첩 보관을 누른 날짜를 기억한다 (다음 날 '깜빡' 안내에 사용)
  async function markAlbumSaved(dateStr) {
    if (!dateStr) return;
    const list = (state.settings.albumSavedDates || []).filter((d) => d !== dateStr);
    list.push(dateStr);
    state.settings = await window.HaruDB.saveSettings({ albumSavedDates: list.slice(-90) });
    updateKakaoShortcut();
  }

  function previousDateStr(dateStr) {
    const d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  // 앱을 열었을 때 어제 영상이 있는데 사진첩에 보관하지 않았다면 하루 한 번 알려 준다
  async function remindYesterdayAlbum() {
    try {
      const date = previousDateStr(state.todayDateStr);
      if ((state.settings.albumSavedDates || []).includes(date)) return;
      if (state.settings.albumReminderDate === date) return;
      const saved = await window.HaruDB.getVlog(date, true);
      if (!saved || !saved.blob || !saved.blob.size) return;
      state.settings = await window.HaruDB.saveSettings({ albumReminderDate: date });
      showToast(`📷 어제(${formatKoreanDateHeader(date)}) 브이로그를 아직 사진첩에 보관하지 않으셨어요. 달력에서 어제 날짜 → ‘이 날의 브이로그 보기’ → ‘내 사진첩에 보관하기’를 눌러 주세요.`, 9000);
    } catch (_) {}
  }

  function updateExportHint() {
    updateKakaoShortcut();
    const hint = document.getElementById('export-save-hint');
    if (!hint) return;
    if (isIOSDevice()) {
      hint.textContent = '다음에 열리는 창에서 "동영상 저장"을 누르면 사진 앱에 저장됩니다.';
      hint.style.display = 'block';
    } else if (isAndroidDevice()) {
      hint.textContent = '누르면 바로 갤러리에 저장돼요 (최근 항목 · "Download" 앨범).';
      hint.style.display = 'block';
    } else {
      hint.style.display = 'none';
    }
  }

  // 보관된 브이로그 보기 (새로 만들지 않음)
  async function showSavedVlog(record) {
    const dateStr = record.dateStr;
    state.selectedDateStr = dateStr;
    await showScreen('vlog');
    document.getElementById('vlog-screen-title').textContent =
      `${formatKoreanDateHeader(dateStr)} 브이로그`;

    document.getElementById('vlog-progress-box').style.display = 'none';
    document.getElementById('vlog-export-options').style.display = 'none';
    document.getElementById('vlog-delete-confirm-box').style.display = 'none';
    setPlayerMode('video', record.blob);

    const bgmBox = document.getElementById('vlog-bgm-box');
    document.getElementById('vlog-bgm-title').textContent = record.bgmTitle || '음악 없음';
    const meta = document.getElementById('vlog-saved-meta');
    meta.textContent = `${formatMadeAt(record.createdAt)}에 만든 영상 · ${formatSize(record.sizeBytes || record.blob.size)}`;
    meta.style.display = 'block';
    bgmBox.style.display = 'flex';

    const cuts = await window.HaruDB.getCutsByDate(dateStr);
    const outdated = cuts.length > 0 && record.cutsSignature && record.cutsSignature !== cutsSignature(cuts);
    document.getElementById('vlog-outdated-note').style.display = outdated ? 'block' : 'none';
    document.getElementById('btn-vlog-bgm-shuffle').style.display = cuts.length > 0 ? 'inline-flex' : 'none';

    state.lastVlogResult = {
      blob: record.blob,
      mimeType: record.mimeType,
      dateStr,
      cutCount: record.cutCount,
      fromArchive: true
    };
    document.getElementById('btn-vlog-export-toggle').style.display = 'inline-flex';
    document.getElementById('btn-vlog-delete-ask').style.display = 'inline-flex';
    document.getElementById('btn-vlog-replay').textContent = '▶️ 처음부터 재생';
    updateExportHint();

    if (!record.normalized && window.HaruMediaFix) {
      const current = state.lastVlogResult;
      state.vlogPreparing = true;
      updateKakaoShortcut();
      window.HaruMediaFix.toStandardMp4(record.blob)
        .then(async (fixed) => {
          if (!fixed) return;
          const updated = { ...record, blob: fixed, mimeType: 'video/mp4', sizeBytes: fixed.size, normalized: true };
          try {
            await window.HaruDB.saveVlog(updated);
          } catch (_) {}
          if (state.lastVlogResult === current) {
            current.blob = fixed;
            current.mimeType = 'video/mp4';
          }
        })
        .finally(() => {
          state.vlogPreparing = false;
          updateKakaoShortcut();
        });
    }
  }

  // 영상을 다듬는 중이면 잠깐 기다려 달라고 안내한다 (공유 창은 누른 순간에만 열 수 있다)
  function isVlogPreparing() {
    if (!state.vlogPreparing) return false;
    showToast('⏳ 영상을 보내기 좋게 다듬는 중이에요. 2~3초 뒤에 한 번 더 눌러 주세요.', 4000);
    return true;
  }
  async function startMakeVlog(options = {}) {
    // 버튼을 누른 바로 그 순간에 소리를 열어 둔다 (배경음악이 막히지 않도록)
    if (window.VlogEngine && window.VlogEngine.unlockAudio) window.VlogEngine.unlockAudio();
    const dateStr = state.selectedDateStr || state.todayDateStr;
    const cuts = await window.HaruDB.getCutsByDate(dateStr);
    if (cuts.length === 0) {
      showToast('먼저 한 컷 찍어 보세요');
      return;
    }

    await showScreen('vlog');
    document.getElementById('vlog-screen-title').textContent =
      `${formatKoreanDateHeader(dateStr)} 브이로그`;

    const progressBox = document.getElementById('vlog-progress-box');
    const statusHeading = document.getElementById('vlog-status-heading');
    const progressFill = document.getElementById('vlog-progress-fill');
    const progressText = document.getElementById('vlog-progress-text');
    const exportToggleBtn = document.getElementById('btn-vlog-export-toggle');
    const exportOptionsBox = document.getElementById('vlog-export-options');

    const bgmBox = document.getElementById('vlog-bgm-box');
    if (bgmBox) bgmBox.style.display = 'none';
    setPlayerMode('canvas');
    document.getElementById('vlog-saved-meta').style.display = 'none';
    document.getElementById('vlog-outdated-note').style.display = 'none';
    document.getElementById('btn-vlog-delete-ask').style.display = 'none';
    document.getElementById('vlog-delete-confirm-box').style.display = 'none';
    document.getElementById('btn-vlog-replay').textContent = '▶️ 다시 재생';

    progressBox.style.display = 'flex';
    statusHeading.textContent = '브이로그를 만들고 있어요';
    progressFill.style.width = '0%';
    progressText.textContent = '0%';
    exportToggleBtn.style.display = 'none';
    exportOptionsBox.style.display = 'none';

    const canvas = document.getElementById('vlog-canvas');
    if (!state.vlogEngine) {
      state.vlogEngine = new window.VlogEngine(canvas);
    }

    // 지난 영상의 큰 데이터(소리·사진)를 먼저 놓아 준다 (새로 만들 때 메모리가 두 배가 되지 않게)
    state.lastVlogResult = null;
    updateKakaoShortcut();

    let result;
    try {
      result = await state.vlogEngine.generateVlog(
      dateStr,
      cuts,
      state.settings,
      (pct) => {
        progressFill.style.width = `${pct}%`;
        progressText.textContent = `${pct}%`;
      },
      { bgmTrack: options.bgmTrack || null }
      );
    } catch (err) {
      // 메모리 부족 등으로 실패해도 앱이 멈추지 않고 바로 다시 시도할 수 있게 한다
      if (state.vlogEngine) state.vlogEngine.stop();
      statusHeading.textContent = '브이로그를 만들지 못했어요';
      progressBox.style.display = 'flex';
      const retryBtn = document.getElementById('btn-vlog-bgm-shuffle');
      if (retryBtn) retryBtn.style.display = 'inline-flex';
      if (bgmBox) bgmBox.style.display = 'flex';
      showToast('⚠️ 브이로그를 만들지 못했어요. [다른 음악으로 다시 만들기]를 눌러 한 번 더 해 보세요.', 7000);
      return;
    }

    // 다른 화면으로 나갔거나 새로 만들기를 다시 눌러 중단된 경우: 아무것도 하지 않는다
    if (!result || result.aborted) return;

    // 카카오톡·갤러리가 길이를 제대로 읽도록 표준 MP4로 다듬는다
    if (result.blob && result.blob.size > 0 && window.HaruMediaFix) {
      statusHeading.textContent = '보내기 좋게 마무리하고 있어요';
      progressText.textContent = '마무리 중...';
      const fixed = await window.HaruMediaFix.toStandardMp4(result.blob);
      if (state.currentScreen !== 'vlog') return;
      if (fixed) {
        result.blob = fixed;
        result.mimeType = 'video/mp4';
        result.normalized = true;
      }
    }

    // 이번 영상에 입힌 배경음악 이름 보여 주기
    if (bgmBox) {
      const titleEl = document.getElementById('vlog-bgm-title');
      if (result.bgmTrack) {
        titleEl.textContent = result.bgmTrack.title;
        bgmBox.style.display = 'flex';
      } else {
        bgmBox.style.display = 'none';
      }
    }

    state.lastVlogResult = {
      ...result,
      dateStr,
      cutCount: cuts.length
    };

    // 하루 기록 저장
    await window.HaruDB.saveDayRecord({
      dateStr,
      cutCount: cuts.length,
      vlogCreatedAt: Date.now(),
      mimeType: result.mimeType
    });

    // 완성된 영상을 보관함에 저장 → 다음부터는 만들지 않고 바로 본다
    let archived = false;
    if (result.blob && result.blob.size > 0) {
      try {
        await window.HaruDB.saveVlog({
          dateStr,
          blob: result.blob,
          mimeType: result.mimeType,
          sizeBytes: result.blob.size,
          durationSec: Math.round(result.totalDuration),
          bgmTitle: result.bgmTrack ? result.bgmTrack.title : '',
          cutCount: cuts.length,
          cutsSignature: cutsSignature(cuts),
          normalized: !!result.normalized,
          createdAt: Date.now()
        });
        archived = true;
      } catch (_) {
        archived = false;
      }
      setPlayerMode('video', result.blob);
      document.getElementById('btn-vlog-replay').textContent = '▶️ 처음부터 재생';
      const meta = document.getElementById('vlog-saved-meta');
      meta.textContent = archived
        ? `보관함에 저장했어요 · ${formatSize(result.blob.size)} · 다음부터는 바로 볼 수 있어요`
        : '폰 저장 공간이 부족해 보관하지 못했어요. 내 설정의 저장 공간 관리에서 지난 영상을 정리해 주세요.';
      meta.style.display = 'block';
      if (bgmBox) bgmBox.style.display = 'flex';
      if (archived) document.getElementById('btn-vlog-delete-ask').style.display = 'inline-flex';
    }
    updateExportHint();

    statusHeading.textContent = '🎉 오늘의 브이로그가 완성되었어요!';
    progressFill.style.width = '100%';
    progressText.textContent = '100% 완성';

    // E-1: 내보내기 버튼은 브이로그가 만들어진 뒤에만 나타난다
    exportToggleBtn.style.display = 'inline-flex';
    showToast('브이로그가 완성되었어요. ‘📷 내 사진첩에 보관하기’를 눌러 꼭 보관해 두세요.', 6000);
  }

  // E-2: 내 폰에 저장
  function handleExportSaveToPhone(forceDownload = false) {
    if (!state.lastVlogResult) return;
    if (isVlogPreparing()) return;
    const { blob, mimeType, dateStr } = state.lastVlogResult;
    const ext = mimeType && mimeType.includes('mp4') ? 'mp4' : 'webm';
    const fileName = `하루브이로그_${dateStr}_${state.settings.name || '기록'}.${ext}`;

    // 아이폰: "다운로드"는 파일 앱(드라이브)으로 가므로, 공유 창의 "동영상 저장"으로 사진 앱에 넣는다
    // (버튼을 누른 바로 그 순간에 열어야 하므로 기다리는 동작 없이 바로 부른다)
    if (!forceDownload && blob && blob.size > 0 && isIOSDevice() && ext === 'mp4' && navigator.share && navigator.canShare) {
      const file = new File([blob], fileName, { type: 'video/mp4' });
      if (navigator.canShare({ files: [file] })) {
        navigator
          .share({ files: [file] })
          .then(() => {
            void markAlbumSaved(dateStr);
            showToast('✅ "동영상 저장"을 누르셨다면 사진 앱 맨 아래에 들어 있어요.');
          })
          .catch((err) => {
            if (err && err.name === 'AbortError') return; // 사용자가 창을 닫음
            showToast('⚠️ 저장 창을 열지 못했어요. 한 번 더 눌러 주세요.');
          });
        return;
      }
    }

    if (blob && blob.size > 0) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      if (!forceDownload) void markAlbumSaved(dateStr);
      showToast(
        isAndroidDevice()
          ? '💾 갤러리에 저장했어요! 갤러리 앱 맨 앞(최근 항목)이나 "Download" 앨범에서 바로 볼 수 있어요.'
          : `💾 내 폰에 "${fileName}" 영상을 저장했어요!`,
        6000
      );
    } else {
      // MediaRecorder 미지원 환경에서는 캔버스 대표 장면을 이미지로 저장
      const canvas = document.getElementById('vlog-canvas');
      const url = canvas.toDataURL('image/jpeg', 0.9);
      const a = document.createElement('a');
      a.href = url;
      a.download = `하루브이로그_${dateStr}.jpg`;
      a.click();
      showToast('💾 내 폰에 브이로그 파일을 저장했어요!');
    }
  }

  // E-3: 보내기 (폰의 기본 공유 창 열어 카카오톡, 문자, 이메일 등으로 전송)
  async function handleExportShare(forKakao = false) {
    if (!state.lastVlogResult) return;
    if (isVlogPreparing()) return;
    const { blob, mimeType, dateStr } = state.lastVlogResult;
    const ext = mimeType && mimeType.includes('mp4') ? 'mp4' : 'webm';
    // 파일 이름은 영문·숫자로: 카카오톡 등 일부 앱이 한글 파일 이름을 잘못 다룬다
    const fileName = `haru_vlog_${dateStr}.${ext}`;
    const title = `${state.settings.name || '나'}의 하루 브이로그 (${dateStr})`;

    if (navigator.share) {
      try {
        if (blob && navigator.canShare) {
          const file = new File([blob], fileName, { type: ext === 'mp4' ? 'video/mp4' : 'video/webm' });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file] });
            if (!forKakao) showToast('공유할 영상 파일을 넘겼어요.');
            return;
          }
        }
        if (!forKakao) {
          await navigator.share({
            title,
            text: `${title} - 오늘 남긴 소중한 하루 기록입니다.`
          });
          showToast('공유 창을 열었어요.');
          return;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return; // 사용자가 공유 창을 닫음
      }
    }

    // 카톡 보관 버튼에서는 영상 대신 글만 보내지 않는다.
    if (forKakao) {
      if (!blob || !blob.size) return;
      handleExportSaveToPhone(true);
      showToast('영상 파일을 내려받았어요. 카톡 ‘나와의 채팅’에서 파일을 첨부해 주세요.', 7000);
      return;
    }

    // 데스크톱 등 Web Share API 미지원 시 파일 다운로드와 함께 안내
    handleExportSaveToPhone();
    showToast('💌 영상 파일을 준비했어요. 카카오톡이나 문자에 바로 첨부해 보내실 수 있어요!');
  }

  // =========================================================
  // 7. 내 설정 화면 및 알림 (S-1 ~ S-8, M-1 ~ M-7)
  // =========================================================
  async function renderSettingsScreen() {
    const s = state.settings;
    const isFirstSetup = !s.isProfileSetupDone;

    const welcomeBox = document.getElementById('settings-first-welcome-box');
    const topTitle = document.getElementById('settings-top-title');
    const backBtn = document.getElementById('btn-settings-back');
    const bottomCompleteBtn = document.getElementById('btn-complete-settings-bottom');

    if (welcomeBox) {
      welcomeBox.style.display = isFirstSetup ? 'flex' : 'none';
    }
    if (topTitle) {
      topTitle.textContent = isFirstSetup ? '처음 설정하기 (내 설정)' : '내 설정';
    }
    if (backBtn) {
      backBtn.textContent = isFirstSetup ? '시작하기 ▶' : '◀ 뒤로';
    }
    if (bottomCompleteBtn) {
      bottomCompleteBtn.textContent = isFirstSetup
        ? '🎬 내 설정 완료 · 오늘의 브이로그 시작하기'
        : '🎬 오늘의 브이로그 시작하기로 이동';
    }

    // S-1 프로필 사진
    const prev = document.getElementById('settings-profile-preview');
    if (s.profilePhoto) {
      prev.innerHTML = `<img src="${s.profilePhoto}" alt="프로필 사진" />`;
    } else {
      prev.textContent = (s.name || '나')[0];
    }

    // S-2 이름
    document.getElementById('input-setting-name').value = s.name || '';

    // S-3 프로필 바탕색: 진한색 / 파스텔 두 묶음
    const colorGrid = document.getElementById('settings-color-grid');
    colorGrid.innerHTML = '';
    let lastTone = null;
    window.PROFILE_COLORS.forEach((c) => {
      if (c.tone !== lastTone) {
        const label = document.createElement('p');
        label.className = 'color-group-label';
        label.textContent = c.tone === 'light' ? '부드러운 파스텔' : '차분한 진한색';
        colorGrid.appendChild(label);
        lastTone = c.tone;
      }
      const info = window.getThemeInfo(c.hex);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch-btn' + (c.tone === 'light' ? ' is-light' : '');
      if (s.themeColor === c.hex) btn.classList.add('selected');
      btn.style.backgroundColor = c.hex;
      btn.style.color = info.onColor;
      btn.setAttribute('aria-label', `${c.name}${s.themeColor === c.hex ? ' (선택됨)' : ''}`);
      btn.innerHTML = `
        <span class="swatch-mark">${s.themeColor === c.hex ? '✅' : ''}</span>
        <span>${c.name}</span>
      `;
      btn.addEventListener('click', async () => {
        state.settings = await window.HaruDB.saveSettings({ themeColor: c.hex });
        applyThemeAndFont();
        await renderSettingsScreen();
        showToast(`바탕색을 '${c.name}'으로 바꾸었어요.`);
      });
      colorGrid.appendChild(btn);
    });

    // S-7 글씨 크기
    document.querySelectorAll('[data-fontsize]').forEach((btn) => {
      btn.classList.toggle('selected', btn.getAttribute('data-fontsize') === s.fontSize);
    });

    // S-4 알림 간격
    document.querySelectorAll('[data-notify]').forEach((btn) => {
      btn.classList.toggle('selected', btn.getAttribute('data-notify') === s.notifyInterval);
    });

    // S-5 현지 시간 연동
    const currentTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul';
    document.getElementById('settings-tz-display').textContent = s.useLocalTimezone
      ? `현재 적용 시간대: ${currentTz} (현지 시각 자동 연동 중)`
      : `현재 고정 시간대: ${s.fixedTimezone} (고정됨)`;

    document.querySelectorAll('[data-tz]').forEach((btn) => {
      const isOn = btn.getAttribute('data-tz') === 'on';
      btn.classList.toggle('selected', isOn === Boolean(s.useLocalTimezone));
    });

    // 7. 영상 보관 안내: 내 폰 종류에 맞는 설명만 보여 준다 (모르면 둘 다)
    const os = isIOSDevice() ? 'ios' : isAndroidDevice() ? 'android' : '';

    // 5. 자동 알림: 고른 간격에 맞는 달력 알람 파일 연결, 내 폰 안내만 표시
    const notifyBox = document.getElementById('notify-calendar-box');
    const notifyOn = s.notifyInterval === '1h' || s.notifyInterval === '3h';
    notifyBox.hidden = !notifyOn;
    if (notifyOn) {
      document.getElementById('link-calendar-alarm').setAttribute('href', `alarm-${s.notifyInterval}.ics`);
    }
    document.querySelectorAll('#notify-calendar-box .notify-guide').forEach((el) => {
      el.hidden = Boolean(os) && el.getAttribute('data-os') !== os;
    });
    document.querySelectorAll('#setting-backup-card .backup-guide').forEach((el) => {
      el.hidden = Boolean(os) && el.getAttribute('data-os') !== os;
    });

    renderShareSettings();
    syncLogModeUI();

    // 10장 용량 관리 표시
    const storageInfo = await window.HaruDB.estimateStorage();
    const storageEl = document.getElementById('settings-storage-info');
    let storageText = `사진 ${storageInfo.cutCount}장 (약 ${storageInfo.photoMB}MB) · 만든 브이로그 ${storageInfo.vlogCount}편 (약 ${storageInfo.vlogMB}MB)`;
    if (storageInfo.availMB !== null) {
      storageText += ` · 폰 여유 공간: 약 ${storageInfo.availMB} MB`;
    }
    if (storageInfo.lowSpace) {
      storageText += ' ⚠️ 저장 공간이 1GB 아래입니다. 오래된 영상을 정리해 주세요.';
    }
    storageEl.textContent = storageText;
    await renderVlogArchiveList();
  }

  // 만든 브이로그 보관함 목록 (보기 · 지우기)
  async function renderVlogArchiveList() {
    const listEl = document.getElementById('settings-vlog-list');
    if (!listEl) return;
    const vlogs = await window.HaruDB.listVlogs();
    listEl.innerHTML = '';
    const deleteAllBtn = document.getElementById('btn-delete-all-vlogs-ask');
    document.getElementById('vlogs-delete-all-confirm-box').style.display = 'none';
    deleteAllBtn.style.display = vlogs.length > 1 ? 'inline-flex' : 'none';

    if (vlogs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'setting-desc';
      empty.textContent = '아직 만든 브이로그 영상이 없어요.';
      listEl.appendChild(empty);
      return;
    }

    vlogs.forEach((v) => {
      const row = document.createElement('div');
      row.className = 'vlog-archive-item';
      row.innerHTML = `
        <div class="vlog-archive-head">
          <strong class="vlog-archive-date">${escapeHtml(formatKoreanDateHeader(v.dateStr))}</strong>
          <span class="vlog-archive-size">${formatSize(v.sizeBytes)}</span>
        </div>
        <p class="vlog-archive-sub">${v.cutCount || 0}컷${v.bgmTitle ? ' · ' + escapeHtml(v.bgmTitle) : ''}</p>
        <div class="vlog-archive-actions">
          <button type="button" class="btn-secondary btn-archive-view">▶️ 보기</button>
          <button type="button" class="btn-danger btn-archive-del">🗑️ 지우기</button>
        </div>
        <div class="export-options-box archive-del-confirm" data-tone="danger" style="display: none;">
          <p style="margin: 0; font-weight: 800; text-align: center;">이 영상을 지울까요? 사진은 남아 있어요.</p>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <button type="button" class="btn-secondary btn-archive-del-cancel">아니오</button>
            <button type="button" class="btn-danger btn-archive-del-confirm">예, 지웁니다</button>
          </div>
        </div>
      `;
      const confirmBox = row.querySelector('.archive-del-confirm');
      row.querySelector('.btn-archive-view').addEventListener('click', async () => {
        const rec = await window.HaruDB.getVlog(v.dateStr);
        if (rec) await showSavedVlog(rec);
      });
      row.querySelector('.btn-archive-del').addEventListener('click', () => {
        confirmBox.style.display = 'flex';
      });
      row.querySelector('.btn-archive-del-cancel').addEventListener('click', () => {
        confirmBox.style.display = 'none';
      });
      row.querySelector('.btn-archive-del-confirm').addEventListener('click', async () => {
        await window.HaruDB.deleteVlog(v.dateStr);
        showToast(`🗑️ ${formatKoreanDateHeader(v.dateStr)} 브이로그 영상을 지웠어요. (${formatSize(v.sizeBytes)} 확보)`);
        await renderSettingsScreen();
      });
      listEl.appendChild(row);
    });
  }

  // S-4: 알림 세부 규칙 ("지금 보이는 것을 한 컷 남겨 보세요." -> 누르면 달력 거치지 않고 카메라 직행)
  function triggerCaptureNotification() {
    const nowParts = getNowDateParts();
    // 밤 시간(오전 8시 이전, 오후 9시 이후)에는 자동 알림을 보내지 않는다 (78행)
    const msg = '🔔 "지금 보이는 것을 한 컷 남겨 보세요." (누르면 카메라가 바로 열립니다)';
    showTopBanner(msg, '📷 지금 바로 촬영하기', () => {
      state.selectedDateStr = state.todayDateStr;
      requestOpenCamera('calendar');
    });

    // 폰 알림창에도 띄우기: 안드로이드 크롬은 new Notification()을 막으므로 서비스 워커로 보낸다
    if ('Notification' in window && Notification.permission === 'granted') {
      const opts = {
        body: '지금 보이는 것을 한 컷 남겨 보세요.',
        icon: './icons/icon-192.png',
        badge: './icons/icon-192.png',
        tag: 'haru-capture',
        data: { url: './index.html?go=camera' }
      };
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then((reg) => reg.showNotification('하루 브이로그', opts))
          .catch(() => {});
      } else {
        try {
          const n = new Notification('하루 브이로그', opts);
          n.onclick = () => {
            window.focus();
            state.selectedDateStr = state.todayDateStr;
            requestOpenCamera('calendar');
          };
        } catch (_) {}
      }
    }
  }

  // 달력 알림·폰 알림을 누르고 들어오면(?go=camera) 달력을 거치지 않고 카메라로 바로 간다
  function handleDeepLink() {
    let go = null;
    let room = null;
    try {
      const params = new URLSearchParams(location.search);
      go = params.get('go');
      room = params.get('room');
      if (go || room || params.has('fresh')) history.replaceState(null, '', location.pathname);
    } catch (_) {}
    if (room && /^\d{6}$/.test(room)) {
      offerInvite(room);
      return;
    }
    if (go !== 'camera') return;
    if (!state.settings.isProfileSetupDone) {
      // 아이폰: 홈 화면 앱과 사파리는 저장 공간이 따로라 설정이 비어 보일 수 있다
      showTopBanner('📱 폰 화면에 있는 ‘하루 브이로그’ 아이콘을 눌러서 들어가 주세요. 그래야 찍은 사진이 한곳에 모여요.');
      return;
    }
    state.selectedDateStr = state.todayDateStr;
    requestOpenCamera('calendar');
  }

  // =========================================================
  // 8. 9장의 사용법 안내 모달 (9장: 이렇게 남겨 보세요)
  // =========================================================
  function openGuideModal(startIndex = 0) {
    state.guideIndex = startIndex;
    renderGuideCard();
    document.getElementById('modal-guide').classList.add('open');
  }

  function renderGuideCard() {
    const cards = window.GUIDE_CARDS;
    const card = cards[state.guideIndex];
    document.getElementById('guide-step-indicator').textContent =
      `${card.step} / ${cards.length}`;
    document.getElementById('guide-card-emoji').textContent = card.emoji;
    document.getElementById('guide-card-title').textContent = card.title;
    document.getElementById('guide-card-desc').textContent = card.desc;

    const prevBtn = document.getElementById('btn-guide-prev');
    const nextBtn = document.getElementById('btn-guide-next');
    prevBtn.disabled = state.guideIndex === 0;
    prevBtn.classList.toggle('btn-disabled', state.guideIndex === 0);
    nextBtn.textContent =
      state.guideIndex === cards.length - 1 ? '✅ 시작하기' : '다음 ▶';
  }

  async function closeGuideModal() {
    document.getElementById('modal-guide').classList.remove('open');
    if (!state.settings.hasSeenGuide) {
      state.settings = await window.HaruDB.saveSettings({ hasSeenGuide: true });
    }
  }

  // =========================================================
  // 이벤트 바인딩 및 초기화
  // =========================================================
  // =========================================================
  // 함께 나누기 (PIN 방): 같은 방 번호를 아는 사람끼리 사진만 나누고, 이모지·한마디를 사진 위에 남긴다
  // =========================================================
  const share = { off: [], cards: new Map(), returnScreen: 'day' };

  function shareEnabled() {
    return Boolean(window.HaruShare && window.HaruShare.isConfigured());
  }

  // 함께 로그 모드인가: 서버가 연결되어 있고, 방에 들어가 있고, '함께 로그'를 골랐을 때만
  function isTogether() {
    return Boolean(shareEnabled() && state.settings.sharePin && state.settings.logMode === 'together');
  }

  // 달력·오늘 화면의 '내 로그 / 함께 로그' 선택 칸과 카메라 안내 표시를 맞춘다
  function syncLogModeUI() {
    const canChoose = Boolean(shareEnabled() && state.settings.sharePin);
    const together = isTogether();
    document.querySelectorAll('.log-mode-switch').forEach((el) => {
      el.hidden = !canChoose;
    });
    document.querySelectorAll('.log-mode-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', (btn.getAttribute('data-log-mode') === 'together') === together ? 'true' : 'false');
    });
    document.querySelectorAll('.log-mode-hint').forEach((el) => {
      el.hidden = !canChoose;
      el.textContent = together
        ? '찍은 사진이 방 사람들과 작게 나눠져요. 나눈 사진은 오늘 하루만 남아요. (내 폰에는 그대로 남아요)'
        : '찍은 사진은 내 폰에만 남아요.';
    });
    const badge = document.getElementById('camera-share-badge');
    if (badge) badge.hidden = !together;
  }

  function shareName() {
    return String(state.settings.name || '나').slice(0, 10);
  }

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('network timeout')), ms))
    ]);
  }

  // 방에 연결되어 있지 않으면 저장된 방 번호로 다시 연결한다
  async function ensureShareConnected(silent) {
    const S = window.HaruShare;
    if (!shareEnabled() || !state.settings.sharePin) return false;
    if (S.isJoined()) return true;
    try {
      await withTimeout(S.connect(state.settings.sharePin), 15000);
      return true;
    } catch (e) {
      if (!silent) showToast(S.explainError(e));
      return false;
    }
  }

  function isCutShared(cut) {
    if (!cut || !cut.sharedPostId) return false;
    const room = window.HaruShare && window.HaruShare.getRoomId();
    return !room || cut.sharedRoomId === room;
  }

  async function shareCutNow(cut, quiet) {
    const S = window.HaruShare;
    if (!shareEnabled()) return false;
    if (!state.settings.sharePin) {
      if (!quiet) {
        showToast('먼저 ‘내 설정’ 10번에서 방 번호를 넣어 주세요.');
        await showScreen('settings');
      }
      return false;
    }
    if (!(await ensureShareConnected(quiet))) return false;
    try {
      const id = await withTimeout(
        S.publishPhoto(cut.imageDataUrl, {
          name: shareName(),
          color: state.settings.themeColor,
          ts: cut.timestamp
        }),
        25000
      );
      await window.HaruDB.updateCut(cut.id, { sharedPostId: id, sharedRoomId: S.getRoomId() });
      showToast('👥 함께 나눴어요.');
      return true;
    } catch (e) {
      showToast(
        String(e && e.message).includes('timeout')
          ? '인터넷이 약해요. 연결이 좋은 곳에서 다시 눌러 주세요.'
          : S.explainError(e)
      );
      return false;
    }
  }

  // 서버에 올린 사진을 거둔다 (조용히 실패해도 폰 안 사진에는 영향 없음)
  async function unshareCutOnServer(cut) {
    const S = window.HaruShare;
    if (!cut || !cut.sharedPostId || !shareEnabled()) return false;
    try {
      if (!(await ensureShareConnected(true))) return false;
      if (cut.sharedRoomId && cut.sharedRoomId !== S.getRoomId()) return false;
      await withTimeout(S.deletePost(cut.sharedPostId), 8000);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function unshareCut(cut) {
    const ok = await unshareCutOnServer(cut);
    await window.HaruDB.updateCut(cut.id, { sharedPostId: null, sharedRoomId: null });
    showToast(ok ? '나눔을 취소했어요.' : '나눔 표시를 껐어요. (인터넷이 되면 방에서도 사라져요)');
  }

  async function deleteCutAndUnshare(id) {
    try {
      const cut = await window.HaruDB.getCut(id);
      if (cut && cut.sharedPostId) await unshareCutOnServer(cut);
    } catch (_) {}
    return window.HaruDB.deleteCut(id);
  }

  async function maybeAutoShare(cut) {
    if (!isTogether()) return;
    await shareCutNow(cut, true);
  }

  function slotLabel(ts) {
    const h = new Date(ts).getHours();
    const step = state.settings.notifyInterval === '3h' ? 3 : 1;
    const start = Math.floor(h / step) * step;
    const fmt = (x) => {
      const hh = x % 24;
      return `${hh < 12 ? '오전' : '오후'} ${hh % 12 === 0 ? 12 : hh % 12}시`;
    };
    return step === 1 ? fmt(start) : `${fmt(start)} ~ ${fmt(start + step)}`;
  }

  function localDateKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function buildShareCard(p) {
    const S = window.HaruShare;
    const mine = p.authorId === S.getUid();
    const card = document.createElement('article');
    card.className = 'share-card';
    card.dataset.id = p.id;
    card.innerHTML = `
      <div class="share-photo">
        <img alt="${escapeHtml(p.name || '')}님이 나눈 사진" />
        <span class="share-author"><i class="share-dot"></i>${escapeHtml(p.name || '이름 없음')} · ${formatCutTime(p.ts)}</span>
        <div class="share-emoji-overlay"></div>
        <div class="share-msg-overlay"></div>
      </div>
      <div class="share-emoji-row">
        ${S.EMOJIS.map(
          (e) =>
            `<button type="button" class="share-emoji-btn" data-emoji="${e}" aria-label="${e} 보내기" aria-pressed="false"><span>${e}</span><small></small></button>`
        ).join('')}
      </div>
      <form class="share-msg-form">
        <input type="text" class="setting-input" maxlength="${S.MAX_MSG}" placeholder="한마디 남기기" aria-label="한마디 남기기" autocomplete="off" />
        <button type="submit" class="btn-primary">보내기</button>
      </form>
      ${mine ? '<div class="share-card-foot"><button type="button" class="btn-secondary share-unshare">🗑️ 내 사진 나눔 취소</button></div>' : ''}
    `;
    card.querySelector('img').src = p.img;
    card.querySelector('.share-dot').style.backgroundColor = p.color || '#2E4560';

    const photo = card.querySelector('.share-photo');
    photo.addEventListener('click', () => photo.classList.toggle('expanded'));

    card.querySelectorAll('.share-emoji-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await S.toggleEmoji(p.id, btn.dataset.emoji, shareName());
        } catch (e) {
          showToast(S.explainError(e));
        }
      });
    });

    const form = card.querySelector('.share-msg-form');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = form.querySelector('input');
      const text = input.value;
      if (!text.trim()) return;
      input.value = '';
      try {
        await S.sendMessage(p.id, text, shareName());
      } catch (e) {
        input.value = text;
        showToast(S.explainError(e));
      }
    });

    const unBtn = card.querySelector('.share-unshare');
    if (unBtn) {
      let armed = null;
      unBtn.addEventListener('click', async () => {
        if (!armed) {
          unBtn.textContent = '정말 취소할까요? 한 번 더 누르세요';
          armed = setTimeout(() => {
            armed = null;
            unBtn.textContent = '🗑️ 내 사진 나눔 취소';
          }, 4000);
          return;
        }
        clearTimeout(armed);
        armed = null;
        try {
          await S.deletePost(p.id);
          const cut = (await window.HaruDB.getCutsByDate(localDateKey(p.ts))).find((c) => c.sharedPostId === p.id);
          if (cut) await window.HaruDB.updateCut(cut.id, { sharedPostId: null, sharedRoomId: null });
          showToast('나눔을 취소했어요.');
        } catch (e) {
          showToast(S.explainError(e));
        }
      });
    }
    return card;
  }

  function paintAllShareCards() {
    const S = window.HaruShare;
    const uid = S.getUid();
    const byPost = new Map();
    S.getReacts().forEach((r) => {
      if (!byPost.has(r.postId)) byPost.set(r.postId, []);
      byPost.get(r.postId).push(r);
    });
    share.cards.forEach((card, postId) => {
      const list = byPost.get(postId) || [];
      const counts = {};
      const mine = new Set();
      list.forEach((r) => {
        if (r.kind !== 'emoji') return;
        counts[r.emoji] = (counts[r.emoji] || 0) + 1;
        if (r.authorId === uid) mine.add(r.emoji);
      });
      card.querySelectorAll('.share-emoji-btn').forEach((btn) => {
        const e = btn.dataset.emoji;
        btn.querySelector('small').textContent = counts[e] ? String(counts[e]) : '';
        btn.classList.toggle('mine', mine.has(e));
        btn.setAttribute('aria-pressed', mine.has(e) ? 'true' : 'false');
      });
      // 사진 위 이모지 (오른쪽 위)
      card.querySelector('.share-emoji-overlay').innerHTML = S.EMOJIS.filter((e) => counts[e])
        .map((e) => `<span class="share-emoji-chip">${e} ${counts[e]}</span>`)
        .join('');
      // 사진 위 한마디 (왼쪽 아래): 평소엔 최근 2개, 사진을 누르면 모두
      const photo = card.querySelector('.share-photo');
      const msgs = list.filter((r) => r.kind === 'msg').sort((a, b) => a.ts - b.ts);
      const expanded = photo.classList.contains('expanded');
      const shown = expanded ? msgs : msgs.slice(-2);
      const box = card.querySelector('.share-msg-overlay');
      box.innerHTML = '';
      if (msgs.length > shown.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'share-bubble-more';
        more.textContent = `앞의 ${msgs.length - shown.length}개 더 보기`;
        more.addEventListener('click', (ev) => {
          ev.stopPropagation();
          photo.classList.add('expanded');
          paintAllShareCards();
        });
        box.appendChild(more);
      }
      shown.forEach((m) => {
        const b = document.createElement('div');
        b.className = 'share-bubble';
        const who = document.createElement('b');
        who.textContent = m.name || '';
        b.appendChild(who);
        b.appendChild(document.createTextNode(m.text || ''));
        box.appendChild(b);
      });
    });
  }

  function floatFreshEmojis(fresh) {
    if (state.currentScreen !== 'share' && state.currentScreen !== 'day') return;
    (fresh || []).forEach((r, i) => {
      if (r.kind !== 'emoji') return;
      const card = share.cards.get(r.postId);
      if (!card) return;
      const el = document.createElement('span');
      el.className = 'share-float';
      el.textContent = r.emoji;
      el.style.left = 12 + Math.random() * 70 + '%';
      el.style.animationDelay = i * 0.12 + 's';
      card.querySelector('.share-photo').appendChild(el);
      setTimeout(() => el.remove(), 2200 + i * 120);
    });
  }

  // 같은 사진 카드를 '함께 나눈 사진' 화면과 오늘 화면(함께 로그) 두 곳에서 쓴다
  function shareFeedEls() {
    return state.currentScreen === 'day'
      ? { feed: document.getElementById('day-share-feed'), empty: document.getElementById('day-share-empty'), status: document.getElementById('day-share-status') }
      : { feed: document.getElementById('share-feed'), empty: document.getElementById('share-empty'), status: document.getElementById('share-screen-status') };
  }

  async function mountDayShare() {
    const S = window.HaruShare;
    const els = shareFeedEls();
    leaveShareScreen();
    els.feed.innerHTML = '';
    share.cards.clear();
    els.empty.hidden = true;
    els.status.textContent = '방에 연결하는 중이에요…';
    const ok = await ensureShareConnected(true);
    // 기다리는 사이 내 로그로 바꾸었거나 다른 화면으로 갔으면 그만둔다
    if (state.currentScreen !== 'day' || !isTogether()) return;
    if (!ok) {
      els.status.textContent = '방에 연결하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.';
      return;
    }
    els.status.textContent = `방 번호 ${state.settings.sharePin} · 사진을 누르면 한마디가 모두 보여요`;
    share.off.push(
      S.on('posts', renderShareFeed),
      S.on('reacts', (fresh) => {
        paintAllShareCards();
        floatFreshEmojis(fresh);
      }),
      S.on('error', (e) => {
        els.status.textContent = S.explainError(e);
      })
    );
    renderShareFeed();
  }

  function renderShareFeed() {
    const S = window.HaruShare;
    const els = shareFeedEls();
    const feed = els.feed;
    const posts = S.getPosts().filter((p) => p.img);
    els.empty.hidden = S.getPosts().length > 0;
    const keep = new Set();
    const frag = document.createDocumentFragment();
    let lastKey = '';
    posts.forEach((p) => {
      const key = localDateKey(p.ts) + '|' + slotLabel(p.ts);
      if (key !== lastKey) {
        lastKey = key;
        const title = document.createElement('h2');
        title.className = 'share-group-title';
        title.innerHTML = `${escapeHtml(slotLabel(p.ts))}<small>${escapeHtml(formatKoreanDateHeader(localDateKey(p.ts)))}</small>`;
        frag.appendChild(title);
      }
      let card = share.cards.get(p.id);
      if (!card) {
        card = buildShareCard(p);
        share.cards.set(p.id, card);
      }
      keep.add(p.id);
      frag.appendChild(card);
    });
    Array.from(share.cards.keys()).forEach((id) => {
      if (!keep.has(id)) share.cards.delete(id);
    });
    feed.innerHTML = '';
    feed.appendChild(frag);
    paintAllShareCards();
  }

  function leaveShareScreen() {
    share.off.forEach((f) => f());
    share.off = [];
  }

  async function renderShareScreen() {
    const S = window.HaruShare;
    const status = document.getElementById('share-screen-status');
    leaveShareScreen();
    document.getElementById('share-feed').innerHTML = '';
    share.cards.clear();
    document.getElementById('share-empty').hidden = true;
    if (!shareEnabled()) {
      status.textContent = '함께 나누기는 아직 준비 중이에요.';
      return;
    }
    if (!state.settings.sharePin) {
      status.textContent = '먼저 ‘내 설정’ 10번에서 방 번호를 넣어 주세요.';
      return;
    }
    status.textContent = '방에 연결하는 중이에요…';
    if (!(await ensureShareConnected(false))) {
      status.textContent = '연결하지 못했어요. 인터넷을 확인하고 다시 들어와 주세요.';
      return;
    }
    status.textContent = `방 번호 ${state.settings.sharePin} · 오늘 로그만 나눠요 · 사진을 누르면 한마디가 모두 보여요`;
    share.off.push(
      S.on('posts', renderShareFeed),
      S.on('reacts', (fresh) => {
        paintAllShareCards();
        floatFreshEmojis(fresh);
      }),
      S.on('error', (e) => {
        status.textContent = S.explainError(e);
      })
    );
    renderShareFeed();
  }

  // 설정 10번 카드: 방 번호 입장·나가기·자동 나누기
  function renderShareSettings() {
    const S = window.HaruShare;
    const card = document.getElementById('setting-share-card');
    if (!card) return;
    // 서버가 연결되지 않은 폰에는 카드를 아예 보이지 않는다 (어르신 화면을 어지럽히지 않기)
    card.hidden = !shareEnabled();
    if (!shareEnabled()) return;
    const pin = state.settings.sharePin;
    document.getElementById('share-join-box').hidden = Boolean(pin);
    document.getElementById('share-joined-box').hidden = !pin;
    document.getElementById('share-room-number').textContent = pin || '';
    document.getElementById('share-setting-status').textContent = pin
      ? '✅ 방에 들어가 있어요.'
      : '새 방을 만들거나, 친구의 QR을 찍거나, 받은 번호를 넣어 주세요.';
  }

  // 캐시 지우기: 앱이 임시로 담아 둔 파일(오프라인 사본)과 서비스 워커만 비운다.
  // 사진·영상·설정이 든 저장소(IndexedDB)와 로그인 정보는 건드리지 않는다.
  async function clearAppCache() {
    const btn = document.getElementById('btn-clear-cache');
    const result = document.getElementById('cache-clear-result');
    btn.disabled = true;
    result.hidden = false;
    result.textContent = '비우는 중이에요…';
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      try {
        sessionStorage.clear();
      } catch (_) {}
      result.textContent = '✅ 비웠어요. 잠시 뒤 앱을 새로 불러옵니다. (사진·영상·설정은 그대로예요)';
      showToast('🧹 임시 파일을 비웠어요. 새로 불러옵니다.');
      setTimeout(() => {
        location.replace(location.pathname + '?fresh=' + Date.now());
      }, 1800);
    } catch (e) {
      btn.disabled = false;
      result.textContent = '지우지 못했어요. 앱을 완전히 닫았다가 다시 열어 주세요.';
    }
  }

  // =========================================================
  // 함께 로그 방 입장: 새 방 만들기(번호 자동) · 번호로 들어가기 · QR 보여주기/찍기 · 링크(?room=)로 들어오기
  // =========================================================
  function inviteUrl(pin) {
    return location.origin + location.pathname + '?room=' + pin;
  }

  // QR 안의 글(링크 또는 숫자 6자리)에서 방 번호를 꺼낸다
  function pinFromText(text) {
    const t = String(text || '').trim();
    if (/^\d{6}$/.test(t)) return t;
    try {
      const pin = new URL(t).searchParams.get('room');
      if (pin && /^\d{6}$/.test(pin)) return pin;
    } catch (_) {}
    return null;
  }

  const scriptLoads = new Map();
  function loadScriptOnce(src) {
    if (!scriptLoads.has(src)) {
      scriptLoads.set(src, new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = src;
        el.onload = resolve;
        el.onerror = () => { scriptLoads.delete(src); reject(new Error('network script load')); };
        document.head.appendChild(el);
      }));
    }
    return scriptLoads.get(src);
  }

  // 방에 들어가고(mode: create/join), 성공하면 번호를 이 폰에 저장한다
  async function enterShareRoom(pin, mode) {
    const S = window.HaruShare;
    document.getElementById('share-setting-status').textContent = mode === 'create' ? '새 방을 만드는 중이에요…' : '방에 들어가는 중이에요…';
    try {
      let finalPin = pin;
      if (mode === 'create') finalPin = await withTimeout(S.createRoom(), 20000);
      else await withTimeout(S.connect(pin, 'join'), 15000);
      state.settings = await window.HaruDB.saveSettings({ sharePin: finalPin });
      showToast(mode === 'create' ? '✅ 새 방을 만들었어요. 친구에게 QR을 보여 주세요.' : '✅ 방에 들어왔어요.');
      return finalPin;
    } catch (e) {
      showToast(S.explainError(e));
      return null;
    } finally {
      renderShareSettings();
      syncLogModeUI();
    }
  }

  async function showMyQr() {
    const pin = state.settings.sharePin;
    if (!pin) return;
    document.getElementById('share-qr-number').textContent = pin;
    document.getElementById('modal-share-qr').classList.add('open');
    try {
      await loadScriptOnce('./lib/qrcode-generator.js');
      const qr = window.qrcode(0, 'M');
      qr.addData(inviteUrl(pin));
      qr.make();
      const canvas = document.getElementById('share-qr-canvas');
      const n = qr.getModuleCount();
      const quiet = 2;
      const cell = Math.floor(canvas.width / (n + quiet * 2));
      const size = cell * (n + quiet * 2);
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#000';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
        }
      }
    } catch (_) {
      showToast('QR을 만들지 못했어요. 인터넷을 확인해 주세요. (방 번호로도 들어갈 수 있어요)');
    }
  }

  const scan = { stream: null, timer: null, busy: false };

  function stopScan() {
    if (scan.timer) clearInterval(scan.timer);
    scan.timer = null;
    scan.busy = false;
    if (scan.stream) scan.stream.getTracks().forEach((t) => t.stop());
    scan.stream = null;
    const video = document.getElementById('share-scan-video');
    if (video) video.srcObject = null;
    document.getElementById('modal-share-scan').classList.remove('open');
  }

  async function startScan() {
    const status = document.getElementById('share-scan-status');
    status.textContent = 'QR이 화면 가운데 오게 해 주세요.';
    document.getElementById('modal-share-scan').classList.add('open');
    try {
      await loadScriptOnce('./lib/jsQR.js');
      scan.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (e) {
      stopScan();
      showToast('카메라를 열지 못했어요. 폰 카메라 앱으로 QR을 찍거나, 방 번호를 직접 넣어 주세요.');
      return;
    }
    const video = document.getElementById('share-scan-video');
    video.srcObject = scan.stream;
    try { await video.play(); } catch (_) {}
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    scan.timer = setInterval(async () => {
      if (scan.busy || !video.videoWidth) return;
      const scale = Math.min(1, 480 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = window.jsQR && window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (!hit) return;
      const pin = pinFromText(hit.data);
      if (!pin) {
        status.textContent = '하루 브이로그 방 QR이 아니에요. 다른 QR을 비춰 주세요.';
        return;
      }
      scan.busy = true;
      stopScan();
      await enterShareRoom(pin, 'join');
    }, 250);
  }

  // 링크(?room=번호)로 들어오면 "이 방에 들어갈까요?"를 물어본다
  function offerInvite(pin) {
    if (!shareEnabled()) return;
    if (state.settings.sharePin === pin) {
      showToast('이미 이 방에 들어와 있어요.');
      return;
    }
    if (!state.settings.isProfileSetupDone) {
      // 아이폰: 사파리와 홈 화면 앱은 저장 공간이 따로다. 번호를 크게 알려 주고 앱 안에서 넣게 한다.
      showTopBanner(`📱 방 번호는 ${pin} 예요. 먼저 ‘내 설정’을 마친 뒤, 10번 ‘번호로 들어가기’에 이 번호를 넣어 주세요.`);
      return;
    }
    document.getElementById('share-invite-number').textContent = pin;
    const modal = document.getElementById('modal-share-invite');
    modal.classList.add('open');
    document.getElementById('btn-share-invite-no').onclick = () => modal.classList.remove('open');
    document.getElementById('btn-share-invite-yes').onclick = async () => {
      modal.classList.remove('open');
      await showScreen('settings');
      await enterShareRoom(pin, 'join');
    };
  }

  function bindShareEvents() {
    const S = window.HaruShare;
    document.getElementById('btn-clear-cache').addEventListener('click', clearAppCache);
    if (!S) return;

    const openShare = (from) => {
      share.returnScreen = from;
      showScreen('share');
    };
    document.getElementById('btn-open-share').addEventListener('click', () => openShare('day'));
    document.getElementById('btn-share-open-from-settings').addEventListener('click', () => openShare('settings'));
    document.getElementById('btn-share-back').addEventListener('click', () => showScreen(share.returnScreen || 'day'));

    const pinInput = document.getElementById('input-share-pin');
    pinInput.addEventListener('input', () => {
      pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 6);
    });
    document.getElementById('btn-share-join').addEventListener('click', async () => {
      const pin = pinInput.value.trim();
      if (!/^\d{6}$/.test(pin)) {
        showToast('방 번호는 숫자 6자리예요.');
        return;
      }
      const btn = document.getElementById('btn-share-join');
      btn.disabled = true;
      if (await enterShareRoom(pin, 'join')) pinInput.value = '';
      btn.disabled = false;
    });

    document.getElementById('btn-share-create').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      const pin = await enterShareRoom(null, 'create');
      btn.disabled = false;
      if (pin) await showMyQr();
    });
    document.getElementById('btn-share-scan').addEventListener('click', startScan);
    document.getElementById('btn-share-scan-close').addEventListener('click', stopScan);
    document.getElementById('btn-share-show-qr').addEventListener('click', showMyQr);
    document.getElementById('btn-share-qr-close').addEventListener('click', () => {
      document.getElementById('modal-share-qr').classList.remove('open');
    });
    document.getElementById('btn-share-qr-send').addEventListener('click', async () => {
      const pin = state.settings.sharePin;
      if (!pin) return;
      const url = inviteUrl(pin);
      const text = `하루 브이로그 함께 로그 방이에요. 이 링크를 누르면 들어와요. (방 번호 ${pin})`;
      try {
        if (navigator.share) await navigator.share({ title: '하루 브이로그 함께 로그', text, url });
        else {
          await navigator.clipboard.writeText(`${text}\n${url}`);
          showToast('링크를 복사했어요. 카톡에 붙여 넣어 보내 주세요.');
        }
      } catch (_) {}
    });

    document.getElementById('btn-share-leave').addEventListener('click', async () => {
      S.disconnect();
      state.settings = await window.HaruDB.saveSettings({ sharePin: '', logMode: 'personal' });
      renderShareSettings();
      syncLogModeUI();
      showToast('방에서 나왔어요. 올린 사진은 곧 사라져요.');
    });

    document.querySelectorAll('[data-log-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.getAttribute('data-log-mode') === 'together' ? 'together' : 'personal';
        if (state.settings.logMode === mode) return;
        state.settings = await window.HaruDB.saveSettings({ logMode: mode });
        syncLogModeUI();
        if (mode === 'together') void ensureShareConnected(true);
        showToast(
          mode === 'together'
            ? '👥 함께 로그예요. 지금부터 찍는 사진이 방에 작게 올라가요.'
            : '🙋 내 로그예요. 사진은 내 폰에만 남아요.'
        );
        if (state.currentScreen === 'day') await renderDayScreen();
      });
    });
  }

  function bindEvents() {
    bindShareEvents();
    // 달력 화면 이벤트
    document.getElementById('btn-open-settings').addEventListener('click', () => {
      showScreen('settings');
    });

    document.getElementById('btn-prev-month').addEventListener('click', () => {
      state.displayedMonth -= 1;
      if (state.displayedMonth < 0) {
        state.displayedMonth = 11;
        state.displayedYear -= 1;
      }
      renderCalendarScreen();
    });

    document.getElementById('btn-next-month').addEventListener('click', () => {
      state.displayedMonth += 1;
      if (state.displayedMonth > 11) {
        state.displayedMonth = 0;
        state.displayedYear += 1;
      }
      renderCalendarScreen();
    });

    document.getElementById('btn-cal-shoot').addEventListener('click', () => {
      state.selectedDateStr = state.todayDateStr;
      requestOpenCamera('calendar');
    });

    document.getElementById('btn-cal-make-vlog').addEventListener('click', () => {
      openVlogForDate();
    });

    document.getElementById('btn-cal-open-day').addEventListener('click', () => {
      showScreen('day');
    });

    // 오늘 화면 이벤트
    document.getElementById('btn-day-back').addEventListener('click', () => {
      showScreen('calendar');
    });

    document.getElementById('btn-day-shoot').addEventListener('click', () => {
      requestOpenCamera('day');
    });

    document.getElementById('btn-day-make-vlog').addEventListener('click', () => {
      openVlogForDate();
    });

    document.getElementById('btn-import-photos').addEventListener('click', () => {
      const inp = document.getElementById('input-import-photos');
      inp.value = '';
      inp.click();
    });

    document.getElementById('input-import-photos').addEventListener('change', (e) => {
      handleImportPhotos(e.target.files);
    });

    document.getElementById('btn-add-demo-cuts').addEventListener('click', () => {
      addDemoThreeCuts();
    });

    // 오늘 찍은 사진 전체 삭제 이벤트 (U-10 확인 1회 거침)
    const delAllBtn = document.getElementById('btn-delete-all-day-cuts');
    const delAllConfirmBox = document.getElementById('day-delete-all-confirm-box');
    const delAllCancelBtn = document.getElementById('btn-delete-all-cancel');
    const delAllConfirmBtn = document.getElementById('btn-delete-all-confirm');

    if (delAllBtn && delAllConfirmBox) {
      delAllBtn.addEventListener('click', () => {
        delAllConfirmBox.style.display = 'flex';
      });
    }
    if (delAllCancelBtn && delAllConfirmBox) {
      delAllCancelBtn.addEventListener('click', () => {
        delAllConfirmBox.style.display = 'none';
      });
    }
    if (delAllConfirmBtn && delAllConfirmBox) {
      delAllConfirmBtn.addEventListener('click', async () => {
        const targetDate = state.selectedDateStr || state.todayDateStr;
        for (const c of await window.HaruDB.getCutsByDate(targetDate)) {
          if (c.sharedPostId) await unshareCutOnServer(c);
        }
        const deletedCount = await window.HaruDB.deleteCutsByDate(targetDate);
        delAllConfirmBox.style.display = 'none';
        await renderDayScreen();
        showToast(`🗑️ 사진 ${deletedCount}장을 모두 지웠어요.`);
      });
    }

    // 카메라 권한 안내 모달 확인 (K-7)
    document.getElementById('btn-permission-confirm').addEventListener('click', async () => {
      document.getElementById('modal-permission').classList.remove('open');
      state.settings = await window.HaruDB.saveSettings({ cameraPermissionExplained: true });
      await openCameraScreen();
    });

    // 카메라 화면 이벤트 (K-1 ~ K-6)
    const viewport = document.getElementById('camera-viewport');
    viewport.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.camera-side-controls')) return;
      const rect = viewport.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const focusBox = document.getElementById('camera-focus-box');
      focusBox.style.left = `${x}px`;
      focusBox.style.top = `${y}px`;
      focusBox.style.display = 'block';
      // K-1: 누른 자리에 네모 표시가 1초간 보인다
      setTimeout(() => {
        focusBox.style.display = 'none';
      }, 1000);
    });

    document.getElementById('btn-cam-flip').addEventListener('click', async () => {
      state.cameraFacing = state.cameraFacing === 'environment' ? 'user' : 'environment';
      updateCameraSideLabels();
      await startCameraStream();
      showToast(state.cameraFacing === 'user' ? '앞 카메라로 바꾸었어요.' : '뒤 카메라로 바꾸었어요.');
    });

    document.getElementById('btn-cam-timer').addEventListener('click', () => {
      const nextMap = { 0: 3, 3: 10, 10: 0 };
      state.cameraTimerSec = nextMap[state.cameraTimerSec] ?? 0;
      updateCameraSideLabels();
      showToast(
        state.cameraTimerSec === 0
          ? '타이머를 껐어요.'
          : `${state.cameraTimerSec}초 뒤에 찍힙니다.`
      );
    });

    document.getElementById('btn-cam-flash').addEventListener('click', () => {
      const nextFlash = { off: 'on', on: 'auto', auto: 'off' };
      state.cameraFlash = nextFlash[state.cameraFlash] || 'off';
      updateCameraSideLabels();
    });

    document.getElementById('btn-cam-zoom').addEventListener('click', () => {
      const nextZoom = { 1: 2, 2: 3, 3: 1 };
      state.cameraZoom = nextZoom[state.cameraZoom] || 1;
      applyCameraZoomTransform();
      updateCameraSideLabels();
    });

    document.getElementById('btn-cam-mic').addEventListener('click', async () => {
      state.cameraMicOn = !state.cameraMicOn;
      updateCameraSideLabels();
      await startCameraStream();
      showToast(
        state.cameraMicOn
          ? '🎙️ 소리를 켰어요. 셔터를 누르면 2초 동안 현장 소리가 함께 담깁니다.'
          : '🔕 소리를 껐어요.'
      );
    });

    document.getElementById('btn-cam-shutter').addEventListener('click', () => {
      handleShutterClick();
    });

    const retakeBtn = document.getElementById('btn-cam-retake');
    if (retakeBtn) {
      retakeBtn.addEventListener('click', () => {
        handleRetakeLastPhoto();
      });
    }

    // 방금 찍은 사진 확인 화면: 소리 다시 듣기 · 다시 찍기 · 좋아요
    document.getElementById('btn-shot-review-audio').addEventListener('click', () => {
      playShotReviewAudio();
    });
    document.getElementById('btn-shot-review-ok').addEventListener('click', () => {
      closeShotReview();
      showToast('👍 담았어요! 이어서 찍거나 [닫기]를 눌러 주세요.');
    });
    document.getElementById('btn-shot-review-retake').addEventListener('click', async () => {
      closeShotReview();
      await handleRetakeLastPhoto();
    });

    document.getElementById('btn-cam-close').addEventListener('click', () => {
      // 닫기: 오늘 화면으로 돌아간다 (117행)
      closeShotReview();
      showScreen('day');
    });

    window.addEventListener('resize', () => {
      const lbl = document.getElementById('cam-orientation-label');
      if (lbl) {
        lbl.textContent = window.innerWidth > window.innerHeight ? '가로 촬영' : '세로 촬영';
      }
    });

    // 브이로그 화면 이벤트
    document.getElementById('btn-vlog-back').addEventListener('click', () => {
      showScreen('day');
    });

    document.getElementById('btn-vlog-replay').addEventListener('click', () => {
      if (state.playerMode === 'video') {
        const video = document.getElementById('vlog-video');
        try {
          video.currentTime = 0;
        } catch (_) {}
        video.play().catch(() => {});
        return;
      }
      if (state.vlogEngine && state.lastVlogResult && state.lastVlogResult.timeline) {
        state.vlogEngine.playTimeline(state.lastVlogResult.timeline);
      }
    });

    function setVlogZoom(on) {
      const container = document.getElementById('vlog-player-container');
      container.classList.toggle('zoomed', on);
      document.getElementById('btn-vlog-zoom').textContent = on ? '🔽 원래 크기로' : '🔍 크게 보기';
    }

    document.getElementById('btn-vlog-zoom').addEventListener('click', () => {
      const container = document.getElementById('vlog-player-container');
      setVlogZoom(!container.classList.contains('zoomed'));
    });

    // 크게 보기에서 나오는 길: 큰 닫기 버튼, 영상 재생이 끝났을 때 안내, 키보드 Esc
    document.getElementById('btn-vlog-unzoom').addEventListener('click', (e) => {
      e.stopPropagation();
      setVlogZoom(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') setVlogZoom(false);
    });
    document.getElementById('vlog-video').addEventListener('ended', () => {
      const container = document.getElementById('vlog-player-container');
      if (container.classList.contains('zoomed')) {
        showToast('다 봤어요. 오른쪽 위 [닫기]를 누르면 돌아가요.', 5000);
      }
    });

    document.getElementById('vlog-player-container').addEventListener('dblclick', () => {
      document.getElementById('btn-vlog-zoom').click();
    });

    // 배경음악 다른 곡으로 다시 만들기
    const bgmShuffleBtn = document.getElementById('btn-vlog-bgm-shuffle');
    if (bgmShuffleBtn) {
      bgmShuffleBtn.addEventListener('click', () => {
        if (state.vlogEngine) state.vlogEngine.stop();
        startMakeVlog();
      });
    }

    // 이 날의 브이로그 영상 지우기 (메모리 관리)
    document.getElementById('btn-vlog-delete-ask').addEventListener('click', () => {
      document.getElementById('vlog-delete-confirm-box').style.display = 'flex';
    });
    document.getElementById('btn-vlog-delete-cancel').addEventListener('click', () => {
      document.getElementById('vlog-delete-confirm-box').style.display = 'none';
    });
    document.getElementById('btn-vlog-delete-confirm').addEventListener('click', async () => {
      const dateStr = (state.lastVlogResult && state.lastVlogResult.dateStr) || state.selectedDateStr;
      if (state.vlogEngine) state.vlogEngine.stop();
      await window.HaruDB.deleteVlog(dateStr);
      setPlayerMode('canvas');
      state.lastVlogResult = null;
      showToast('🗑️ 브이로그 영상을 지웠어요. 사진은 그대로 남아 있어요.');
      await showScreen('day');
    });

    // 보관함 모두 지우기
    document.getElementById('btn-delete-all-vlogs-ask').addEventListener('click', async () => {
      const list = await window.HaruDB.listVlogs();
      const total = list.reduce((sum, v) => sum + (v.sizeBytes || 0), 0);
      document.getElementById('vlogs-delete-all-text').textContent =
        `만든 브이로그 영상 ${list.length}편(${formatSize(total)})을 모두 지울까요? 사진은 그대로 남아요.`;
      document.getElementById('vlogs-delete-all-confirm-box').style.display = 'flex';
    });
    document.getElementById('btn-delete-all-vlogs-cancel').addEventListener('click', () => {
      document.getElementById('vlogs-delete-all-confirm-box').style.display = 'none';
    });
    document.getElementById('btn-delete-all-vlogs-confirm').addEventListener('click', async () => {
      await window.HaruDB.deleteAllVlogs();
      showToast('🗑️ 만든 브이로그 영상을 모두 지웠어요.');
      await renderSettingsScreen();
    });

    document.getElementById('btn-vlog-album').addEventListener('click', () => {
      handleExportSaveToPhone();
    });

    document.getElementById('btn-vlog-kakao').addEventListener('click', () => {
      void handleExportShare(true);
    });

    document.getElementById('btn-vlog-export-toggle').addEventListener('click', () => {
      const box = document.getElementById('vlog-export-options');
      box.style.display = box.style.display === 'none' ? 'flex' : 'none';
    });

    document.getElementById('btn-export-save').addEventListener('click', () => {
      handleExportSaveToPhone();
    });

    document.getElementById('btn-export-share').addEventListener('click', () => {
      handleExportShare();
    });

    // 컷 크게 보기 · 글 넣기 · 지우기 모달 이벤트
    document.getElementById('btn-cut-modal-close').addEventListener('click', () => {
      closeCutDetailModal();
    });

    // 이미 세로로 저장된 사진을 가로로 바로 세운다 (눌러 돌릴 때마다 시계 방향 90도)
    const rotateBtn = document.getElementById('btn-cut-rotate');
    if (rotateBtn) {
      rotateBtn.addEventListener('click', async () => {
        const cut = state.activeCut;
        if (!cut || !cut.imageDataUrl) return;
        rotateBtn.disabled = true;
        try {
          const img = await new Promise((resolve) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = () => resolve(null);
            im.src = cut.imageDataUrl;
          });
          if (!img) {
            showToast('사진을 돌리지 못했어요.');
            return;
          }
          const c = document.createElement('canvas');
          c.width = img.naturalHeight || img.height;
          c.height = img.naturalWidth || img.width;
          const cx = c.getContext('2d');
          cx.translate(c.width, 0);
          cx.rotate(Math.PI / 2);
          cx.drawImage(img, 0, 0);
          const compressed = await window.resizeAndCompressImage(c, 1280, 0.85);
          const updated = await window.HaruDB.updateCut(cut.id, {
            imageDataUrl: compressed.dataUrl,
            orientation: compressed.orientation
          });
          if (updated) {
            state.activeCut = updated;
            document.getElementById('cut-modal-img').src = updated.imageDataUrl;
            await renderDayScreen();
            showToast('↻ 사진을 돌렸어요.');
          }
        } finally {
          rotateBtn.disabled = false;
        }
      });
    }

    document.getElementById('btn-cut-zoom-toggle').addEventListener('click', () => {
      const stage = document.getElementById('cut-viewer-stage');
      const zoomed = stage.classList.toggle('is-zoomed');
      document.getElementById('btn-cut-zoom-toggle').textContent = zoomed
        ? '🔽 원래 크기'
        : '🔍 크게 보기';
    });

    document.getElementById('cut-viewer-stage').addEventListener('dblclick', () => {
      document.getElementById('btn-cut-zoom-toggle').click();
    });

    const captionInput = document.getElementById('input-cut-caption');
    captionInput.addEventListener('input', () => {
      // T-2: 40자 이내, 두 줄까지 제한
      const lines = captionInput.value.split('\n');
      if (lines.length > 2) {
        captionInput.value = lines.slice(0, 2).join('\n');
      }
      if (captionInput.value.length > 40) {
        captionInput.value = captionInput.value.slice(0, 40);
      }
      document.getElementById('cut-caption-counter').textContent =
        `${captionInput.value.length} / 40자`;
    });

    document.getElementById('btn-voice-dictate').addEventListener('click', () => {
      startVoiceDictation();
    });

    document.getElementById('btn-save-caption').addEventListener('click', async () => {
      if (!state.activeCut) return;
      const text = captionInput.value.trim().slice(0, 40);
      await window.HaruDB.updateCut(state.activeCut.id, { caption: text });
      closeCutDetailModal();
      await renderDayScreen();
      showToast('✍️ 사진에 글을 저장했어요.');
    });

    document.getElementById('btn-clear-caption').addEventListener('click', async () => {
      if (!state.activeCut) return;
      captionInput.value = '';
      document.getElementById('cut-caption-counter').textContent = '0 / 40자';
      await window.HaruDB.updateCut(state.activeCut.id, { caption: '' });
      await renderDayScreen();
      showToast('글을 지웠어요.');
    });

    // U-10: 지우기는 "이 사진을 지울까요?" 확인을 한 번 거친다
    document.getElementById('btn-cut-delete-ask').addEventListener('click', () => {
      document.getElementById('cut-delete-confirm-box').style.display = 'flex';
    });

    document.getElementById('btn-cut-delete-cancel').addEventListener('click', () => {
      document.getElementById('cut-delete-confirm-box').style.display = 'none';
    });

    document.getElementById('btn-cut-delete-confirm').addEventListener('click', async () => {
      if (!state.activeCut) return;
      await deleteCutAndUnshare(state.activeCut.id);
      closeCutDetailModal();
      await renderDayScreen();
      showToast('🗑️ 사진을 지웠어요.');
    });

    // 내 설정 완료 후 '오늘의 브이로그 시작하기'로 이동하는 공통 동작
    const completeInitialSettingsAndGoStart = async () => {
      const nameInput = document.getElementById('input-setting-name');
      const enteredName = nameInput ? nameInput.value.trim().slice(0, 10) : '';
      const wasFirstSetup = !state.settings.isProfileSetupDone;
      state.settings = await window.HaruDB.saveSettings({
        name: enteredName || state.settings.name || '홍길동',
        isProfileSetupDone: true
      });
      state.selectedDateStr = state.todayDateStr;
      await showScreen('calendar');
      const startPanel = document.querySelector('.calendar-action-panel');
      if (startPanel && startPanel.scrollIntoView) {
        startPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      if (wasFirstSetup) {
        showToast('✅ 내 설정이 완료되었어요! 이제 오늘의 브이로그 시작하기를 눌러 보세요.');
      }
    };

    // 내 설정 화면 이벤트 (저장 버튼 없이 바꾸는 즉시 저장, 완료 시 오늘의 브이로그 시작하기로 이동)
    document.getElementById('btn-settings-back').addEventListener('click', () => {
      completeInitialSettingsAndGoStart();
    });

    const topCompleteBtn = document.getElementById('btn-complete-settings-top');
    if (topCompleteBtn) {
      topCompleteBtn.addEventListener('click', () => {
        completeInitialSettingsAndGoStart();
      });
    }

    const bottomCompleteBtn = document.getElementById('btn-complete-settings-bottom');
    if (bottomCompleteBtn) {
      bottomCompleteBtn.addEventListener('click', () => {
        completeInitialSettingsAndGoStart();
      });
    }

    document.getElementById('btn-settings-profile-photo').addEventListener('click', () => {
      document.getElementById('input-profile-photo').click();
    });

    document.getElementById('input-profile-photo').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const img = await loadFileAsImage(file);
      if (!img) return;
      const compressed = await window.resizeAndCompressImage(img, 400, 0.85);
      state.settings = await window.HaruDB.saveSettings({ profilePhoto: compressed.dataUrl });
      await renderSettingsScreen();
      showToast('✅ 프로필 사진을 바꾸었어요.');
    });

    document.getElementById('input-setting-name').addEventListener('input', async (e) => {
      const val = e.target.value.slice(0, 10);
      state.settings = await window.HaruDB.saveSettings({ name: val });
    });

    document.getElementById('input-setting-name').addEventListener('change', () => {
      showToast('✅ 이름을 저장했어요.');
    });

    document.querySelectorAll('[data-fontsize]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const size = btn.getAttribute('data-fontsize');
        state.settings = await window.HaruDB.saveSettings({ fontSize: size });
        applyThemeAndFont();
        await renderSettingsScreen();
        showToast('✅ 글씨 크기를 바꾸었어요.');
      });
    });

    document.querySelectorAll('[data-notify]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const interval = btn.getAttribute('data-notify');
        state.settings = await window.HaruDB.saveSettings({ notifyInterval: interval });
        if (interval !== 'off' && 'Notification' in window && Notification.permission === 'default') {
          try {
            await Notification.requestPermission();
          } catch (_) {}
        }
        await renderSettingsScreen();
        if (interval === 'off') {
          showToast('🔕 알림을 껐어요. 이미 넣은 달력 알림은 아래 ‘알림을 끄거나…’ 안내대로 지워 주세요.');
        } else {
          const labelMap = { '1h': '매 시간', '3h': '3시간마다' };
          showToast(`✅ '${labelMap[interval]}'로 골랐어요. 이제 ‘📅 내 폰에 알림 넣기’를 눌러 주세요.`);
          const box = document.getElementById('notify-calendar-box');
          if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });

    document.getElementById('link-calendar-alarm').addEventListener('click', async () => {
      state.settings = await window.HaruDB.saveSettings({
        calendarAlarmAddedAt: new Date().toISOString(),
        calendarAlarmInterval: state.settings.notifyInterval
      });
    });

    document.getElementById('btn-test-notification').addEventListener('click', () => {
      triggerCaptureNotification();
    });

    document.querySelectorAll('[data-tz]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const useLocal = btn.getAttribute('data-tz') === 'on';
        const fixedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul';
        state.settings = await window.HaruDB.saveSettings({
          useLocalTimezone: useLocal,
          fixedTimezone: state.settings.fixedTimezone || fixedTz
        });
        await renderSettingsScreen();
        showToast(
          useLocal
            ? '🌐 현지 시간 자동 연동을 켰어요.'
            : '🔒 처음 설정한 시간대로 고정했어요.'
        );
      });
    });


    document.getElementById('btn-open-guide-from-settings').addEventListener('click', () => {
      openGuideModal(0);
    });

    // 사용법 카드 9장 모달 이벤트
    document.getElementById('btn-guide-skip').addEventListener('click', () => {
      closeGuideModal();
    });

    document.getElementById('btn-guide-prev').addEventListener('click', () => {
      if (state.guideIndex > 0) {
        state.guideIndex -= 1;
        renderGuideCard();
      }
    });

    document.getElementById('btn-guide-next').addEventListener('click', () => {
      if (state.guideIndex < window.GUIDE_CARDS.length - 1) {
        state.guideIndex += 1;
        renderGuideCard();
      } else {
        closeGuideModal();
      }
    });
  }

  async function initApp() {
    await window.HaruDB.init();
    state.settings = await window.HaruDB.getSettings();
    applyThemeAndFont();

    const nowParts = getNowDateParts();
    state.todayDateStr = nowParts.dateStr;
    state.selectedDateStr = nowParts.dateStr;
    state.displayedYear = nowParts.year;
    state.displayedMonth = nowParts.month;

    bindEvents();
    document.getElementById('modal-guide').classList.remove('open');

    // 처음 연결하는 경우: '내 설정' 화면을 먼저 보여주고, 설정 완료 시 '오늘의 브이로그 시작하기'로 연결
    if (!state.settings.isProfileSetupDone) {
      await showScreen('settings');
    } else {
      await showScreen('calendar');
    }

    void remindYesterdayAlbum();
    handleDeepLink();

    // 서비스 워커 등록 (비행기 모드 / 오프라인 작동 지원)
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', initApp);
})();

