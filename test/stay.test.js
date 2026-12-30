/* ショートステイの1か月の送迎表：利用予定 → 送・迎・無・泊、いつもの値、注意、保存の形 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/stay/model.js';

const e = (name, memo, room = 1) => ({ name, family: name, memo, out: memo.includes('送'), ret: memo.includes('迎'), room });
/* 12/7（月）の週：木〜土に 井上（迎→泊→送）と 山田（ずっと「なし」）が泊まる */
const WEEK = {
  weekStart: '2026-12-07',
  days: {
    1: [], 2: [], 3: [],
    4: [e('井上', '迎', 1), e('山田', 'なし', 2)],
    5: [e('井上', 'なし', 1), e('山田', 'なし', 2)],
    6: [e('井上', '送', 1), e('山田', 'なし', 2)],
    7: []
  }
};

test('日付：カレンダーは月曜はじまり。読む週は前後1週ずつ多い', () => {
  const days = S.monthGrid('2026-12');
  assert.equal(days[0], '2026-11-30');
  assert.equal(days[days.length - 1], '2027-01-03');
  assert.equal(days.length, 35);
  const weeks = S.weeksToRead('2026-12');
  assert.equal(weeks[0], '2026-11-23');
  assert.equal(weeks[weeks.length - 1], '2027-01-04');
  assert.equal(S.monthGrid('2027-05').length, 42, '6週になる月もある');
  assert.equal(S.shiftMonth('2026-12', 1), '2027-01');
});

test('利用予定から、来る日（迎・無）・帰る日（送・無）・連泊の途中（泊）を決める', () => {
  const att = S.mergeAttendance([WEEK]);
  const days = S.deriveDays(att, ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  assert.equal(days.get('2026-12-09').legs.length, 0);
  const thu = days.get('2026-12-10');
  assert.deepEqual(thu.legs.map(l => [l.name, l.k, l.company]), [['井上', 'm', true], ['山田', 'm', false]], '予定表が「なし」の来る日は、当社は迎えない');
  assert.equal(thu.stays.length, 0);
  const fri = days.get('2026-12-11');
  assert.deepEqual(fri.stays.map(s => s.name), ['井上', '山田'], '2泊3日の2日目は 泊');
  assert.equal(fri.legs.length, 0);
  const sat = days.get('2026-12-12');
  assert.deepEqual(sat.legs.map(l => [l.name, l.k, l.company]), [['井上', 's', true], ['山田', 's', false]]);
});

test('前後の日がまだ読めていないときは、来る日・帰る日と決めつけない', () => {
  const att = S.mergeAttendance([{ weekStart: '2026-12-07', days: { 1: [e('山田', 'なし')], 2: [e('山田', 'なし')], 3: [], 4: [], 5: [], 6: [], 7: [e('井上', 'なし')] } }]);
  const days = S.deriveDays(att, ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-13']);
  assert.equal(days.get('2026-12-06').known, false, 'ファイルが無い日は「まだ読めていない」');
  assert.deepEqual(days.get('2026-12-07').stays.map(s => s.name), ['山田'], '前の日が分からないので、泊として出す');
  assert.deepEqual(days.get('2026-12-08').legs.map(l => l.k), ['s'], '次の日にいないので、帰る日');
  assert.deepEqual(days.get('2026-12-13').legs.map(l => l.k), ['m'], '前の日にいないので来る日。次の日は分からないので、帰る日とはしない');
  const missing = S.mergeAttendance([{ weekStart: '2026-12-28', missing: ['2027-01-01'], days: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] } }]);
  assert.equal(missing.has('2027-01-01'), false, '来月のシートがまだ無い日は、読めていない日');
  assert.equal(missing.has('2026-12-31'), true);
});

