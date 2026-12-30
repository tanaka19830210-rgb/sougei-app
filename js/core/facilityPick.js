/* ============================================================
   どの事業所を開くか（週の画面と1か月の画面で、同じ決め方にする）

   - 「見るだけ」の事業所（readOnly。GAS が付ける）は、開いたときの事業所にはしない。
     次に開いたときは、いつも自分の事業所から始まる（ほかの事業所の表を、自分のと見まちがえないため）
   - 画面を移るとき（週 ⇔ 1か月）は、アドレスの ?f=事業所 で渡す
   ============================================================ */

export function pickFacility(facilities, { asked = '', remembered = '' } = {}) {
  const list = facilities || [];
  return list.find(f => f.id === asked)
    || list.find(f => f.id === remembered && !f.readOnly)
    || list.find(f => !f.readOnly)
    || list[0] || null;
}

/* 移る先のアドレス。?otameshi=1 などはそのまま残して、f だけ入れかえる */
export function pageUrl(page, search, facilityId) {
  const params = new URLSearchParams(search);
  params.set('f', facilityId);
  return `${page}?${params}`;
}
