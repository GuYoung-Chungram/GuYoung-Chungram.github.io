/* =========================================================
   MARKET X 서버 v2 — 서버 권위(authoritative) 경영 시뮬레이션
   · 의존성 없음 (Node 18+). 실행: node server.js
   · 분기 정산은 서버에서 단 한 번 계산한다. 클라이언트는 입력·표시만 한다.
   · 학생에게는 '자기 조 + 공개 정보'만 내려보낸다 (타 조 입력·미래 뉴스·비공개 개입 차단).
   · 강사 콘솔(/host)은 별도 키로 보호한다.
   ========================================================= */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const E = require('./engine.js');
const MARKET_SCENARIOS = require('./public/market-scenarios.js');

const PORT = +process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'sessions.json');
const HOST_PIN = process.env.HOST_PIN || String(crypto.randomInt(100000, 999999));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 200 * 1024;

/* ---------- 저장소 ---------- */
const sessions = new Map();
let saveTimer = null;
function persistSoon() {
  if (process.env.NO_PERSIST) return;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const obj = {}; sessions.forEach((s, k) => { obj[k] = s; });
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(obj));
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) { console.error('[persist]', e.message); }
  }, 400);
}
function loadSessions() {
  if (process.env.NO_PERSIST) return;
  try {
    const obj = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    Object.keys(obj).forEach(k => sessions.set(k, obj[k]));
    console.log('[load] 세션 ' + sessions.size + '개 복구');
  } catch (e) { /* 최초 실행 */ }
}

/* ---------- 유틸 ---------- */
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const rid = (n) => crypto.randomBytes(n).toString('hex');
function newCode() {
  const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let k = 0; k < 50; k++) {
    let c = ''; for (let i = 0; i < 5; i++) c += alpha[crypto.randomInt(alpha.length)];
    if (!sessions.has(c)) return c;
  }
  throw new HttpError(500, '세션 코드를 만들 수 없습니다');
}
function audit(S, type, detail) { S.audit.push({ t: Date.now(), type, detail: detail || '' }); if (S.audit.length > 500) S.audit.shift(); }
function bump(S) { S.v = (S.v || 0) + 1; persistSoon(); }
const timingSafeEq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };

/* ---------- 실시간(SSE) ---------- */
const clients = new Map(); // code -> Set<{res, role, teamId}>
function addClient(code, c) { if (!clients.has(code)) clients.set(code, new Set()); clients.get(code).add(c); }
function removeClient(code, c) { const s = clients.get(code); if (s) { s.delete(c); if (!s.size) clients.delete(code); } }
function emit(S, event, data, filter) {
  const set = clients.get(S.code); if (!set) return;
  const msg = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  set.forEach(c => { if (!filter || filter(c)) { try { c.res.write(msg); } catch (e) { /* closed */ } } });
}
function broadcastState(S) { emit(S, 'state', { v: S.v, phase: S.phase, quarter: S.quarter }); }

/* ---------- 세션 생성 ---------- */
function createSession(o) {
  const nTeams = E.clamp(Math.round(+o.teams || 5), 2, 12);
  const region = E.REGIONS[o.region] ? o.region : 'na';
  const code = newCode();
  const S = {
    code, hostKey: rid(12), createdAt: Date.now(), v: 0,
    cfg: {
      title: String(o.title || '경영 전략 시뮬레이션').slice(0, 40), region, scenario: MARKET_SCENARIOS.get(o.scenario).id,
      timerSec: E.clamp(Math.round(+o.timerSec || 1200), 60, 7200),
      maxQuarter: 4, autoClose: true, manualReveal: true, aiCount: 0
    },
    phase: 'lobby', quarter: 0,
    teams: [], meta: {}, tokens: {}, drafts: {},
    timer: { running: false, deadlineAt: null, remainingMs: 0 },
    events: [], adjustments: [], result: null, preClose: null, debrief: false, audit: []
  };
  for (let i = 0; i < nTeams; i++) {
    const t = E.makeTeam('t' + (i + 1), (i + 1) + '조', E.COLORS[i % E.COLORS.length], E.LOGOS[i % E.LOGOS.length].id, null);
    S.teams.push(t);
    S.meta[t.id] = { pin: String(crypto.randomInt(1000, 9999)), joined: false, tokens: [], graceSec: 0, members: {}, lastSeen: 0 };
  }
  sessions.set(code, S);
  audit(S, 'create', nTeams + '개 조 · ' + E.REGIONS[region].name);
  bump(S);
  return S;
}
function setAI(S, count) {
  count = E.clamp(Math.round(+count || 0), 0, 4);
  S.teams = S.teams.filter(t => !t.isAI);
  for (let i = 0; i < count; i++) {
    const p = E.AI_PROFILES[i];
    S.teams.push(E.makeTeam(p.id, p.name, p.color, p.logo, p));
  }
  S.cfg.aiCount = count;
}

