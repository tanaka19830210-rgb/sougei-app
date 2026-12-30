/* ============================================================
   ショートステイ（八幡が丘）の1か月の送迎表：画面のまとめ役

   流れ：
   1. 月をひらく。利用予定（だれがいつ泊まるか）を読んで、カレンダーにならべる
   2. 時刻・行き先・だれが送り迎えするかは、その人の「いつもの値」が最初から入る
   3. 名前の行・運転手を押すと、選ぶだけで直せる（ふだんと違うときだけ手で入れる）
   4. 「保存する」→「印刷」（A4よこ1枚）
   ============================================================ */

import { loadConfig, saveConfig, isGithubReady } from '../config.js';
import { GATE, loadGateSession, saveGateSession, clearGateSession } from '../gate-config.js';
import { createStore } from '../store/index.js';
import { callGate } from '../store/gateStore.js';
import { createRepository } from '../store/repository.js';
import { createPublishRequest } from '../core/publishRequest.js';
import { escapeHtml } from '../core/html.js';
import { whenWords, oldestReadAt, isStale } from '../core/readAt.js';
import { pickFacility, pageUrl } from '../core/facilityPick.js';
import * as S from './model.js';

const $ = id => document.getElementById(id);
const attendancePath = (fid, monday) => `data/${fid}/attendance/${monday}.json`;
const weekPath = (fid, monday) => `data/${fid}/weeks/${monday}.json`;
/* 番人（GAS）は「日付.json」の名前だけ通すので、月のファイルは「その月の1日」の名前にする */
const stayPath = (fid, ym) => `data/${fid}/stay/${ym}-01.json`;
const HISTORY_WEEKS = 12;

const app = {
  config: null, store: null, facilities: [], facility: null, gate: null,
  ym: '', doc: null, savedDoc: null, attendance: new Map(), usual: S.createUsual(),
  month: null, warnings: [], dirty: false, undo: [], shas: new Map()
};

/* 見るだけの事業所か（GAS が事業所の一覧に readOnly を付ける。保存と送信は GAS でも断る） */
const viewOnly = () => !!(app.facility && app.facility.readOnly);
const VIEW_TEXT = 'この事業所は見るだけです。直すのは、その事業所のアカウントでおねがいします';
function showMode() {
  const badge = $('modebadge');
  document.body.classList.toggle('viewonly', viewOnly());
  badge.textContent = viewOnly() ? '見るだけ' : app.store.mode === 'local' ? 'お試し' : '';
  badge.hidden = !badge.textContent;
  badge.className = 'badge' + (badge.hidden ? '' : ' local');
}

/* ---------- 小さな道具 ---------- */
let toastTimer = null;
function toast(message, kind) {
  const node = $('toast');
  node.textContent = message;
  node.className = 'show' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.className = ''; }, kind === 'error' ? 6500 : 3200);
}
function strip(html, kind) {
  const node = $('strip');
  if (!html) { node.className = 'strip hide'; node.innerHTML = ''; return; }
  node.className = 'strip' + (kind ? ' ' + kind : '');
  node.innerHTML = `<span>${html}</span><button class="x" type="button" aria-label="とじる">×</button>`;
  node.querySelector('.x').onclick = () => strip('');
}
async function readFile(path) {
  const result = await app.store.readJson(path);
  if (result) app.shas.set(path, result.sha); else app.shas.delete(path);
  return result ? result.data : null;
}
function openSheet(html) {
  $('sheet').innerHTML = html;
  $('shade').className = 'shade show mid';
  return $('sheet');
}
function closeSheet() { $('shade').className = 'shade'; $('sheet').innerHTML = ''; }
const clone = v => JSON.parse(JSON.stringify(v));
const todayKey = () => S.toKey(new Date());
const thisMonth = () => S.monthOf(todayKey());

