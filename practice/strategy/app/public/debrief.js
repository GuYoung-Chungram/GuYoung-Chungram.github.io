/* 강사 콘솔 — 🎓 디브리핑 탭 (추가 기능, 기존 강사 화면 로직은 건드리지 않음)
   ① 게임 데이터에서 규칙 기반으로 '디브리핑 포인트'를 자동 추출
   ② 분석용 프롬프트(전체 데이터 포함) 복사 → 외부 AI에 붙여넣기
   ③ AI 분석 결과를 이곳에 붙여넣어 보기 좋게 표시(세션별 저장) */
let DBF = null, DBF_V = -1, DBF_LOAD = false;
const usdS_ = n => E.usdS(n), pct_ = n => (n * 100).toFixed(1) + '%', dm_ = n => (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US');
const dbKey = () => 'mx2_dbf_' + (H ? H.code : '');

async function dbfLoad() {
  if (DBF_LOAD) return; DBF_LOAD = true;
  try { DBF = await api('GET', '/api/host/debrief?code=' + H.code + '&key=' + H.hostKey); DBF_V = S.v; } catch (e) { toast(e.message); }
  DBF_LOAD = false; if (tab === 'debrief' && !(document.activeElement && document.activeElement.tagName === 'TEXTAREA')) render();
}
function dbfInsights(D) {
  const out = [], T = D.teams, nQ = Math.max.apply(null, T.map(t => t.history.length).concat([0]));
  if (!nQ) return [{ icon: '⏳', t: '아직 정산된 분기가 없습니다', d: '첫 분기를 마감하면 포인트가 자동으로 생성됩니다.', ask: '' }];
  const rec = (t, q) => t.history.find(r => r.q === q), last = t => t.history[t.history.length - 1];
  const name = id => (T.find(t => t.id === id) || {}).name || id;
  const eq = T.map(t => ({ t, e: last(t).equityEnd })).sort((a, b) => b.e - a.e);
  const cum = T.map(t => ({ t, op: t.history.reduce((a, r) => a + r.op, 0), net: t.history.reduce((a, r) => a + r.net, 0), rev: t.history.reduce((a, r) => a + r.revenue, 0) }));
  const byOp = cum.slice().sort((a, b) => b.op - a.op), byRev = cum.slice().sort((a, b) => b.rev - a.rev);
  // 1 순위 vs 이익/매출
  out.push({ icon: '🏆', t: `자기자본 1위는 ${eq[0].t.name} (${usdS_(eq[0].e)}) — 2위와 격차 ${usdS_(eq[0].e - (eq[1] ? eq[1].e : 0))}`,
    d: `누적 영업이익 1위는 ${byOp[0].t.name}, 누적 매출 1위는 ${byRev[0].t.name}입니다.` + (byOp[0].t.id !== eq[0].t.id || byRev[0].t.id !== eq[0].t.id ? ' 매출·이익 1위와 최종 순위 1위가 다릅니다 — 무엇이 순위를 갈랐는지 짚어볼 지점입니다.' : ' 매출·이익·자기자본이 한 팀에 모였습니다.'),
    ask: '매출 1위가 곧 승자였나요? 순위를 가른 결정적 분기와 결정은 무엇이었나요?' });
  // 2 가격 전략
  const avgP = T.map(t => ({ t, p: t.history.reduce((a, r) => a + r.price, 0) / t.history.length, sh: t.history.reduce((a, r) => a + r.share, 0) / t.history.length }));
  const lo = avgP.slice().sort((a, b) => a.p - b.p)[0], hi = avgP.slice().sort((a, b) => b.p - a.p)[0];
  out.push({ icon: '💲', t: `최저가 ${lo.t.name} (평균 $${Math.round(lo.p)}, 점유 ${pct_(lo.sh)}) vs 최고가 ${hi.t.name} (평균 $${Math.round(hi.p)}, 점유 ${pct_(hi.sh)})`,
    d: `가격 탄력성이 큰 시장입니다. 저가 전략의 점유율 이득이 마진 손실을 상쇄했는지, 고가 전략이 브랜드·R&D로 정당화됐는지 누적 영업이익으로 비교해 보세요.`, ask: '가격을 정할 때 원가·경쟁사·수요 중 무엇을 기준으로 했나요? 다시 한다면 얼마로 하겠습니까?' });
  // 3 ESG
  const fined = []; T.forEach(t => t.history.forEach(r => { if (r.fined) fined.push({ t, r }); }));
  if (fined.length) { const tot = fined.reduce((a, x) => a + x.r.fine + x.r.clawback, 0);
    out.push({ icon: '🌿', t: `ESG 기준 미달 ${fined.length}건 (${[...new Set(fined.map(x => x.t.name))].join(', ')}) — 벌금·환수 합계 ${usdS_(tot)}`,
      d: `ESG 점수는 누적 투자 효과이고 반영은 다음 분기부터입니다. 기준선은 한 번 오르면 내려가지 않습니다(래칫). 뉴스에서 예고된 상향을 투자 시차까지 계산해 선제 투자했는지 확인하세요.`, ask: 'ESG 공시·규제 예고 뉴스를 의사결정에 어떻게 반영했나요? 투자 시차를 고려했나요?' }); }
  else out.push({ icon: '🌿', t: 'ESG 기준 미달 조 없음', d: '모든 조가 기준을 충족했습니다. 선제 투자 비용이 성과를 얼마나 깎았는지(기회비용)도 함께 논의해 볼 수 있습니다.', ask: 'ESG 투자는 비용입니까, 보험입니까, 경쟁우위입니까?' });
  // 4 현금·긴급차입
  const emg = []; T.forEach(t => t.history.forEach(r => { if (r.emergency > 0) emg.push({ t, r }); }));
  if (emg.length) out.push({ icon: '🚨', t: `현금 고갈 → 긴급차입 ${emg.length}건 (${[...new Set(emg.map(x => x.t.name))].join(', ')})`, d: `긴급차입은 고금리(분기 8%)이며 다음 분기부터 분할 상환됩니다. 흑자 도산 위험: 영업이익이 나도 재고·투자로 현금이 마르면 이자 부담이 이익을 잠식합니다.`, ask: '이익이 나는데 왜 현금이 부족했을까요? 현금흐름표에서 어디가 가장 컸나요?' });
  // 5 재고·외주
  let invHeavy = [], outs = [];
  T.forEach(t => t.history.forEach(r => { if (r.invEnd > 400 && r.invEnd > r.sold * 0.5) invHeavy.push({ t, r }); if (r.outsourced > 0) outs.push({ t, r }); }));
  if (invHeavy.length || outs.length) out.push({ icon: '📦', t: `재고 적체 ${invHeavy.length}건 · 외주 조달(생산능력 초과) ${outs.length}건`, d: `생산량 결정은 수요 예측과 생산능력의 문제입니다. 재고는 보관비 4%/분기와 평가손실(6%/분기, 방어 기조는 면제)을 낳고, 능력 초과 생산은 원가 +60%입니다. 수요보다 많이 만든 조, 모자라게 만든 조의 판단 근거를 비교하세요.`, ask: '생산량을 정할 때 수요를 어떻게 예측했나요? 재고는 자산인가요, 부담인가요?' });
  // 6 품절(미충족 수요)
  const stock = []; T.forEach(t => t.history.forEach(r => { if (r.demand > r.sold + 80) stock.push({ t, r, gap: r.demand - r.sold }); }));
  if (stock.length) { const g = stock.reduce((a, x) => a + x.gap * x.r.price, 0);
    out.push({ icon: '🛒', t: `품절로 놓친 수요 ${stock.length}건 — 추정 기회손실 매출 ${usdS_(g)}`, d: `수요(배분된 구매량)가 재고·생산량보다 커서 팔지 못한 물량입니다. 이 물량은 다른 조로 넘어가지 않고 사라집니다(엔진 단순화).`, ask: '더 만들었다면 얼마나 벌었을까요? 재고 부담과 품절 손실 중 무엇이 더 컸습니까?' }); }
  // 7 마케팅 레드오션
  const red = []; for (let q = 1; q <= nQ; q++) { const rs = T.map(t => rec(t, q)).filter(Boolean), hot = rs.filter(r => r.mkt >= 500000); if (hot.length >= 2) red.push({ q, n: hot.length, sum: hot.reduce((a, r) => a + r.mkt, 0) }); }
  if (red.length) out.push({ icon: '📣', t: `마케팅 동시 확대(레드오션) ${red.length}개 분기 — ${red.map(x => `Q${x.q}: ${x.n}개 조`).join(', ')}`, d: `여러 조가 동시에 마케팅을 늘리면 효율이 분산됩니다. 상대의 선택을 고려한 게임이론적 사고(죄수의 딜레마)로 연결할 수 있습니다.`, ask: '경쟁사가 마케팅을 올릴 것이라고 예상했나요? 모두가 올렸을 때 누가 이득을 봤습니까?' });
  // 8 R&D
  const rd = T.map(t => ({ t, v: t.history.reduce((a, r) => a + r.rnd, 0) })).sort((a, b) => b.v - a.v);
  out.push({ icon: '🔬', t: `R&D 누적 1위 ${rd[0].t.name} (${usdS_(rd[0].v)}) · 최저 ${rd[rd.length - 1].t.name} (${usdS_(rd[rd.length - 1].v)})`, d: `R&D는 50% 비용·50% 자산으로 처리되고 품질(매력도)·원가 절감 효과는 다음 분기부터이며 누적될수록 한계효과가 줄어듭니다. 단기 이익과 장기 경쟁력의 시간 선호를 논의하세요.`, ask: 'R&D 투자의 회수 시점을 어떻게 판단했나요? 마지막 분기에도 투자했다면 왜입니까?' });
  // 9 기조
  const post = {}; T.forEach(t => t.history.forEach(r => { post[r.postureName] = (post[r.postureName] || 0) + 1; }));
  out.push({ icon: '🎯', t: '경영 기조 선택 분포: ' + Object.keys(post).map(k => `${k} ${post[k]}회`).join(' · '), d: `기조 변경 여부와 상황 인식을 연결해 보세요(예: 규제 상향 예고 뉴스에서 공격 기조를 유지한 조).`, ask: '기조를 바꾼 계기는 무엇이었나요? 바꾸지 않은 이유는요?' });
  // 10 강사 개입
  const applied = (D.events || []).filter(e => e.appliedQ), adj = D.adjustments || [];
  if (applied.length || adj.length) out.push({ icon: '🎭', t: `강사 개입 ${applied.length}건 + 현금 조정 ${adj.length}건`, d: applied.map(e => `Q${e.appliedQ} ${e.label}(${e.mode === 'silent' ? '비공개' : e.mode === 'public' ? '공개' : '사후공개'}, 대상: ${e.target === 'all' ? '전체' : (e.target || []).map(name).join('/')})`).join(' · ') + (adj.length ? ' · 현금조정 ' + adj.map(a => `Q${a.q} ${name(a.teamId)} ${dm_(a.amount)}`).join(', ') : ''), ask: '예상하지 못한 변화를 언제 알아챘습니까? 정보가 불완전할 때 의사결정은 어떻게 달라졌나요?' });
  // 11 극적 반전
  const swing = T.map(t => { const e = t.history.map(r => r.equityEnd); return { t, d: e.length > 1 ? e[e.length - 1] - Math.max.apply(null, e.slice(0, -1)) : 0 }; });
  const rank1 = q => T.map(t => ({ t, e: (rec(t, q) || {}).equityEnd || -1e12 })).sort((a, b) => b.e - a.e)[0].t.name, leaders = []; for (let q = 1; q <= nQ; q++) leaders.push('Q' + q + ' ' + rank1(q));
  out.push({ icon: '📈', t: '분기별 자기자본 1위: ' + leaders.join(' → '), d: '선두가 바뀐 분기가 있다면 그 분기의 의사결정·외부 변화를 중심으로 복기하세요.', ask: '가장 후회되는 결정 하나를 꼽는다면 무엇입니까?' });
  return out;
}
function dbfDataset(D) {
  const q = n => Math.round(n).toLocaleString('en-US');
  let s = `# Market X 게임 결과 데이터\n- 수업: ${D.title} / 시장: ${D.region.name} / 진행: ${D.quarter}/${D.maxQuarter}분기 / 순위 기준: 자기자본(현금+재고+설비·투자자산−부채)\n- 금액 단위 USD. 영업이익은 기타손익(강사 현금조정) 제외, 순이익은 이자·벌금·환수·법인세(22%) 반영.\n\n`;
  s += '## 분기별 조 실적 (조 / 분기 / 기조 / 판가 / 생산 / 판매 / 점유율 / 매출 / 영업이익 / 순이익 / 자기자본 / 마케팅 / R&D / ESG투자 / 대출 / ESG점수·기준 / 벌금 / 긴급차입 / 재고)\n';
  D.teams.forEach(t => t.history.forEach(r => { s += `${t.name}${t.isAI ? '(AI)' : ''} | Q${r.q} | ${r.postureName} | $${r.price} | ${q(r.produce)} | ${q(r.sold)} | ${(r.share * 100).toFixed(1)}% | ${q(r.revenue)} | ${q(r.op)} | ${q(r.net)} | ${q(r.equityEnd)} | ${q(r.mkt)} | ${q(r.rnd)} | ${q(r.esg)} | ${q(r.loan)} | ${r.esgScore}/${r.esgReq}${r.fined ? ' 미달' : ''} | ${q(r.fine + r.clawback)} | ${q(r.emergency)} | ${q(r.invEnd)}\n`; }));
  s += '\n## 강사 개입(비공개 포함) 기록\n';
  const ev = (D.events || []).filter(e => e.appliedQ);
  s += ev.length ? ev.map(e => `- Q${e.appliedQ} ${e.label} [${e.mode}] 대상=${e.target === 'all' ? '전체' : JSON.stringify(e.target)} 효과=${JSON.stringify(e.mods)}`).join('\n') : '- 없음'; s += '\n';
  if ((D.adjustments || []).length) s += (D.adjustments).map(a => `- Q${a.q} 현금조정 ${a.teamId} ${a.amount} (${a.label || ''})`).join('\n') + '\n';
  s += '\n## 시스템이 자동 추출한 디브리핑 후보\n' + dbfInsights(D).map((x, i) => `${i + 1}. ${x.t} — ${x.d}`).join('\n') + '\n';
  return s;
}
function dbfPrompt(D) {
  return `당신은 임원·CEO 대상 경영 전략 시뮬레이션을 퍼실리테이션하는 경영대학원 교수입니다.
아래는 방금 끝난 'Market X'(조별 경영 시뮬레이션) 결과 데이터입니다. 참가자는 경영 경험이 풍부한 임원·CEO이므로 일반론이 아니라 이 게임의 숫자에 근거해 분석해 주세요.

[요청]
1. 최종 순위를 가른 핵심 요인 3가지 (숫자 근거 포함, 분기와 조 이름을 명시)
2. 조별 전략 유형 진단 (가격·생산·투자·재무 의사결정의 일관성과 맹점)
3. 가장 의미 있는 '전략 착오' 사례 3개와 그 기회비용 추정
4. 강사 개입(비공개 변수 포함)이 의사결정에 미친 영향과, 정보 불완전성 관점의 교훈
5. 디브리핑 진행안: 10분 / 20분 버전, 각 단계의 발문 5개 이상
6. 실제 경영 현장으로 연결되는 시사점 3가지

[형식] 마크다운. 소제목과 짧은 문단 위주. 데이터에 없는 사실은 추측이라고 표시.

[데이터]
${dbfDataset(D)}`;
}
function md2html(src) {
  const e = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
  const lines = String(src || '').split(/\r?\n/); let h = '', list = false, tbl = [];
  const flushT = () => { if (!tbl.length) return; const rows = tbl.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)).map(r => r.replace(/^\s*\||\|\s*$/g, '').split('|').map(c => e(c.trim()))); h += '<div class="sc"><table class="t">' + rows.map((r, i) => '<tr>' + r.map(c => i ? `<td>${c}</td>` : `<th>${c}</th>`).join('') + '</tr>').join('') + '</table></div>'; tbl = []; };
  lines.forEach(l => {
    if (/^\s*\|/.test(l)) { tbl.push(l); return; } flushT();
    if (/^\s*[-*] /.test(l)) { if (!list) { h += '<ul style="margin:4px 0 8px 18px;padding:0">'; list = true; } h += '<li>' + e(l.replace(/^\s*[-*] /, '')) + '</li>'; return; }
    if (list) { h += '</ul>'; list = false; }
    const m = l.match(/^(#{1,4})\s+(.*)/); if (m) h += `<h${m[1].length + 1} style="margin:14px 0 6px">${e(m[2])}</h${m[1].length + 1}>`; else if (/^\s*\d+[.)] /.test(l)) h += `<p style="margin:3px 0 3px 4px">${e(l)}</p>`; else if (l.trim()) h += `<p style="margin:4px 0">${e(l)}</p>`;
  });
  flushT(); if (list) h += '</ul>'; return h;
}
function dbfCopy(kind) {
  if (!DBF) return; const txt = kind === 'prompt' ? dbfPrompt(DBF) : dbfDataset(DBF);
  const done = () => toast(kind === 'prompt' ? '분석용 프롬프트를 복사했습니다 — AI에 붙여넣으세요' : '데이터를 복사했습니다');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, () => dbfFallback(txt, done)); else dbfFallback(txt, done);
}
function dbfFallback(txt, done) { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); done(); } catch (e) { toast('복사 실패 — 아래 보기에서 직접 복사하세요'); } ta.remove(); }
function dbfSaveAI() { const v = $('#dbfAI').value; try { localStorage.setItem(dbKey(), v); } catch (e) { /* ignore */ } const o = $('#dbfOut'); if (o) o.innerHTML = v.trim() ? md2html(v) : '<p class="muted">붙여넣은 분석이 여기에 표시됩니다.</p>'; }
function debriefTab() {
  if (!DBF || DBF_V !== S.v) dbfLoad();
  if (!DBF) return '<div class="card"><p class="muted">디브리핑 데이터를 불러오는 중…</p></div>';
  const D = DBF, ins = dbfInsights(D); let saved = ''; try { saved = localStorage.getItem(dbKey()) || ''; } catch (e) { /* ignore */ }
  const nQ = Math.max.apply(null, D.teams.map(t => t.history.length).concat([0]));
  let h = `<div class="card"><h2>🎓 디브리핑 포인트 <span class="pill">${nQ}분기 데이터</span></h2><p class="muted">게임 데이터에서 자동으로 뽑은 토론 포인트입니다. 각 카드의 💬 질문을 그대로 던지시면 됩니다. 분기 진행 중에도 지금까지의 데이터로 갱신됩니다.</p>
  ${ins.map(x => `<div class="news"><b>${esc(x.icon)} ${esc(x.t)}</b><div class="muted">${esc(x.d)}</div>${x.ask ? `<div style="margin-top:4px;color:var(--gold)">💬 ${esc(x.ask)}</div>` : ''}</div>`).join('')}</div>
  <div class="card"><h3>🤖 AI 심화 분석 (복사 → 붙여넣기)</h3><p class="muted">① 아래 버튼으로 <b>분석용 프롬프트</b>(전체 데이터 포함)를 복사해 Claude 등 AI에 붙여넣고, ② 받은 분석 결과를 아래 칸에 붙여넣으면 보기 좋게 표시됩니다(이 브라우저에 세션별 저장).</p>
  <div class="row"><button class="b" onclick="dbfCopy('prompt')">📋 분석용 프롬프트 복사</button><button class="b g" onclick="dbfCopy('data')">📊 데이터만 복사</button><button class="b g" onclick="DBF_V=-1;render()">🔄 새로고침</button></div>
  <label class="f">AI 분석 결과 붙여넣기</label><textarea id="dbfAI" rows="8" style="width:100%" placeholder="여기에 AI가 준 분석(마크다운)을 붙여넣으세요" oninput="dbfSaveAI()">${esc(saved)}</textarea>
  <div id="dbfOut" style="margin-top:10px">${saved.trim() ? md2html(saved) : '<p class="muted">붙여넣은 분석이 여기에 표시됩니다.</p>'}</div></div>`;
  return h;
}
