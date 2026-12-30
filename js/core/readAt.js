/* ============================================================
   利用予定を、いつ Excel から読んだか
   ============================================================ */

/* 「12/28（月）11:50」の形。読めなければ空 */
export function whenWords(iso) {
  const t = iso ? new Date(iso) : null;
  if (!t || isNaN(t)) return '';
  /* 端末の時計の設定によらず、いつも日本の時刻で出す */
  const p = {};
  new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: false })
    .formatToParts(t).forEach(x => { p[x.type] = x.value; });
  return `${p.month}/${p.day}（${p.weekday}）${Number(p.hour) % 24}:${p.minute}`;
}

/* その月の利用予定のファイルのうち、いちばん古い読みこみ日時（1つでも読みのこしがあれば気づけるように）。無ければ空 */
export function oldestReadAt(files) {
  return (files || []).map(f => f && f.readAt).filter(t => t && !isNaN(new Date(t)))
    .sort((a, b) => new Date(a) - new Date(b))[0] || '';
}

/* 読みこみが止まっているか。読むのは毎週月曜の朝（8時すぎ）。
   月曜の10時（日本の時刻）をすぎても、その月曜より前に読んだままなら true。
   端末の時計の地域によらないよう、日本の時刻（UTC+9）で数える */
const HOUR = 3600000, DAY = 24 * HOUR;
export function isStale(readAt, now = new Date()) {
  const read = new Date(readAt || NaN).getTime();
  if (isNaN(read)) return false;
  const t = new Date(now).getTime() - 10 * HOUR + 9 * HOUR;          /* 月曜10時までは、前の週とみなす */
  const day = Math.floor(t / DAY);
  const monday = day - ((day + 3) % 7);                              /* 1970-01-01 は木曜 */
  return read < monday * DAY - 9 * HOUR;
}
