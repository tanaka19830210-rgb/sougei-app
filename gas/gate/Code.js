/* ============================================================
   送迎表の「番人」（Google Apps Script の Web アプリ）

   やること：
     1. アプリから届いた Google ログインのしるし（ID トークン）を Google に確かめる
     2. そのアカウントが見てよい事業所を決める
     3. データ用リポジトリ（非公開）の読み書きを、代わりに行う
   GitHub の鍵はここ（スクリプト プロパティ）にだけ置き、端末には渡さない。

   スクリプト プロパティ（プロジェクトの設定 → スクリプト プロパティ）：
     GITHUB_TOKEN      … データ用リポジトリを読み書きできる鍵
     GITHUB_REPO       … 「アカウント名/リポジトリ名」
     GITHUB_BRANCH     … ふつうは main（空なら main）
     GOOGLE_CLIENT_ID  … Google ログインのクライアント ID
     SESSION_SECRET    … 長いでたらめな文字（ログインのしるしに署名する）
     ANTHROPIC_API_KEY … 「AIに伝える」で使う Anthropic の鍵（無ければ AI は使えない）
     ACCESS            … だれがどの事業所を見てよいか。JSON で書く
                         例：{"a@example.com":["funny"],"b@example.com":"*"}
                         "*" は全事業所。メールアドレスは小文字で
                         "funny:view" のように :view を付けると「見るだけ」（保存と LINE WORKS への送信を断る）

   デプロイ：ウェブアプリ／実行するユーザー＝自分／アクセスできるユーザー＝全員
   （ログインの確かめは、この中で行う）
   ============================================================ */

var SESSION_DAYS = 30;
var MAX_READ = 40;
var DATE_FILE = '\\d{4}-\\d{2}-\\d{2}\\.json';

/*
  はじめに1回だけ、エディタでこの関数（hajimeni）を実行する。
  - Google に「外と通信してよい」という許可をもらう
  - SESSION_SECRET（署名用のでたらめな文字）を作る
  - まだ入っていない設定の名前を、実行ログに出す
*/
function hajimeni() {
  var store = PropertiesService.getScriptProperties();
  if (!store.getProperty('SESSION_SECRET')) {
    store.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid());
  }
  if (!store.getProperty('GITHUB_BRANCH')) store.setProperty('GITHUB_BRANCH', 'main');
  if (!store.getProperty('ACCESS')) store.setProperty('ACCESS', '{}');
  UrlFetchApp.fetch('https://api.github.com/zen', { muteHttpExceptions: true });
  var missing = ['GITHUB_TOKEN', 'GITHUB_REPO', 'GOOGLE_CLIENT_ID'].filter(function (k) { return !store.getProperty(k); });
  var people = Object.keys(JSON.parse(store.getProperty('ACCESS') || '{}')).length;
  Logger.log(missing.length ? 'まだ入っていない設定：' + missing.join('、') : '設定はそろっています');
  Logger.log('ACCESS に登録されているアカウント：' + people + ' 件');
}

function doGet() {
  return ContentService.createTextOutput('ok');
}

