/* 강사 콘솔 — 분기 시나리오 10선 (🎭 개입 탭 상단 카드). 적용은 기존 event.add 경로를 그대로 사용한다. */
const SC_MODE = { public: '📢 공개', silent: '🤫 비공개', postmortem: '🎭 사후공개' };
function scFirstQ() {
  if (!S) return 1; const ph = S.phase, q = S.quarter || 1;
  return ph === 'lobby' || ph === 'briefing' ? 1 : ph === 'play' ? q : q + 1;
}
function scChip(k, v) {
  const nm = { demand: '수요', oil: '유가', fx: '환율', cost: '원가', esg: 'ESG요건' }[k], bad = (k === 'demand') ? v < 0 : (k === 'esg' || k === 'oil' || k === 'fx' || k === 'cost') ? v > 0 : false;
  const txt = k === 'esg' ? (v > 0 ? '+' : '') + v + '점' : (v > 0 ? '+' : '') + Math.round(v * 100) + '%';
  return `<span class="pill ${bad ? 'bad' : 'ok'}">${nm} ${txt}</span>`;
}
/* 기본 입력(모든 조 동일)을 가정한 대략의 영업이익 영향 — 엔진을 그대로 돌려 계산한 참고값 */
function scImpact(p, q) {
  try {
    const reg = S.cfg.region, n = Math.max(2, S.teams.length), mk = () => { const a = []; for (let i = 0; i < n; i++) a.push(E.makeTeam('x' + i, 'X' + i, '#fff', 'globe')); return a; };
    const run = (marketMods, teamMods) => {
      const ts = mk(), m = E.marketFor(reg, q, n, E.sumMods(marketMods)), ch = {}; ts.forEach(t => { ch[t.id] = E.sanitizeChoice(E.fallbackChoice(t, reg), t); });
      return E.simulateQuarter({ regionId: reg, q, teams: ts, choices: ch, market: m, teamMods }).records[0];
    };
    const base = run([], {}), one = p.id === 'p_recall' ? run([], { x0: p.mods }) : run([{ mods: p.mods }], {});
    return { dop: base.op ? (one.op - base.op) / Math.abs(base.op) : 0, dsh: one.share - base.share, fined: one.fined && !base.fined };
  } catch (e) { return null; }
}
function scenarioPackView() {
  const first = scFirstQ(), max = S.cfg.maxQuarter, humans = S.teams.filter(t => !t.isAI);
  const opts = []; for (let x = first; x <= max; x++) opts.push(x);
  let h = `<div class="card" style="border-color:var(--cyan)"><h3>🎬 분기 시나리오 10선 <span class="pill">원클릭 적용</span></h3>
  <p class="muted" style="font-size:13px">선택하면 해당 분기에 <b>시장 뉴스·속보와 정산 로직(수요·유가·환율·원가·ESG 기준)</b>에 함께 반영됩니다. <b>공개</b>는 학생 화면의 속보·시장 지표에 보여 의사결정에 반영되게 하고, <b>비공개</b>는 정산에만 반영해 뒤늦게 알아채게 만듭니다(디브리핑에서 공개). 효과 수치는 모두 같은 입력을 가정한 영업이익 영향의 참고값입니다.</p>`;
  if (!opts.length) return h + '<p class="neg">더 이상 적용할 분기가 없습니다. (2년차를 열면 Q5~Q8에 적용할 수 있습니다)</p></div>';
  h += `<div class="grid3"><div><label class="f">적용 분기</label><select id="scq" style="width:100%" onchange="scQ=+this.value;render()">${opts.map(x => `<option value="${x}" ${x === (scQ || first) ? 'selected' : ''}>Q${x}${x === first && S.phase === 'play' ? ' (현재·즉시)' : x === first ? ' (다음)' : ''}</option>`).join('')}</select></div>
  <div><label class="f">공개 방식</label><select id="scm" style="width:100%"><option value="rec">시나리오별 권장</option><option value="public">📢 모두 공개</option><option value="silent">🤫 모두 비공개</option><option value="postmortem">🎭 사후공개</option></select></div>
  <div><label class="f">대상 조 (리콜 등 개별 충격용)</label><select id="sct" multiple size="3" style="width:100%"><option value="all" selected>전체</option>${humans.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div></div>
  <div style="margin-top:10px">${E.SCENARIO_PACK.map(p => {
    const qq = scQ || first, im = scImpact(p, qq);
    return `<div class="news ${p.tone === 'good' ? 'good' : 'bad'}"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><div><b>${esc(p.icon)} ${esc(p.name)}</b> <span class="pill">${SC_MODE[p.mode]} 권장</span><div class="muted">${esc(p.text)}</div>
    <div class="row" style="margin-top:4px;gap:6px">${Object.keys(p.mods).map(k => scChip(k, p.mods[k])).join('')}${im ? `<span class="pill ${im.dop < 0 ? 'bad' : 'ok'}">영업이익 ${im.dop >= 0 ? '+' : ''}${(im.dop * 100).toFixed(0)}% (참고)</span>${im.fined ? '<span class="pill bad">ESG 미달 유발 가능</span>' : ''}` : ''}</div>
    <div style="margin-top:4px;font-size:12px;color:var(--gold)">🎓 ${esc(p.lesson)}</div></div><button class="b sm" style="white-space:nowrap" onclick="scApply('${p.id}')">Q${qq} 적용</button></div></div>`;
  }).join('')}</div></div>`;
  return h;
}
let scQ = 0;
function scApply(id) {
  const p = E.SCENARIO_PACK.find(x => x.id === id), qq = +($('#scq') || {}).value || scFirstQ(); if (!p) return;
  const mv = $('#scm').value, mode = mv === 'rec' ? p.mode : mv, sel = Array.from($('#sct').selectedOptions).map(o => o.value), target = sel.includes('all') || !sel.length ? 'all' : sel;
  if (id === 'p_recall' && target === 'all' && !confirm('리콜은 보통 특정 조에만 적용합니다. 전체 조에 적용할까요?')) return;
  if (!confirm(`Q${qq}에 '${p.name}'을(를) ${SC_MODE[mode]}로 적용합니다. 계속할까요?`)) return;
  A('event.add', { presetId: p.id, mode, q: qq, target }, `Q${qq} '${p.name}' 적용 완료`);
}