/* ---------- 月をひらく ---------- */
async function openMonth(ym) {
  const fid = app.facility.id;
  strip('読みこんでいます…');
  try {
    const first = `${ym}-01`;
    const oldWeeks = [];
    for (let k = S.addDays(S.mondayOf(first), -7 * HISTORY_WEEKS); k <= S.addDays(first, 35); k = S.addDays(k, 7)) oldWeeks.push(k);
    const [attFiles, docs, weeks] = await Promise.all([
      Promise.all(S.weeksToRead(ym).map(k => readFile(attendancePath(fid, k)))),
      Promise.all([0, -1, -2].map(n => readFile(stayPath(fid, S.shiftMonth(ym, n))))),
      Promise.all(oldWeeks.map(k => readFile(weekPath(fid, k))))
    ]);
    app.ym = ym;
    app.attendance = S.mergeAttendance(attFiles);
    /* いつ Excel から読んだか（この月の日をふくむ週だけを見る） */
    app.readAt = oldestReadAt(attFiles.filter(f => f && f.weekStart && [0, 6].some(n => S.monthOf(S.addDays(f.weekStart, n)) === ym)));
    app.usual = S.createUsual();
    weeks.forEach(w => S.addUsualFromWeek(app.usual, w));
    docs.forEach(d => S.addUsualFromDoc(app.usual, d));
    app.doc = S.normalizeDoc(docs[0], { facilityId: fid, ym });
    app.savedDoc = docs[0] ? clone(app.doc) : null;
    /* 前の月までに直した「表示する名前」を引きつぐ（この月で直したものが勝つ） */
    const carried = {};
    [docs[2], docs[1]].forEach(d => Object.assign(carried, S.normalizeDoc(d, { facilityId: fid, ym }).names));
    app.doc.names = { ...carried, ...app.doc.names };
    app.undo = []; app.dirty = false;
    strip('');
    rebuild();
    const known = [...app.month.days.values()].some(d => d.inMonth && d.known);
    /* 月曜の読みこみが止まっているときだけ、帯で知らせる（読むのは今月と来月だけなので、前の月では出さない） */
    const stale = known && ym >= thisMonth() && isStale(app.readAt) ? `<b>今週の利用予定を、まだ Excel から読めていません。</b>いまの表は ${escapeHtml(whenWords(app.readAt))} に読んだものです。` : '';
    if (!known) strip('この月の利用予定が、まだ読みこまれていません。', 'warn');
    else if (viewOnly() && !app.savedDoc) strip('<b>この月は、まだ保存されていません。</b>いま見えているのは、アプリが作った下書きです。決まった送迎ではありません。' + (stale ? '<br>' + stale : ''), 'warn');
    else if (stale) strip(stale, 'warn');
  } catch (e) {
    console.error(e);
    if (loginAgainIfNeeded(e)) return;
    strip('読みこめませんでした：' + escapeHtml(e.message || String(e)), 'error');
  }
}

function rebuild() {
  app.month = S.buildMonth({ ym: app.ym, attendance: app.attendance, doc: app.doc, usual: app.usual });
  app.warnings = S.checkMonth(app.month, { seats: Number(app.facility.staySeats) || 0, savedDoc: app.savedDoc });
  draw();
}

