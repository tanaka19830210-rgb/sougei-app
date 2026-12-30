/* ============================================================
   ショートステイ（八幡が丘）の1か月の送迎表：計算の部分

   - だれがいつ泊まるかは「利用予定」（data/<事業所>/attendance/）から読む。ここでは書きかえない。
   - アプリが保存するのは、送り迎えのしかた・時刻・行き先・運転手だけ（data/<事業所>/stay/<月>-01.json）。
   - 印は4つ：
       送 … 当社の車で送る（帰る日。ふつうは午前）
       迎 … 当社の車で迎えに行く（来る日。ふつうは午後）
       無 … 当社は送迎しない（母・父・他の事業所・自立）
       泊 … 連泊の途中の日（来る日でも帰る日でもない日）
   画面にさわらない計算だけを置く（node のテストから呼べるように）。
   ============================================================ */

export const SCHEMA_VERSION = 1;
export const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];
export const DEFAULT_SEATS = 0;   /* 0＝定員の注意は出さない（八幡が丘は、調整したうえで5人送ることがある） */

/* ---------- 日付（文字 'YYYY-MM-DD' で持つ。時差でずれないよう、toISOString は使わない） ---------- */
const pad2 = n => String(n).padStart(2, '0');
export const toDate = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
export const toKey = date => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
export const addDays = (key, n) => { const d = toDate(key); d.setDate(d.getDate() + n); return toKey(d); };
export const monthOf = key => key.slice(0, 7);
export const mondayOf = key => addDays(key, -((toDate(key).getDay() + 6) % 7));
export const shiftMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
export const monthLabel = ym => { const [y, m] = ym.split('-').map(Number); return `${y}年${m}月`; };
export const shortDate = key => { const d = toDate(key); return `${d.getMonth() + 1}/${d.getDate()}`; };

/* カレンダーに出す日（月曜はじまり。その月の1日をふくむ週から、月末をふくむ週まで） */
export function monthGrid(ym) {
  const first = `${ym}-01`;
  const lastDate = toDate(first); lastDate.setMonth(lastDate.getMonth() + 1); lastDate.setDate(0);
  const start = mondayOf(first);
  const end = addDays(mondayOf(toKey(lastDate)), 6);
  const days = [];
  for (let k = start; k <= end; k = addDays(k, 1)) days.push(k);
  return days;
}

/* 読む利用予定の週（月曜の日付）。前後の日を見て「来る日・帰る日」を決めるので、前後1週ずつ多く読む */
export function weeksToRead(ym) {
  const days = monthGrid(ym);
  const out = [];
  for (let k = addDays(days[0], -7); k <= days[days.length - 1]; k = addDays(k, 7)) out.push(k);
  out.push(addDays(out[out.length - 1], 7));
  return out;
}

/* ---------- 時刻 ---------- */
export function normTime(t) {
  const m = /^(\d{1,2})[:：](\d{2})/.exec(String(t || '').trim());
  return m ? `${Number(m[1])}:${m[2]}` : '';
}
export const minutesOf = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const byTime = (a, b) => (minutesOf(a.time) ?? 9999) - (minutesOf(b.time) ?? 9999);

/* ---------- 利用予定をまとめる ---------- */
/* files＝週ごとの利用予定（無い週は null）。返すのは 日付 → その日に泊まる人。
   読めていない日（ファイルが無い・来月のシートがまだ無い）は入れない */
/* 先の月の予定表では、お名前が決まる前の枠に「確定」「待ち」とだけ書いてある。人ではないので読まない */
const HOLD = /^(確定|待ち|キャンセル待ち|仮|仮予約|未定)$/;
export function mergeAttendance(files) {
  const days = new Map();
  (files || []).forEach(f => {
    if (!f || !f.weekStart || !f.days) return;
    const missing = new Set(f.missing || []);
    for (let i = 1; i <= 7; i++) {
      const key = addDays(f.weekStart, i - 1);
      if (missing.has(key) || !Array.isArray(f.days[i])) continue;
      days.set(key, f.days[i].filter(e => e && e.name && !e.absent && !HOLD.test(String(e.name).trim())).map(e => ({
        id: String(e.name),
        name: String(e.family || e.name),
        memo: String(e.memo || ''),
        out: !!e.out, ret: !!e.ret,
        room: Number(e.room) || 0,
        note: String(e.note || '')      /* 予定表の名前の段に書いてあったメモ（「1便」「9時迎え」など） */
      })));
    }
  });
  return days;
}

