/* 교육용 시장 시나리오: 화면의 제품·구매자 설명만 바꾸며 정산에는 관여하지 않는다. */
(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else window.MarketScenarios = factory();
})(function () {
  'use strict';
  const all = [
  {
    "id": "generic",
    "name": "기존 기본형",
    "caption": "품목 지정 없이 기존 방식으로 진행",
    "product": "",
    "buyer": "",
    "lens": ""
  },
  {
    "id": "appliance",
    "name": "가전 제어 모듈",
    "caption": "가전 제조사 · 제어 부품",
    "product": "스마트 가전용 제어 모듈",
    "buyer": "가전 제조사",
    "lens": "완제품 판매 전망이 낮아지면 부품 발주도 줄 수 있습니다. 수요 뉴스를 생산량·재고 결정에 연결해 보세요."
  },
  {
    "id": "automotive",
    "name": "자동차 부품",
    "caption": "완성차 제조사 · 차량 부품",
    "product": "자동차용 기능성 모듈",
    "buyer": "완성차 제조사",
    "lens": "완성차 업체가 생산계획을 줄이면 부품 주문도 줄 수 있습니다. 물량과 가격을 함께 조정할지 판단해 보세요."
  },
  {
    "id": "agriculture",
    "name": "농산물",
    "caption": "식품 가공사 · 곡물",
    "product": "식품 가공용 곡물",
    "buyer": "식품 가공사",
    "lens": "가공사의 구매 물량과 운송비가 달라질 때 공급량과 판매가격을 판단해 보세요. 작황과 부패는 별도로 모델링하지 않습니다."
  }
];
  function get(id) { return all.find(s => s.id === id) || all[0]; }
  return { all, get };
});