function doPost(e) {
  var out;
  try {
    out = handle_(JSON.parse(e.postData.contents));
  } catch (err) {
    out = { ok: false, error: err.code || 'error', message: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}

function prop_(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || '';
}

function handle_(req) {
  if (!req || typeof req !== 'object') throw fail_('error', '中身が読めません');
  if (req.action === 'login') return login_(req);
  var who = whoIs_(req.session);
  if (req.action === 'whoami') return { ok: true, email: who.email, facilities: who.facilities };
  if (req.action === 'read') return read_(who, req.paths);
  if (req.action === 'write') return write_(who, req);
  if (req.action === 'ai') return ai_(who, req);
  throw fail_('error', '知らない頼みごとです');
}

/* ---------- だれが、どの事業所を見てよいか ---------- */
function accessOf_(email) {
  var table = {};
  try { table = JSON.parse(prop_('ACCESS') || '{}'); } catch (e) { throw fail_('error', 'ACCESS の書きかたが JSON になっていません'); }
  var hit = null;
  Object.keys(table).forEach(function (k) {
    if (String(k).trim().toLowerCase() === email) hit = table[k];
  });
  if (hit === '*') return '*';
  if (Array.isArray(hit) && hit.length) return hit.map(String);
  return null;
}

/* 見てよいか（「見るだけ」もふくむ） */
function mayUse_(facilities, fid) {
  return mayEdit_(facilities, fid) || facilities.indexOf(fid + ':view') >= 0;
}

/* 直してよいか（保存・LINE WORKS への送信） */
function mayEdit_(facilities, fid) {
  return facilities === '*' || facilities.indexOf(fid) >= 0;
}

/* ---------- ログイン ---------- */
function login_(req) {
  var email = verifyIdToken_(String(req.idToken || ''));
  var facilities = accessOf_(email);
  if (!facilities) throw fail_('forbidden', 'この Google アカウント（' + email + '）は登録されていません');
  var exp = Date.now() + SESSION_DAYS * 86400000;
  return { ok: true, session: sign_({ e: email, x: exp }), email: email, facilities: facilities, exp: exp };
}

function verifyIdToken_(idToken) {
  if (!idToken) throw fail_('auth', 'ログインのしるしがありません');
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw fail_('auth', 'Google でログインを確かめられませんでした');
  var info = JSON.parse(res.getContentText());
  var clientId = prop_('GOOGLE_CLIENT_ID');
  if (!clientId || info.aud !== clientId) throw fail_('auth', 'このアプリ向けのログインではありません');
  if (String(info.email_verified) !== 'true' || !info.email) throw fail_('auth', 'メールアドレスが確かめられていないアカウントです');
  if (Number(info.exp) * 1000 < Date.now()) throw fail_('auth', 'ログインの期限が切れています');
  return String(info.email).toLowerCase();
}

/* ---------- ログインのしるし（署名つき） ---------- */
function b64_(bytesOrText) {
  return Utilities.base64EncodeWebSafe(bytesOrText).replace(/=+$/, '');
}

function sign_(payload) {
  var secret = prop_('SESSION_SECRET');
  if (secret.length < 20) throw fail_('error', 'SESSION_SECRET が設定されていません');
  var body = b64_(Utilities.newBlob(JSON.stringify(payload)).getBytes());
  return body + '.' + b64_(Utilities.computeHmacSha256Signature(body, secret));
}

function whoIs_(session) {
  var parts = String(session || '').split('.');
  if (parts.length !== 2) throw fail_('auth', 'ログインしてください');
  var secret = prop_('SESSION_SECRET');
  if (secret.length < 20) throw fail_('error', 'SESSION_SECRET が設定されていません');
  if (b64_(Utilities.computeHmacSha256Signature(parts[0], secret)) !== parts[1]) throw fail_('auth', 'ログインしてください');
  var payload;
  try {
    payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
  } catch (e) { throw fail_('auth', 'ログインしてください'); }
  if (!payload || !payload.e || Number(payload.x) < Date.now()) throw fail_('auth', 'ログインの期限が切れました。もう一度ログインしてください');
  /* 毎回、登録を見なおす（一覧から外したら、すぐ使えなくなるように） */
  var facilities = accessOf_(String(payload.e));
  if (!facilities) throw fail_('forbidden', 'この Google アカウントは登録されていません');
  return { email: String(payload.e), facilities: facilities };
}

/* ---------- AI（Anthropic）に代わりにたのむ ---------- */
/*
  会社の鍵を、送迎表の AI 以外に使わせないための決まり。
  - モデルは決まったものだけ。道具（tools）は送迎表を直す道具（change_schedule）だけ。
    ネット検索などの「サーバー側の道具」（type の付いたもの）は通さない。
  - 送るのは model・max_tokens・system・tools・tool_choice・messages だけ（ほかは捨てる）。
  - 大きさと回数に上限を置く（1人あたり6時間で AI_LIMIT 回まで）。
*/
var AI_MAX_TOKENS = 16000;
var AI_MODELS = ['claude-opus-5-5'];
var AI_TOOLS = ['change_schedule'];
var AI_MAX_CHARS = 200000;
var AI_LIMIT = 60;
var AI_WINDOW_SEC = 21600;
function ai_(who, req) {
  var key = prop_('ANTHROPIC_API_KEY');
  if (!key) throw fail_('error', 'GAS に AI の鍵（ANTHROPIC_API_KEY）がまだ入っていません');
  var src = req.request;
  if (!src || typeof src !== 'object' || !Array.isArray(src.messages) || !src.messages.length || src.messages.length > 4) throw fail_('error', 'AI への頼みごとが読めません');
  src.messages.forEach(function (m) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) throw fail_('error', 'AI への頼みごとが読めません');
  });
  if (AI_MODELS.indexOf(String(src.model)) < 0) throw fail_('error', 'この AI のモデルは使えません');
  var tools = Array.isArray(src.tools) ? src.tools : [];
  tools.forEach(function (t) {
    if (!t || typeof t !== 'object' || (t.type && t.type !== 'custom') || AI_TOOLS.indexOf(String(t.name)) < 0 || !t.input_schema) {
      throw fail_('error', 'この AI の道具は使えません');
    }
  });
  var body = {
    model: String(src.model),
    max_tokens: Math.min(Number(src.max_tokens) || 4000, AI_MAX_TOKENS),
    messages: src.messages
  };
  if (typeof src.system === 'string') body.system = src.system;
  if (tools.length) body.tools = tools;
  var choice = src.tool_choice;
  if (choice && typeof choice === 'object') {
    if (choice.type === 'auto' || choice.type === 'any') body.tool_choice = { type: choice.type };
    else if (choice.type === 'tool' && AI_TOOLS.indexOf(String(choice.name)) >= 0) body.tool_choice = { type: 'tool', name: String(choice.name) };
  }
  var payload = JSON.stringify(body);
  if (payload.length > AI_MAX_CHARS) throw fail_('error', 'AI に渡す内容が大きすぎます。伝える内容を短くしてください');
  countAi_(who.email);
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: payload,
    muteHttpExceptions: true
  });
  var json = null;
  try { json = JSON.parse(res.getContentText()); } catch (e) { json = null; }
  return { ok: true, status: res.getResponseCode(), body: json };
}