/* その日ごとに、来る人（m）・帰る人（s）・連泊の途中の人（stay）を決める。
   - 予定表に「迎」とあれば来る日、「送」とあれば帰る日（どちらも当社の車）
   - 前の日にいなければ来る日、次の日にいなければ帰る日（予定表が「なし」なら、当社は送迎しない＝無）
   - 前後の日がまだ読めていないときは、決めつけない（予定表の「迎」「送」だけを信じる） */
export function deriveDays(attendance, dateKeys) {
  const out = new Map();
  dateKeys.forEach(key => {
    const today = attendance.get(key);
    if (!today) { out.set(key, { known: false, legs: [], stays: [] }); return; }
    const prev = attendance.get(addDays(key, -1)), next = attendance.get(addDays(key, 1));
    const has = (list, id) => !!list && list.some(e => e.id === id);
    const legs = [], stays = [];
    today.forEach(e => {
      const arrive = e.ret || (!!prev && !has(prev, e.id));
      const leave = e.out || (!!next && !has(next, e.id));
      if (leave) legs.push({ date: key, id: e.id, name: e.name, k: 's', company: e.out, room: e.room, note: e.note });
      if (arrive) legs.push({ date: key, id: e.id, name: e.name, k: 'm', company: e.ret, room: e.room, note: e.note });
      if (!arrive && !leave) stays.push({ id: e.id, name: e.name, room: e.room });
    });
    out.set(key, { known: true, legs, stays });
  });
  return out;
}

/* 行の鍵は、予定表のお名前（id）で作る。画面に出す名前（name）は、あとから直せるので鍵にしない */
export const legKey = leg => leg.key || `${leg.date}|${leg.id || leg.name}|${leg.k}`;

/* ---------- 「いつもの値」：これまでの記録から、その人のいつもの行き先・時刻・だれが、を数える ---------- */
export function createUsual() {
  return { car: new Map(), none: new Map(), places: new Map(), whos: new Map(), drivers: new Map() };
}
const bump = (map, key, value) => {
  if (!value) return;
  if (!map.has(key)) map.set(key, new Map());
  const c = map.get(key);
  c.set(value, (c.get(value) || 0) + 1);
};
const top = counts => (counts ? [...counts.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]) : []);

export function addUsual(usual, { name, k, mode, time, place, who }) {
  const key = `${name}|${k}`;
  if (mode === 'car') {
    bump(usual.car, key + '|place', place);
    bump(usual.car, key + '|time', normTime(time));
    bump(usual.places, 'all', place);
  } else {
    bump(usual.none, key + '|who', who);
    bump(usual.none, key + '|time', normTime(time));
    bump(usual.whos, 'all', who);
  }
}

/* 保存してある月の表から数える */
export function addUsualFromDoc(usual, doc) {
  if (!doc) return;
  Object.entries(doc.legs || {}).forEach(([key, v]) => {
    const [, raw, k3] = key.split('|');
    const name = String((v && v.name) || raw || '').replace(/^\+/, '');
    const k = (v && v.k) || k3;
    if (name && (k === 's' || k === 'm') && v && (v.mode === 'car' || v.mode === 'none')) addUsual(usual, { name, k, mode: v.mode, time: v.time, place: v.place, who: v.who });
  });
  Object.values(doc.drivers || {}).forEach(d => [d && d.am, d && d.pm].forEach(x => driverNames(x).forEach(n => bump(usual.drivers, 'all', n))));
}

/* 連絡らんの「名前　だれが　時刻」を読む（前の送迎表では、送迎しない人を連絡らんに手で書いていた） */
export function readOldNote(note) {
  const m = /^(\S+?)様?\s+(\S+)\s+(\d{1,2}[:：]\d{2})/.exec(String(note || '').replace(/　/g, ' ').trim());
  if (!m) return null;
  return { name: m[1], who: whoFromText(m[2]), time: normTime(m[3]) };
}
export function whoFromText(text) {
  const t = String(text || '').replace(/(対応|送り|迎え|送迎)$/, '');
  if (/^(自分で|自立|自力|徒歩)/.test(t)) return '自立';
  if (/^(父|母|祖父|祖母|兄|姉|弟|妹|家族|両親)$/.test(t)) return t;
  return t ? '他：' + t : '';
}