/* ---------- 描く ---------- */
function lineHtml(l, warnKeys) {
  const car = l.mode === 'car';
  const mark = car ? `<i class="mk ${l.k}">${l.k === 's' ? '送' : '迎'}</i>` : '<i class="mk n">無</i>';
  const time = l.time ? `<b>${l.time}</b>` : '<b class="none">--:--</b>';
  const tail = car ? `<span class="pl">${escapeHtml(l.place)}</span>` : (l.who ? `<span class="wh">${escapeHtml(S.whoShort(l.who))}</span>${S.whoPlace(l.who) ? `<span class="pl">${escapeHtml(S.whoPlace(l.who))}</span>` : ''}` : '');
  return `<div class="mn${warnKeys.has(S.legKey(l)) ? ' warn' : ''}" data-key="${escapeHtml(S.legKey(l))}">${mark}<span class="nm">${escapeHtml(l.name)}</span>${time}${tail}</div>`;
}
function draw() {
  const warnKeys = new Set(app.warnings.flatMap(w => w.keys));
  const warnDays = new Set(app.warnings.map(w => w.date).filter(Boolean));
  const today = todayKey();
  const h = ['月', '火', '水', '木', '金', '土', '日'].map((n, i) => `<div class="ch${i === 5 ? ' sat' : i === 6 ? ' sun' : ''}">${n}</div>`);
  app.month.keys.forEach(key => {
    const day = app.month.days.get(key);
    if (!day.inMonth) { h.push(`<div class="pc off"><div class="d">${S.shortDate(key)}</div></div>`); return; }
    const drv = app.doc.drivers[key] || {};
    const drvText = (drv.am || drv.pm) ? `${escapeHtml(drv.am || '－')}／${escapeHtml(drv.pm || '－')}` : '運転手';
    const body = !day.known ? '<div class="unknown">利用予定が、まだありません</div>'
      : day.am.map(l => lineHtml(l, warnKeys)).join('')
        + (day.am.length && day.pm.length ? '<div class="gap"></div>' : '')   /* 送と迎の間も1行あける */
        + day.pm.map(l => lineHtml(l, warnKeys)).join('')
        + (day.stays.length ? (day.am.length + day.pm.length ? '<div class="gap"></div>' : '') + day.stays.map(s => `<div class="mn st" data-key="${escapeHtml(S.legKey(s))}"><i class="mk t">泊</i><span>${escapeHtml(s.name)}</span></div>`).join('') : '');
    const wd = S.toDate(key).getDay();
    const add = day.known ? `<button class="add" type="button" data-add="${key}" aria-label="送り迎えを足す">＋</button>` : '';
    h.push(`<div class="pc${key === today ? ' today' : ''}${wd === 6 ? ' sat' : wd === 0 ? ' sun' : ''}"><div class="d">${S.shortDate(key)}<span class="dv${drv.am || drv.pm ? '' : ' none'}" data-date="${key}">${drvText}</span>${warnDays.has(key) ? '<span class="wm">⚠</span>' : ''}${add}</div>${body}</div>`);
  });
  $('cal').innerHTML = h.join('');
  $('cal').style.setProperty('--rows', String(app.month.keys.length / 7));
  /* 印刷：行の多い週を高く、少ない週を低くする。字は、1枚に収まる大きさにする */
  const plan = S.printPlan(app.month);
  $('cal').style.setProperty('--rowtpl', plan.lines.map(n => `minmax(0,${n}fr)`).join(' '));
  $('cal').style.setProperty('--pfs', plan.fontPt + 'pt');
  $('monthlabel').textContent = S.monthLabel(app.ym);
  $('printhead').textContent = `${app.facility.printTitle || app.facility.name}　${S.monthLabel(app.ym)}`;
  $('undo').disabled = !app.undo.length;
  $('save').classList.toggle('dirty', app.dirty);
  $('save').disabled = !app.dirty;
  const w = $('warn');
  /* 注意が0でも残す（押すと、利用予定を読んだ日時が見られる） */
  w.hidden = false;
  w.classList.toggle('calm', !app.warnings.length);
  w.textContent = `⚠ 注意 ${app.warnings.length}`;
}

function showWarnings() {
  const when = whenWords(app.readAt);
  const read = when
    ? `利用予定は <b>${escapeHtml(when)}</b> に Excel から読みました。<br>読むのは毎週月曜の朝です。そのあとの Excel の直しは入っていません。`
    : [...app.month.days.values()].some(d => d.inMonth && d.known) ? '利用予定を Excel から読んだ日時は、分かりません。'
      : 'この月の利用予定は、まだ Excel から読んでいません。<br>読むのは毎週月曜の朝で、今月と来月のぶんです。';
  const list = app.warnings.length
    ? `<ul class="warnlist">${app.warnings.map(x => `<li>${escapeHtml(x.text)}</li>`).join('')}</ul><p class="mini">黄色い行が、注意のある行です。印刷には出ません。</p>`
    : '<p>注意するところは、ありません。</p>';
  const sheet = openSheet(`<h3>注意するところ（${app.warnings.length}）</h3><p class="readnote">${read}</p>${list}<div class="row"><div class="grow"></div><button class="btn2" data-close type="button">とじる</button></div>`);
  sheet.querySelector('[data-close]').onclick = closeSheet;
}

/* ---------- 直す ---------- */
function commit(change) {
  if (viewOnly()) { toast(VIEW_TEXT, 'warn'); return; }
  app.undo.push(clone(app.doc));
  if (app.undo.length > 40) app.undo.shift();
  change(app.doc);
  app.dirty = true;
  rebuild();
}