/* ---------- 이벤트/보정 ---------- */
function activeEvents(S, q) { return S.events.filter(e => e.active && e.q === q); }
function publicMods(S, q) { return E.sumMods(activeEvents(S, q).filter(e => e.target === 'all' && e.mode === 'public')); }
function actualGlobalMods(S, q) { return E.sumMods(activeEvents(S, q).filter(e => e.target === 'all')); }
function teamModsFor(S, q) {
  const m = {};
  S.teams.forEach(t => {
    m[t.id] = E.sumMods(activeEvents(S, q).filter(e => Array.isArray(e.target) && e.target.indexOf(t.id) >= 0));
  });
  return m;
}
function adjustmentsFor(S, q) {
  const m = {};
  S.adjustments.filter(a => a.q === q).forEach(a => {
    (m[a.teamId] = m[a.teamId] || []).push({ amount: a.amount, label: a.mode === 'public' ? (a.label || '특별손익') : '기타 영업외손익' });
  });
  return m;
}
function armEventsForQuarter(S, q) {
  S.events.forEach(e => { if (e.q === q && !e.manualOff) e.active = true; });
}

/* ---------- 타이머 ---------- */
function timerStart(S, sec) { S.timer = { running: true, deadlineAt: Date.now() + sec * 1000, remainingMs: sec * 1000 }; }
function timerPause(S) { if (S.timer.running) { S.timer.remainingMs = Math.max(0, S.timer.deadlineAt - Date.now()); S.timer.running = false; } }
function timerResume(S) { if (!S.timer.running) { S.timer.deadlineAt = Date.now() + S.timer.remainingMs; S.timer.running = true; } }
function timerAdd(S, sec) {
  if (S.timer.running) S.timer.deadlineAt = Math.max(Date.now(), S.timer.deadlineAt + sec * 1000);
  else S.timer.remainingMs = Math.max(0, S.timer.remainingMs + sec * 1000);
}
function timerSet(S, sec) { if (S.timer.running) S.timer.deadlineAt = Date.now() + sec * 1000; else S.timer.remainingMs = sec * 1000; }
function teamEditable(S, teamId) {
  if (S.phase !== 'play') return false;
  if (!S.timer.running) return true;                 // 일시정지 중엔 허용
  const grace = (S.meta[teamId] ? S.meta[teamId].graceSec : 0) * 1000;
  return Date.now() <= S.timer.deadlineAt + grace;
}
function effectiveCloseAt(S) {
  let g = 0;
  S.teams.forEach(t => {
    if (t.isAI) return;
    const d = S.drafts[t.id];
    if (d && d.submitted) return;
    g = Math.max(g, (S.meta[t.id] ? S.meta[t.id].graceSec : 0));
  });
  return S.timer.deadlineAt + g * 1000;
}

/* ---------- 분기 진행 ---------- */
function initDrafts(S) {
  S.drafts = {};
  S.teams.forEach(t => {
    if (t.isAI) return;
    S.drafts[t.id] = { choice: E.fallbackChoice(t, S.cfg.region), rev: 0, submitted: false, touched: false, updatedAt: Date.now(), by: '' };
  });
}
function beginQuarter(S, q) {
  S.quarter = q; S.phase = 'play'; S.result = null; S.preClose = null;
  armEventsForQuarter(S, q);
  initDrafts(S);
  timerStart(S, S.cfg.timerSec);
  S.teams.forEach(t => { if (S.meta[t.id]) S.meta[t.id].graceSec = 0; });
}
function closeQuarter(S, by) {
  if (S.phase !== 'play') throw new HttpError(409, '분기 진행 중이 아닙니다');
  const q = S.quarter, n = S.teams.length, region = S.cfg.region;
  S.preClose = E.clone({ quarter: S.quarter, phase: S.phase, teams: S.teams, drafts: S.drafts, timer: S.timer });
  const market = E.marketFor(region, q, n, actualGlobalMods(S, q));
  const choices = {};
  S.teams.forEach((t, i) => {
    if (t.isAI) choices[t.id] = E.sanitizeChoice(E.aiDecide(t, i, market), t);
    else {
      const d = S.drafts[t.id];
      choices[t.id] = d ? E.sanitizeChoice(d.choice, t) : E.fallbackChoice(t, region);
    }
  });
  const sim = E.simulateQuarter({ regionId: region, q, teams: S.teams, choices, market, teamMods: teamModsFor(S, q), adjustments: adjustmentsFor(S, q) });
  const records = E.decorate(sim.records, S.teams);
  activeEvents(S, q).forEach(e => { e.appliedQ = q; });
  S.teams = sim.teams;
  S.result = {
    q, records, market, closedAt: Date.now(), by: by || 'host',
    publicMarket: E.marketFor(region, q, n, publicMods(S, q)),
    revealed: !S.cfg.manualReveal,
    submittedBefore: Object.keys(S.preClose.drafts).filter(id => S.preClose.drafts[id].submitted)
  };
  S.phase = 'result';
  S.timer = { running: false, deadlineAt: null, remainingMs: 0 };
  audit(S, 'close', 'Q' + q + ' 마감(' + (by || 'host') + ')' + (S.cfg.manualReveal ? ' · 결과는 비공개 상태' : ''));
  bump(S);
}
function revealResult(S) {
  if (S.phase !== 'result' || !S.result) throw new HttpError(409, '공개할 결과가 없습니다');
  S.result.revealed = true; audit(S, 'reveal', 'Q' + S.result.q + ' 결과 공개'); bump(S);
}
function rollbackQuarter(S, sec) {
  if (S.phase !== 'result' || !S.preClose) throw new HttpError(409, '되돌릴 분기가 없습니다');
  const p = S.preClose;
  S.teams = p.teams; S.drafts = p.drafts; S.quarter = p.quarter; S.phase = 'play';
  S.events.forEach(e => { if (e.appliedQ === S.quarter) delete e.appliedQ; });
  S.result = null; S.preClose = null;
  timerStart(S, E.clamp(Math.round(+sec || 120), 10, 3600));
  audit(S, 'rollback', 'Q' + S.quarter + ' 마감 취소 → 재입력 ' + Math.round(+sec || 120) + '초');
  bump(S);
}
function nextStep(S) {
  if (S.phase !== 'result') throw new HttpError(409, '결과 단계에서만 다음으로 진행할 수 있습니다');
  if (!S.result.revealed) throw new HttpError(409, '먼저 결과를 공개하세요');
  if (S.quarter >= S.cfg.maxQuarter) { S.phase = 'annual'; S.result = S.result; S.preClose = null; audit(S, 'annual', '연간 결산'); bump(S); return; }
  beginQuarter(S, S.quarter + 1);
  audit(S, 'quarter', 'Q' + S.quarter + ' 시작');
  bump(S);
}