/* 前の形の週の表（1週間・車ごと）から数える。午前（out）＝送、午後（ret）＝迎 */
export function addUsualFromWeek(usual, week) {
  if (!week || !week.days) return;
  Object.values(week.days).forEach(day => {
    Object.values((day && day.trips) || {}).forEach(trip => {
      [['out', 's'], ['ret', 'm']].forEach(([leg, k]) => {
        const t = (trip && trip[leg]) || {};
        driverNames(t.driver).forEach(n => bump(usual.drivers, 'all', n));
        (t.rows || []).forEach(r => { if (r && r.name) addUsual(usual, { name: r.name, k, mode: 'car', time: r.time, place: r.place || '自宅' }); });
      });
    });
    ((day && day.notes) || []).forEach(n => {
      const x = readOldNote(n);
      if (!x) return;
      const min = minutesOf(x.time);
      addUsual(usual, { name: x.name, k: min !== null && min < 12 * 60 ? 's' : 'm', mode: 'none', time: x.time, who: x.who });
    });
  });
}

/* 前の送迎表は名字（name）で、保存した月の表は予定表のお名前（id）で数えてある。両方を足して多い順に */
export const usualOf = (usual, leg, mode, field) => {
  const map = mode === 'car' ? usual.car : usual.none;
  const sum = new Map();
  [...new Set([leg.name, leg.id || leg.name, ...(leg.alias || [])])].forEach(n => {
    (map.get(`${n}|${leg.k}|${field}`) || new Map()).forEach((c, v) => sum.set(v, (sum.get(v) || 0) + c));
  });
  return top(sum);
};
export const allPlaces = usual => top(usual.places.get('all'));
export const allWhos = usual => top(usual.whos.get('all'));
export const allDrivers = usual => top(usual.drivers.get('all'));

/* よく使う人：手で足すときに選ぶ一覧（多い順）。
   利用予定に来た回数（連泊は1回）と、前の送迎表・保存した月の表に出た回数を足す。
   名字だけの記録とフルネームの記録は、あてはまる人が1人だけなら同じ人としてまとめる（alias に別の書きかたを残す）。
   返すのは [{ id（予定表のお名前）, name（表に出す名前）, count, alias }]。同じ名字の人が2人いるときは、予定表のお名前で出す */