/* 選ぶボタンのならび。typing があれば、最後に「手で入れる」を足す */
function choiceHtml(id, options, current, { usual = '', typing = '' } = {}) {
  const list = [...new Set(options.filter(Boolean))];
  const typed = typing && current && !list.includes(current);
  return `<div class="quick" id="${id}">${list.map(o => `<button type="button" data-v="${escapeHtml(o)}" class="${o === current ? 'on' : ''}">${escapeHtml(o)}${o === usual ? '<span class="us">いつも</span>' : ''}</button>`).join('')}`
    + (typing ? `<button type="button" class="typ${typed ? ' on' : ''}" data-typ>手で入れる</button>` : '') + '</div>'
    + (typing ? `<input type="text" class="typed${typed ? ' on' : ''}" id="${id}-in" placeholder="${escapeHtml(typing)}" value="${typed ? escapeHtml(current) : ''}" autocomplete="off">` : '');
}
function bindChoice(id, onPick) {
  const q = $(id);
  q.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    q.querySelectorAll('button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    const input = $(id + '-in');
    if (input) { input.classList.toggle('on', b.hasAttribute('data-typ')); if (b.hasAttribute('data-typ')) input.focus(); }
    if (onPick) onPick();
  });
}
function choiceValue(id) {
  const b = $(id).querySelector('button.on');
  if (!b) return '';
  return b.hasAttribute('data-typ') ? $(id + '-in').value.trim() : b.dataset.v;
}

/* 時刻：その人のいつもの時刻はボタンで。ほかは5分きざみの選択らんから。
   送も迎も同じ幅（7:00〜18:00）。午前の迎え・午後の送りもあるので、午前・午後では分けない（2026-12-30） */
function timeRange(k) {
  const r = app.facility.timeRange && app.facility.timeRange[k === 's' ? 'out' : 'ret'];
  const ok = Array.isArray(r) && r.length === 2;
  return ok ? r.map(S.normTime) : ['7:00', '18:00'];
}
function timeOptions(k, current) {
  const [from, to] = timeRange(k).map(t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; });
  const out = [];
  for (let m = from; m <= to; m += 5) out.push(`${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`);
  if (current && !out.includes(current)) out.push(current);
  return out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function findLeg(key) {
  const day = app.month.days.get(key.split('|')[0]);
  return day ? [...day.am, ...day.pm, ...day.stays].find(l => S.legKey(l) === key) : null;
}

/* 1行を直す・足すための入力らん。
   種類は 送（帰る日・当社の車）／迎（来る日・当社の車）／無（当社はしない）／泊（連泊の途中）。
   item が null なら「足す」（だれの行かを選ぶところから） */
const KINDS = ['送', '迎', '無', '泊'];
const kindOf = l => (l.mode === 'stay' ? '泊' : l.mode === 'none' ? '無' : l.k === 's' ? '送' : '迎');

const OFTEN = 12;
function personHtml(people, others) {
  const btn = (p, more) => `<button type="button" data-v="${escapeHtml(p.name)}"${more ? ' class="more"' : ''}>${escapeHtml(p.name)}</button>`;
  const rest = others.slice(OFTEN).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return `<div class="quick" id="f-person">
    ${people.length ? '<span class="qh">この日の利用予定の人</span>' + people.map(p => btn(p)).join('') : ''}
    ${others.length ? '<span class="qh">よく使う人</span>' + others.slice(0, OFTEN).map(p => btn(p)).join('') : ''}
    ${rest.length ? rest.map(p => btn(p, true)).join('') : ''}
    <button type="button" class="typ" data-typ>手で入れる</button></div>
    ${rest.length ? `<button type="button" class="morebtn" id="f-more">ほかの人も見る（${rest.length}人）</button>` : ''}
    <input type="text" class="typed" id="f-person-in" placeholder="名前（一覧に無い人）" autocomplete="off">`;
}