/* ---------- 학생 뷰 ---------- */
const PUB_REC = ['q', 'teamId', 'teamName', 'color', 'logo', 'postureName', 'price', 'share', 'sold', 'revenue', 'op', 'net', 'cashEnd', 'equityEnd', 'debtEnd', 'esgScore', 'fined', 'emergency', 'badges', 'headline', 'rank', 'invEnd', 'demand'];
function pubRec(r) { const o = {}; PUB_REC.forEach(k => { o[k] = r[k]; }); return o; }
function ownRec(r) { const o = E.clone(r); delete o.parts; return o; }
function teamState(t, S) {
  return {
    id: t.id, name: t.name, color: t.color, logo: t.logo,
    cash: t.cash, emp: t.emp, invUnits: t.invUnits, invValue: t.invValue, asset: t.asset, rnd: t.rnd, esg: t.esg,
    debt: t.debt.map(d => ({ remaining: d.remaining, rate: d.rate, startQ: d.startQ, emergency: !!d.emergency })),
    debtTotal: E.debtTotal(t), equity: E.equityOf(t), maxLoan: E.maxLoanFor(t),
    nextDue: E.nextDue(t, S.quarter + 1),
    history: t.history.map(ownRec)
  };
}
function timerView(S) {
  const now = Date.now();
  return { running: S.timer.running, deadlineAt: S.timer.running ? S.timer.deadlineAt : null,
    remainingMs: S.timer.running ? Math.max(0, S.timer.deadlineAt - now) : S.timer.remainingMs };
}
function regionPublic(region) {
  const r = E.REGIONS[region];
  return { id: r.id, name: r.name, en: r.en, lon: r.lon, lat: r.lat, flag: r.flag, size: r.size, growthTxt: r.growthTxt, consumer: r.consumer, regulator: r.regulator, trend: r.trend, story: r.story };
}
function studentView(S, teamId) {
  const team = S.teams.find(t => t.id === teamId);
  const meta = S.meta[teamId];
  const resultVisible = (S.phase === 'result' || S.phase === 'annual') && S.result && S.result.revealed;
  /* 결과 비공개 상태에선 정산 이전 상태를 보여 준다(유출 방지) */
  const shown = (S.phase === 'result' && S.result && !S.result.revealed && S.preClose) ? S.preClose.teams.find(t => t.id === teamId) : team;
  const q = S.quarter;
  const v = {
    now: Date.now(), v: S.v, code: S.code, title: S.cfg.title, phase: S.phase, quarter: q, maxQuarter: S.cfg.maxQuarter,
    region: regionPublic(S.cfg.region), scenario: MARKET_SCENARIOS.get(S.cfg.scenario).id, nTeams: S.teams.length,
    timer: timerView(S), serverLocked: false,
    constants: { basePrice: E.C.BASE_PRICE, creditLimit: E.C.CREDIT_LIMIT, empCapacity: E.C.EMP_CAPACITY, empSalary: E.C.EMP_SALARY },
    me: teamState(shown, S), meta: { joined: meta.joined, graceSec: meta.graceSec },
    teams: S.teams.map(t => ({ id: t.id, name: t.name, color: t.color, logo: t.logo, isAI: !!t.isAI })),
    draft: null, news: null, ticker: [], esgForecast: null, result: null, annual: null, debrief: null
  };
  if (S.phase === 'play') {
    const pm = E.marketFor(S.cfg.region, q, S.teams.length, publicMods(S, q));
    const n = E.newsFor(S.cfg.region, q);
    v.news = n;
    v.market = { totalDemand: pm.totalDemand, oil: pm.oil, fx: pm.fx, esgReq: pm.esgReq, unitCost: pm.unitCost };
    v.ticker = activeEvents(S, q).filter(e => e.target === 'all' && e.mode === 'public').map(e => ({ id: e.id, icon: e.icon || '⚡', name: e.label, text: e.text }));
    v.esgForecast = q < S.cfg.maxQuarter ? E.esgBaseReq(S.cfg.region, q + 1) : null;
    const d = S.drafts[teamId];
    if (d) v.draft = { choice: d.choice, rev: d.rev, submitted: d.submitted, by: d.by, editable: teamEditable(S, teamId) };
  }
  if (resultVisible) {
    const R = S.result;
    v.result = {
      q: R.q, market: { totalDemand: R.market.totalDemand, oil: R.market.oil, fx: R.market.fx, esgReq: R.market.esgReq, publicEsgReq: R.publicMarket.esgReq, publicTotalDemand: R.publicMarket.totalDemand },
      records: R.records.map(r => r.teamId === teamId ? ownRec(r) : pubRec(r)),
      post: S.events.filter(e => e.appliedQ === R.q && e.mode === 'postmortem' && (e.target === 'all' || e.target.indexOf(teamId) >= 0)).map(e => ({ icon: e.icon || '📰', name: e.label, text: e.text })),
      standings: E.standings(S.teams)
    };
  }
  if (S.phase === 'annual') {
    const A = E.annualFor(team, S.teams, S.cfg.region);
    v.annual = { diagnosis: A.diagnosis, whatifs: A.whatifs, standings: E.standings(S.teams), canExtend: S.cfg.maxQuarter === 4,
      strategies: S.teams.map(t => ({ teamId: t.id, name: t.name, color: t.color, history: t.history.map(r => ({ q: r.q, posture: r.postureName, price: r.price, produce: r.produce, hires: r.hires, mkt: r.mkt, rnd: r.rnd, esg: r.esg, loan: r.loan, revenue: r.revenue, op: r.op, net: r.net, equityEnd: r.equityEnd, fined: r.fined, share: r.share })) })) };
  }
  if (S.debrief) {
    v.debrief = { events: S.events.filter(e => e.appliedQ).map(e => ({ q: e.appliedQ, mode: e.mode, target: e.target === 'all' ? '전체' : e.target.map(id => (S.teams.find(t => t.id === id) || {}).name).join(', '), label: e.label, text: e.text, mods: e.mods })),
      adjustments: S.adjustments.filter(a => a.q <= S.quarter).map(a => ({ q: a.q, team: (S.teams.find(t => t.id === a.teamId) || {}).name, amount: a.amount, label: a.label })) };
  }
  return v;
}

