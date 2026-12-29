/* ============================================================
   配信の本体（GitHub Actions から呼ばれます）

   やること
   1. データ用リポジトリの publish-requests/*.json（配信依頼）を見つける
   2. その事業所・その週の送迎表（data/<事業所>/weeks/<週>.json）があるか確かめる
   3. アプリの画面（v2）を ?render=1 で開き、印刷と同じ見た目を PNG にする（render.js）
   4. LINE WORKS のトークルームへ、本文＋画像を送る
   5. 依頼ファイルを publish-requests/done/ へ移す（結果を書き足す）
      → 同じ依頼で何度も動かないようにするため

   ためしに動かす（送信はしない）：
     node tools/publish/run.js --dry-run --facility funny --week 2026-08-03
   ============================================================ */

import { readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createFsStore } from './fsStore.js';
import { renderWeekPng } from './render.js';
import { clientFromEnv, missingSecrets } from './lineworks.js';
import { createRepository } from '../../js/store/repository.js';
import { normalizePublishRequest, withResult, publishImageName, publishMessageText, createPublishRequest } from '../../js/core/publishRequest.js';
import { parseDateKey, weekKeyOf } from '../../js/core/dates.js';
import * as paths from '../../js/store/paths.js';

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function argOf(name) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : '';
}

const DRY_RUN = process.env.DRY_RUN === '1' || process.argv.includes('--dry-run');
/* 試しの送信：事業所のトークではなく、失敗の知らせと同じ人へ送る（事業所と週を指定して動かすときだけ使える） */
const TEST_TO_ALERTS = process.argv.includes('--test-to-alerts');
const DATA_DIR = resolve(process.env.DATA_DIR || argOf('data') || APP_DIR);
const OUT_DIR = resolve(process.env.OUT_DIR || join(APP_DIR, 'tools', 'publish', 'out'));

function log(message) {
  console.log(message);
}

/* ------------------------------------------------------------
   配信依頼をさがす
   ------------------------------------------------------------ */