test('いつもの値：前の送迎表（車の表と連絡らん）と、保存した月の表から数える', () => {
  const usual = S.createUsual();
  S.addUsualFromWeek(usual, { days: { 4: { notes: ['山田   父対応   16:00', '小林様　自分で　9:10', '岡田 ホームA 15:35'],
    trips: { v1: { out: { driver: '森本', rows: [{ name: '井上', place: 'ホームA', time: '08:50' }] }, ret: { driver: '川口', rows: [{ name: '井上', place: '', time: '15:30' }] } } } } } });
  const leg = k => ({ date: '2026-12-10', name: '井上', k });
  assert.deepEqual(S.usualOf(usual, leg('s'), 'car', 'place'), ['ホームA']);
  assert.deepEqual(S.usualOf(usual, leg('m'), 'car', 'place'), ['自宅'], '場所が空なら自宅');
  assert.deepEqual(S.usualOf(usual, leg('m'), 'car', 'time'), ['15:30']);
  assert.deepEqual(S.usualOf(usual, { name: '山田', k: 'm' }, 'none', 'who'), ['父']);
  assert.deepEqual(S.usualOf(usual, { name: '小林', k: 's' }, 'none', 'who'), ['自立'], '午前の時刻なら帰る日');
  assert.deepEqual(S.usualOf(usual, { name: '岡田', k: 'm' }, 'none', 'who'), ['他：ホームA']);
  assert.deepEqual(S.allDrivers(usual).sort(), ['川口', '森本']);
  assert.equal(S.whoShort('他：ホームA'), '他');
  assert.equal(S.whoShort('母'), '母');
  assert.equal(S.whoPlace('他：ホームA'), 'ホームA', '他の横に、事業所の名前も出す');
  assert.equal(S.whoPlace('母'), '');
  assert.equal(S.readOldNote('山田様休み'), null);
  assert.equal(S.timeFromNote('9時迎え', 's'), '9:00');
  assert.equal(S.timeFromNote('7:30迎え', 's'), '7:30');
  assert.equal(S.timeFromNote('9時迎え', 'm'), '', '午後の行に、午前の時刻は入れない');
  assert.equal(S.timeFromNote('1便', 's'), '');

  /* 保存していなければ いつもの値、保存してあればそれ */
  const att = S.mergeAttendance([WEEK]);
  const doc = S.emptyDoc('yahatagaoka', '2026-12');
  let month = S.buildMonth({ ym: '2026-12', attendance: att, doc, usual });
  const thu = month.days.get('2026-12-10');
  assert.deepEqual(thu.pm.map(l => [l.name, l.mode, l.time, l.place, l.who]), [['井上', 'car', '15:30', '自宅', ''], ['山田', 'none', '16:00', '', '父']]);
  doc.legs['2026-12-10|井上|m'] = { mode: 'none', time: '17:00', place: '', who: '母' };
  month = S.buildMonth({ ym: '2026-12', attendance: att, doc, usual });
  assert.deepEqual(month.days.get('2026-12-10').pm.map(l => [l.name, l.mode, l.time, l.who]), [['山田', 'none', '16:00', '父'], ['井上', 'none', '17:00', '母']], '時刻順にならぶ');
  assert.equal(month.days.get('2026-11-30').inMonth, false);
});

test('保存する形：見えている行をぜんぶ写す。利用予定から消えた人の行は捨てる', () => {
  const att = S.mergeAttendance([WEEK]);
  const usual = S.createUsual();
  const doc = S.normalizeDoc({ legs: { '2026-12-10|井上|m': { mode: 'car', time: '15:30', place: 'ホームA' }, '2026-12-10|高橋|m': { mode: 'car', time: '15:00', place: '自宅' }, '2026-12-25|高橋|m': { mode: 'car', time: '15:00', place: '自宅' }, 'こわれた': 1 },
    drivers: { '2026-12-10': { am: '', pm: '川口' }, '2026-12-11': { am: '', pm: '' } } }, { facilityId: 'yahatagaoka', ym: '2026-12' });
  assert.equal(Object.keys(doc.legs).length, 3);
  const month = S.buildMonth({ ym: '2026-12', attendance: att, doc, usual });
  const out = S.docForSave(doc, month);
  assert.deepEqual(Object.keys(out.legs).sort(), ['2026-12-10|井上|m', '2026-12-10|山田|m', '2026-12-12|井上|s', '2026-12-12|山田|s', '2026-12-25|高橋|m'].sort(), 'まだ読めていない日（12/25）の行は残す');
  assert.deepEqual(out.legs['2026-12-10|山田|m'], { mode: 'none', time: '', place: '', who: '' });
  assert.deepEqual(out.drivers, { '2026-12-10': { am: '', pm: '川口' } });
  assert.equal(out.month, '2026-12');
});