/* ---------- 미리보기 (공개 정보 + 가상 경쟁사) ---------- */
function previewFor(S, teamId, choiceIn) {
  if (S.phase !== 'play') throw new HttpError(409, '분기 진행 중이 아닙니다');
  const team = S.teams.find(t => t.id === teamId);
  const q = S.quarter, n = S.teams.length;
  const market = E.marketFor(S.cfg.region, q, n, publicMods(S, q));
  const myChoice = E.sanitizeChoice(choiceIn || (S.drafts[teamId] || {}).choice, team);
  const rivals = [];
  for (let i = 0; i < n - 1; i++) { const c = E.clone(team); c.id = 'rv' + i; rivals.push(c); }
  const base = E.fallbackChoice(team, S.cfg.region);
  const choices = { [teamId]: myChoice };
  rivals.forEach(r => { choices[r.id] = E.sanitizeChoice(base, r); });
  const sim = E.simulateQuarter({ regionId: S.cfg.region, q, teams: [team].concat(rivals), choices, market });
  const r = sim.records[0];
  const t2 = sim.teams[0];
  return {
    choice: myChoice,
    rec: ownRec(r), nextEsgScore: E.esgScoreOf(t2.esg, myChoice.posture),
    esgReqNext: q < S.cfg.maxQuarter ? E.esgBaseReq(S.cfg.region, q + 1) : null,
    maxLoan: E.maxLoanFor(team), cap: E.capacityOf(team, myChoice.fires),
    note: '경쟁사가 직전 선택을 유지한다는 가정의 예측값입니다(실제 결과와 다를 수 있음).'
  };
}

/* ---------- 강사 뷰 ---------- */
function hostView(S) {
  const v = {
    now: Date.now(), v: S.v, code: S.code, cfg: S.cfg, phase: S.phase, quarter: S.quarter, timer: timerView(S),
    region: regionPublic(S.cfg.region),
    teams: S.teams.map(t => {
      const m = S.meta[t.id] || {}; const d = S.drafts[t.id];
      const last = t.history.length ? t.history[t.history.length - 1] : null;
      return { id: t.id, name: t.name, color: t.color, logo: t.logo, isAI: !!t.isAI, pin: m.pin, joined: !!m.joined, devices: (m.tokens || []).length,
        graceSec: m.graceSec || 0, lastSeen: m.lastSeen || 0,
        submitted: !!(d && d.submitted), touched: !!(d && d.touched), draft: d ? d.choice : null, draftRev: d ? d.rev : 0, submittedBy: d ? d.by : '',
        cash: t.cash, debtTotal: E.debtTotal(t), equity: E.equityOf(t), esg: t.esg, rnd: t.rnd, emp: t.emp, invUnits: t.invUnits,
        lastOp: last ? last.op : null, lastNet: last ? last.net : null, fines: t.history.filter(r => r.fined).length,
        esgScoreNow: E.esgScoreOf(t.esg, d ? d.choice.posture : 'DEFENSIVE'), maxLoan: E.maxLoanFor(t) };
    }),
    events: S.events, adjustments: S.adjustments, audit: S.audit.slice(-80).reverse(),
    result: S.result ? { q: S.result.q, revealed: S.result.revealed, records: S.result.records.map(ownRec), market: S.result.market, publicMarket: S.result.publicMarket } : null,
    standings: E.standings(S.teams), debrief: S.debrief, presets: E.BREAKING,
    hiddenImpact: S.phase === 'play' ? { global: actualGlobalMods(S, S.quarter), pub: publicMods(S, S.quarter), team: teamModsFor(S, S.quarter) } : null
  };
  return v;
}