function legForm(date, item) {
  const isNew = !item;
  const day = app.month.days.get(date);
  const d = S.toDate(date);
  /* 足すときに選べる人：この日の利用予定に入っている人（予定表のお名前と、表に出す名前） */
  const people = [];
  if (isNew && day) [...day.am, ...day.pm, ...day.stays].forEach(l => { if (!l.manual && !people.some(p => p.id === l.id)) people.push({ id: l.id, name: l.name }); });
  /* そのほかの人は、よく使う順に12人までボタンで。残りは「ほかの人も見る」で出す */
  const others = isNew ? S.frequentPeople({ attendance: app.attendance, usual: app.usual, names: app.doc.names }).filter(o => !people.some(p => p.name === o.name || p.id === o.id || o.alias.includes(p.id))) : [];
  const base = item || { date, id: '', name: '', k: 'm', mode: 'car', time: '', place: '', who: '', note: '' };
  const who = () => item || [...people, ...others].find(p => p.name === choiceValue('f-person')) || { id: '+' + choiceValue('f-person'), name: choiceValue('f-person') };
  const usualFor = (k, mode, field) => { const p = who(); return p.name ? S.usualOf(app.usual, { id: p.id, name: p.name, alias: p.alias, k }, mode, field) : []; };

  openSheet(`
    <h3>${S.shortDate(date)}（${S.DAY_NAMES[d.getDay()]}）　${isNew ? '送り迎えを足す' : escapeHtml(base.name) + '様'}</h3>
    ${base.note ? `<p class="sub">予定表のメモ：${escapeHtml(base.note)}</p>` : ''}
    ${isNew ? `<label>だれ</label>${personHtml(people, others)}` : ''}
    <label>種類</label>
    ${choiceHtml('f-kind', KINDS, isNew ? '' : kindOf(base))}
    <div id="f-halfbox"><label>送り・迎え</label>${choiceHtml('f-half', ['送り', '迎え'], base.k === 's' ? '送り' : '迎え')}</div>
    <div id="f-carbox"><label id="f-placelabel">行き先</label><div id="f-placewrap"></div></div>
    <div id="f-nonebox"><label>だれが送り迎えするか</label><div id="f-whowrap"></div></div>
    <div id="f-timebox"><label>時刻</label><div id="f-quickwrap"></div>
      <select id="f-time" class="timepick" aria-label="時刻"></select></div>
    ${isNew ? '' : `<label>表に出す名前（名字だけにできます）</label><input id="f-name" type="text" maxlength="12" value="${escapeHtml(base.name)}">`}
    <div class="row">${isNew ? '' : '<button class="btn2 danger" id="f-del" type="button">この行を消す</button>'}<div class="grow"></div><button class="btn2" id="f-cancel" type="button">やめる</button><button class="btn2 go" id="f-ok" type="button">決定</button></div>`);

  const kind = () => choiceValue('f-kind');
  const half = () => (kind() === '送' ? 's' : kind() === '迎' ? 'm' : choiceValue('f-half') === '送り' ? 's' : 'm');
  let place = base.mode === 'car' ? base.place : '';
  let whoV = base.mode === 'none' ? base.who : '';
  let time = base.time;
  let lastK = '';
  const fill = () => {
    const kd = kind(), k = half();
    $('f-halfbox').style.display = kd === '無' ? '' : 'none';
    $('f-carbox').style.display = kd === '送' || kd === '迎' ? '' : 'none';
    $('f-nonebox').style.display = kd === '無' ? '' : 'none';
    $('f-timebox').style.display = kd && kd !== '泊' ? '' : 'none';
    if (!kd || kd === '泊') return;
    $('f-placelabel').textContent = k === 's' ? '送り先' : '迎えに行く所';
    const uPlaces = usualFor(k, 'car', 'place');
    if (!place && kd !== '無') place = uPlaces[0] || '自宅';
    $('f-placewrap').innerHTML = choiceHtml('f-place', [...uPlaces, '自宅', ...S.allPlaces(app.usual)].slice(0, 9), place, { usual: uPlaces[0] || '', typing: 'ふだんと違う行き先' });
    bindChoice('f-place', () => { place = choiceValue('f-place'); });
    $('f-place-in').oninput = () => { place = choiceValue('f-place'); };
    const uWhos = usualFor(k, 'none', 'who');
    $('f-whowrap').innerHTML = choiceHtml('f-who', [...uWhos, '母', '父', ...S.allWhos(app.usual).filter(w => w.startsWith('他')), '自立'].slice(0, 9), whoV, { usual: uWhos[0] || '', typing: '例：祖母 ／ 他：○○（事業所の名前）' });
    bindChoice('f-who', () => { whoV = choiceValue('f-who'); });
    $('f-who-in').oninput = () => { whoV = choiceValue('f-who'); };
    const mode = kd === '無' ? 'none' : 'car';
    const uTimes = usualFor(k, mode, 'time');
    if (lastK && lastK !== k) time = '';      /* 送⇔迎 を変えたら、前の時刻は使わない */
    lastK = k;
    if (!time && isNew) time = uTimes[0] || '';
    const quick = [...new Set([...uTimes, ...usualFor(k, mode === 'car' ? 'none' : 'car', 'time')])].slice(0, 5);
    $('f-quickwrap').innerHTML = quick.length ? choiceHtml('f-quick', quick, time, { usual: uTimes[0] || '' }) : '';
    $('f-time').innerHTML = '<option value="">--:--</option>' + timeOptions(k, time).map(v => `<option value="${v}"${v === time ? ' selected' : ''}>${v}</option>`).join('');
    if (quick.length) bindChoice('f-quick', () => { time = choiceValue('f-quick'); $('f-time').value = time; });
    $('f-time').onchange = () => { time = $('f-time').value; const q = $('f-quick'); if (q) q.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === time)); };
  };
  bindChoice('f-kind', fill);
  bindChoice('f-half', fill);
  if (isNew) { bindChoice('f-person', () => { place = ''; whoV = ''; time = ''; $('f-person').classList.remove('all'); if ($('f-more')) $('f-more').hidden = false; fill(); }); $('f-person-in').oninput = () => fill();
    if ($('f-more')) $('f-more').onclick = () => { $('f-person').classList.add('all'); $('f-more').hidden = true; }; }
  fill();

  $('f-cancel').onclick = closeSheet;
  if (!isNew) $('f-del').onclick = () => {
    const key = S.legKey(base);
    closeSheet();
    commit(doc => { if (base.manual) delete doc.legs[key]; else doc.legs[key] = { mode: 'off', time: '', place: '', who: '' }; });
  };
  $('f-ok').onclick = () => {
    const kd = kind();
    const p = who();
    if (isNew && !p.name) { toast('だれの行かを選んでください', 'error'); return; }
    if (!kd) { toast('種類（送・迎・無・泊）を選んでください', 'error'); return; }
    const k = half();
    const next = kd === '泊' ? { mode: 'stay', time: '', place: '', who: '' }
      : { mode: kd === '無' ? 'none' : 'car', time: $('f-time').value, place: kd === '無' ? '' : place, who: kd === '無' ? whoV : '', k };
    const shownName = isNew ? '' : $('f-name').value.trim();
    closeSheet();
    commit(doc => {
      if (isNew) {
        /* 手で足した行。同じ人を同じ日に2回足せるように、しるしは時刻から作る */
        const key = `${date}|+${p.id.replace(/^\+/, '')}|x${Date.now().toString(36)}`;
        doc.legs[key] = { ...next, k: next.k || 'm', manual: true, name: p.name };
        return;
      }
      const key = S.legKey(base);
      doc.legs[key] = base.manual ? { ...next, k: next.k || base.k, manual: true, name: shownName || base.name } : next;
      if (!base.manual && shownName && shownName !== base.name) doc.names = { ...(doc.names || {}), [base.id]: shownName };
    });
  };
}
function editLeg(key) {
  const item = findLeg(key);
  if (item) legForm(item.date, item);
}