test('印刷：1日に 送5人＋迎5人 の10行があっても、A4よこ1枚に収まる字の大きさを出す', () => {
  const five = ['井上', '山田', '小林', '高橋', '藤井'], next = ['岡田', '中村', '藤本', '木下', '村上'];
  const wk = start => ({ weekStart: start, days: { 1: [], 2: [], 3: [], 4: five.map((n, i) => e(n, '迎', i + 1)),
    5: [...five.map((n, i) => e(n, '送', i + 1)), ...next.map((n, i) => e(n, '迎', i + 1))], 6: next.map((n, i) => e(n, '送', i + 1)), 7: [] } });
  const att = S.mergeAttendance(['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'].map(wk));
  const month = S.buildMonth({ ym: '2026-12', attendance: att, doc: S.emptyDoc('yahatagaoka', '2026-12'), usual: S.createUsual() });
  const fri = month.days.get('2026-12-11');
  assert.equal(fri.am.length + fri.pm.length, 10);
  const plan = S.printPlan(month);
  assert.deepEqual(plan.lines, [11.75, 11.75, 11.75, 11.75, 6], '日付の行＋10行＋午前と午後の間のすきま。最後の週は 12/31（木）の5人だけ');
  assert.ok(plan.fits && plan.fontPt >= 6.5 && plan.fontPt <= 8, String(plan.fontPt));
  const quiet = S.printPlan(S.buildMonth({ ym: '2026-12', attendance: new Map(), doc: S.emptyDoc('yahatagaoka', '2026-12'), usual: S.createUsual() }));
  assert.deepEqual([quiet.lines, quiet.fontPt], [[3, 3, 3, 3, 3], 8]);
});

test('手で直す：送・迎・無・泊を変える、行を消す、行を足す', () => {
  const att = S.mergeAttendance([WEEK]);
  const doc = S.emptyDoc('yahatagaoka', '2026-12');
  /* 12/10（木）井上が来る（迎）、12/11 は泊、12/12 に帰る（送） */
  doc.legs['2026-12-10|井上|m'] = { mode: 'none', time: '10:00', place: '', who: '母', k: 's' };     /* 迎 → 無（午前） */
  doc.legs['2026-12-11|井上|t'] = { mode: 'car', time: '9:30', place: '病院', who: '', k: 's' };   /* 泊の日に 送 を入れる */
  doc.legs['2026-12-12|山田|s'] = { mode: 'off' };                                                /* 行を消す */
  doc.legs['2026-12-12|井上|s'] = { mode: 'stay' };                                               /* 送 → 泊 */
  doc.legs['2026-12-12|+小林|x1'] = { mode: 'car', time: '16:00', place: '自宅', manual: true, name: '小林', k: 'm' };   /* 足す */
  const norm = S.normalizeDoc(doc, { facilityId: 'yahatagaoka', ym: '2026-12' });
  assert.deepEqual(norm.legs['2026-12-12|+小林|x1'], { mode: 'car', time: '16:00', place: '自宅', who: '', k: 'm', manual: true, name: '小林' });
  const month = S.buildMonth({ ym: '2026-12', attendance: att, doc: norm, usual: S.createUsual() });
  const thu = month.days.get('2026-12-10');
  assert.deepEqual(thu.am.map(l => [l.name, l.mode, l.who]), [['井上', 'none', '母']], '迎を 無（午前）にした');
  const fri = month.days.get('2026-12-11');
  assert.deepEqual(fri.am.map(l => [l.name, l.mode, l.place]), [['井上', 'car', '病院']]);
  assert.deepEqual(fri.stays.map(l => l.name), ['山田']);
  const sat = month.days.get('2026-12-12');
  assert.deepEqual(sat.am.map(l => l.name), [], '山田は消した、井上は泊にした');
  assert.deepEqual(sat.stays.map(l => l.name), ['井上']);
  assert.deepEqual(sat.pm.map(l => [l.name, l.time, l.manual]), [['小林', '16:00', true]]);
  assert.deepEqual(sat.off, ['2026-12-12|山田|s']);
  const out = S.docForSave(norm, month);
  assert.equal(out.legs['2026-12-12|山田|s'].mode, 'off', '消した行も保存に残す');
  assert.equal(out.legs['2026-12-12|井上|s'].mode, 'stay');
  assert.equal(out.legs['2026-12-10|井上|m'].k, 's');
  assert.equal(out.legs['2026-12-12|+小林|x1'].name, '小林');
  assert.equal(out.legs['2026-12-11|山田|t'], undefined, '何もしていない 泊 は書かない');
  const again = S.buildMonth({ ym: '2026-12', attendance: att, doc: S.normalizeDoc(out, { facilityId: 'yahatagaoka', ym: '2026-12' }), usual: S.createUsual() });
  assert.deepEqual(again.days.get('2026-12-12').pm.map(l => l.name), ['小林'], '保存して読み直しても同じ');
  const warn = S.checkMonth(again, { savedDoc: out });
  assert.ok(!warn.some(w => w.kind === 'gone' || w.kind === 'new'), warn.map(w => w.text).join('\n'));
});

