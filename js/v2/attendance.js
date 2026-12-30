/* ============================================================
   利用予定（「利用記録兼シフト」から読みとったもの）と、送迎表を照らしあわせる

   利用予定のファイルは、毎週月曜の朝にデータ用リポジトリへ自動で入る
   （tools/import_attendance.py）。1週＝1ファイルで、曜日ごとに
   「その日に利用する人」と、送迎のメモ（利松迎え・送り無 など）が入っている。

   ここでは 2つのことをする：
   - 下書きを利用予定に合わせる（予定の無い人をはずし、予定のある人を足す）
   - 表と利用予定の食いちがいを見つけて知らせる
   画面はさわらない（test/ からそのまま呼べる）。
   ============================================================ */

import { DAY_NUMBERS, DAY_NAMES, LEGS, LEG_NAMES, personKey, normText, clone, vanByName, isFull, driverNames } from './model.js';

/* その日に利用する人の一覧：名字 → { out, ret, outPlace, retPlace, memo } */
export function expectedOn(attendance, day) {
  const map = new Map();
  const list = (attendance && attendance.days && attendance.days[day]) || [];
  list.forEach(e => {
    if (!e || e.absent) return;
    map.set(personKey(e.family || String(e.name || '').split(/\s+/)[0]), e);
  });
  return map;
}

export function hasAttendance(attendance) {
  return !!attendance && DAY_NUMBERS.some(d => expectedOn(attendance, d).size > 0);
}

/*
  利用予定が「まだ分からない」曜日（1〜6）。
  月をまたぐ週で、来月のシートがまだ Excel に無いと、その日の日付が missing に入る。
  その日は「だれも来ない」ではないので、はずしたり知らせたりしない。
*/
const dayNumber = iso => {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  return y && m && d ? Date.UTC(y, m - 1, d) / 86400000 : NaN;
};
export function unknownDays(attendance) {
  const out = new Set();
  const start = dayNumber(attendance && attendance.weekStart);
  ((attendance && attendance.missing) || []).forEach(iso => {
    const diff = dayNumber(iso) - start;
    if (diff >= 0 && diff < 7) out.add(diff + 1);   // 7＝日曜（日曜も送迎がある事業所だけ使う）
  });
  return out;
}

function ridersOn(week, day, leg) {
  const map = new Map();
  week.vans.forEach(v => week.days[day].trips[v.id][leg].rows.forEach(r => map.set(personKey(r.name), { van: v, row: r })));
  return map;
}