/* ---------- API ---------- */
const failLog = new Map();
function throttle(key, limit, windowMs) {
  const now = Date.now(); const arr = (failLog.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= limit) throw new HttpError(429, '시도 횟수가 많습니다. 잠시 후 다시 시도하세요.');
  return { fail() { arr.push(Date.now()); failLog.set(key, arr); } };
}
function getSession(code) {
  const S = sessions.get(String(code || '').toUpperCase());
  if (!S) throw new HttpError(404, '세션을 찾을 수 없습니다');
  return S;
}
function authHost(S, key) { if (!key || !timingSafeEq(key, S.hostKey)) throw new HttpError(403, '강사 인증 실패'); }
function authTeam(S, token) {
  const id = S.tokens[token];
  if (!id) throw new HttpError(401, '접속 정보가 만료되었습니다. 다시 입장하세요.');
  const m = S.meta[id]; if (m) m.lastSeen = Date.now();
  return id;
}

const DRAFT_KEYS = ['posture', 'price', 'produce', 'hires', 'fires', 'mkt', 'rnd', 'esg', 'loan'];
function cleanName(s) { return String(s || '').replace(/[<>&"'`]/g, '').trim().slice(0, 16); }

const routes = {
  'POST /api/host/create'(b, ip) {
    const th = throttle('hostpin:' + ip, 8, 60000);
    if (!timingSafeEq(b.pin || '', HOST_PIN)) { th.fail(); throw new HttpError(403, '강사 PIN이 올바르지 않습니다'); }
    const S = createSession(b);
    return { code: S.code, hostKey: S.hostKey };
  },
  'POST /api/host/login'(b, ip) {
    const th = throttle('hostpin:' + ip, 8, 60000);
    const S = getSession(b.code);
    if (!timingSafeEq(b.pin || '', HOST_PIN)) { th.fail(); throw new HttpError(403, '강사 PIN이 올바르지 않습니다'); }
    return { code: S.code, hostKey: S.hostKey };
  },
  'GET /api/host/sessions'(b, ip, q) {
    if (!timingSafeEq(q.pin || '', HOST_PIN)) throw new HttpError(403, '강사 PIN이 올바르지 않습니다');
    const arr = []; sessions.forEach(S => arr.push({ code: S.code, title: S.cfg.title, phase: S.phase, quarter: S.quarter, teams: S.teams.length, createdAt: S.createdAt }));
    return { sessions: arr.sort((a, b) => b.createdAt - a.createdAt) };
  },
  'GET /api/host/state'(b, ip, q) { const S = getSession(q.code); authHost(S, q.key); return hostView(S); },
  'GET /api/host/debrief'(b, ip, q) {
    const S = getSession(q.code); authHost(S, q.key);
    return { title: S.cfg.title, region: regionPublic(S.cfg.region), maxQuarter: S.cfg.maxQuarter, quarter: S.quarter, phase: S.phase,
      teams: S.teams.map(t => ({ id: t.id, name: t.name, isAI: !!t.isAI, color: t.color, history: t.history.map(ownRec) })),
      events: S.events, adjustments: S.adjustments, standings: E.standings(S.teams) };
  },
  'POST /api/host/action'(b) {
    const S = getSession(b.code); authHost(S, b.key);
    return hostAction(S, b);
  },

  'POST /api/join'(b, ip) {
    const S = getSession(b.code);
    const th = throttle('join:' + ip + ':' + S.code, 12, 60000);
    const id = 't' + (+b.team);
    const meta = S.meta[id];
    if (!meta || !S.teams.find(t => t.id === id && !t.isAI) || !timingSafeEq(String(b.pin || ''), meta.pin)) { th.fail(); throw new HttpError(403, '조 번호 또는 PIN이 올바르지 않습니다'); }
    if (meta.tokens.length >= 14) throw new HttpError(409, '이 조의 접속 기기 수가 너무 많습니다. 강사에게 문의하세요.');
    const token = rid(16);
    S.tokens[token] = id; meta.tokens.push(token); meta.joined = true; meta.lastSeen = Date.now();
    const name = cleanName(b.member); if (name) meta.members[token] = name;
    audit(S, 'join', id + ' 접속' + (name ? ' (' + name + ')' : ''));
    bump(S); emit(S, 'roster', { v: S.v }, c => c.role === 'host');
    return { token, teamId: id };
  },
  'GET /api/state'(b, ip, q) {
    const S = getSession(q.code); const id = authTeam(S, q.token);
    return studentView(S, id);
  },
  'POST /api/profile'(b) {
    const S = getSession(b.code); const id = authTeam(S, b.token);
    if (S.phase !== 'lobby' && S.phase !== 'briefing') throw new HttpError(409, '회사 설정은 Q1 시작 전까지만 바꿀 수 있습니다');
    const t = S.teams.find(x => x.id === id);
    const name = cleanName(b.name); if (name) t.name = name;
    if (E.LOGOS.some(l => l.id === b.logo)) t.logo = b.logo;
    if (/^#[0-9a-fA-F]{6}$/.test(b.color || '')) t.color = b.color;
    audit(S, 'profile', id + ' → ' + t.name);
    bump(S); emit(S, 'roster', { v: S.v }, c => c.role === 'host'); broadcastState(S);
    return { ok: true };
  },
  'PATCH /api/draft'(b) {
    const S = getSession(b.code); const id = authTeam(S, b.token);
    if (S.phase !== 'play') throw new HttpError(409, '지금은 입력할 수 없습니다');
    if (!teamEditable(S, id)) throw new HttpError(409, '입력이 마감되었습니다');
    const d = S.drafts[id]; if (!d) throw new HttpError(409, '초안이 없습니다');
    if (d.submitted) throw new HttpError(409, '이미 제출했습니다. 수정하려면 "제출 취소"를 누르세요.');
    const patch = b.patch || {};
    DRAFT_KEYS.forEach(k => { if (patch[k] !== undefined) d.choice[k] = patch[k]; });
    const team = S.teams.find(t => t.id === id);
    d.choice = E.sanitizeChoice(d.choice, team);
    d.rev++; d.touched = true; d.updatedAt = Date.now();
    const m = S.meta[id].members[b.token]; if (m) d.by = m;
    persistSoon();
    emit(S, 'draft', { teamId: id, rev: d.rev }, c => c.teamId === id || c.role === 'host');
    return { choice: d.choice, rev: d.rev };
  },
  'POST /api/submit'(b) {
    const S = getSession(b.code); const id = authTeam(S, b.token);
    if (!teamEditable(S, id)) throw new HttpError(409, '입력이 마감되었습니다');
    const d = S.drafts[id]; if (!d) throw new HttpError(409, '초안이 없습니다');
    d.submitted = true; d.touched = true; d.by = S.meta[id].members[b.token] || d.by; d.updatedAt = Date.now();
    audit(S, 'submit', id + ' 제출'); bump(S);
    emit(S, 'draft', { teamId: id, rev: d.rev }, c => c.teamId === id || c.role === 'host');
    emit(S, 'roster', { v: S.v }, c => c.role === 'host');
    return { ok: true };
  },
  'POST /api/unsubmit'(b) {
    const S = getSession(b.code); const id = authTeam(S, b.token);
    if (!teamEditable(S, id)) throw new HttpError(409, '입력이 마감되었습니다');
    const d = S.drafts[id]; if (d) d.submitted = false;
    bump(S);
    emit(S, 'draft', { teamId: id, rev: d ? d.rev : 0 }, c => c.teamId === id || c.role === 'host');
    emit(S, 'roster', { v: S.v }, c => c.role === 'host');
    return { ok: true };
  },
  'POST /api/preview'(b) {
    const S = getSession(b.code); const id = authTeam(S, b.token);
    return previewFor(S, id, b.choice);
  },
  'GET /api/ping'() { return { now: Date.now() }; }
};

function hostAction(S, b) {
  const type = b.type; const q = S.quarter;
  switch (type) {
    case 'toBriefing':
      if (S.phase !== 'lobby') throw new HttpError(409, '대기실 단계에서만 가능합니다');
      if (b.removeUnjoined) S.teams = S.teams.filter(t => t.isAI || S.meta[t.id].joined);
      if (S.teams.filter(t => !t.isAI).length < 1) throw new HttpError(409, '참가한 조가 없습니다');
      if (S.teams.length < 2) throw new HttpError(409, '시장 시뮬레이션에는 최소 2개 조(AI 포함)가 필요합니다');
      S.phase = 'briefing'; audit(S, 'briefing', S.teams.length + '개 조로 확정'); break;
    case 'startQuarter1':
      if (S.phase !== 'briefing') throw new HttpError(409, '오프닝 브리핑 이후에 시작할 수 있습니다');
      beginQuarter(S, 1); audit(S, 'quarter', 'Q1 시작'); break;
    case 'pause': if (S.phase !== 'play') throw new HttpError(409, '진행 중이 아닙니다'); timerPause(S); audit(S, 'timer', '일시정지'); break;
    case 'resume': if (S.phase !== 'play') throw new HttpError(409, '진행 중이 아닙니다'); timerResume(S); audit(S, 'timer', '재개'); break;
    case 'addTime': timerAdd(S, E.clamp(Math.round(+b.sec || 0), -3600, 3600)); audit(S, 'timer', (b.sec > 0 ? '+' : '') + b.sec + '초'); break;
    case 'setTime': timerSet(S, E.clamp(Math.round(+b.sec || 0), 0, 7200)); audit(S, 'timer', '남은 시간 ' + b.sec + '초로 설정'); break;
    case 'close': closeQuarter(S, 'host'); break;
    case 'reveal': revealResult(S); break;
    case 'hideResult': if (S.result) { S.result.revealed = false; audit(S, 'hide', '결과 다시 비공개'); } break;
    case 'rollback': rollbackQuarter(S, b.sec); break;
    case 'next': nextStep(S); break;
    case 'extend':
      if (S.phase !== 'annual' || S.cfg.maxQuarter !== 4) throw new HttpError(409, '1년차 결산 후에만 연장할 수 있습니다');
      S.cfg.maxQuarter = 8; beginQuarter(S, 5); audit(S, 'extend', '2년차 연장 (Q5~Q8)'); break;
    case 'cfg':
      if (b.scenario !== undefined && S.phase !== 'lobby') throw new HttpError(409, '시장 시나리오는 대기실에서만 바꿀 수 있습니다');
      if (b.scenario !== undefined) S.cfg.scenario = MARKET_SCENARIOS.get(b.scenario).id;
      if (b.autoClose !== undefined) S.cfg.autoClose = !!b.autoClose;
      if (b.manualReveal !== undefined) S.cfg.manualReveal = !!b.manualReveal;
      if (b.timerSec !== undefined) S.cfg.timerSec = E.clamp(Math.round(+b.timerSec), 60, 7200);
      if (b.title !== undefined) S.cfg.title = String(b.title).slice(0, 40);
      if (b.region !== undefined && S.phase === 'lobby' && E.REGIONS[b.region]) S.cfg.region = b.region;
      if (b.aiCount !== undefined) { if (S.phase !== 'lobby') throw new HttpError(409, 'AI 조는 대기실에서만 바꿀 수 있습니다'); setAI(S, b.aiCount); }
      audit(S, 'cfg', JSON.stringify({ autoClose: S.cfg.autoClose, manualReveal: S.cfg.manualReveal, timerSec: S.cfg.timerSec, ai: S.cfg.aiCount, scenario: MARKET_SCENARIOS.get(S.cfg.scenario).id })); break;
    case 'event.add': {
      const preset = E.BREAKING.find(p => p.id === b.presetId);
      const mods = {}; ['demand', 'oil', 'fx', 'cost', 'esg'].forEach(k => {
        const v = b.mods && b.mods[k] !== undefined ? +b.mods[k] : (preset && preset.mods[k] !== undefined ? preset.mods[k] : 0);
        if (v) mods[k] = k === 'esg' ? E.clamp(v, -10, 20) : E.clamp(v, -0.6, 1.5);
      });
      let target = 'all';
      if (Array.isArray(b.target) && b.target.length) target = b.target.filter(id => S.teams.some(t => t.id === id && !t.isAI));
      if (Array.isArray(target) && !target.length) target = 'all';
      const mode = ['public', 'silent', 'postmortem'].indexOf(b.mode) >= 0 ? b.mode : 'public';
      const eq = Math.max(q, +b.q || q);
      const ev = { id: 'e' + rid(3), q: Math.max(1, eq), mode, target, mods, icon: preset ? preset.icon : '⚡',
        label: String(b.label || (preset ? preset.name : '시장 변화')).slice(0, 30), text: String(b.text || (preset ? preset.text : '')).slice(0, 140),
        active: false, createdAt: Date.now() };
      if (ev.q === q && S.phase === 'play') ev.active = true;
      S.events.push(ev);
      audit(S, 'event', '[' + mode + '] ' + ev.label + ' → ' + (target === 'all' ? '전체' : target.join(',')) + ' · Q' + ev.q + ' ' + JSON.stringify(mods));
      break;
    }
    case 'event.remove': {
      const i = S.events.findIndex(e => e.id === b.id);
      if (i < 0) throw new HttpError(404, '이벤트가 없습니다');
      if (S.events[i].appliedQ) throw new HttpError(409, '이미 정산에 반영된 이벤트는 삭제할 수 없습니다(되돌리기를 사용하세요)');
      audit(S, 'event.remove', S.events[i].label); S.events.splice(i, 1); break;
    }
    case 'event.toggle': {
      const e = S.events.find(x => x.id === b.id); if (!e) throw new HttpError(404, '이벤트가 없습니다');
      if (e.appliedQ) throw new HttpError(409, '이미 정산에 반영되었습니다');
      e.manualOff = !e.manualOff;
      e.active = !e.manualOff && e.q === q && S.phase === 'play';
      audit(S, 'event.toggle', e.label + (e.manualOff ? ' 해제' : ' 적용')); break;
    }
    case 'adjust.add': {
      if (!S.teams.some(t => t.id === b.teamId && !t.isAI)) throw new HttpError(404, '조를 찾을 수 없습니다');
      const amount = E.clamp(Math.round(+b.amount || 0), -5000000, 5000000);
      if (!amount) throw new HttpError(400, '금액을 입력하세요');
      S.adjustments.push({ id: 'a' + rid(3), q: Math.max(q, 1), teamId: b.teamId, amount, label: String(b.label || '').slice(0, 30), mode: b.mode === 'public' ? 'public' : 'silent', createdAt: Date.now() });
      audit(S, 'adjust', b.teamId + ' ' + (amount > 0 ? '+' : '') + amount + ' · ' + (b.mode === 'public' ? '공개' : '비공개') + ' ' + (b.label || '')); break;
    }
    case 'adjust.remove': {
      const i = S.adjustments.findIndex(a => a.id === b.id); if (i < 0) throw new HttpError(404, '항목이 없습니다');
      if (S.adjustments[i].q < q || (S.phase === 'result' && S.adjustments[i].q === q)) throw new HttpError(409, '이미 정산된 항목입니다');
      S.adjustments.splice(i, 1); audit(S, 'adjust.remove', b.id); break;
    }
    case 'team.grace': { const m = S.meta[b.teamId]; if (!m) throw new HttpError(404, '조 없음'); m.graceSec = E.clamp(Math.round(+b.sec || 0), 0, 1800); audit(S, 'grace', b.teamId + ' +' + m.graceSec + '초 유예'); break; }
    case 'team.unlock': { const d = S.drafts[b.teamId]; if (d) { d.submitted = false; audit(S, 'unlock', b.teamId + ' 제출 해제'); } break; }
    case 'team.forceSubmit': { const d = S.drafts[b.teamId]; if (d) { d.submitted = true; d.touched = true; audit(S, 'forceSubmit', b.teamId + ' 강제 제출'); } break; }
    case 'team.edit': {
      const d = S.drafts[b.teamId]; const team = S.teams.find(t => t.id === b.teamId);
      if (!d || S.phase !== 'play') throw new HttpError(409, '입력 중인 조만 수정할 수 있습니다');
      DRAFT_KEYS.forEach(k => { if (b.patch && b.patch[k] !== undefined) d.choice[k] = b.patch[k]; });
      d.choice = E.sanitizeChoice(d.choice, team); d.rev++; d.touched = true; audit(S, 'team.edit', b.teamId + ' 입력값 강사 수정'); break;
    }
    case 'team.rename': { const t = S.teams.find(x => x.id === b.teamId); if (!t) throw new HttpError(404, '조 없음'); t.name = cleanName(b.name) || t.name; audit(S, 'rename', t.id + ' → ' + t.name); break; }
    case 'team.resetPin': { const m = S.meta[b.teamId]; if (!m) throw new HttpError(404, '조 없음'); m.pin = String(crypto.randomInt(1000, 9999)); audit(S, 'pin', b.teamId + ' PIN 재발급'); break; }
    case 'team.kick': { const m = S.meta[b.teamId]; if (!m) throw new HttpError(404, '조 없음'); m.tokens.forEach(tk => { delete S.tokens[tk]; }); m.tokens = []; m.members = {}; m.joined = false; audit(S, 'kick', b.teamId + ' 접속 해제'); break; }
    case 'team.remove': {
      if (S.phase !== 'lobby') throw new HttpError(409, '대기실에서만 삭제할 수 있습니다');
      S.teams = S.teams.filter(t => t.id !== b.teamId); audit(S, 'remove', b.teamId + ' 삭제'); break;
    }
    case 'debrief': S.debrief = !S.debrief; audit(S, 'debrief', S.debrief ? '개입 내역 공개' : '개입 내역 비공개'); break;
    case 'delete': sessions.delete(S.code); persistSoon(); return { ok: true, deleted: true };
    default: throw new HttpError(400, '알 수 없는 동작: ' + type);
  }
  bump(S); broadcastState(S);
  emit(S, 'roster', { v: S.v }, c => c.role === 'host');
  return { ok: true, v: S.v };
}

/* ---------- HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function send(res, code, body, headers) {
  const h = Object.assign({ 'Cache-Control': 'no-store' }, headers || {});
  res.writeHead(code, h); res.end(body);
}
function sendJSON(res, code, obj) { send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' }); }
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, '요청이 너무 큽니다')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new HttpError(400, '잘못된 JSON')); } });
    req.on('error', reject);
  });
}
function serveStatic(req, res, pathname) {
  if (pathname === '/engine.js') return fs.readFile(path.join(__dirname, 'engine.js'), (e, d) => e ? send(res, 404, 'not found') : send(res, 200, d, { 'Content-Type': MIME['.js'] }));
  let rel = pathname === '/' ? '/index.html' : pathname === '/host' ? '/host.html' : pathname;
  rel = path.normalize(decodeURIComponent(rel)).replace(/^([\\/])+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  });
}
function handleSSE(req, res, q) {
  const S = getSession(q.code);
  let c;
  if (q.key) { authHost(S, q.key); c = { res, role: 'host', teamId: null }; }
  else { const id = authTeam(S, q.token); c = { res, role: 'team', teamId: id }; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 2000\n\nevent: hello\ndata: ' + JSON.stringify({ v: S.v, now: Date.now() }) + '\n\n');
  addClient(S.code, c);
  const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (e) { /* closed */ } }, 15000);
  req.on('close', () => { clearInterval(ka); removeClient(S.code, c); });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const key = req.method + ' ' + url.pathname;
  try {
    if (url.pathname === '/api/events' && req.method === 'GET') return handleSSE(req, res, Object.fromEntries(url.searchParams));
    if (url.pathname.startsWith('/api/')) {
      const fn = routes[key];
      if (!fn) throw new HttpError(404, 'API 없음');
      const body = (req.method === 'GET') ? {} : await readBody(req);
      const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
      const out = fn(body, ip, Object.fromEntries(url.searchParams));
      return sendJSON(res, 200, out);
    }
    if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    if (e instanceof HttpError) return sendJSON(res, e.code, { error: e.message });
    console.error('[error]', e);
    return sendJSON(res, 500, { error: '서버 오류' });
  }
});