test('運転手：前の送迎表の書き方から、スタッフの名前だけを1人ずつ取り出す', () => {
  assert.deepEqual(S.driverNames('1森・2川口'), ["森", "川口"]);
  assert.deepEqual(S.driverNames('森・日中支援'), ['森']);
  assert.deepEqual(S.driverNames('1川口・藤井姉弟・2川口'), ['川口', '川口']);
  assert.deepEqual(S.driverNames('－'), []);
  const usual = S.createUsual();
  S.addUsualFromWeek(usual, { days: { 1: { trips: { v: { out: { driver: '1森・2川口', rows: [] }, ret: { driver: '森・日中支援', rows: [] } } } } } });
  assert.deepEqual(S.allDrivers(usual), ['森', '川口']);
});

test('表に出す名前：名字が分からない人は、画面で直せる。行の鍵は予定表のお名前のまま', () => {
  const full = { name: '井上太郎', family: '井上太郎', memo: '迎', out: false, ret: true, room: 1 };
  const att = S.mergeAttendance([{ weekStart: '2026-12-07', days: { 1: [], 2: [], 3: [], 4: [full], 5: [{ ...full, memo: 'なし', ret: false }], 6: [], 7: [] } }]);
  const usual = S.createUsual();
  S.addUsualFromWeek(usual, { days: { 4: { trips: { v1: { ret: { rows: [{ name: '井上', place: 'ホームA', time: '15:30' }] } } } } } });
  const doc = S.normalizeDoc({ names: { '井上太郎': ' 井上 ', 'x': 5 } }, { facilityId: 'yahatagaoka', ym: '2026-12' });
  assert.deepEqual(doc.names, { '井上太郎': '井上' });
  const month = S.buildMonth({ ym: '2026-12', attendance: att, doc, usual });
  const leg = month.days.get('2026-12-10').pm[0];
  assert.deepEqual([leg.name, leg.place, leg.time], ['井上', 'ホームA', '15:30'], '直した名前で、前の送迎表のいつもの値を引く');
  assert.equal(S.legKey(leg), '2026-12-10|井上太郎|m');
  const out = S.docForSave(doc, month);
  assert.deepEqual(out.names, { '井上太郎': '井上' });
  const next = S.createUsual();
  S.addUsualFromDoc(next, out);
  assert.deepEqual(S.usualOf(next, { id: '井上太郎', name: '井上', k: 'm' }, 'car', 'place'), ['ホームA'], '保存した月の表からも引ける');
});

test('注意：定員・同じ時刻に別の場所・部屋の入れかわり・利用予定の変わり', () => {
  const day = list => ({ weekStart: '2026-12-07', days: { 1: [], 2: list, 3: [], 4: [], 5: [], 6: [], 7: [] } });
  /* 火曜（12/8）に5人が来る（迎）。うち1人は、午前に出る人と同じ部屋 */
  const prev = { weekStart: '2026-11-30', days: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] } };
  const att = S.mergeAttendance([prev, { weekStart: '2026-12-07', days: {
    1: [e('岡田', 'なし', 3)],
    2: [e('岡田', '送', 3), e('井上', '迎', 1), e('山田', '迎', 2), e('小林', '迎', 3), e('高橋', '迎', 4), e('藤井', '迎', 5)],
    3: [], 4: [], 5: [], 6: [], 7: [] } }]);
  const doc = S.emptyDoc('yahatagaoka', '2026-12');
  const set = (name, k, v) => { doc.legs[`2026-12-08|${name}|${k}`] = { mode: 'car', place: '自宅', who: '', ...v }; };
  set('岡田', 's', { time: '15:40' });
  set('井上', 'm', { time: '15:30', place: 'ホームA' });
  set('山田', 'm', { time: '15:30', place: 'ホームB' });
  set('小林', 'm', { time: '15:35' });
  set('高橋', 'm', { time: '16:00' });
  const month = S.buildMonth({ ym: '2026-12', attendance: att, doc, usual: S.createUsual() });
  const texts = S.checkMonth(month, { seats: 4 }).map(w => w.text);
  assert.ok(texts.some(t => t.includes('12/8 迎え：送迎車に5人（定員4人）')), texts.join('\n'));
  assert.ok(texts.some(t => t.includes('15:30：同じ時刻に別の場所') && t.includes('ホームA・ホームB')));
  assert.ok(texts.some(t => t.includes('部屋3：岡田様が出る（15:40）前に、小林様が着きます（15:35）')));
  assert.ok(texts.some(t => /時刻がまだ入っていない行が \d+ あります/.test(t)), '時刻なしの行は、まとめて1つの注意にする');
  assert.ok(!texts.some(t => t.includes('新しく入りました')), '一度も保存していなければ、変わりは知らせない');

  /* 保存したあとで、予定表に 藤井 が足され、12/8 の 木下 が消えた */
  const saved = S.normalizeDoc({ legs: { ...doc.legs, '2026-12-08|木下|m': { mode: 'car', time: '15:00', place: '自宅' } } }, { facilityId: 'yahatagaoka', ym: '2026-12' });
  const changed = S.checkMonth(S.buildMonth({ ym: '2026-12', attendance: att, doc: saved, usual: S.createUsual() }), { seats: 9, savedDoc: saved });
  assert.ok(changed.some(w => w.kind === 'new' && w.text.includes('藤井様（迎）')));
  assert.ok(changed.some(w => w.kind === 'gone' && w.text.includes('木下様（迎え）')));
  assert.ok(!changed.some(w => w.text.includes('定員')));
});