async function listRequestFiles() {
  const dir = join(DATA_DIR, paths.PUBLISH_ROOT);
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  return names
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => ({ name: entry.name, path: `${paths.PUBLISH_ROOT}/${entry.name}`, full: join(dir, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------------------------------------
   1件の依頼を配信する
   ------------------------------------------------------------ */
/* 依頼ファイルの名前（<事業所>-<週>[-<時刻>].json）が、中身と合っているか。
   番人はファイル名で事業所を確かめているので、中身だけ別の事業所にされても送らない */
export function nameMatches(fileName, request) {
  if (!fileName) return true;
  const m = String(fileName).match(/^([a-z0-9_]+)-(\d{4}-\d{2}-\d{2})(?:-\d{8}T\d{6})?\.json$/);
  return !!m && m[1] === request.facilityId && m[2] === request.weekStart;
}

async function handleRequest(repo, store, request, requestFile) {
  if (!nameMatches(requestFile, request)) {
    throw new Error(`依頼ファイルの名前（${requestFile}）と中身（${request.facilityId} ${request.weekStart}）が合っていません`);
  }
  const facilities = await repo.loadFacilities();
  const facility = facilities.find(f => f.id === request.facilityId);
  if (!facility) {
    throw new Error(`事業所「${request.facilityId}」が data/facilities.json にありません`);
  }
  /* ショートステイ（1か月のカレンダー）：weekStart は その月の1日。保存した月の表を撮る */
  if (facility.view === 'stay') {
    const m = /^(\d{4}-\d{2})-01$/.exec(request.weekStart);
    if (!m) throw new Error(`月の指定「${request.weekStart}」が読めません（2026-12-01 のような、その月の1日にしてください）`);
    const monthFile = `data/${facility.id}/stay/${m[1]}-01.json`;
    if (!(await store.readJson(monthFile))) throw new Error(`${facility.name} の ${m[1]} の送迎表（${monthFile}）が保存されていません`);
    log(`${facility.name}　${m[1]} の送迎表があります。画像にします`);
    const shot = await renderWeekPng({ appDir: APP_DIR, dataDir: DATA_DIR, facilityId: facility.id, month: m[1], extras: true, log });
    return sendImage({ facility, request, weekStart: request.weekStart, ...shot });
  }
  const parsed = parseDateKey(request.weekStart);
  if (!parsed) {
    throw new Error(`週の指定「${request.weekStart}」が読めません（2026-08-03 のような形にしてください）`);
  }
  const weekStart = weekKeyOf(parsed);

  const weekFile = `data/${facility.id}/weeks/${weekStart}.json`;
  if (!(await store.readJson(weekFile))) {
    throw new Error(`${facility.name} の ${weekStart} 週の送迎表（${weekFile}）が保存されていません`);
  }
  log(`${facility.name}　${weekStart} 週の送迎表があります。画像にします`);

  const shot = await renderWeekPng({ appDir: APP_DIR, dataDir: DATA_DIR, facilityId: facility.id, weekStart, days: facility.days, extras: true, log });
  return sendImage({ facility, request, weekStart, ...shot });
}

/* 送るもののならび（2026-12-29）。
   全体を1枚にした画像は、LINE WORKS の中で字が小さくて読めないという声があった。そこで
     週の表      … 半分ずつ（月〜水・木〜土）の字の大きい画像 2枚 ＋ PDF
     1か月の表   … これまでの画像 1枚 ＋ PDF
   を送る。半分の画像が作れなかったときは、これまでの全体の画像を送る。 */
export function filesToSend({ fileName, buffer, halves = [], pdf = null }) {
  const stem = fileName.replace(/\.png$/, '');
  const images = halves.length
    ? halves.map((h, i) => ({ fileName: `${stem}-${i + 1}.png`, bytes: h.buffer, kind: 'image', contentType: 'image/png' }))
    : [{ fileName, bytes: buffer, kind: 'image', contentType: 'image/png' }];
  return pdf ? [...images, { fileName: `${stem}.pdf`, bytes: pdf, kind: 'file', contentType: 'application/pdf' }] : images;
}

/* 試しの送り先：失敗の知らせと同じ人（データ側の data/alerts.json の lwUserIds）。公開側に ID は書かない */
async function testTargets(store) {
  const read = await store.readJson('data/alerts.json');
  const a = (read && read.data) || {};
  return [...new Set([...(Array.isArray(a.lwUserIds) ? a.lwUserIds : []), a.lwUserId].map(x => String(x || '').trim()).filter(Boolean))];
}

/* 画像を置いて、LINE WORKS へ送る（週の表も、1か月のカレンダーも同じ） */
async function sendImage({ facility, request, weekStart, buffer, size, halves = [], pdf = null }) {
  const fileName = publishImageName({ facilityId: facility.id, weekStart });
  const files = filesToSend({ fileName, buffer, halves, pdf });
  await mkdir(OUT_DIR, { recursive: true });
  const outFile = join(OUT_DIR, fileName);
  await writeFile(outFile, buffer);
  for (const f of files) if (f.fileName !== fileName) await writeFile(join(OUT_DIR, f.fileName), f.bytes);
  log(`画像を置きました：${outFile}（送るのは ${files.map(f => f.fileName).join('、')}）`);

  /* 本文はいつも決まった文にする（依頼ファイルの message は使わない。好きな文を送らせないため）。
     名前は1行・20字までにそろえる */
  const text = (TEST_TO_ALERTS ? '【試しの送信です。事業所のトークには送っていません】\n' : '') + publishMessageText({
    facility,
    weekStart,
    requestedBy: String(request.requestedBy || '').replace(/\s+/g, ' ').trim().slice(0, 20)
  }) + (pdf ? '\n字が小さいときは、PDF を開くと拡大できます。' : '');

  if (DRY_RUN) {
    log('お試し（--dry-run）なので、LINE WORKS には送りません。送る本文はこちらです：');
    log('---');
    log(text);
    log('---');
    return { imageBytes: buffer.length, detail: `お試し（送信なし）／画像 ${size ? size.width + '×' + size.height : '?'}px` };
  }

  /*
    送り先を決める（facilities.json に書く）。
      lwUserId    … その人へ1対1で送る（LINE WORKS のID。xxx@works-… の形）。あればこちらを使う
      lwChannelId … その事業所のトークルームへ送る
    どちらも無い事業所は、これまでどおり LW_CHANNEL_ID（共通のトーク）へ送る。
  */
  /* 試し（--test-to-alerts）：事業所のトークへは送らず、失敗の知らせと同じ人へ1対1で送る */
  if (TEST_TO_ALERTS) {
    const users = await testTargets(createFsStore(DATA_DIR));
    if (!users.length) throw new Error('試しの送り先がありません（データ側の data/alerts.json に lwUserIds がありません）');
    const lack = missingSecrets(process.env, { hasFacilityChannel: true });
    if (lack.length) throw new Error('GitHub Secrets が足りません：' + lack.join('、'));
    for (const userId of users) {
      await clientFromEnv(process.env, { log, userId, channelId: '' }).publishFiles({ text, files });
    }
    return { imageBytes: buffer.length, detail: `試しで ${users.length}人へ送りました／${files.map(f => f.fileName).join('、')}` };
  }

  const facilityUser = String(facility.lwUserId || '').trim();
  const facilityChannel = String(facility.lwChannelId || '').trim();
  const missing = missingSecrets(process.env, { hasFacilityChannel: !!(facilityUser || facilityChannel) });
  if (missing.length) {
    throw new Error('GitHub Secrets が足りません：' + missing.join('、'));
  }
  let target = {};
  if (facilityUser) {
    log(`${facility.name} の送り先の人（1対1）へ送ります`);
    target = { userId: facilityUser, channelId: '' };
  } else if (facilityChannel) {
    log(`${facility.name} 専用のトークへ送ります`);
    target = { channelId: facilityChannel };
  } else {
    log('共通のトーク（LW_CHANNEL_ID）へ送ります');
  }

  const client = clientFromEnv(process.env, { log, ...target });
  const sent = await client.publishFiles({ text, files });
  return {
    imageBytes: buffer.length,
    detail: `送信しました／画像 ${size ? size.width + '×' + size.height : '?'}px／fileId ${String(sent.fileId).slice(0, 12)}…`
  };
}

/* 依頼ファイルを done/ に移す（結果つき） */
async function moveToDone(store, file, request, result) {
  /* 行き先は依頼ファイルの名前から作る（中身の facilityId などは使わない。
     中身に「../」などが入っていても、done/ の外へは書かないため）。
     新しい形の名前には時刻が入っているので、同じ名前にはならない */
  const base = String(file.name).replace(/[^A-Za-z0-9_.-]/g, '_').replace(/\.json$/, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
  const donePath = /\d{8}T\d{6}$/.test(base)
    ? `${paths.PUBLISH_ROOT}/done/${base}.json`
    : `${paths.PUBLISH_ROOT}/done/${base}-${stamp}.json`;
  await store.writeJson(donePath, withResult(request, result));
  await rm(file.full, { force: true });
  log(`依頼ファイルを ${donePath} へ移しました`);
}

/* ------------------------------------------------------------
   入口
   ------------------------------------------------------------ */
async function main() {
  const store = createFsStore(DATA_DIR);
  const repo = createRepository(store);

  log(`データの場所：${DATA_DIR}`);
  if (DRY_RUN) log('お試しモード（--dry-run）：画像だけ作って、送信はしません');

  let files = await listRequestFiles();

  /* 試しの送信（--test-to-alerts）は、事業所と週の指定が要る。たまっている依頼は送らない（事業所のトークへ出てしまうため） */
  if (TEST_TO_ALERTS && !(argOf('facility') && argOf('week'))) {
    throw new Error('試しの送信には、事業所（--facility）と週（--week）の指定が要ります');
  }

  /* ためし用：依頼ファイルが無くても、事業所と週を指定すれば動かせる */
  if ((TEST_TO_ALERTS || !files.length) && argOf('facility') && argOf('week')) {
    const facilities = await repo.loadFacilities();
    const facility = facilities.find(f => f.id === argOf('facility'));
    if (!facility) throw new Error(`事業所「${argOf('facility')}」が見つかりません`);
    const request = createPublishRequest({
      facility,
      weekStart: argOf('week'),
      requestedBy: TEST_TO_ALERTS ? '試しの送信' : '手動テスト'
    });
    log('（依頼ファイルは使わず、指定された事業所と週で作ります）');
    const result = await handleRequest(repo, store, request);
    log('できました：' + result.detail);
    return;
  }

  if (!files.length) {
    log('配信の依頼はありませんでした。何もしません。');
    return;
  }

  let failed = 0;
  for (const file of files) {
    log('');
    log(`=== ${file.path} ===`);
    /* 依頼ファイルそのものが読めないときも、1件の失敗としてあつかう
       （ここで全体を止めると、その依頼がずっと残ってしまうため） */
    let request = normalizePublishRequest(null);
    try {
      const read = await store.readJson(file.path);
      request = normalizePublishRequest(read ? read.data : null);
      const result = await handleRequest(repo, store, request, file.name);
      log('配信しました：' + result.detail);
      await moveToDone(store, file, request, { ok: true, ...result });
    } catch (e) {
      failed++;
      const message = e && e.message ? e.message : String(e);
      console.error(`配信できませんでした：${message}`);
      await moveToDone(store, file, request, { ok: false, detail: `${file.name}：${message}` });
    }
  }

  if (failed) {
    console.error('');
    console.error(`${failed}件の配信が失敗しました。上の理由を見てください。`);
    console.error('（依頼ファイルは done/ に移してあります。直したら、アプリで もう一度「確定して配信」をおしてください）');
    process.exitCode = 1;
  }
}

main().catch(e => {
  console.error('配信の処理が途中で止まりました：' + (e && e.message ? e.message : e));
  process.exitCode = 1;
});