function editDriver(date) {
  const cur = app.doc.drivers[date] || { am: '', pm: '' };
  /* 選べるのはスタッフの名前だけ（1人ずつ）。前の送迎表の「1森・2川口」なども、名前だけにして数える */
  const names = S.allDrivers(app.usual).slice(0, 12);
  const d = S.toDate(date);
  openSheet(`
    <h3>${S.shortDate(date)}（${S.DAY_NAMES[d.getDay()]}）の運転手</h3>
    <label>送り</label>${choiceHtml('f-am', [...names, 'なし'], cur.am || 'なし', { typing: '運転手の名前' })}
    <label>迎え</label>${choiceHtml('f-pm', [...names, 'なし'], cur.pm || 'なし', { typing: '運転手の名前' })}
    <div class="row"><div class="grow"></div><button class="btn2" id="f-cancel" type="button">やめる</button><button class="btn2 go" id="f-ok" type="button">決定</button></div>`);
  bindChoice('f-am'); bindChoice('f-pm');
  $('f-cancel').onclick = closeSheet;
  $('f-ok').onclick = () => {
    const pick = id => { const v = choiceValue(id); return v === 'なし' ? '' : v; };
    const next = { am: pick('f-am'), pm: pick('f-pm') };
    closeSheet();
    commit(doc => { if (next.am || next.pm) doc.drivers[date] = next; else delete doc.drivers[date]; });
  };
}