/* 자동 마감 + 정리 */
setInterval(() => {
  sessions.forEach(S => {
    if (S.phase === 'play' && S.timer.running && S.cfg.autoClose && Date.now() >= effectiveCloseAt(S)) {
      try { closeQuarter(S, 'auto'); broadcastState(S); emit(S, 'roster', { v: S.v }, c => c.role === 'host'); } catch (e) { console.error('[autoclose]', e.message); }
    }
  });
}, 1000);

if (require.main === module) {
  loadSessions();
  server.listen(PORT, '0.0.0.0', () => {
    const nets = require('os').networkInterfaces(); const ips = [];
    Object.keys(nets).forEach(n => nets[n].forEach(a => { if (a.family === 'IPv4' && !a.internal) ips.push(a.address); }));
    console.log('\n  MARKET X 서버 시작 · 포트 ' + PORT);
    console.log('  ─────────────────────────────────────────');
    console.log('  강사 콘솔  : http://localhost:' + PORT + '/host');
    ips.forEach(ip => console.log('  학생 접속  : http://' + ip + ':' + PORT + '/'));
    console.log('  강사 PIN   : ' + HOST_PIN + (process.env.HOST_PIN ? '' : '  (매 실행마다 바뀜 · HOST_PIN 환경변수로 고정)'));
    console.log('  ─────────────────────────────────────────\n');
  });
}
module.exports = { server, sessions, HOST_PIN, createSession };