/*
  連絡らんに「○○様送迎なし」「○○様送りなし」と書いてあれば、その便は乗らなくてよい。
  （利用はするが送迎はしない方がいる。毎週書いてある連絡は下書きに引きつがれる）
*/
export function excusedByNote(notes, name, leg) {
  /* 便の呼び名は事業所で変わる（八幡が丘は午前＝送り出し・午後＝迎え） */
  const label = LEG_NAMES[leg];
  const word = label === '迎え' ? '迎え?' : label === '送り' ? '送り?' : label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${name}(様|さん)?(は)?(送迎|${word})(なし|無し?)`);
  return (notes || []).some(n => re.test(normText(n)));
}

const placeOf = (entry, leg) => (leg === 'out' ? entry.outPlace : entry.retPlace) || null;
const wants = (entry, leg) => (leg === 'out' ? entry.out !== false : entry.ret !== false);

/* これまでの表から、その人がいちばん最近どの車に乗っていたかをさがす。同じ曜日を先に見る */
function lastRide(history, name, day, leg, place) {
  const days = [day, ...DAY_NUMBERS.filter(d => d !== day)];
  let fallback = null;
  for (const d of days) {
    for (const w of history || []) {
      const hit = ridersOn(w, d, leg).get(name);
      if (!hit) continue;
      /* 乗る場所が指定されているときは、同じ場所から乗った回を優先する */
      if (!place || normText(hit.row.place) === normText(place)) return hit;
      fallback = fallback || hit;
    }
  }
  return fallback;
}

/*
  運転手をえらぶボタンにならべる名字（2026-12-30 田中さんの希望）。
  利用予定と同じ Excel の、職員の表の名字（staff）をそのまま使う。
  staff が無い週（まだ読んでいない・前に読んだ）は、これまでの運転手らんから、
  「森(川口)」「○○クリーニング 森」のような書きこみを落として名字だけにする。
*/
export function driverChoices(attendance, pastDrivers) {
  const staff = attendance && Array.isArray(attendance.staff) ? attendance.staff.map(String).filter(Boolean) : [];
  if (staff.length) return staff;
  const out = [];
  (pastDrivers || []).forEach(text => {
    const { main } = driverNames(text);
    if (main.length === 1 && main[0] !== '未定' && !out.includes(main[0])) out.push(main[0]);
  });
  return out;
}

/*
  下書きに写ってきた運転手のうち、対象外の人（staffSkip：退職した人など）を空らんにする（2026-12-30）。
  だれに代えるかはアプリには分からないので、人がえらぶ。新しい下書きだけに使い、保存ずみの表はさわらない。
  返すもの：{ week, cleared: 空らんにした便の数, names: 空らんにした人 }
*/
export function clearSkippedDrivers(source, attendance) {
  const skip = new Set(((attendance && attendance.staffSkip) || []).map(personKey));
  const week = clone(source), names = [];
  let cleared = 0;
  if (skip.size) DAY_NUMBERS.forEach(day => week.vans.forEach(v => LEGS.forEach(leg => {
    const trip = week.days[day].trips[v.id][leg];
    const hit = driverNames(trip.driver).main.find(n => skip.has(n));
    if (!hit) return;
    trip.driver = '';
    if (!names.includes(hit)) names.push(hit);
    if (trip.rows.length) cleared++;
  })));
  return { week, cleared, names };
}

/*
  方面（2026-12-30）。利用予定のファイルの areas に { 名字: "広島市西区 己斐本町" } の形で入っている
  （住所の一覧から、月曜の取りこみが町名までを写す。番地は持たない）。
  乗る場所が書いてある札（利松・ぴいす など、自宅でない所）は、その場所を方面とする。
  返すもの：{ city, town }。分からなければ null。
*/
export function areaOf(areas, row) {
  const place = normText(row && row.place);
  if (place && place !== '自宅') return { city: '', town: '場所:' + place };
  const text = areas && areas[personKey(row && row.name)];
  if (!text) return null;
  const [city, ...rest] = String(text).trim().split(/\s+/);
  return { city, town: city + ' ' + rest.join(' ') };
}

const cityOfRow = (areas, row) => { const a = areaOf(areas, row); return a && a.city ? a.city : ''; };

/* これまでの表で、同じ便になったことのある「市区の組み合わせ」 */
function seenCityPairs(past, areas) {
  const seen = new Set();
  past.forEach(w => DAY_NUMBERS.forEach(d => LEGS.forEach(leg => w.vans.forEach(v => {
    const cities = [...new Set(w.days[d].trips[v.id][leg].rows.map(r => cityOfRow(areas, r)).filter(Boolean))];
    cities.forEach(a => cities.forEach(b => seen.add(a + '|' + b)));
  }))));
  return seen;
}

/*
  その便の中に、これまで同じ便になったことのない「市区の組み合わせ」があれば知らせる。
  例：廿日市市の人と、広島市南区の人が同じ便（この8週間、その組み合わせの便は無かった）。
  方面が分かっている人どうしだけを見る。過去の表が少ないときは言わない。
*/
export function checkAreas(week, history, areas) {
  const warnings = [];
  const past = (history || []).slice(0, LOOK_WEEKS);
  if (!areas || past.length < TOGETHER_MIN_WEEKS) return warnings;
  const cityOf = row => cityOfRow(areas, row);
  const seen = seenCityPairs(past, areas);
  DAY_NUMBERS.forEach(day => LEGS.forEach(leg => week.vans.forEach(v => {
    const rows = week.days[day].trips[v.id][leg].rows.map(r => ({ name: personKey(r.name), city: cityOf(r) })).filter(x => x.city);
    const told = new Set();
    rows.forEach(a => rows.forEach(b => {
      if (a.city >= b.city || seen.has(a.city + '|' + b.city) || told.has(a.city + '|' + b.city)) return;
      told.add(a.city + '|' + b.city);
      const side = c => rows.filter(x => x.city === c).map(x => x.name + '様').join('・');
      warnings.push({ day, leg, vanId: v.id, kind: 'area', text: `${DAY_NAMES[day]}曜の${LEG_NAMES[leg]}（${v.name}）：${a.city}（${side(a.city)}）と ${b.city}（${side(b.city)}）が同じ便です。この${past.length}週間、この組み合わせの便はありませんでした` });
    }));
  })));
  return warnings;
}

/*
  足す人を、どの車に乗せるかを選ぶ（2026-12-29）。
  前は「その人が最後に乗った車」だけで決めていたので、方面のちがう人と同じ便になることがあった。
  いまは、これまでの表から 2つを点にして、いちばん点の高い車にする：
    - その人自身が、その車に乗った回数
    - その人と「いっしょの便だった人」が、今週その車に乗っている回数（いっしょに乗る人＝同じ方面とみる）
  同じ曜日は重く、新しい週ほど重く数える。満席の車は選ばない。
  返すもの：{ van, hit }（hit＝時刻や場所の手本にする、これまでの乗りかた）。決められなければ null。
*/
const SELF_POINT = 1, TOGETHER_POINT = 2, SAME_DAY = 3, LOOK_WEEKS = 8, TOGETHER_MIN_WEEKS = 4;
const SAME_TOWN_POINT = 20, SAME_CITY_POINT = 5;
export function chooseVan(week, history, name, day, leg, place, tune) {
  const t = { self: SELF_POINT, together: TOGETHER_POINT, sameDay: SAME_DAY, town: SAME_TOWN_POINT, city: SAME_CITY_POINT, areas: null, ...(tune || {}) };
  const hit = lastRide(history, name, day, leg, place);
  if (!hit) return null;
  const now = ridersOn(week, day, leg);
  const points = new Map();
  const add = (vanName, n) => { const k = normText(vanName); points.set(k, (points.get(k) || 0) + n); };
  (history || []).slice(0, LOOK_WEEKS).forEach((w, i) => {
    const fresh = LOOK_WEEKS - i;
    DAY_NUMBERS.forEach(d => {
      const riders = ridersOn(w, d, leg);
      const me = riders.get(name);
      if (!me) return;
      const weight = fresh * (d === day ? t.sameDay : 1);
      add(me.van.name, t.self * weight);
      riders.forEach((other, key) => {
        if (key === name || other.van.id !== me.van.id) return;
        const here = now.get(key);
        if (here) add(here.van.name, t.together * weight);
      });
    });
  });
  /* 方面（住所の町名）が分かっていれば、同じ町・同じ市区の人が今週いる車に点を足す */
  const mine = areaOf(t.areas, { name, place: place || hit.row.place });
  if (mine) now.forEach(other => {
    const a = areaOf(t.areas, other.row);
    if (!a) return;
    if (a.town === mine.town) add(other.van.name, t.town);
    else if (a.city && a.city === mine.city) add(other.van.name, t.city);
  });
  /* これまで同じ便になったことのない市区の組み合わせ（例：廿日市市と西区）になる車は選ばない。
     そういう車しか無ければ、決めずに人にまかせる（「乗せる車が決まらない人」に出る） */
  const past = (history || []).slice(0, LOOK_WEEKS);
  const seen = mine && mine.city && past.length >= TOGETHER_MIN_WEEKS ? seenCityPairs(past, t.areas) : null;
  const strange = v => !!seen && week.days[day].trips[v.id][leg].rows.some(r => { const c = cityOfRow(t.areas, r); return c && !seen.has(mine.city + '|' + c); });
  const order = week.vans
    .map(v => ({ van: v, point: points.get(normText(v.name)) || 0 }))
    .filter(x => x.point > 0 && !isFull(week, x.van.id, day, leg) && !strange(x.van))
    .sort((a, b) => b.point - a.point);
  if (order.length) return { van: order[0].van, hit };
  const van = vanByName(week, hit.van.name);
  return van && !isFull(week, van.id, day, leg) && !strange(van) ? { van, hit } : null;
}

/*
  その便の中で、これまで一度もいっしょになっていない組をさがす（自動で足した人・戻した人だけ）。
  住所のデータは持っていないので、「いっしょに乗ったことが無い」を、方面がちがうかもしれない合図にする。
*/
export function checkTogether(week, history) {
  const warnings = [];
  const past = (history || []).slice(0, LOOK_WEEKS);
  if (past.length < TOGETHER_MIN_WEEKS) return warnings;      /* 材料が少ないと、ふつうの組まで「はじめて」になる */
  const met = new Set(), known = new Set();
  past.forEach(w => DAY_NUMBERS.forEach(d => LEGS.forEach(leg => {
    const byVan = new Map();
    ridersOn(w, d, leg).forEach((hit, key) => { known.add(key); byVan.set(hit.van.id, [...(byVan.get(hit.van.id) || []), key]); });
    byVan.forEach(list => list.forEach(a => list.forEach(b => { if (a !== b) met.add(a + '|' + b); })));
  })));
  DAY_NUMBERS.forEach(day => LEGS.forEach(leg => week.vans.forEach(v => {
    const rows = week.days[day].trips[v.id][leg].rows;
    rows.forEach(r => {
      if (r.flag !== 'planned' && r.flag !== 'restored') return;
      const me = personKey(r.name);
      if (!known.has(me)) return;      /* はじめての人は、くらべる材料が無い */
      const strangers = rows.map(x => personKey(x.name)).filter(o => o !== me && known.has(o) && !met.has(me + '|' + o));
      if (strangers.length) warnings.push({ day, leg, vanId: v.id, name: me, kind: 'together', text: `${DAY_NAMES[day]}曜の${LEG_NAMES[leg]}（${v.name}）：${me}様は、${strangers.map(n => n + '様').join('・')}と、この${past.length}週間いっしょの便になったことがありません。方面が合っているか見てください` });
    });
  })));
  return warnings;
}

/*
  下書きを利用予定に合わせる。
  - 予定の無い人は表からはずす
  - 予定があるのに表にいない人は、これまで乗っていた車へ足す（flag: 'planned'）
  - 乗る場所のメモ（利松迎え など）があれば、その場所に直す
  - 「休み」や、読みとれなかったメモは連絡らんへ足す
  乗せる車が分からない人は unplaced に入れて返す（表には足さない）。
*/
export function applyAttendance(source, attendance, history, tune) {
  const week = clone(source);
  const removed = [], added = [], unplaced = [], moved = [];
  tune = { areas: attendance && attendance.areas, ...(tune || {}) };
  if (!hasAttendance(attendance)) return { week, removed, added, unplaced, moved, used: false };
  const unknown = unknownDays(attendance);

  DAY_NUMBERS.forEach(day => {
    if (unknown.has(day)) return;
    const expected = expectedOn(attendance, day);
    const notes = week.days[day].notes;
    const addNote = text => { if (!notes.some(n => normText(n) === normText(text))) notes.push(text); };

    LEGS.forEach(leg => {
      /* はずす */
      week.vans.forEach(v => {
        const trip = week.days[day].trips[v.id][leg];
        trip.rows = trip.rows.filter(r => {
          const e = expected.get(personKey(r.name));
          if (e && wants(e, leg)) return true;
          removed.push({ day, leg, name: personKey(r.name), van: v.name });
          return false;
        });
      });
      /* 足す・場所を直す */
      const now = ridersOn(week, day, leg);
      expected.forEach((e, name) => {
        if (!wants(e, leg)) return;
        const place = placeOf(e, leg);
        const here = now.get(name);
        if (!here && excusedByNote(notes, name, leg)) return;
        if (here) {
          if (place && normText(here.row.place) !== normText(place)) {
            here.row.place = place;
            here.row.flag = 'planned';
            moved.push({ day, leg, name, place });
          }
          return;
        }
        const pick = chooseVan(week, history, name, day, leg, place, tune);
        /* これまでの車が分からない・満席のときは、足さずに知らせる（どの車にするかは人が決める） */
        if (!pick) { unplaced.push({ day, leg, name }); return; }
        const { van, hit } = pick;
        const row = { name, place: place || hit.row.place || '', time: hit.row.time || '', flag: 'planned' };
        const rows = week.days[day].trips[van.id][leg].rows;
        const at = row.time ? rows.findIndex(r => r.time && r.time > row.time) : -1;
        rows.splice(at >= 0 ? at : rows.length, 0, row);
        added.push({ day, leg, name, van: van.name });
        now.set(name, { van, row });
      });
    });

    /* 連絡らん */
    ((attendance.days && attendance.days[day]) || []).forEach(e => {
      const name = personKey(e.family || '');
      if (!name) return;
      if (e.absent) { addNote(`${name}様休み`); return; }
      if (e.out === false && e.ret === false) addNote(`${name}様送迎なし`);
      else if (e.out === false) addNote(`${name}様迎えなし`);
      else if (e.ret === false) addNote(`${name}様送りなし`);
      (e.rest || []).forEach(text => addNote(`${name}様 ${text}`));
    });
  });
  return { week, removed, added, unplaced, moved, used: true };
}

/*
  月間予定表の活動を、連絡らんへ足す（2026-12-29）。
  利用予定のファイルの activities（曜日 → 活動のならび）に入っている。生産活動（内職）は、取りこむ道具の側ではずしてある。
  「【活動】クッキング」のように頭に【活動】を付け、緑の字にする。同じ文がもうあれば足さない。
*/
export const ACTIVITY_MARK = '【活動】';
export function applyActivities(source, attendance) {
  const week = clone(source);
  const added = [];
  const all = (attendance && attendance.activities) || {};
  DAY_NUMBERS.forEach(day => {
    (Array.isArray(all[day]) ? all[day] : []).forEach(text => {
      const note = ACTIVITY_MARK + String(text).trim();
      const d = week.days[day];
      if (note === ACTIVITY_MARK || d.notes.some(n => normText(n) === normText(note))) return;
      d.notes.push(note);
      d.noteColors = { ...(d.noteColors || {}), [note]: 'green' };
      added.push({ day, text: note });
    });
  });
  return { week, added };
}

/* 表と利用予定の食いちがい（止めはしない。知らせるだけ） */
export function checkAttendance(week, attendance) {
  const warnings = [];
  if (!hasAttendance(attendance)) return warnings;
  const unknown = unknownDays(attendance);
  DAY_NUMBERS.forEach(day => {
    if (unknown.has(day)) return;
    const expected = expectedOn(attendance, day);
    LEGS.forEach(leg => {
      const now = ridersOn(week, day, leg);
      const where = `${DAY_NAMES[day]}曜の${LEG_NAMES[leg]}`;
      expected.forEach((e, name) => {
        if (wants(e, leg) && !now.has(name) && !excusedByNote(week.days[day].notes, name, leg)) warnings.push({ day, leg, kind: 'missing', name, text: `${where}：${name}様は利用予定ですが、表にいません` });
      });
      now.forEach((hit, name) => {
        const e = expected.get(name);
        if (!e) warnings.push({ day, leg, vanId: hit.van.id, name, kind: 'extra', text: `${where}：${name}様は利用予定がありませんが、${hit.van.name}に乗っています` });
        else if (!wants(e, leg)) warnings.push({ day, leg, vanId: hit.van.id, name, kind: 'extra', text: `${where}：${name}様は「${LEG_NAMES[leg]}なし」の予定ですが、${hit.van.name}に乗っています` });
      });
    });
  });
  return warnings;
}

/* AI に見せる用の、文字だけの利用予定 */
export function attendanceToText(attendance) {
  if (!hasAttendance(attendance)) return '';
  const unknown = unknownDays(attendance);
  return DAY_NUMBERS.map(day => {
    if (unknown.has(day)) return `${DAY_NAMES[day]}曜 利用予定はまだ分かりません（来月のシートが未作成）`;
    const people = [...expectedOn(attendance, day).entries()].map(([name, e]) => {
      const tags = [e.out === false ? LEG_NAMES.out + 'なし' : '', e.ret === false ? LEG_NAMES.ret + 'なし' : '', e.outPlace ? e.outPlace + LEG_NAMES.out : '', e.retPlace ? e.retPlace + LEG_NAMES.ret : ''].filter(Boolean);
      return name + (tags.length ? `(${tags.join('・')})` : '');
    });
    return `${DAY_NAMES[day]}曜 ${people.length}人: ${people.join('、')}`;
  }).join('\n');
}
