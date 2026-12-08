/* =========================================================
   MARKET X — 시뮬레이션 엔진 v2 (서버 권위, 순수 함수)
   v1 대비 변경
   ① 자발적 대출을 부채로 기록(이자·25% 분할상환) + 신용한도(자기자본 60%)
   ② 시장 크기가 참가 조 수에 비례 (기준 5개 조)
   ③ ESG 요구선은 누적(래칫) — 한 번 오른 기준은 내려가지 않는다
   ④ 지역별 기사 텍스트 템플릿({esgReq}, {esgNext})
   ⑤ 강사 개입: 전체/조별 보정(수요·원가·환율·유가·ESG기준·현금조정)
   ⑥ 순위 지표: 자기자본 = 현금 + 재고 + 설비·투자자산 − 부채
   ========================================================= */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var C = {
    START_CASH: 10000000, START_EMP: 20, START_ASSET: 3000000, START_ESG: 300000,
    EMP_CAPACITY: 200, EMP_SALARY: 22000, SEVERANCE: 22000, BASE_PRICE: 1200,
    DEP_RATE: 0.10, OUTSOURCE_PREMIUM: 1.6, HOLD_RATE: 0.04, OBSOLETE_RATE: 0.06,
    LOAN_RATE: 0.03, EMERGENCY_RATE: 0.08, REPAY_RATE: 0.25,
    ESG_FINE: 500000, CLAWBACK_RATE: 0.15, CLAWBACK_CAP: 1200000, TAX_RATE: 0.22,
    PRICE_ELASTICITY: 3.0, MKT_COEF: 1.4, MKT_HALF: 300000,
    MARKET_ELASTICITY: 0.9,  // 시장 평균가가 기준가보다 오르면 '전체 수요'도 준다 (담합 공짜점심 방지)
    CREDIT_LIMIT: 0.6,       // 총부채 ≤ 자기자본 × 60%
    MAX_LOAN_STEP: 8000000,
    DEFAULT_ESG_LOW: 200000, DEFAULT_ESG_HIGH: 300000,   // 입력창 초기값(기본 ESG 투자). 방치하면 3~4분기에 미달하도록 튜닝
    BASE_TEAMS: 5,           // region.baseDemand 는 5개 조 기준
    QUALITY_MAX: 0.60, QUALITY_HALF: 2000000,   // R&D 누적 → 제품 매력도
    RND_COST_CUT: 0.10, RND_COST_HALF: 2500000,  // R&D 누적 → 단위원가 절감
    DEMAND_SCALE: 0.9        // 총수요 배율(튜닝용): 낮을수록 수요 제약 시장 → 가격 인상이 물량 손실로 이어진다
  };

  var POSTURE = {
    AGGRESSIVE: { id: 'AGGRESSIVE', name: '공격적 점유율 확대', icon: '🚀', attraction: 1.07, costMul: 1.025, esgBonus: -4, mktCostMul: 1.10, sgaMul: 1, holdMul: 1, obsMul: 1, rndMul: 1,
      desc: '매력도 +7% · 원가 +2.5% · ESG -4점 · 판촉비 +10%' },
    DEFENSIVE: { id: 'DEFENSIVE', name: '현금·수익 방어', icon: '🛡', attraction: 0.95, costMul: 1, esgBonus: 0, mktCostMul: 1, sgaMul: 0.95, holdMul: 0.5, obsMul: 0, rndMul: 1,
      desc: '매력도 -5% · 판관비 -5% · 재고 손실 절반' },
    RND_ESG: { id: 'RND_ESG', name: 'R&D·ESG 선제 투자', icon: '🌱', attraction: 1.02, costMul: 1, esgBonus: 5, mktCostMul: 1, sgaMul: 1, holdMul: 1, obsMul: 1, rndMul: 1.2,
      desc: '매력도 +2% · ESG +5점 · R&D 효율 +20%' }
  };
  var POSTURE_ORDER = ['AGGRESSIVE', 'DEFENSIVE', 'RND_ESG'];

  var REGIONS = {
    sea: { id: 'sea', name: '동남아시아', en: 'SOUTHEAST ASIA', lon: 105, lat: 5, flag: '🌏', baseDemand: 24000, growth: 0.045, baseCost: 560, esgReq: 58,
      size: '$2.9B', growthTxt: '연 +18%', consumer: '가성비·속도', regulator: '완화~보통',
      trend: '가격 민감도가 높고 신제품 채택 속도가 빠르다. 물량 확보가 곧 점유율.',
      story: '관세 장벽이 낮고 물류 인프라가 빠르게 확충되는 시장입니다. 소비자는 <b>가성비와 빠른 공급</b>에 민감하게 반응하며, 현지 로컬 브랜드와의 가격 경쟁이 이미 치열합니다. 규제는 상대적으로 유연하지만, 글로벌 바이어의 공급망 실사 요구는 빠르게 높아지고 있습니다.' },
    eu: { id: 'eu', name: '유럽연합', en: 'EUROPEAN UNION', lon: 15, lat: 50, flag: '🇪🇺', baseDemand: 20000, growth: 0.025, baseCost: 640, esgReq: 66,
      size: '$4.1B', growthTxt: '연 +6%', consumer: '프리미엄·친환경', regulator: '매우 엄격',
      trend: '친환경 인증과 공급망 투명성이 구매 조건. ESG 미달 시 입찰 자체가 막힌다.',
      story: '구매력은 높지만 <b>규제 문턱이 가장 높은 시장</b>입니다. 탄소국경세와 공급망 실사 규정이 이미 시행 중이며, ESG 점수가 낮은 공급사는 발주 목록에서 제외됩니다. 원가도 가장 높아, 친환경 투자와 수익성 사이의 균형이 승부를 가릅니다.' },
    na: { id: 'na', name: '북미', en: 'NORTH AMERICA', lon: -100, lat: 40, flag: '🇺🇸', baseDemand: 22000, growth: 0.032, baseCost: 600, esgReq: 62,
      size: '$5.4B', growthTxt: '연 +9%', consumer: '기술·브랜드', regulator: '보통',
      trend: '기술 격차와 브랜드 파워가 가격을 정한다. R&D 투자 대비 회수가 크다.',
      story: '세계에서 가장 큰 단일 소비 시장으로, <b>기술력과 브랜드</b>가 가격 결정력을 좌우합니다. R&D 투자가 매출로 돌아오는 폭이 크지만, 그만큼 경쟁사의 신제품 공세도 거셉니다. ESG 규제는 유럽보다 완만하나 연방·주 단위 기준이 빠르게 정비되고 있습니다.' }
  };
  var REGION_ORDER = ['sea', 'eu', 'na'];

  /* esgStep: 그 분기에 '영구 상향'되는 ESG 요구 점수(누적). 래칫이므로 내려가지 않는다. */
  var NEWS = [
    { demand: 1.00, oil: 1.00, fx: 1.00, esgStep: 0, cost: 1,
      headline: '환율 안정·소비 회복, 프리미엄 수요 살아난다',
      articles: [
        { tag: 'FX', tone: 'good', title: '달러 대비 현지 통화 환율 3개 분기 만에 최저… 수입 원자재 비용 부담 완화', body: '환율이 안정되며 원자재 결제 원가 압력이 줄어든다. 대신 수출 단가 프리미엄은 축소된다.' },
        { tag: 'OIL', tone: 'good', title: '국제유가 배럴당 $78, 완만한 하락세', body: '주요 산유국의 증산 합의로 유가가 안정세다. 생산·물류 원가에 우호적인 환경.' },
        { tag: 'MARKET', tone: 'good', title: '신흥 시장 소비 심리 회복… 디바이스 교체 수요 증가', body: '경기 선행지수가 3분기 연속 상승했다. 다만 경쟁사들도 동시에 판촉을 늘리고 있어 마케팅 효율은 분산될 수 있다.' },
        { tag: 'ESG', tone: 'warn', title: '공급망 실사 의무화 논의 착수… 연내 기준 상향 가능성', body: '규제 당국이 공급망 ESG 공시 기준을 단계적으로 올리겠다고 예고했다. 현재 요구 {esgReq}점, 투자 효과는 다음 분기부터 반영된다.' }
      ] },
    { demand: 0.97, oil: 1.20, fx: 1.03, esgStep: 3, cost: 1,
      headline: '유가 급등·물가 압박, 원가 관리가 승부처',
      articles: [
        { tag: 'OIL', tone: 'bad', title: 'OPEC+ 감산 연장… 국제유가 한 분기 만에 20% 급등', body: '원유와 해상 운송비가 동시에 뛰었다. 이번 분기 원가 계수는 1.20으로 적용된다.' },
        { tag: 'FX', tone: 'bad', title: '미 연준 긴축 장기화… 달러 강세 지속', body: '수입 원자재 결제 비용이 약 3% 늘어난다. 수출 비중이 높은 기업은 판가 프리미엄으로 일부 상쇄된다.' },
        { tag: 'MARKET', tone: 'warn', title: '물가 상승에 소비 심리 위축… 가격 민감도 확대', body: '시장 전체 수요가 3% 감소한다. 고가 정책은 물량 손실로 이어질 수 있다.' },
        { tag: 'ESG', tone: 'warn', title: '규제 당국, 3분기부터 공급망 ESG 기준 상향 예고', body: '현재 {esgReq}점인 기준선이 3분기에 {esgNext}점으로 올라간다. 투자 효과는 다음 분기부터 반영되므로, 지금 투자해야 3분기에 방어된다.' }
      ] },
    { demand: 1.04, oil: 1.02, fx: 0.99, esgStep: 5, cost: 1,
      headline: '국제 환경 기준 상향 확정… ESG 미달 기업은 벌금·투자금 회수',
      articles: [
        { tag: 'ESG', tone: 'bad', title: '국제 환경 기준 상향 확정… 요구 {esgReq}점, 미달 시 벌금 $50만 + 투자금 회수', body: '이번 분기부터 상향된 기준이 적용되며, 이후에도 내려가지 않는다. 누적 친환경 투자가 부족한 기업은 즉시 재무 타격을 받는다.' },
        { tag: 'TECH', tone: 'good', title: 'AIoT 신기술 표준화… R&D 누적 역량이 제품 경쟁력 좌우', body: '기술 표준이 정리되며 R&D를 꾸준히 쌓은 기업의 제품 매력도가 부각된다.' },
        { tag: 'MARKET', tone: 'warn', title: '경쟁사 신제품 러시… 판촉 경쟁 심화', body: '시장 수요는 4% 늘지만, 동시에 여러 조가 마케팅을 늘리면 효율이 분산된다.' },
        { tag: 'FX', tone: 'good', title: '현지 통화 강세 전환… 수입 원가 소폭 개선', body: '환율이 1% 안팎 내려오며 원가 부담이 완화된다.' }
      ] },
    { demand: 0.90, oil: 1.06, fx: 1.05, esgStep: 2, cost: 1,
      headline: '지정학 리스크·연말 소비 둔화… 현금이 곧 생존',
      articles: [
        { tag: 'GEO', tone: 'bad', title: '지정학적 긴장 고조… 해상 물류 차질, 연말 성수기 불확실성', body: '주요 항로 운항이 지연되며 시장 수요가 10% 가까이 줄었다. 유가도 다시 상승 압력을 받는다.' },
        { tag: 'FX', tone: 'bad', title: '안전자산 선호로 달러 강세… 수입 원가 상승', body: '환율이 5% 올라 원자재 결제 원가가 늘어난다.' },
        { tag: 'MARKET', tone: 'bad', title: '연말 소비 둔화… 유통 재고 조정 국면', body: '재고를 안고 있는 기업은 보관비와 평가손실이 동시에 늘어난다.' },
        { tag: 'ESG', tone: 'warn', title: '연말 규제 점검 강화… ESG 등급 공시 의무 확대', body: '기준은 {esgReq}점으로 한 단계 더 올랐다. 누적 ESG 성과가 낮은 기업은 내년 입찰에서 불리해질 수 있다.' }
      ] },
    { demand: 1.10, oil: 1.00, fx: 1.00, esgStep: 1, cost: 0.96,
      headline: '2년차 개막… 차세대 공정 표준 확산, 수요 10% 확대',
      articles: [
        { tag: 'TECH', tone: 'good', title: '차세대 공정 표준 확산… 생산 원가 4% 절감 기회', body: '신공정이 업계 표준으로 자리 잡으며 단위 원가가 4% 낮아진다. 기술 투자가 많은 기업에 유리하다.' },
        { tag: 'MARKET', tone: 'good', title: '2년차 시장 개화… 신규 수요 10% 확대', body: '신규 응용 시장이 열리며 전체 수요가 두 자릿수로 늘어난다.' },
        { tag: 'ESG', tone: 'warn', title: '2년차 규제 캘린더 공개… 3분기 탄소국경세 본격 시행', body: '현재 {esgReq}점인 기준이 7분기에 {esgNext}점 수준으로 크게 올라간다. 지금부터 대비하라.' },
        { tag: 'FX', tone: 'warn', title: '환율 변동성 확대… 헤지 필요성 부각', body: '환율이 보합이지만 변동 폭이 커져 원가 예측이 어려워졌다.' }
      ] },
    { demand: 0.98, oil: 1.08, fx: 1.15, esgStep: 1, cost: 1,
      headline: '환율 급등… 수출엔 순풍, 수입 원가엔 역풍',
      articles: [
        { tag: 'FX', tone: 'bad', title: '현지 통화 15% 절하… 달러 결제 원가 급등', body: '수입 부품 원가가 15% 뛴다. 반면 수출 판가에는 환율 프리미엄이 붙어 매출이 일부 보전된다.' },
        { tag: 'OIL', tone: 'bad', title: '유가 상승 지속… 물류비 부담 가중', body: '원가 계수가 1.08로 올라간다.' },
        { tag: 'MARKET', tone: 'warn', title: '수출 주도 기업 수혜, 내수 중심 기업 역풍', body: '환율 효과가 업체별로 갈린다. 마진 구조를 다시 점검할 시점.' },
        { tag: 'ESG', tone: 'warn', title: '탄소국경세 시행 임박… 요구 {esgReq}점, 다음 분기 {esgNext}점', body: '바이어들이 제품별 탄소 배출 데이터를 요구하기 시작했다. 다음 분기 기준이 크게 오른다.' }
      ] },
    { demand: 1.00, oil: 1.03, fx: 1.02, esgStep: 4, cost: 1,
      headline: '탄소국경세 본격 시행… ESG {esgReq}점 미달 기업 수주 이탈',
      articles: [
        { tag: 'ESG', tone: 'bad', title: '탄소국경세 본격 시행… 공급망 ESG 기준 {esgReq}점으로 대폭 상향', body: '기준 미달 기업은 벌금과 함께 투자금 회수 조치를 받는다. 누적 투자만이 방어막이다.' },
        { tag: 'MARKET', tone: 'warn', title: '규제 준수 기업에 발주 집중… 비준수 기업 수주 이탈', body: '친환경 인증 기업의 매력도가 상대적으로 상승한다.' },
        { tag: 'TECH', tone: 'good', title: '친환경 공정 기술 보급… ESG 투자 기업의 원가 우위', body: '선제 투자 기업은 규제 대응과 원가 절감을 동시에 얻는다.' },
        { tag: 'FX', tone: 'warn', title: '환율 소폭 상승… 원가 압력 지속', body: '환율이 2% 올라 원가가 소폭 상승한다.' }
      ] },
    { demand: 1.18, oil: 0.95, fx: 0.97, esgStep: 1, cost: 1,
      headline: '글로벌 경기 회복… 연간 최대 수요 분기',
      articles: [
        { tag: 'MARKET', tone: 'good', title: '글로벌 경기 회복… 연간 최대 수요 분기', body: '시장 수요가 18% 늘어난다. 생산능력과 재고가 곧 매출이다.' },
        { tag: 'OIL', tone: 'good', title: '유가 안정… 원가 부담 해소', body: '원가 계수가 0.95로 내려온다.' },
        { tag: 'TECH', tone: 'good', title: '연말 신제품 수요 폭발… 프리미엄 세그먼트 확대', body: '고가 제품을 준비한 기업에 유리한 분기.' },
        { tag: 'ESG', tone: 'warn', title: '연간 규제 평가… 누적 ESG 성과 반영 (기준 {esgReq}점)', body: '연간 평가에서 낮은 등급을 받으면 다음 해 입찰에서 불리해진다.' }
      ] }
  ];

  /* 강사가 즉시 쓸 수 있는 프리셋 (사용자 지정 수치도 가능) */
  var BREAKING = [
    { id: 'oil', icon: '🛢', name: '유가 쇼크', text: '주요 산유국 감산 번복… 국제유가 15% 급등', mods: { oil: 0.15 }, tone: 'bad' },
    { id: 'fx', icon: '💱', name: '환율 급등', text: '달러 강세 심화… 원자재 결제 원가 12% 상승', mods: { fx: 0.12 }, tone: 'bad' },
    { id: 'esg', icon: '🌿', name: 'ESG 규제 강화', text: '긴급 환경 기준 상향… 요구 점수 +5점', mods: { esg: 5 }, tone: 'bad' },
    { id: 'tech', icon: '⚡', name: '신기술 돌파', text: '공정 혁신 발표… 수요 +8%, 원가 -3%', mods: { demand: 0.08, cost: -0.03 }, tone: 'good' },
    { id: 'geo', icon: '🌐', name: '지정학 리스크', text: '해상 봉쇄 우려… 수요 -10%, 유가 +5%', mods: { demand: -0.10, oil: 0.05 }, tone: 'bad' },
    { id: 'subsidy', icon: '🏛', name: '정부 보조금', text: '친환경 설비 보조금 지급 발표', mods: {}, tone: 'good' },
    { id: 'recall', icon: '🚨', name: '품질 리콜', text: '업계 품질 이슈 확산… 해당 기업 수요 급감', mods: { demand: -0.12 }, tone: 'bad' }
  ];

  /* ---------- 분기 시나리오 팩 10선 (강사 콘솔에서 원클릭 선택) ----------
     mods: demand/oil/fx/cost = 비율(±), esg = 요구 점수(±점). 기존 개입(event.add)과 동일한 경로로 정산에 반영된다.
     mode: 권장 공개 방식. lesson: 디브리핑 학습 포인트. */
  var SCENARIO_PACK = [
    { id: 'p_energy', pack: 1, icon: '🛢', name: '에너지 가격 급등', text: '중동 감산 장기화… 국제유가 20% 급등, 물류비 동반 상승', mods: { oil: 0.20, cost: 0.02 }, tone: 'bad', mode: 'public',
      lesson: '원가 상승을 가격에 전가할지 마진으로 흡수할지. 재고는 평균원가라 인상분이 한 분기 늦게 반영됨을 짚어보세요.' },
    { id: 'p_fxcalm', pack: 1, icon: '💱', name: '환율 안정·달러 약세', text: '달러 약세 전환… 원자재 결제 원가 10% 하락', mods: { fx: -0.10 }, tone: 'good', mode: 'public',
      lesson: '원가 여력이 생겼을 때 가격 인하(점유율)와 마진 확보 중 무엇을 택했는지, 경쟁사 반응을 함께 보세요.' },
    { id: 'p_supply', pack: 1, icon: '🚢', name: '공급망 병목', text: '핵심 부품 항만 적체… 단위원가 10% 상승, 납기 지연으로 수요 -4%', mods: { cost: 0.10, demand: -0.04 }, tone: 'bad', mode: 'public',
      lesson: '생산능력·재고 완충의 가치와 외주 조달 비용. 안전재고가 비용인가 보험인가를 토론하세요.' },
    { id: 'p_esg', pack: 1, icon: '🌿', name: 'ESG 공시 의무화 앞당김', text: '규제 당국이 공급망 ESG 공시를 앞당겨 시행… 요구 점수 +6점', mods: { esg: 6 }, tone: 'bad', mode: 'public',
      lesson: 'ESG 효과가 투자 다음 분기에 반영되는 시차와 기준선 래칫(내려가지 않음). 선제 투자한 조와 아닌 조의 차이를 보세요.' },
    { id: 'p_green', pack: 1, icon: '🏛', name: '녹색 전환 인센티브', text: '정부 친환경 설비 세제 지원 발표… 업계 단위원가 5% 절감', mods: { cost: -0.05 }, tone: 'good', mode: 'public',
      lesson: '정책 신호를 읽고 투자 시기를 앞당겼는지. 모두에게 같은 혜택일 때 차별화는 어디서 나오는가.' },
    { id: 'p_slump', pack: 1, icon: '📉', name: '소비 경기 급랭', text: '소비심리 급락… 시장 전체 수요 15% 감소', mods: { demand: -0.15 }, tone: 'bad', mode: 'public',
      lesson: '재고 적체·현금 방어·감산 판단. 수요가 꺾일 때 가격 인하가 오히려 이익을 줄이지 않았는지 점검하세요.' },
    { id: 'p_boom', pack: 1, icon: '🚀', name: '신제품 트렌드 폭발', text: 'SNS 확산으로 수요 급증… 시장 수요 +12%, 부품 수급 부담으로 원가 +2%', mods: { demand: 0.12, cost: 0.02 }, tone: 'good', mode: 'public',
      lesson: '생산능력 한계와 품절 손실(못 판 수요는 사라짐). 채용 효과가 다음 분기부터인 시차를 함께 보세요.' },
    { id: 'p_recall', pack: 1, icon: '🚨', name: '품질 리콜 파동 (대상 조 지정)', text: '업계 품질 이슈 확산… 해당 기업 수요 15% 급감', mods: { demand: -0.15 }, tone: 'bad', mode: 'silent',
      lesson: '대상 조를 지정해 적용하세요. 개별 충격에서 R&D·품질 투자, 위기 대응, 정보 비대칭이 의사결정에 준 영향을 논의하세요.' },
    { id: 'p_geo', pack: 1, icon: '🌐', name: '지정학 복합 충격', text: '해상 봉쇄 우려… 수요 -6%, 유가 +8%, 달러 강세 +6%', mods: { demand: -0.06, oil: 0.08, fx: 0.06 }, tone: 'bad', mode: 'public',
      lesson: '복합 충격에서의 우선순위(원가·수요·현금). 환율 상승 시 수출 프리미엄이 원가 상승을 일부만 상쇄함을 확인하세요.' },
    { id: 'p_auto', pack: 1, icon: '🤖', name: 'AI 자동화 도입 붐', text: '공정 자동화 확산… 업계 원가 6% 절감, 시장 수요 +4%', mods: { cost: -0.06, demand: 0.04 }, tone: 'good', mode: 'public',
      lesson: 'R&D 누적이 원가·품질에 주는 장기 효과와 비교. 기술 투자를 앞당긴 조의 이점이 얼마나 컸는지 보세요.' }
  ];
  BREAKING = BREAKING.concat(SCENARIO_PACK);


  var LOGOS = [
    { id: 'globe', svg: '<circle cx="12" cy="12" r="8.6"/><path d="M3.4 12h17.2M12 3.4c3.1 3.3 3.1 13.9 0 17.2M12 3.4c-3.1 3.3-3.1 13.9 0 17.2"/>' },
    { id: 'leaf', svg: '<path d="M20 4C10.5 4 4 8.4 4 15c0 2.9 1.7 5 4 5 6.6 0 12-6 12-16Z"/><path d="M4.2 20.8C6.6 14.6 10.6 10.6 16 7.6"/>' },
    { id: 'rocket', svg: '<path d="M12 2.6c3.6 2.1 5.6 6.2 5.6 10.8L12 18.2l-5.6-4.8C6.4 8.8 8.4 4.7 12 2.6Z"/><circle cx="12" cy="9.4" r="1.9"/><path d="M8.9 17.6 7.4 21.2M15.1 17.6l1.5 3.6"/>' },
    { id: 'shield', svg: '<path d="M12 2.8 20 5.9v6.2c0 5.1-3.6 8.4-8 9.2-4.4-.8-8-4.1-8-9.2V5.9Z"/><path d="M8.8 12.1l2.3 2.3 4.3-4.6"/>' },
    { id: 'gem', svg: '<path d="M7.2 3.8h9.6l3.8 5.6L12 20.4 3.4 9.4Z"/><path d="M3.4 9.4h17.2M7.2 3.8l4.8 5.6 4.8-5.6M12 9.4v11"/>' },
    { id: 'bolt', svg: '<path d="M13.2 2.2 4.6 13.6H11l-1 8.2 8.6-11.4h-6.4Z"/>' },
    { id: 'peak', svg: '<path d="M2.2 20.2 9.2 6.8l3.9 6.9 2.1-3.1 6.6 9.6Z"/><circle cx="17.4" cy="5.2" r="2.1"/>' },
    { id: 'gear', svg: '<circle cx="12" cy="12" r="3.7"/><path d="M12 2.4v3.1M12 18.5v3.1M2.4 12h3.1M18.5 12h3.1M5.2 5.2l2.2 2.2M16.6 16.6l2.2 2.2M18.8 5.2l-2.2 2.2M7.4 16.6l-2.2 2.2"/>' }
  ];
  var COLORS = ['#22d3ee', '#34d399', '#f5c451', '#a78bfa', '#fb7185', '#fb923c', '#60a5fa', '#a3e635', '#f472b6', '#2dd4bf', '#facc15', '#c084fc'];

  var AI_PROFILES = [
    { id: 'ai1', name: 'NOVA테크', color: '#fb7185', logo: 'bolt', priceBias: 0.92, mktBase: 380000, rndBase: 120000, esgBase: 130000, posture: 'AGGRESSIVE', esgAware: 0.55, prodBias: 1.12 },
    { id: 'ai2', name: '아틀라스', color: '#60a5fa', logo: 'shield', priceBias: 1.00, mktBase: 260000, rndBase: 380000, esgBase: 330000, posture: 'RND_ESG', esgAware: 0.95, prodBias: 1.03 },
    { id: 'ai3', name: '그린웨이브', color: '#34d399', logo: 'leaf', priceBias: 1.12, mktBase: 190000, rndBase: 640000, esgBase: 600000, posture: 'RND_ESG', esgAware: 1.0, prodBias: 0.98 },
    { id: 'ai4', name: '메리디안', color: '#a3e635', logo: 'gem', priceBias: 1.06, mktBase: 110000, rndBase: 210000, esgBase: 60000, posture: 'DEFENSIVE', esgAware: 0.7, prodBias: 0.90 }
  ];

  /* ---------- 유틸 ---------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function rnd(seed) {
    var s = (seed >>> 0) || 1;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  function comma(n) { var neg = n < 0; var s = String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); return (neg ? '-' : '') + s; }
  function usd(n) { return (n < 0 ? '-$' : '$') + comma(Math.abs(n)); }
  function usdS(n) {
    var a = Math.abs(n), s = n < 0 ? '-$' : '$';
    if (a >= 1000000) return s + (a / 1000000).toFixed(a >= 10000000 ? 1 : 2) + 'M';
    if (a >= 1000) return s + Math.round(a / 1000) + 'K';
    return s + Math.round(a);
  }
  function pct(n, d) { return (n * 100).toFixed(d == null ? 1 : d) + '%'; }

  /* ---------- 상태 ---------- */
  function makeTeam(id, name, color, logo, profile) {
    return {
      id: id, name: name, color: color, logo: logo, isAI: !!profile, profile: profile || null,
      cash: C.START_CASH, emp: C.START_EMP, invUnits: 0, invValue: 0,
      asset: C.START_ASSET, rnd: 0, esg: C.START_ESG,
      debt: [], history: [], lastChoice: null
    };
  }
  function debtTotal(t) { return t.debt.reduce(function (a, d) { return a + d.remaining; }, 0); }
  function equityOf(t) { return t.cash + t.invValue + t.asset - debtTotal(t); }
  function capacityOf(team, fires) { return Math.max(0, team.emp - (fires || 0)) * C.EMP_CAPACITY; }
  function maxLoanFor(team) {
    var room = C.CREDIT_LIMIT * Math.max(0, equityOf(team)) - debtTotal(team);
    return clamp(Math.floor(room / 100000) * 100000, 0, C.MAX_LOAN_STEP);
  }
  function nextDue(t, nextQ) {
    var p = 0, i = 0;
    t.debt.forEach(function (d) {
      if (d.startQ < nextQ) { i += d.remaining * d.rate; p += Math.min(d.remaining, d.amt0 * C.REPAY_RATE); }
    });
    return { principal: Math.round(p), interest: Math.round(i) };
  }
  function esgScoreOf(esgStock, postureId) {
    var base = 62 + 34 * (esgStock / (esgStock + 2200000));
    var b = postureId === 'AGGRESSIVE' ? -4 : (postureId === 'RND_ESG' ? 5 : 0);
    return Math.round(clamp(base + b, 0, 100) * 10) / 10;
  }

  /* ---------- 시장 ---------- */
  function esgBaseReq(regionId, q) {
    var step = 0;
    for (var i = 1; i <= Math.min(q, NEWS.length); i++) step += NEWS[i - 1].esgStep || 0;
    return REGIONS[regionId].esgReq + step;
  }
  function sumMods(list) {
    var m = { demand: 0, oil: 0, fx: 0, cost: 0, esg: 0 };
    (list || []).forEach(function (e) {
      var x = e.mods || {};
      ['demand', 'oil', 'fx', 'cost', 'esg'].forEach(function (k) { m[k] += +x[k] || 0; });
    });
    return m;
  }
  /* mods = 전체 적용 보정 합계 (공개+비공개) */
  function marketFor(regionId, q, nTeams, mods) {
    var region = REGIONS[regionId];
    var n = NEWS[Math.min(q, NEWS.length) - 1];
    var m = mods || { demand: 0, oil: 0, fx: 0, cost: 0, esg: 0 };
    var scale = Math.max(2, nTeams || C.BASE_TEAMS) / C.BASE_TEAMS;
    var demandMult = n.demand * (1 + m.demand);
    return {
      q: q, nTeams: nTeams,
      demandMult: demandMult,
      totalDemand: Math.max(1000, Math.round(region.baseDemand * C.DEMAND_SCALE * scale * demandMult * Math.pow(1 + region.growth, q - 1))),
      oil: +(n.oil * (1 + m.oil)).toFixed(4),
      fx: +(n.fx * (1 + m.fx)).toFixed(4),
      unitCost: Math.round(region.baseCost * (n.cost || 1) * (1 + m.cost)),
      esgReq: esgBaseReq(regionId, q) + m.esg
    };
  }
  function fillTpl(s, vars) {
    return String(s).replace(/\{(\w+)\}/g, function (_, k) { return vars[k] != null ? vars[k] : ''; });
  }
  /* 학생에게 공개되는 뉴스 (해당 분기만, 지역 템플릿 적용) */
  function newsFor(regionId, q) {
    var n = NEWS[Math.min(q, NEWS.length) - 1];
    var vars = { esgReq: esgBaseReq(regionId, q), esgNext: esgBaseReq(regionId, q + 1) };
    return {
      headline: fillTpl(n.headline, vars),
      articles: n.articles.map(function (a) { return { tag: a.tag, tone: a.tone, title: fillTpl(a.title, vars), body: fillTpl(a.body, vars) }; })
    };
  }

  /* ---------- 선택값 ---------- */
  function sanitizeChoice(c, team) {
    c = c || {};
    var out = {
      posture: POSTURE[c.posture] ? c.posture : 'DEFENSIVE',
      price: Math.round(clamp(+c.price || C.BASE_PRICE, 400, 3000) / 10) * 10,
      produce: Math.round(clamp(+c.produce || 0, 0, 40000) / 50) * 50,
      hires: Math.round(clamp(+c.hires || 0, 0, 100)),
      fires: Math.round(clamp(+c.fires || 0, 0, 80)),
      mkt: Math.round(clamp(+c.mkt || 0, 0, 5000000) / 10000) * 10000,
      rnd: Math.round(clamp(+c.rnd || 0, 0, 5000000) / 10000) * 10000,
      esg: Math.round(clamp(+c.esg || 0, 0, 5000000) / 10000) * 10000,
      loan: Math.round(clamp(+c.loan || 0, 0, C.MAX_LOAN_STEP) / 100000) * 100000
    };
    out.fires = Math.min(out.fires, team.emp);
    out.loan = Math.min(out.loan, maxLoanFor(team));
    return out;
  }
  function defaultChoice(team, regionId) {
    var region = REGIONS[regionId];
    var cap = team.emp * C.EMP_CAPACITY;
    var last = team.history.length ? team.history[team.history.length - 1] : null;
    var target = last ? Math.round(last.demand * 1.03 / 50) * 50 : Math.round(cap * 1.02 / 50) * 50;
    return {
      posture: 'DEFENSIVE', price: C.BASE_PRICE,
      produce: clamp(Math.min(target, cap), 500, 30000),
      hires: 0, fires: 0, mkt: 250000, rnd: 300000,
      esg: region.esgReq >= 64 ? C.DEFAULT_ESG_HIGH : C.DEFAULT_ESG_LOW, loan: 0
    };
  }
  /* 미제출 조: 직전 분기 선택을 유지(대출·채용·감원은 제외) */
  function fallbackChoice(team, regionId) {
    if (team.lastChoice) {
      var c = clone(team.lastChoice); c.loan = 0; c.hires = 0; c.fires = 0;
      return sanitizeChoice(c, team);
    }
    return sanitizeChoice(defaultChoice(team, regionId), team);
  }
  function aiDecide(team, idx, market) {
    var p = team.profile;
    var q = market.q;
    var R = rnd(q * 977 + idx * 137 + 11);
    var last = team.history.length ? team.history[team.history.length - 1] : null;
    var posture = p.posture;
    var esgNow = esgScoreOf(team.esg, posture);
    var esgSpend = Math.round(p.esgBase * (0.85 + 0.3 * R()) / 50000) * 50000;
    if (esgNow < market.esgReq + 3) {
      esgSpend += Math.round((350000 + 250000 * R()) / 50000) * 50000;
      if (posture === 'AGGRESSIVE' && p.esgAware > 0.5) posture = 'DEFENSIVE';
    }
    var share = 1 / Math.max(2, market.nTeams || 5);
    var expect = last ? Math.max(800, last.demand * (0.88 + 0.26 * R()) * (0.7 + 0.3 * market.demandMult))
      : market.totalDemand * share;
    var price = Math.round(C.BASE_PRICE * p.priceBias * (0.98 + 0.04 * R()) / 10) * 10;
    var cap = team.emp * C.EMP_CAPACITY;
    var target = Math.round(expect * p.prodBias / 50) * 50;
    var shortage = !!last && last.demand > last.sold + 80;
    var capLimit = Math.round(cap * (shortage ? 1.30 : 1.04) / 50) * 50;
    var produce = clamp(Math.min(target, Math.max(capLimit, 400)), 0, 40000);
    var hires = 0;
    if (target > cap * 0.98 && team.cash > 2500000) hires = Math.min(30, Math.ceil((target - cap) / C.EMP_CAPACITY));
    var mkt = Math.round(p.mktBase * (0.9 + 0.2 * R()) / 10000) * 10000;
    var rndS = Math.round(p.rndBase * (0.85 + 0.3 * R()) / 10000) * 10000;
    if (team.cash < 4000000) { mkt = Math.round(mkt * 0.75 / 10000) * 10000; rndS = Math.round(rndS * 0.8 / 10000) * 10000; }
    if (team.cash < 1800000) { mkt = Math.round(mkt * 0.5 / 10000) * 10000; rndS = 0; hires = 0; }
    var spend = produce * market.unitCost * market.oil * market.fx * 1.05 + (team.emp + hires) * C.EMP_SALARY + mkt + rndS + esgSpend;
    var loan = 0;
    if (spend > team.cash) loan = clamp(Math.ceil((spend - team.cash * 0.95) / 100000) * 100000, 0, C.MAX_LOAN_STEP);
    if (loan > 0 && esgSpend > 400000) esgSpend = 400000;
    return { posture: posture, price: price, produce: produce, hires: hires, fires: 0, mkt: mkt, rnd: rndS, esg: esgSpend, loan: loan };
  }

  /* ---------- 분기 정산 ----------
     args: {regionId, q, teams:[team], choices:{id:choice}, market,
            teamMods:{id:{demand,oil,fx,cost,esg}}, adjustments:{id:[{amount,label}]}}              */
  function simulateQuarter(args) {
    var q = args.q, market = args.market;
    var teams = clone(args.teams);
    var tmods = args.teamMods || {};
    var adjs = args.adjustments || {};
    var rows = teams.map(function (t) {
      var c = args.choices[t.id];
      var P = POSTURE[c.posture] || POSTURE.DEFENSIVE;
      var tm = tmods[t.id] || { demand: 0, oil: 0, fx: 0, cost: 0, esg: 0 };
      var oilT = market.oil * (1 + (tm.oil || 0)), fxT = market.fx * (1 + (tm.fx || 0));
      var unitCost = market.unitCost * oilT * fxT * P.costMul * (1 + (tm.cost || 0)) * (1 - C.RND_COST_CUT * (t.rnd / (t.rnd + C.RND_COST_HALF)));
      var priceScore = Math.pow(C.BASE_PRICE / Math.max(200, c.price), C.PRICE_ELASTICITY);
      var mktRaw = 1 + C.MKT_COEF * Math.max(0, c.mkt) / (Math.max(0, c.mkt) + C.MKT_HALF);
      var quality = 1 + C.QUALITY_MAX * (t.rnd / (t.rnd + C.QUALITY_HALF));
      var esg = esgScoreOf(t.esg, c.posture);
      var esgFactor = clamp(1 + 0.12 * (esg - 62) / 40, 0.94, 1.12);
      var demandMod = Math.max(0.05, 1 + (tm.demand || 0));
      return { t: t, c: c, P: P, tm: tm, fxT: fxT, oilT: oilT, unitCost: unitCost, priceScore: priceScore, mktRaw: mktRaw,
        quality: quality, esg: esg, esgFactor: esgFactor, demandMod: demandMod, esgReqT: market.esgReq + (tm.esg || 0) };
    });
    var overlapping = rows.filter(function (x) { return x.mktRaw - 1 > 0.18; }).length;
    var disp = 1 + 0.15 * Math.max(0, overlapping - 1);
    rows.forEach(function (x) {
      x.mktFactor = 1 + (x.mktRaw - 1) / disp;
      x.s = x.priceScore * x.mktFactor * x.quality * x.esgFactor * x.P.attraction * x.demandMod;
    });
    var sumS = rows.reduce(function (a, x) { return a + x.s; }, 0) || 1;
    var avgMkt = rows.reduce(function (a, x) { return a + Math.max(0, x.c.mkt); }, 0) / rows.length;
    var boost = 1 + 0.10 * avgMkt / (avgMkt + 300000);
    var meanPrice = rows.reduce(function (a, x) { return a + x.c.price; }, 0) / rows.length;
    var priceIdx = clamp(Math.pow(C.BASE_PRICE / meanPrice, C.MARKET_ELASTICITY), 0.55, 1.35);
    var totalDemand = Math.round(market.totalDemand * boost * priceIdx);

    var records = [];
    rows.forEach(function (x) {
      var t = x.t, c = x.c, P = x.P;
      var cashStart = t.cash, equityStart = equityOf(t);
      var capacity = capacityOf(t, c.fires);
      var normal = Math.min(c.produce, capacity);
      var outsourced = Math.max(0, c.produce - capacity);
      var prodCost = normal * x.unitCost + outsourced * x.unitCost * C.OUTSOURCE_PREMIUM;

      var unitsBefore = t.invUnits + c.produce;
      var valueBefore = t.invValue + prodCost;
      var avgCost = unitsBefore > 0 ? valueBefore / unitsBefore : x.unitCost;
      var demandUnits = totalDemand * (x.s / sumS);
      var sold = Math.min(Math.round(demandUnits), unitsBefore);
      var cogs = avgCost * sold;
      var invUnits = unitsBefore - sold;
      var invValue = valueBefore - cogs;
      var holdCost = invValue * C.HOLD_RATE * P.holdMul;
      var obsol = invValue * C.OBSOLETE_RATE * P.obsMul;
      invValue = Math.max(0, invValue - obsol);

      var grossRev = sold * c.price;
      var exportBonus = x.fxT > 1 ? grossRev * (x.fxT - 1) * 0.55 : 0;
      var revenue = grossRev + exportBonus;

      var empNow = t.emp + c.hires - c.fires;
      var labor = empNow * C.EMP_SALARY * P.sgaMul + c.fires * C.SEVERANCE;
      var mktCost = c.mkt * P.mktCostMul * P.sgaMul;
      var rndExp = c.rnd * 0.5, esgExp = c.esg * 0.5, capitalized = (c.rnd + c.esg) * 0.5;
      var dep = t.asset * C.DEP_RATE;

      var otherIncome = 0, otherLabel = '';
      (adjs[t.id] || []).forEach(function (a) { otherIncome += +a.amount || 0; otherLabel = otherLabel || a.label || ''; });

      var op = revenue - cogs - labor - mktCost - rndExp - esgExp - holdCost - dep - obsol;

      var fined = x.esg < x.esgReqT;
      var fine = fined ? C.ESG_FINE : 0;
      var cashPre = cashStart + c.loan + revenue - prodCost - labor - mktCost - c.rnd - c.esg - holdCost + otherIncome;
      var clawback = fined ? Math.min(C.CLAWBACK_CAP, Math.max(0, cashPre) * C.CLAWBACK_RATE) : 0;

      var interest = 0, repay = 0;
      t.debt.forEach(function (d) {
        if (d.startQ < q) {
          interest += d.remaining * d.rate;
          var r = Math.min(d.remaining, d.amt0 * C.REPAY_RATE);
          repay += r; d.remaining -= r;
        }
      });
      t.debt = t.debt.filter(function (d) { return d.remaining > 1; });
      /* ① 자발적 대출을 부채로 등록 (v1 누락 버그 수정) */
      if (c.loan > 0) t.debt.push({ amt0: c.loan, remaining: c.loan, rate: C.LOAN_RATE, startQ: q, emergency: false });

      var ebt = op + otherIncome - interest - fine - clawback;
      var tax = Math.max(0, ebt) * C.TAX_RATE;
      var net = ebt - tax;

      var cashEnd = cashStart + c.loan + revenue + otherIncome - prodCost - labor - mktCost - c.rnd - c.esg
        - holdCost - interest - repay - fine - clawback - tax;
      var emergency = 0;
      if (cashEnd < 0) {
        emergency = Math.ceil(-cashEnd / 100000) * 100000;
        t.debt.push({ amt0: emergency, remaining: emergency, rate: C.EMERGENCY_RATE, startQ: q, emergency: true });
        cashEnd += emergency;
      }
      var cfOp = revenue + otherIncome - prodCost - labor - mktCost - holdCost - rndExp - esgExp - interest - fine - clawback - tax;
      var cfInv = -capitalized;
      var cfFin = c.loan - repay + emergency;

      t.asset = t.asset - dep + capitalized;
      t.rnd = t.rnd + c.rnd * P.rndMul;
      t.esg = t.esg + c.esg;
      t.emp = Math.max(1, empNow);
      t.invUnits = invUnits; t.invValue = invValue; t.cash = cashEnd;
      t.lastChoice = clone(c);
      var equityEnd = equityOf(t);

      var rec = {
        q: q, teamId: t.id, teamName: t.name, isAI: !!t.isAI, color: t.color, logo: t.logo,
        posture: c.posture, postureName: P.name, price: c.price, produce: c.produce,
        hires: c.hires, fires: c.fires, mkt: c.mkt, rnd: c.rnd, esg: c.esg, loan: c.loan,
        capacity: capacity, outsourced: outsourced, demand: Math.round(demandUnits), sold: sold,
        share: demandUnits / totalDemand, unitCost: x.unitCost, avgCost: avgCost,
        revenue: revenue, grossRev: grossRev, exportBonus: exportBonus, cogs: cogs,
        labor: labor, mktCost: mktCost, rndExp: rndExp, esgExp: esgExp, holdCost: holdCost, dep: dep, obsol: obsol,
        op: op, otherIncome: otherIncome, otherLabel: otherLabel, interest: interest, repay: repay,
        fine: fine, clawback: clawback, tax: tax, net: net,
        esgScore: x.esg, esgReq: x.esgReqT, fined: fined, emergency: emergency,
        cashStart: cashStart, cashEnd: cashEnd, invEnd: invUnits, invValueEnd: invValue,
        debtEnd: debtTotal(t), equityStart: equityStart, equityEnd: equityEnd,
        cf: { op: cfOp, inv: cfInv, fin: cfFin },
        totalDemand: totalDemand, avgMkt: avgMkt, demandBoost: boost, priceIdx: priceIdx, meanPrice: meanPrice,
        oil: x.oilT, fx: x.fxT, marketEsgReq: market.esgReq,
        parts: { priceScore: x.priceScore, mktFactor: x.mktFactor, quality: x.quality, esgFactor: x.esgFactor, postureMult: P.attraction, demandMod: x.demandMod, s: x.s }
      };
      t.history.push(rec);
      records.push(rec);
    });
    return { market: market, records: records, teams: teams };
  }

  /* ---------- 순위·헤드라인·뱃지 ---------- */
  function rankMap(recs, key) {
    var s = recs.slice().sort(function (a, b) { return b[key] - a[key]; });
    var m = {}; s.forEach(function (r, i) { m[r.teamId] = i + 1; }); return m;
  }
  function ctxFor(recs) {
    return { rankRev: rankMap(recs, 'revenue'), rankOp: rankMap(recs, 'op'), rankNet: rankMap(recs, 'net'),
      rankEquity: rankMap(recs, 'equityEnd'), rankShare: rankMap(recs, 'share') };
  }
  function badgesFor(r, ctx, prev) {
    var b = [];
    if (ctx.rankRev[r.teamId] === 1) b.push(['매출왕', 'b-cyan']);
    if (ctx.rankOp[r.teamId] === 1) b.push(['알짜경영', 'b-gold']);
    if (ctx.rankEquity[r.teamId] === 1) b.push(['자기자본 1위', 'b-green']);
    if (ctx.rankShare[r.teamId] === 1) b.push(['점유율킹', 'b-cyan']);
    if (r.fined) b.push(['ESG경고', 'b-red']);
    if (r.emergency > 0) b.push(['긴급차입', 'b-red']);
    if (prev && prev.op > 0 && r.op > prev.op * 1.15) b.push(['위기탈출', 'b-violet']);
    if (r.invEnd > 400 && r.invEnd > r.sold * 0.5) b.push(['재고경고', 'b-gold']);
    return b;
  }
  function headlineOf(r, ctx, prev) {
    var n = "'" + r.teamName + "'";
    if (r.fined) return { tone: 'bad', t: '[속보] ' + n + ', ESG 기준 미달로 벌금 $50만·투자금 회수 충격', s: 'ESG ' + r.esgScore + '점 < 기준 ' + r.esgReq + '점 · 벌금 ' + usdS(r.fine) + ' + 회수 ' + usdS(r.clawback) };
    if (r.op < 0) return { tone: 'bad', t: '[속보] ' + n + ', 매출 ' + usdS(r.revenue) + '에도 영업이익 ' + usdS(r.op) + ' 적자', s: (r.outsourced ? '외주 생산 ' + comma(r.outsourced) + '개 · ' : '') + '판가 $' + comma(r.price) + ' · 마케팅 ' + usdS(r.mktCost) + (r.invEnd > 300 ? ' · 재고 ' + comma(r.invEnd) + '개' : '') };
    if (ctx.rankRev[r.teamId] === 1) return { tone: 'good', t: '[속보] ' + n + ', 분기 매출 ' + usdS(r.revenue) + '으로 매출 1위', s: '판가 $' + comma(r.price) + ' · 판매 ' + comma(r.sold) + '개 · 점유율 ' + pct(r.share) };
    if (ctx.rankOp[r.teamId] === 1) return { tone: 'good', t: '[속보] ' + n + ', 영업이익 ' + usdS(r.op) + "으로 '알짜경영' 1위", s: '영업이익률 ' + pct(r.op / Math.max(1, r.revenue)) + ' · 판가 $' + comma(r.price) };
    if (r.emergency > 0) return { tone: 'bad', t: '[속보] ' + n + ', 현금 고갈로 긴급차입 ' + usdS(r.emergency) + '… 이자 부담 가중', s: '기말 현금 ' + usdS(r.cashEnd) + ' · 분기 8% 고금리' };
    if (prev && prev.op > 0 && r.op < prev.op * 0.7) return { tone: 'bad', t: '[속보] ' + n + ', 영업이익 전분기 대비 ' + pct(1 - r.op / prev.op) + ' 급감', s: '원가 계수 ×' + (r.oil || 1).toFixed(2) + ' · 판가 $' + comma(r.price) };
    if (prev && prev.op > 0 && r.op > prev.op * 1.2) return { tone: 'good', t: '[속보] ' + n + ', 영업이익 ' + pct(r.op / prev.op - 1) + ' 반등… 위기탈출', s: '판매 ' + comma(r.sold) + '개 · 점유율 ' + pct(r.share) };
    if (r.invEnd > 400 && r.invEnd > r.sold * 0.5) return { tone: 'neutral', t: '[분석] ' + n + ', 재고 ' + comma(r.invEnd) + '개 적체… 보관비 부담', s: '판매 ' + comma(r.sold) + '개 · 생산 ' + comma(r.produce) + '개' };
    if (r.share >= 1 / Math.max(2, r.nTeams || 5) * 1.0) return { tone: 'neutral', t: '[분석] ' + n + ', 점유율 ' + pct(r.share) + '로 시장 평균 상회', s: '매출 ' + usdS(r.revenue) + ' · 영업이익 ' + usdS(r.op) };
    return { tone: 'neutral', t: '[분석] ' + n + ', 영업이익 ' + usdS(r.op) + '로 분기 마감', s: '판매 ' + comma(r.sold) + '개 · 판가 $' + comma(r.price) };
  }
  function decorate(records, teams) {
    var ctx = ctxFor(records);
    var n = records.length;
    return records.map(function (r) {
      var t = teams.filter(function (x) { return x.id === r.teamId; })[0];
      var prev = t ? t.history.filter(function (h) { return h.q === r.q - 1; })[0] || null : null;
      r.nTeams = n;
      r.badges = badgesFor(r, ctx, prev);
      r.headline = headlineOf(r, ctx, prev);
      r.rank = { revenue: ctx.rankRev[r.teamId], op: ctx.rankOp[r.teamId], equity: ctx.rankEquity[r.teamId], share: ctx.rankShare[r.teamId] };
      return r;
    });
  }

  /* ---------- 연간 보고서 (진단·What-If) ---------- */
  function esgStockFor(req) {
    var need = req - 62; if (need <= 0) return 0;
    var ratio = need / 34; if (ratio >= 0.98) return 1e9;
    return ratio * 2200000 / (1 - ratio);
  }
  function whatIfPrice(rec, opps, altPrice) {
    var altPS = Math.pow(C.BASE_PRICE / Math.max(200, altPrice), C.PRICE_ELASTICITY);
    var altS = rec.parts.s / rec.parts.priceScore * altPS;
    var sumOpp = opps.reduce(function (a, r) { return a + r.parts.s; }, 0);
    var altDemand = rec.totalDemand * altS / (altS + sumOpp);
    var avail = rec.sold + rec.invEnd;
    var altSold = Math.min(Math.round(altDemand), avail);
    var fxB = rec.fx > 1 ? (rec.fx - 1) * 0.55 : 0;
    var altRev = altSold * altPrice * (1 + fxB);
    var fixed = rec.labor + rec.mktCost + rec.rndExp + rec.esgExp + rec.holdCost + rec.dep + rec.obsol;
    var altOp = altRev - altSold * rec.avgCost - fixed;
    return { price: altPrice, sold: altSold, rev: altRev, op: altOp, delta: altOp - rec.op };
  }
  function annualFor(team, allTeams, regionId) {
    var h = team.history.slice();
    var diag = [], whatifs = [];
    if (!h.length) return { diagnosis: diag, whatifs: whatifs };
    var worst = h[0]; h.forEach(function (r) { if (r.op < worst.op) worst = r; });
    var costIdx = worst.unitCost / REGIONS[regionId].baseCost;
    var priceGap = worst.price / C.BASE_PRICE - 1;
    diag.push({ icon: '📉', t: 'Q' + worst.q + '가 최저 성적 (' + usdS(worst.op) + ')',
      d: '원가 계수 ×' + costIdx.toFixed(2) + '로 단위원가가 ' + usd(worst.unitCost) + '까지 올랐고, 판가는 기준가 대비 ' + (priceGap >= 0 ? '+' : '') + (priceGap * 100).toFixed(1) + '%였습니다. 개당 마진은 ' + usd(worst.price - worst.unitCost) + '에 그쳤습니다.' });
    var fines = h.filter(function (r) { return r.fined; });
    var esgInvested = team.esg - C.START_ESG;
    if (fines.length) {
      var sf = 0, sc = 0; fines.forEach(function (r) { sf += r.fine; sc += r.clawback; });
      diag.push({ icon: '🌿', t: 'ESG 기준 미달 ' + fines.length + '회 — 벌금 ' + usdS(sf) + ' + 회수 ' + usdS(sc),
        d: '누적 친환경 투자는 ' + usd(esgInvested) + '. 기준은 한 번 오르면 내려가지 않으며, 투자 효과가 한 분기 늦게 반영되는 점을 계산에 넣지 못한 것이 결정적이었습니다.' });
    } else {
      diag.push({ icon: '✅', t: 'ESG 위반 없음', d: '누적 친환경 투자 ' + usd(esgInvested) + '로 모든 분기 기준선을 통과했습니다. 규제 리스크를 비용이 아닌 진입장벽으로 바꾼 셈입니다.' });
    }
    var invLoss = 0, maxInv = h[0];
    h.forEach(function (r) { invLoss += r.holdCost + r.obsol; if (r.invEnd > maxInv.invEnd) maxInv = r; });
    if (invLoss > 0) diag.push({ icon: '📦', t: '재고 비용 누적 ' + usdS(invLoss), d: 'Q' + maxInv.q + '에 ' + comma(maxInv.invEnd) + '개(평가액 ' + usdS(maxInv.invValueEnd) + ')가 남았습니다. 생산량을 배분 수요보다 ' + pct(Math.max(0, maxInv.produce / Math.max(1, maxInv.demand) - 1)) + ' 크게 잡은 결과입니다.' });
    var emg = h.filter(function (r) { return r.emergency > 0; });
    if (emg.length) diag.push({ icon: '🏦', t: '긴급차입 ' + emg.length + '회', d: '분기 8% 고금리로 ' + usdS(emg.reduce(function (a, r) { return a + r.emergency; }, 0)) + '을 빌렸습니다. 자발적 대출(3%)을 미리 당겨 썼다면 이자 부담이 절반 이하였습니다.' });
    var totInt = h.reduce(function (a, r) { return a + r.interest; }, 0);
    if (totInt > 0) diag.push({ icon: '💳', t: '이자비용 누적 ' + usdS(totInt), d: '차입은 현금을 늘려 주지만 이자와 분할상환이 이후 분기 현금흐름을 줄입니다. 최종 순위는 자기자본(현금+재고+자산−부채) 기준입니다.' });
    var avgShare = h.reduce(function (a, r) { return a + r.share; }, 0) / h.length;
    var fair = 1 / Math.max(2, allTeams.length);
    var avgPrice = h.reduce(function (a, r) { return a + r.price; }, 0) / h.length;
    diag.push({ icon: '🎯', t: '평균 점유율 ' + pct(avgShare) + ' · 평균 판가 $' + comma(Math.round(avgPrice)),
      d: avgShare >= fair ? '균등 점유(' + pct(fair) + ')를 웃돌았습니다. 물량 기반이 다음 해 협상력으로 이어집니다.' : '균등 점유(' + pct(fair) + ')에 못 미쳤습니다. 판가·마케팅·R&D 품질 중 어느 축이 약했는지 되짚어 보세요.' });

    var opps = allTeams.filter(function (t) { return t.id !== team.id; })
      .map(function (t) { return t.history.filter(function (r) { return r.q === worst.q; })[0]; }).filter(Boolean);
    if (opps.length) {
      var up = whatIfPrice(worst, opps, Math.round(worst.price * 1.08 / 10) * 10);
      var dn = whatIfPrice(worst, opps, Math.round(worst.price * 0.92 / 10) * 10);
      var best = Math.abs(up.delta) >= Math.abs(dn.delta) ? up : dn;
      if (Math.abs(best.delta) > 20000) whatifs.push({ t: 'Q' + worst.q + ' 판가를 $' + comma(best.price) + '로 바꿨다면',
        d: '예상 판매 ' + comma(best.sold) + '개 · 매출 ' + usdS(best.rev) + ' · 영업이익 ' + usdS(best.op) + ' → 실제(' + usdS(worst.op) + ')보다 ' + usdS(Math.abs(best.delta)) + (best.delta > 0 ? ' 더 벌 수 있었습니다.' : ' 더 적었을 것입니다.') + ' (경쟁사 반응·공급 한도 고정 가정)' });
    }
    if (fines.length) {
      var r0 = fines[0], stock = C.START_ESG;
      h.forEach(function (r) { if (r.q < r0.q) stock += r.esg; });
      var extra = Math.max(0, esgStockFor(r0.esgReq) - stock);
      whatifs.push({ t: 'Q' + r0.q + ' 이전에 ESG 투자를 ' + usdS(extra) + ' 더 했다면',
        d: '요구 기준 ' + r0.esgReq + '점을 넘겨 벌금 ' + usdS(r0.fine) + '와 회수 ' + usdS(r0.clawback) + ', 합계 ' + usdS(r0.fine + r0.clawback) + '을 피할 수 있었습니다. 투자금은 자산·점수로 남아 이후 분기에도 작용합니다. (추정)' });
    }
    if (invLoss > 0) whatifs.push({ t: '생산량을 판매량에 맞췄다면', d: '재고 보관·평가손실 ' + usdS(invLoss) + '을 줄이고, 원재료 매입 현금을 다음 분기 마케팅·R&D로 돌릴 수 있었습니다.' });
    var mktTotal = h.reduce(function (a, r) { return a + r.mktCost; }, 0);
    whatifs.push({ t: '마케팅 총지출 ' + usdS(mktTotal) + '의 효율 점검', d: '같은 금액을 판가 인하·품질(R&D) 쪽으로 나눴다면 점유율은 비슷하게 유지하면서 마진이 남았을 수 있습니다. 경쟁사 반응까지 같이 움직이는 영역이라 부분 최적화는 의미가 작습니다.' });
    return { diagnosis: diag, whatifs: whatifs };
  }
  function standings(teams) {
    return teams.map(function (t) {
      var rev = 0, op = 0, net = 0;
      t.history.forEach(function (r) { rev += r.revenue; op += r.op; net += r.net; });
      var last = t.history.length ? t.history[t.history.length - 1] : null;
      return { teamId: t.id, name: t.name, color: t.color, logo: t.logo, isAI: !!t.isAI, rev: rev, op: op, net: net,
        cash: t.cash, debt: debtTotal(t), equity: equityOf(t), esg: t.esg,
        esgScore: last ? last.esgScore : esgScoreOf(t.esg, 'DEFENSIVE'), fines: t.history.filter(function (r) { return r.fined; }).length };
    }).sort(function (a, b) { return b.equity - a.equity; }).map(function (r, i) { r.rank = i + 1; return r; });
  }

  return {
    C: C, POSTURE: POSTURE, POSTURE_ORDER: POSTURE_ORDER, REGIONS: REGIONS, REGION_ORDER: REGION_ORDER, NEWS: NEWS,
    BREAKING: BREAKING, SCENARIO_PACK: SCENARIO_PACK, LOGOS: LOGOS, COLORS: COLORS, AI_PROFILES: AI_PROFILES,
    clamp: clamp, clone: clone, comma: comma, usd: usd, usdS: usdS, pct: pct,
    makeTeam: makeTeam, debtTotal: debtTotal, equityOf: equityOf, capacityOf: capacityOf, maxLoanFor: maxLoanFor, nextDue: nextDue,
    esgScoreOf: esgScoreOf, esgBaseReq: esgBaseReq, sumMods: sumMods, marketFor: marketFor, newsFor: newsFor,
    sanitizeChoice: sanitizeChoice, defaultChoice: defaultChoice, fallbackChoice: fallbackChoice, aiDecide: aiDecide,
    simulateQuarter: simulateQuarter, decorate: decorate, annualFor: annualFor, standings: standings, esgStockFor: esgStockFor
  };
});