/* 1人あたりの回数を数える。上限をこえたら断る（数えるのはキャッシュなので、設定画面のプロパティはさわらない） */
function countAi_(email) {
  var cache = CacheService.getScriptCache();
  var key = 'ai:' + email;
  var lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    var used = Number(cache.get(key) || 0);
    if (used >= AI_LIMIT) throw fail_('error', 'AI を使う回数が多すぎます。しばらく（数時間）待ってからおねがいします');
    cache.put(key, String(used + 1), AI_WINDOW_SEC);
  } finally {
    lock.releaseLock();
  }
}

/* ---------- 読んでよい・書いてよいファイルか ---------- */
function ruleOf_(path) {
  path = String(path || '');
  if (path === 'data/facilities.json') return { kind: 'facilities', write: false };
  var m = path.match(new RegExp('^data/([a-z0-9_-]+)/(weeks|attendance)/' + DATE_FILE + '$'));
  if (m) return { kind: m[2], fid: m[1], write: m[2] === 'weeks' };
  /* ショートステイの1か月の送迎表（名前は「その月の1日.json」） */
  m = path.match(new RegExp('^data/([a-z0-9_-]+)/stay/' + DATE_FILE + '$'));
  if (m) return { kind: 'stay', fid: m[1], write: true };
  m = path.match(/^data\/([a-z0-9_-]+)\/rules\.json$/);
  if (m) return { kind: 'rules', fid: m[1], write: true };
  /* LINE WORKS へ送る頼みごと（置くだけ。読めない。事業所名に - は使わない） */
  m = path.match(/^publish-requests\/([a-z0-9_]+)-(\d{4}-\d{2}-\d{2})-\d{8}T\d{6}\.json$/);
  if (m) return { kind: 'publish', fid: m[1], week: m[2], write: true, noRead: true };
  return null;
}

function checkPath_(who, path, writing) {
  var rule = ruleOf_(path);
  if (!rule) throw fail_('forbidden', 'このファイルは、あつかえません');
  if (rule.fid && !mayUse_(who.facilities, rule.fid)) throw fail_('forbidden', 'この事業所は、見られない設定です');
  if (writing && rule.fid && !mayEdit_(who.facilities, rule.fid)) throw fail_('forbidden', 'この事業所は、見るだけの設定です');
  if (writing && !rule.write) throw fail_('forbidden', 'このファイルは、書きかえられません');
  if (!writing && rule.noRead) throw fail_('forbidden', 'このファイルは、読めません');
  return rule;
}

/* ---------- GitHub ---------- */
function github_(path, extra) {
  var repo = prop_('GITHUB_REPO');
  var token = prop_('GITHUB_TOKEN');
  if (!repo || !token) throw fail_('error', 'GITHUB_REPO と GITHUB_TOKEN が設定されていません');
  var req = {
    url: 'https://api.github.com/repos/' + repo + '/contents/' + path.split('/').map(encodeURIComponent).join('/'),
    method: 'get',
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  };
  Object.keys(extra || {}).forEach(function (k) { req[k] = extra[k]; });
  return req;
}

function branch_() {
  return prop_('GITHUB_BRANCH') || 'main';
}

function read_(who, paths) {
  if (!Array.isArray(paths) || !paths.length) throw fail_('error', '読むファイルがありません');
  if (paths.length > MAX_READ) throw fail_('error', '一度に読むファイルが多すぎます');
  var rules = paths.map(function (p) { return checkPath_(who, p, false); });
  var ref = '?ref=' + encodeURIComponent(branch_());
  var reqs = paths.map(function (p) { var r = github_(p); r.url += ref; return r; });
  var results = UrlFetchApp.fetchAll(reqs);
  var files = results.map(function (res, i) {
    var code = res.getResponseCode();
    if (code === 404) return null;
    if (code !== 200) throw fail_('error', paths[i] + ' を読めませんでした（' + code + '）');
    var json = JSON.parse(res.getContentText());
    var text = Utilities.newBlob(Utilities.base64Decode(String(json.content || '').replace(/\s/g, ''))).getDataAsString('UTF-8');
    if (rules[i].kind === 'facilities') text = onlyMine_(who, text);
    return { path: paths[i], sha: json.sha, text: text };
  });
  return { ok: true, files: files };
}