test('午前の迎え・午後の送りも、そのまま 迎・送 として出て、保存しても変わらない', () => {
  const doc = S.emptyDoc('yahatagaoka', '2026-12');
  doc.legs['2026-12-10|井上|m'] = { mode: 'car', time: '10:00', place: '自宅', who: '' };
  doc.legs['2026-12-12|井上|s'] = { mode: 'car', time: '15:00', place: '自宅', who: '' };
  const month = S.buildMonth({ ym: '2026-12', attendance: S.mergeAttendance([WEEK]), doc, usual: S.createUsual() });
  assert.deepEqual(month.days.get('2026-12-10').pm.filter(l => l.name === '井上').map(l => [l.k, l.time]), [['m', '10:00']]);
  assert.deepEqual(month.days.get('2026-12-12').am.filter(l => l.name === '井上').map(l => [l.k, l.time]), [['s', '15:00']]);
  const saved = S.docForSave(doc, month);
  assert.equal(saved.legs['2026-12-10|井上|m'].time, '10:00');
  assert.equal(saved.legs['2026-12-12|井上|s'].time, '15:00');
});

test('よく使う人：来た回数（連泊は1回）と前の記録を足して多い順。同じ名字の2人は予定表のお名前で分ける', () => {
  const day = (...list) => list.map(([name, family]) => ({ name, family: family || name }));
  const attendance = S.mergeAttendance([{ weekStart: '2026-12-07', days: {
    1: day(['①川口'], ['西村太郎', '西村']), 2: day(['川口'], ['西村花子', '西村']), 3: day(['石田']), 4: day(['川口'], ['石田']), 5: [], 6: day(['石田']), 7: []
  } }]);
  const usual = S.createUsual();
  S.addUsual(usual, { name: '森', k: 's', mode: 'car', time: '9:00', place: '自宅' });
  ['15:00', '15:30', '15:30'].forEach(time => S.addUsual(usual, { name: '石田', k: 'm', mode: 'car', time, place: '自宅' }));
  const list = S.frequentPeople({ attendance, usual });
  assert.deepEqual(list.slice(0, 2).map(p => [p.name, p.count]), [['石田', 5], ['川口', 2]]);
  assert.deepEqual(list.map(p => p.name).sort(), ['川口', '森', '石田', '西村太郎', '西村花子'].sort());
  assert.equal(S.frequentPeople({ attendance, usual, names: { 石田: '石田A' } })[0].name, '石田A');

  /* 名字だけの記録とフルネームの記録は、1人に決まるときだけまとめる。人でない書きこみは出さない */
  const u2 = S.createUsual();
  S.addUsual(u2, { name: '岡田一郎', k: 's', mode: 'car', time: '9:10', place: 'さくら作業所' });
  S.addUsual(u2, { name: '西村', k: 's', mode: 'car', time: '9:20', place: '自宅' });
  S.addUsual(u2, { name: 'みどり小学校', k: 's', mode: 'car', time: '9:00', place: '自宅' });
  const att2 = S.mergeAttendance([{ weekStart: '2026-12-07', days: { 1: day(['岡田'], ['キャンセル待ち']), 2: [], 3: day(['西村太郎', '西村'], ['西村花子', '西村']), 4: [], 5: [], 6: [], 7: [] } }]);
  const two = S.frequentPeople({ attendance: att2, usual: u2 });
  assert.deepEqual(two.map(p => p.name).sort(), ['岡田', '西村', '西村太郎', '西村花子'].sort());
  const okada = two.find(p => p.name === '岡田');
  assert.equal(okada.count, 2);
  assert.deepEqual(S.usualOf(u2, { ...okada, k: 's' }, 'car', 'time'), ['9:10'], 'まとめた人は、別の書きかたの記録からも「いつもの時刻」を出す');
});