const plainName = t => String(t || '').replace(/^[①-⑳+＋]+/, '').replace(/[\s　]+/g, '');
const notPerson = n => !n || /学校|姉弟|兄弟|姉妹|支援|作業|未定/.test(n);   /* 予定表・前の表の、人の名前でない書きこみ */
export function frequentPeople({ attendance, usual, names = {} }) {
  const people = new Map();
  (attendance || new Map()).forEach((list, key) => {
    const prev = attendance.get(addDays(key, -1));
    list.forEach(e => {
      const id = plainName(e.id);
      if (notPerson(id)) return;
      if (!people.has(id)) people.set(id, { id, name: names[e.id] || plainName(e.name), family: plainName(e.name), count: 0, alias: [e.id] });
      if (!prev || !prev.some(x => plainName(x.id) === id)) people.get(id).count++;
    });
  });
  const past = new Map();
  [usual.car, usual.none].forEach(map => map.forEach((counts, key) => {
    const [name, , field] = key.split('|');
    if (field !== 'time' || notPerson(plainName(name))) return;
    past.set(plainName(name), (past.get(plainName(name)) || 0) + [...counts.values()].reduce((a, b) => a + b, 0));
  }));
  const only = test => { const hit = [...people.values()].filter(test); return hit.length === 1 ? hit[0] : null; };
  [...past].sort((a, b) => b[0].length - a[0].length).forEach(([name, count]) => {
    const hit = people.get(name) || only(p => p.name === name || p.family === name) || only(p => p.id.startsWith(name));
    if (hit) { hit.count += count; hit.alias.push(name); } else people.set(name, { id: name, name, family: name, count, alias: [name] });
  });
  /* 名字だけで載っている人と、フルネームで載っている人が1人ずつなら、まとめる */
  [...people.values()].forEach(p => {
    const full = only(q => q !== p && q.id.length > p.id.length && q.id.startsWith(p.id));
    if (!full || p.id !== p.family) return;
    people.set(full.id, { ...full, name: names[full.id] || p.name, family: p.family, count: full.count + p.count, alias: [...new Set([...full.alias, ...p.alias, p.id, full.id])] });
    people.delete(p.id);
  });
  const list = [...people.values()].filter(p => p.name);
  const same = n => list.filter(p => p.name === n).length > 1;
  return list.map(p => ({ id: p.id, name: same(p.name) ? p.id : p.name, count: p.count, alias: p.alias }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja'));
}

/* 前の送迎表の運転手らんは「1森・2川口」「森・日中支援」のように書いてある。スタッフの名前だけを1人ずつ取り出す */
export function driverNames(text) {
  return String(text || '').split(/[・、,，\/／\s　&＆+＋→]+/)
    .map(t => t.replace(/^[0-9０-９①-⑨]+(便|号車?)?/, '').replace(/[0-9０-９]+$/, '').replace(/(さん|様)$/, '').trim())
    .filter(t => t && t.length <= 5 && !/支援|送迎|日中|姉弟|兄弟|未定|なし|休|[-－ー?？]/.test(t));
}

/* 予定表のメモ「9時迎え」「7:30迎え」から時刻を読む。午前の行には午前の時刻だけ、午後の行には午後の時刻だけ */
export function timeFromNote(note, k) {
  const m = /(\d{1,2})(?:[:：](\d{2})|時(?:(\d{1,2})分|半)?)/.exec(String(note || ''));
  if (!m) return '';
  const min = m[2] || (m[3] ? m[3].padStart(2, '0') : (/時半/.test(m[0]) ? '30' : '00'));
  const h = Number(m[1]);
  if (h > 23 || (k === 's') !== (h < 12)) return '';
  return `${h}:${min}`;
}

/* ---------- 1行ぶんの中身を決める（保存してあればそれ、無ければ いつもの値） ---------- */
/* mode：car＝当社の車（送・迎）／none＝無／stay＝泊／off＝この日は出さない（手で消した）。
   k：s＝送り（帰る日）／m＝迎え（来る日）／t＝連泊の途中。時刻の午前・午後とは関係ない。手で 送⇔迎 を変えたときは、保存した k が勝つ */
export function resolveLeg(leg, doc, usual) {
  const key = legKey(leg);
  const saved = doc && doc.legs && doc.legs[key];
  if (saved) {
    const k = saved.k === 's' || saved.k === 'm' ? saved.k : leg.k;
    return { ...leg, key, k, mode: saved.mode, time: normTime(saved.time), place: String(saved.place || ''), who: String(saved.who || ''), saved: true };
  }
  if (leg.k === 't') return { ...leg, key, mode: 'stay', time: '', place: '', who: '', saved: false };
  leg = { ...leg, key };
  const mode = leg.company ? 'car' : 'none';
  return {
    ...leg, mode,
    time: usualOf(usual, leg, mode, 'time')[0] || timeFromNote(leg.note, leg.k) || '',
    place: mode === 'car' ? (usualOf(usual, leg, 'car', 'place')[0] || '') : '',
    who: mode === 'none' ? (usualOf(usual, leg, 'none', 'who')[0] || '') : '',
    saved: false
  };
}

/* カレンダーに出す形：日付 → { known, am:[…], pm:[…], stays:[…] }（am・pm は時刻順） */
export function buildMonth({ ym, attendance, doc, usual }) {
  const keys = monthGrid(ym);
  const derived = deriveDays(attendance, keys);
  const names = (doc && doc.names) || {};
  const shown = x => (names[x.id] ? { ...x, name: names[x.id] } : x);   /* 画面で直した「表示する名前」 */
  const days = new Map();
  keys.forEach(key => {
    const d = derived.get(key);
    /* 利用予定から決まった行（送・迎・泊）＋ 手で足した行。どれも、保存した中身で 送・迎・無・泊・消す を変えられる */
    const items = [
      ...d.legs,
      ...d.stays.map(s => ({ ...s, date: key, k: 't', company: false })),
      ...(d.known ? manualLegs(doc, key) : [])
    ].map(x => resolveLeg(shown(x), doc, usual));
    const legs = items.filter(l => l.mode === 'car' || l.mode === 'none');
    days.set(key, {
      known: d.known,
      inMonth: monthOf(key) === ym,
      am: legs.filter(l => l.k === 's').sort(byTime),
      pm: legs.filter(l => l.k === 'm').sort(byTime),
      stays: items.filter(l => l.mode === 'stay').sort((a, b) => (a.room || 9) - (b.room || 9)),
      off: items.filter(l => l.mode === 'off').map(legKey)
    });
  });
  return { ym, keys, days };
}

/* 手で足した行（鍵は「日付|+名前|しるし」） */
function manualLegs(doc, date) {
  return Object.entries((doc && doc.legs) || {})
    .filter(([key, v]) => v && v.manual && key.startsWith(date + '|'))
    .map(([key, v]) => {
      const id = key.split('|')[1];
      return { key, date, id, name: v.name || id.replace(/^\+/, ''), k: v.k === 's' ? 's' : 'm', company: v.mode === 'car', room: 0, note: '', manual: true };
    });
}

/* 無の横に出す字：家族はそのまま（母・父…）、他の事業所は「他」、自立は「自立」 */
export const whoShort = who => (String(who || '').startsWith('他') ? '他' : String(who || ''));
/* 「他：○○」の ○○（送り迎えをする事業所の名前）。無ければ空 */
export const whoPlace = who => { const m = /^他[：:]\s*(.+)$/.exec(String(who || '')); return m ? m[1].trim() : ''; };

/* 印刷のための、週ごとの行数（日付の行＋送・迎・無の行＋泊）。1日に 送5人＋迎5人 の10行まである。
   lines＝週ごとのいちばん多い日の行数（少なくとも3）、fontPt＝A4よこ1枚に収まる字の大きさ（大きくても8pt） */
export function printPlan(month, { heightMm = 172, maxPt = 8, minPt = 5 } = {}) {
  const lines = [];
  for (let i = 0; i < month.keys.length; i += 7) {
    let most = 3;
    month.keys.slice(i, i + 7).forEach(key => {
      const d = month.days.get(key);
      if (!d || !d.inMonth) return;
      const legs = d.am.length + d.pm.length;
      /* すきま（0.75行ぶん）：送と迎の間、送迎の行と泊の間 */
      const gaps = (d.am.length && d.pm.length ? 0.75 : 0) + (legs && d.stays.length ? 0.75 : 0);
      most = Math.max(most, 1 + legs + d.stays.length + gaps);
    });
    lines.push(most);
  }
  const total = lines.reduce((a, b) => a + b, 0);
  const room = heightMm - 5 - lines.length * 1.6;          /* 曜日の行と、ますの上下のすきまを引く */
  const fit = room / (total * 0.3528 * 1.25);              /* 1pt＝0.3528mm、行の高さは字の1.25倍 */
  const fontPt = Math.max(minPt, Math.min(maxPt, Math.floor(fit * 10) / 10));
  return { lines, fontPt, fits: fit >= minPt };
}

/* ---------- 保存する形 ---------- */
const MODES = ['car', 'none', 'stay', 'off'];
function legShape(v) {
  const out = { mode: MODES.includes(v.mode) ? v.mode : 'car', time: normTime(v.time), place: String(v.place || ''), who: String(v.who || '') };
  if (v.k === 's' || v.k === 'm') out.k = v.k;
  if (v.manual) { out.manual = true; out.name = String(v.name || '').slice(0, 12); }
  return out;
}
export function emptyDoc(facilityId, ym) {
  return { schemaVersion: SCHEMA_VERSION, facilityId, month: ym, legs: {}, drivers: {}, names: {} };
}
export function normalizeDoc(raw, { facilityId, ym }) {
  const doc = emptyDoc((raw && raw.facilityId) || facilityId, ym);
  Object.entries((raw && raw.legs) || {}).forEach(([key, v]) => {
    if (!v || typeof v !== 'object' || key.split('|').length !== 3) return;
    doc.legs[key] = legShape(v);
  });
  Object.entries((raw && raw.drivers) || {}).forEach(([key, v]) => {
    if (v && typeof v === 'object') doc.drivers[key] = { am: String(v.am || ''), pm: String(v.pm || '') };
  });
  Object.entries((raw && raw.names) || {}).forEach(([id, v]) => { if (v && typeof v === 'string') doc.names[id] = v.trim().slice(0, 12); });
  if (raw && raw.updatedAt) doc.updatedAt = raw.updatedAt;
  if (raw && raw.updatedBy) doc.updatedBy = raw.updatedBy;
  return doc;
}

/* いま見えている行を、ぜんぶ保存する形に写す（いつもの値で出ていた行も、保存した時点で固定する）。
   その月の日だけ。利用予定から消えた人の行は捨てる。まだ読めていない日の行は、消さずに残す */
export function docForSave(doc, month) {
  const next = { ...emptyDoc(doc.facilityId, month.ym), drivers: {}, names: { ...(doc.names || {}) } };
  Object.entries(doc.legs).forEach(([key, v]) => {
    const day = month.days.get(key.split('|')[0]);
    if (day && day.inMonth && !day.known) next.legs[key] = v;
  });
  month.days.forEach((day, key) => {
    if (!day.inMonth) return;
    [...day.am, ...day.pm].forEach(l => {
      const key = legKey(l);
      const v = { mode: l.mode, time: l.time, place: l.mode === 'car' ? l.place : '', who: l.mode === 'none' ? l.who : '' };
      if (l.k !== key.split('|')[2] || l.manual) v.k = l.k;          /* 送⇔迎 を変えた行・手で足した行だけ */
      if (l.manual) { v.manual = true; v.name = l.name; }
      next.legs[key] = v;
    });
    /* 手で 泊 にした行・消した行も、残す（連泊の途中の 泊 は、何もしていなければ書かない） */
    day.stays.forEach(l => { if (l.saved) next.legs[legKey(l)] = { mode: 'stay', time: '', place: '', who: '' }; });
    (day.off || []).forEach(key => { next.legs[key] = { mode: 'off', time: '', place: '', who: '' }; });
    const d = doc.drivers[key];
    if (d && (d.am || d.pm)) next.drivers[key] = { am: d.am || '', pm: d.pm || '' };
  });
  return next;
}

/* ---------- ⚠ 注意 ---------- */
/* savedDoc＝最後に保存したときの形（まだ保存したことが無ければ null）。
   返すのは [{ date, text, keys:[行のしるし…] }]。印刷には出さない */
export function checkMonth(month, { seats = DEFAULT_SEATS, savedDoc = null } = {}) {
  const out = [];
  const half = { s: '送り', m: '迎え' };
  const label = l => `${l.name}様（${l.mode === 'car' ? (l.k === 's' ? '送' : '迎') : '無'}）`;
  let noTime = 0;
  month.days.forEach((day, date) => {
    if (!day.inMonth || !day.known) return;
    const d = shortDate(date);
    [['s', day.am], ['m', day.pm]].forEach(([k, legs]) => {
      const cars = legs.filter(l => l.mode === 'car');
      /* 1. 定員 */
      if (seats && cars.length > seats) out.push({ date, text: `${d} ${half[k]}：送迎車に${cars.length}人（定員${seats}人）`, keys: cars.map(legKey) });
      /* 2. 同じ時刻に、別の場所 */
      const byT = new Map();
      cars.forEach(l => { if (l.time && l.place) { if (!byT.has(l.time)) byT.set(l.time, []); byT.get(l.time).push(l); } });
      byT.forEach((list, time) => {
        const places = [...new Set(list.map(l => l.place))];
        if (places.length > 1) out.push({ date, text: `${d} ${half[k]} ${time}：同じ時刻に別の場所が重なっています（${places.join('・')}）`, keys: list.map(legKey) });
      });
      legs.forEach(l => { if (!l.time) noTime++; });
    });
    /* 3. 同じ部屋で、前の人が出る前に次の人が着く */
    day.am.forEach(a => {
      if (!a.room) return;
      day.pm.filter(p => p.room === a.room && p.id !== a.id).forEach(p => {
        const out1 = minutesOf(a.time), in1 = minutesOf(p.time);
        if (out1 !== null && in1 !== null && in1 <= out1) out.push({ date, text: `${d} 部屋${a.room}：${a.name}様が出る（${a.time}）前に、${p.name}様が着きます（${p.time}）`, keys: [legKey(a), legKey(p)] });
      });
    });
    /* 4. 保存したあとで、利用予定表が変わった */
    if (savedDoc) {
      const now = new Set([...day.am, ...day.pm, ...day.stays].map(legKey).concat(day.off || []));
      [...day.am, ...day.pm].forEach(l => { if (!l.saved) out.push({ date, text: `${d} ${label(l)}：利用予定表に新しく入りました。時刻を確かめてください`, keys: [legKey(l)], kind: 'new' }); });
      Object.keys(savedDoc.legs).forEach(key => {
        const [kd, name, k] = key.split('|');
        const v = savedDoc.legs[key];
        if (kd === date && !now.has(key) && !(v && v.manual) && k !== 't') out.push({ date, text: `${d} ${name}様（${k === 's' ? '送り' : '迎え'}）：利用予定表から消えました`, keys: [], kind: 'gone' });
      });
    }
  });
  if (noTime) out.push({ date: '', text: `時刻がまだ入っていない行が ${noTime} あります（--:-- の行）`, keys: [], kind: 'notime' });
  return out;
}