/* ---------- 保存 ---------- */
async function save() {
  if (!app.dirty || viewOnly()) return;
  const path = stayPath(app.facility.id, app.ym);
  const data = { ...S.docForSave(app.doc, app.month), updatedAt: new Date().toISOString(), updatedBy: app.config.editorName || '' };
  const name = app.facility.shortName || app.facility.name;
  $('save').disabled = true;
  try {
    const result = await app.store.writeJson(path, data, { sha: app.shas.get(path), message: `送迎表 ${name} ${S.monthLabel(app.ym)} を更新` });
    app.shas.set(path, result.sha);
    app.doc = S.normalizeDoc(data, { facilityId: app.facility.id, ym: app.ym });
    app.savedDoc = clone(app.doc);
    app.dirty = false;
    toast(app.store.mode === 'local' ? 'この端末の中に保存しました（お試しモード）' : '保存しました');
  } catch (e) {
    console.error(e);
    if (e.name === 'AuthError' && app.store.mode === 'gate') { toast(RELOGIN_TEXT, 'error'); draw(); return; }
    toast(e.name === 'ConflictError' ? 'ほかの人が先に保存しています。開きなおしてから直してください。' : '保存できませんでした：' + (e.message || e), 'error');
  }
  rebuild();
}
/* ---------- LINE WORKS へ送る ----------
   週の画面と同じしくみ：データ側に「送ってほしい」という小さなファイルを置く。
   それを合図に GitHub Actions が、この月のカレンダーを画像（A4よこ）にして送る。
   ファイル名の日付は「その月の1日」（GAS は 事業所-日付-時刻.json の形だけ通す） */
async function sendToLineWorks() {
  if (viewOnly()) { toast(VIEW_TEXT, 'warn'); return; }
  if (app.store.mode === 'local') { toast('お試しモードでは送れません', 'warn'); return; }
  if (app.dirty) {
    if (!window.confirm('まだ保存していない変更があります。保存してから送りますか？')) return;
    await save();
    if (app.dirty) return;
  }
  if (!app.savedDoc) { toast('この月は、まだ保存されていません。保存してから送ってください', 'warn'); return; }
  const name = app.facility.shortName || app.facility.name;
  if (!window.confirm(`${name}の ${S.monthLabel(app.ym)} の送迎表を、画像にして LINE WORKS へ送ります。よろしいですか？`)) return;
  const first = `${app.ym}-01`;
  const request = createPublishRequest({ facility: app.facility, weekStart: first, requestedBy: app.config.editorName || '' });
  const stamp = request.requestedAt.replace(/[-:]/g, '').replace(/[.].+$/, '');
  const path = `publish-requests/${app.facility.id}-${first}-${stamp}.json`;
  try {
    await app.store.writeJson(path, request, { message: `送迎表 ${name} ${S.monthLabel(app.ym)} を LINE WORKS へ送る` });
    toast('送る手配をしました。2〜3分で LINE WORKS に届きます');
  } catch (e) {
    console.error(e);
    if (loginAgainIfNeeded(e)) return;
    toast('送れませんでした：' + (e.message || e), 'error');
  }
}

async function leaveOk() {
  return !app.dirty || window.confirm('まだ保存していない変更があります。保存せずに進みますか？');
}

/* ---------- Google ログイン（v2 の画面と同じ流れ） ---------- */
function currentSession() {
  const fresh = loadGateSession();
  if (fresh) app.gate = fresh;
  return app.gate ? app.gate.session : '';
}
const RELOGIN_TEXT = 'ログインの期限が切れたか、使えないアカウントです。この画面のまま、別のタブで送迎表を開いてログインしなおしてから、もう一度おねがいします';
function showLogin(message) {
  $('login').hidden = false;
  $('loginerr').textContent = message || '';
  const onCredential = async response => {
    $('loginerr').textContent = 'ログインを確かめています…';
    try {
      const out = await callGate(GATE.url, { action: 'login', idToken: response.credential }, fetch.bind(globalThis));
      saveGateSession({ session: out.session, email: out.email, facilities: out.facilities, exp: out.exp });
      location.reload();
    } catch (e) {
      console.error(e);
      $('loginerr').textContent = e.message || String(e);
    }
  };
  const ready = () => {
    window.google.accounts.id.initialize({ client_id: GATE.googleClientId, callback: onCredential, auto_select: true, ux_mode: 'popup' });
    window.google.accounts.id.renderButton($('gbutton'), { theme: 'outline', size: 'large', text: 'signin_with', locale: 'ja', width: 280 });
  };
  if (window.google && window.google.accounts) { ready(); return; }
  const tag = document.createElement('script');
  tag.src = 'https://accounts.google.com/gsi/client';
  tag.async = true;
  tag.onload = ready;
  tag.onerror = () => { $('loginerr').textContent = 'Google のログイン画面を読みこめませんでした。インターネットの接続を確かめてください。'; };
  document.head.appendChild(tag);
}
function loginAgainIfNeeded(e) {
  if (!(e && e.name === 'AuthError' && app.store && app.store.mode === 'gate')) return false;
  clearGateSession();
  showLogin(e.message || 'もう一度ログインしてください');
  return true;
}

