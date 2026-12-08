const E = window.Engine;
/* 공통 유틸 — 학생/강사 화면 공용 */
const $ = (s, r) => (r || document).querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null || isNaN(n)) ? '-' : Math.round(n).toLocaleString('ko-KR');
const won = (n) => (n == null || isNaN(n)) ? '-' : (n < 0 ? '-' : '') + '$' + Math.abs(Math.round(n)).toLocaleString('en-US');
const cls = (n) => n > 0 ? 'pos' : n < 0 ? 'neg' : '';
let SKEW = 0; // 서버시각 - 내시각
function syncClock(serverNow) { if (serverNow) SKEW = serverNow - Date.now(); }
const nowS = () => Date.now() + SKEW;
function mmss(ms) { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  let j = {}; try { j = await r.json(); } catch (e) { /* none */ }
  if (!r.ok) { const e = new Error(j.error || ('오류 ' + r.status)); e.status = r.status; throw e; }
  return j;
}
function toast(msg) { const d = document.createElement('div'); d.className = 'toast2'; d.textContent = msg; document.body.appendChild(d); setTimeout(() => d.remove(), 2600); }
function logoSvg(id, color) {
  const l = (typeof E !== 'undefined' ? E.LOGOS : []).find(x => x.id === id) || (E.LOGOS[0]);
  return '<svg class="lg" viewBox="0 0 24 24" style="color:' + esc(color || '#fff') + '">' + l.svg + '</svg>';
}
function sse(url, handlers) {
  let es; const open = () => { es = new EventSource(url); Object.keys(handlers).forEach(k => es.addEventListener(k, ev => { try { handlers[k](JSON.parse(ev.data)); } catch (e) { /* ignore */ } })); es.onerror = () => { /* 브라우저가 자동 재연결 */ }; };
  open(); return { close() { es && es.close(); } };
}

/* 시장 카드 — 카탈로그의 고정 ID로만 SVG 파일을 선택한다. */
function marketIcon(s) {
  return s.id === 'generic'
    ? '<span class="ms-icon ms-generic" aria-hidden="true">◇</span>'
    : `<span class="ms-icon"><img src="market-icons/${s.id}.svg" alt="" width="25" height="25"></span>`;
}
function marketPicker(selected, group) {
  const current = MarketScenarios.get(selected).id;
  return `<fieldset class="ms-field"><legend>시장 시나리오</legend><div class="ms-options">${MarketScenarios.all.map(s => `<label class="ms-option"><input type="radio" name="${group}" value="${s.id}" ${s.id === current ? 'checked' : ''}><span class="ms-body">${marketIcon(s)}<span><strong>${esc(s.name)}</strong><small>${esc(s.caption)}</small></span></span></label>`).join('')}</div><p class="ms-note">수업용 가상 설정입니다. 지역별 수치와 게임 정산 규칙은 기존과 같습니다.</p></fieldset>`;
}
function marketContext(id, region) {
  const s = MarketScenarios.get(id);
  if (s.id === 'generic') return '';
  return `<div class="ms-context"><div class="ms-body">${marketIcon(s)}<div><small>교육용 가상 시장 · ${esc(region.name)}</small><strong>${esc(s.name)}</strong></div></div><p><b>제품</b> ${esc(s.product)} <span aria-hidden="true"> · </span><b>구매자</b> ${esc(s.buyer)}</p><p>${esc(s.lens)}</p><small class="ms-note">기존 시장 지표와 정산 규칙을 사용하는 교육용 시나리오입니다.</small></div>`;
}