/* 事業所の一覧は、見てよい事業所だけにしぼって渡す。見るだけの事業所には readOnly を付ける */
function onlyMine_(who, text) {
  var data = JSON.parse(text);
  var list = Array.isArray(data) ? data : (data && data.facilities) || [];
  list = list.filter(function (f) { return f && mayUse_(who.facilities, String(f.id)); });
  list.forEach(function (f) { if (mayEdit_(who.facilities, String(f.id))) delete f.readOnly; else f.readOnly = true; });
  if (Array.isArray(data)) return JSON.stringify(list);
  data.facilities = list;
  return JSON.stringify(data);
}

function write_(who, req) {
  var rule = checkPath_(who, req.path, true);
  var text = String(req.text || '');
  var data;
  try { data = JSON.parse(text); } catch (e) { throw fail_('error', '保存する中身が JSON になっていません'); }
  /* 送る頼みごとは、ファイル名と中身の事業所・週が同じでなければ断る（ほかの事業所の表を送らせないため） */
  if (rule.kind === 'publish' && (!data || data.facilityId !== rule.fid || data.weekStart !== rule.week)) {
    throw fail_('forbidden', '送る頼みごとの中身が、ファイル名と合っていません');
  }
  var body = {
    message: String(req.message || (req.path + ' を更新')).slice(0, 200) + '（' + who.email + '）',
    content: Utilities.base64Encode(text, Utilities.Charset.UTF_8),
    branch: branch_()
  };
  if (req.sha) body.sha = String(req.sha);
  var put = github_(req.path, { method: 'put', contentType: 'application/json', payload: JSON.stringify(body) });
  var url = put.url;
  delete put.url;
  var res = UrlFetchApp.fetch(url, put);
  var code = res.getResponseCode();
  if (code === 409 || code === 422) throw fail_('conflict', '他の人が先に保存しました');
  if (code !== 200 && code !== 201) throw fail_('error', req.path + ' を保存できませんでした（' + code + '）');
  var json = JSON.parse(res.getContentText());
  return { ok: true, path: req.path, sha: json.content && json.content.sha };
}

/* ============================================================
   月曜の朝に、利用予定の取りこみ（データ用リポジトリの attendance.yml）を起こす

   GitHub Actions の時刻指定（cron）は、遅れたり飛んだりすることがある（2026-11-23 に実際に飛んだ）。
   そこで GAS の時計（時間主導トリガー）から、Actions の「Run workflow」と同じ頼みを送る。
   取りこみの中身は Actions のまま。ここは「起こす」だけ。
   来週のぶんだけを読む形なので、GitHub の時刻指定と二重に動いても結果は同じ。

   使う鍵：GITHUB_ACTIONS_TOKEN があればそれ、無ければ GITHUB_TOKEN。
           どちらも、データ用リポジトリの Actions を「Read and write」にしておく必要がある。

   はじめに1回だけ、エディタで tsukuru_getsuyou_trigger を実行する（許可を求められたら許可する）。
   試しに今すぐ起こしたいときは、エディタで okosu_torikomi を実行する。
   ============================================================ */
var KICK_WORKFLOW = 'attendance.yml';

/* 毎週月曜 8時15分ごろに okosu_torikomi が動くようにする（前に作ったものは消してから作る） */
function tsukuru_getsuyou_trigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'okosu_torikomi') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('okosu_torikomi').timeBased()
    .onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(8).nearMinute(15)
    .inTimezone('Asia/Tokyo').create();
  Logger.log('毎週月曜 8時15分ごろに、利用予定の取りこみを起こすようにしました');
}

/* 利用予定の取りこみを起こす（Actions の「Run workflow」と同じ） */
function okosu_torikomi() {
  var repo = prop_('GITHUB_REPO');
  var token = prop_('GITHUB_ACTIONS_TOKEN') || prop_('GITHUB_TOKEN');
  if (!repo || !token) throw new Error('GITHUB_REPO と GITHUB_TOKEN が設定されていません');
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + '/actions/workflows/' + KICK_WORKFLOW + '/dispatches', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ ref: branch_() }),
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  });
  var code = res.getResponseCode();
  if (code === 204) { Logger.log('利用予定の取りこみを起こしました（GitHub Actions で1〜2分かかります）'); return; }
  if (code === 403 || code === 404) {
    throw new Error('取りこみを起こせませんでした（' + code + '）。GitHub の鍵に、データ用リポジトリの Actions を「Read and write」で使う許可が要ります');
  }
  throw new Error('取りこみを起こせませんでした（' + code + '）：' + res.getContentText().slice(0, 200));
}