/* ---------- はじめに ---------- */
export async function start() {
  app.config = loadConfig();
  const params = new URLSearchParams(location.search);
  /* 画像づくり（?render=1&f=<事業所>&m=<YYYY-MM>）は、同じ置き場の data/ をそのまま読む（お試しモードと同じ読み方） */
  const render = params.get('render') === '1';
  const trial = params.get('otameshi') === '1' || render;
  const useGate = !!GATE.url && !isGithubReady(app.config) && !trial;
  if (useGate) {
    app.gate = loadGateSession();
    if (!app.gate) { showLogin(''); return; }
  }
  app.store = createStore(app.config, { local: trial, gate: useGate ? { url: GATE.url, session: currentSession } : null });
  showMode();

  try {
    app.facilities = await createRepository(app.store).loadFacilities();
  } catch (e) {
    if (loginAgainIfNeeded(e)) return;
    strip(escapeHtml(e.message || String(e)), 'error');
    return;
  }
  if (!app.facilities.length) { strip('事業所の一覧（data/facilities.json）が読めませんでした。設定を確かめてください。', 'error'); return; }
  /* ?f=事業所 で直接開ける（一覧には、見られる事業所しか入っていない） */
  app.facility = pickFacility(app.facilities, { asked: params.get('f'), remembered: app.config.facilityId });
  /* 1か月の画面を使うのは、設定に view:"stay" と書いてある事業所だけ。ほかは、いつもの週の画面へ */
  if (app.facility.view !== 'stay') { location.replace('index.html' + location.search); return; }

  /* お試し・画像づくりのほかは、?f= を残さない（開きなおしたら自分の事業所へもどるように） */
  if (!trial && params.has('f')) { params.delete('f'); history.replaceState(null, '', location.pathname + (String(params) ? '?' + params : '')); }
  showMode();
  $('facility').innerHTML = app.facilities.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.shortName || f.name)}</option>`).join('');
  $('facility').value = app.facility.id;
  $('facility').classList.toggle('fixed', app.facilities.length === 1);
  $('facility').tabIndex = app.facilities.length === 1 ? -1 : 0;
  $('facility').onchange = async () => {
    if (!(await leaveOk())) { $('facility').value = app.facility.id; return; }
    const next = app.facilities.find(f => f.id === $('facility').value);
    if (!next.readOnly) try { app.config = saveConfig({ ...app.config, facilityId: next.id }); } catch (e) { /* 覚えられなくても動く */ }
    if (next.view !== 'stay') { app.dirty = false; location.href = pageUrl('index.html', location.search, next.id); return; }
    app.facility = next;
    showMode();
    openMonth(app.ym);
  };
  const go = async ym => { if (ym !== app.ym && await leaveOk()) openMonth(ym); };
  $('prevm').onclick = () => go(S.shiftMonth(app.ym, -1));
  $('nextm').onclick = () => go(S.shiftMonth(app.ym, 1));
  $('lw').onclick = sendToLineWorks;
  $('undo').onclick = () => { if (app.undo.length) { app.doc = app.undo.pop(); app.dirty = true; rebuild(); } };
  $('save').onclick = save;
  $('print').onclick = () => window.print();
  $('warn').onclick = showWarnings;
  $('cal').addEventListener('click', e => {
    if (viewOnly()) { if (e.target.closest('.mn,.dv')) toast(VIEW_TEXT, 'warn'); return; }
    const plus = e.target.closest('[data-add]');
    if (plus) { legForm(plus.dataset.add, null); return; }
    const line = e.target.closest('.mn[data-key]');
    if (line) { editLeg(line.dataset.key); return; }
    const drv = e.target.closest('.dv[data-date]');
    if (drv) editDriver(drv.dataset.date);
  });
  $('shade').addEventListener('click', e => { if (e.target === $('shade')) closeSheet(); });
  window.addEventListener('beforeunload', e => { if (app.dirty) { e.preventDefault(); e.returnValue = ''; } });

  await openMonth(/^\d{4}-\d{2}$/.test(params.get('m') || '') ? params.get('m') : thisMonth());
  if (render) {
    /* GitHub Actions が、印刷と同じ見た目（A4よこ）を撮る合図 */
    document.body.dataset.render = app.savedDoc ? 'ready' : `error:${S.monthLabel(app.ym)}の送迎表は保存されていません`;
  }
}
