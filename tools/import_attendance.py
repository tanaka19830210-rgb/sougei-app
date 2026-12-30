#!/usr/bin/env python3
"""
「利用記録兼シフト」の Excel から、その週にだれが利用する予定かを読みとる道具。

  # 手もとのファイルから
  python3 tools/import_attendance.py --xlsx 利用記録兼シフト2026.xlsm --out <データ用リポジトリ> --facility funny

  # Dropbox から（毎週月曜の朝に GitHub Actions が動かす）
  DROPBOX_APP_KEY=... DROPBOX_REFRESH_TOKEN=... \\
  python3 tools/import_attendance.py --dropbox "id:xxxx" --out <データ用リポジトリ> --facility funny

出力：<out>/data/<事業所>/attendance/<月曜の日付>.json を、今週と来週の2つ。
--only-next を付けると来週の1つだけ（今週の表はもう完成しているため）。
--ahead 2 を付けると、来週にくわえて再来週も読む（毎週月曜の自動の取りこみは --only-next --ahead 2）。
--activities を付けると、月間予定表（活動予定表）からその日の活動も読んで、同じファイルの activities に入れる。
--areas を付けると、住所の一覧（利用者情報_統合一覧）から、その週に利用する人の方面（市区と町名まで）を areas に入れる。
本物のお名前が入るので、出力先は「非公開のデータ用リポジトリ」にしてください。

シートの読みかた（月ごとのシート「202611」など）：
  - 「氏　名」の見出し行の下に、利用者が1人2行でならぶ
  - 上の行＝その日の列に「予」（利用予定）「○」（利用した）「欠」（欠席）
  - 下の行＝送迎のメモ（「利松送り」「八幡迎え」「送り無」「休み」など）
  - 日の列は、見出し行の 1, 2, 3 … の数字で決まる
"""
import argparse, datetime, io, json, os, re, sys, unicodedata, urllib.parse, urllib.request

USE_MARKS = ('予', '○', '〇', '◯')


def norm(v):
    return unicodedata.normalize('NFKC', '' if v is None else str(v)).strip()


def compact(v):
    return re.sub(r'\s+', '', norm(v))


# ------------------------------------------------------------
# 送迎メモを読む
# ------------------------------------------------------------
def read_memo(memo):
    """
    メモ1つから、迎え・送りの有無と場所を読みとる。
    返すもの: absent（休み）, out / ret（False＝その便は無し）, outPlace / retPlace, rest（読めなかった言葉）
    """
    r = {'absent': False, 'out': True, 'ret': True, 'outPlace': None, 'retPlace': None, 'rest': []}
    for part in re.split(r'[、,，・/\n]+', norm(memo)):
        p = compact(part)
        if not p:
            continue
        if re.search(r'休み|欠席|お休み', p):
            r['absent'] = True
        elif re.fullmatch(r'送迎(無|な)し?', p):
            r['out'] = r['ret'] = False
        elif re.fullmatch(r'迎え?(無|な)し?', p):
            r['out'] = False
        elif re.fullmatch(r'送り?(無|な)し?', p):
            r['ret'] = False
        elif re.search(r'\d', p):
            r['rest'].append(part.strip())            # 「13:00迎え」など、時刻の入ったものは人が読む
        else:
            m = re.fullmatch(r'(.+?)(送迎|迎え|送り)', p)
            if m and m.group(2) == '送迎':
                r['outPlace'] = r['retPlace'] = m.group(1)
            elif m and m.group(2) == '迎え':
                r['outPlace'] = m.group(1)
            elif m and m.group(2) == '送り':
                r['retPlace'] = m.group(1)
            else:
                r['rest'].append(part.strip())
    return r


# ------------------------------------------------------------
# 月のシートを読む
# ------------------------------------------------------------
def read_month(ws, year, month):
    """{日: [利用者…]} を返す"""
    def day_of(v):
        # 日の見出しは「1, 2, 3 …」の数字（ファニー・ふぃっと）か、日付そのもの（ひといき）
        if isinstance(v, (datetime.datetime, datetime.date)):
            return v.day if (v.year, v.month) == (year, month) else None
        s = compact(v)
        return int(s) if s.isdigit() and 1 <= int(s) <= 31 else None

    head = None
    for r in range(1, ws.max_row + 1):
        b = compact(ws.cell(r, 2).value)
        if b in ('氏名',) and day_of(ws.cell(r, 3).value) == 1:
            head = r                                   # 利用者の表の見出し（職員の表にも「氏名」があれば、後ろのほうを使う）
    if not head:
        return {}
    cols = {}
    for c in range(3, ws.max_column + 1):
        d = day_of(ws.cell(head, c).value)
        if d:
            cols[d] = c
        elif cols:
            break
    days = {}
    r = head + 1
    while r <= ws.max_row:
        name = norm(ws.cell(r, 2).value)
        key = compact(name)
        if key.startswith('デイ利用'):
            break
        if not key or key in ('日', '月', '火', '水', '木', '金', '土'):
            r += 1
            continue
        memo_row = r + 1 if not compact(ws.cell(r + 1, 2).value) else None
        family = re.split(r'\s+', name)[0]
        for d, c in cols.items():
            try:
                date = datetime.date(year, month, d)
            except ValueError:
                continue
            mark = compact(ws.cell(r, c).value)
            memo = norm(ws.cell(memo_row, c).value) if memo_row else ''
            if not any(m in mark for m in USE_MARKS) and '欠' not in mark:
                continue
            info = read_memo(memo)
            entry = {'name': re.sub(r'\s+', ' ', name), 'family': family, 'memo': memo}
            if '欠' in mark or info['absent']:
                entry['absent'] = True
            else:
                entry.update({'out': info['out'], 'ret': info['ret']})
                if info['outPlace']:
                    entry['outPlace'] = info['outPlace']
                if info['retPlace']:
                    entry['retPlace'] = info['retPlace']
            if info['rest']:
                entry['rest'] = info['rest']
            days.setdefault(date, []).append(entry)
        r += 2 if memo_row else 1
    return days


def pick_staff(week, extra=(), skip=()):
    """職員の名字から、対象外の人（skip）をはずし、例外の人（extra）を足す。
    対象外の人は staffSkip にも書く（前の週の運転手を写すときに、アプリが空らんにする）"""
    if not week.get('staff'):
        return
    kept = [n for n in week['staff'] if n not in skip]
    week['staff'] = kept + [n for n in extra if n not in kept]
    if skip:
        week['staffSkip'] = list(skip)


def read_staff(ws, month):
    """
    月のシートの上にある職員の表から、名字を上から順に返す（運転手をえらぶボタンに使う）。
    表のはじまり＝C列がその月の1日になっている最初の行。おわり＝B列が「人数」の行。
    名前の下の行の社員番号（数字）と「ヘルプ」は入れない。同じ名字は1つにまとめる
    """
    names, inside = [], False
    for r in range(1, min(ws.max_row, 120) + 1):
        b = norm(ws.cell(r, 2).value)
        if not inside:
            v = ws.cell(r, 3).value
            inside = isinstance(v, (datetime.datetime, datetime.date)) and (v.month, v.day) == (month, 1)
            continue
        if compact(b).startswith('人数'):
            return names
        if not compact(b) or re.search(r'[0-9]|ヘルプ', b) or compact(b) == '氏名':
            continue
        family = re.split(r'\s+', b.strip())[0]
        if family not in names:
            names.append(family)
    return []                                          # 「人数」の行が無ければ、職員の表とみなさない


# ------------------------------------------------------------
# ショートステイ（八幡が丘）の月のシートを読む
# ------------------------------------------------------------
def is_stay_month(ws):
    """部屋ごとの「氏名」「短期入所サービス」「送迎」「食事」の4行がならぶ形か"""
    return any(compact(ws.cell(r, 2).value) == '短期入所サービス' for r in range(1, min(ws.max_row, 120) + 1))


def is_memo(text):
    """名前ではなくメモか（数字がある、または 便・迎・送 の字がある）"""
    return bool(re.search(r'[0-9０-９]|便|迎|送', text))


def family_of(full, known):
    """フルネーム（「名字名前」で間があかない）から名字を決める。
    これまでの送迎表に出てくる名字（known）のうち、頭が合ういちばん長いもの。無ければそのまま"""
    hits = [k for k in known if k and full.startswith(k)]
    return max(hits, key=len) if hits else full


def read_stay_month(ws, year, month, known=()):
    """
    {日: [利用者…]} を返す。
      部屋ごとに4行：氏名（その日に泊まる人）／短期入所サービス／送迎（迎・送・なし）／食事
      「送」＝その日の午前に送り出す（out）、「迎」＝その日の午後に迎えに行く（ret）、「なし」＝送迎しない
    日の列は、1, 2, 3 … の数字がならぶ行で決める。
    """
    cols = {}
    for r in range(1, min(ws.max_row, 10) + 1):
        found = {}
        for c in range(2, ws.max_column + 1):
            v = ws.cell(r, c).value
            if isinstance(v, (int, float)) and float(v).is_integer() and 1 <= int(v) <= 31 and int(v) not in found:
                found[int(v)] = c
        if 1 in found and 2 in found and found[2] == found[1] + 1:
            cols = found
            break
    days = {}
    room = 0
    for r in range(2, ws.max_row + 1):
        if compact(ws.cell(r, 2).value) != '短期入所サービス':
            continue
        # 部屋の番号は、左はしの「1号室」から（1部屋に名前の段が2つある。下の段は、同じ日の入れかわりの人かメモ）
        label = re.match(r'(\d+)号室', compact(ws.cell(r - 1, 1).value))
        room = int(label.group(1)) if label else room
        name_row, move_row = r - 1, r + 1
        for d, c in cols.items():
            try:
                date = datetime.date(year, month, d)
            except ValueError:
                continue
            full = compact(ws.cell(name_row, c).value)
            if not full or full == '氏名':
                continue
            move = compact(ws.cell(move_row, c).value)
            # 名前の段に「1便」「9時迎え」のようなメモが書いてあることがある。人として数えず、同じ部屋の人のメモにする
            if not compact(ws.cell(r, c).value) and not move and is_memo(full):
                for e in days.get(date, []):
                    if e['room'] == room:
                        e['note'] = (e.get('note', '') + ' ' + full).strip()
                continue
            days.setdefault(date, []).append({
                'name': full, 'family': family_of(full, known), 'memo': move,
                'out': '送' in move, 'ret': '迎' in move, 'room': room,
            })
    return days


def known_families(out_dir, facility):
    """これまでの送迎表（data/<事業所>/weeks/）に出てくる利用者の名字"""
    folder = os.path.join(out_dir, 'data', facility, 'weeks')
    names = set()
    if not os.path.isdir(folder):
        return names
    for fn in os.listdir(folder):
        try:
            with open(os.path.join(folder, fn), encoding='utf-8') as f:
                w = json.load(f)
        except Exception:
            continue
        for d in (w.get('days') or {}).values():
            for t in (d.get('trips') or {}).values():
                for leg in ('out', 'ret'):
                    for row in ((t.get(leg) or {}).get('rows') or []):
                        if row.get('name'):
                            names.add(compact(row['name']))
            # 送迎しない人は、連絡らんに「名字　だれが　時刻」と書いてあった。その名字も拾う
            for note in (d.get('notes') or []):
                m = re.match(r'^(\S{1,5}?)様?\s+\S+\s+\d{1,2}[:：]\d{2}', str(note).replace('　', ' ').strip())
                if m and not re.search(r'[0-9０-９]', m.group(1)):
                    names.add(m.group(1))
    return names


def read_weeks(xlsx, week_starts, known=()):
    import openpyxl
    import warnings
    warnings.simplefilter('ignore')
    wb = openpyxl.load_workbook(xlsx, data_only=True)
    months, staff = {}, {}
    out = []
    stay = any(is_stay_month(wb[n]) for n in wb.sheetnames if re.fullmatch(r'\d{6}', n))
    for start in week_starts:
        week = {'weekStart': start.isoformat(), 'days': {}}
        for i in range(7 if stay else 6):            # ショートステイは日曜も送迎がある
            date = start + datetime.timedelta(days=i)
            ym = (date.year, date.month)
            if ym not in months:
                title = '%04d%02d' % ym
                if title not in wb.sheetnames:
                    months[ym] = None
                elif stay:
                    months[ym] = read_stay_month(wb[title], *ym, known=known)
                else:
                    months[ym] = read_month(wb[title], *ym)
            if months[ym] is None:
                week.setdefault('missing', []).append(date.isoformat())
            week['days'][str(i + 1)] = (months[ym] or {}).get(date, [])
            if not stay and months[ym] is not None:
                if ym not in staff:
                    staff[ym] = read_staff(wb['%04d%02d' % ym], date.month)
                week['staff'] = week.get('staff', []) + [n for n in staff[ym] if n not in week.get('staff', [])]
        out.append(week)
    return out


# ------------------------------------------------------------
# 月間予定表（活動予定表）を読む
#   シート名は「202701」のような年月。「活動予定表」の見出しの下に、週ごとに
#     日付の行（日〜土。日付は3列おき）
#     活動①〜④ の行（その日の活動。日付と同じ列）
#   がならぶ。下に「プール予定表」など別の表が続くので、そこから先は読まない。
#   生産活動（内職）は送迎表にいらないので、skip に書いた言葉とぴったり同じものは入れない。
# ------------------------------------------------------------
ACTIVITY_SKIP = ('内職',)


def book_grids(source):
    """Excel（.xls でも .xlsx でも）を {シート名: 行のならび} にする。日付のセルは date にそろえる"""
    data = source.read() if hasattr(source, 'read') else open(source, 'rb').read()
    grids = {}
    if data[:2] == b'PK':
        import openpyxl
        import warnings
        warnings.simplefilter('ignore')
        wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True)
        for ws in wb.worksheets:
            grids[ws.title] = [[c.date() if isinstance(c, datetime.datetime) else c for c in row] for row in ws.iter_rows(values_only=True)]
    else:
        import xlrd
        wb = xlrd.open_workbook(file_contents=data)
        for sh in wb.sheets():
            rows = []
            for r in range(sh.nrows):
                row = []
                for c in range(sh.ncols):
                    cell = sh.cell(r, c)
                    v = cell.value
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        try:
                            v = datetime.date(*xlrd.xldate_as_tuple(v, wb.datemode)[:3])
                        except Exception:
                            v = None
                    row.append(None if v == '' else v)
                rows.append(row)
            grids[sh.name] = rows
    return grids


def read_activities(source, week_starts, skip=ACTIVITY_SKIP):
    """{月曜の日付: {曜日の番号（'1'〜'7'）: [活動…]}} を返す。シートが無い月の日は入らない"""
    grids = book_grids(source)
    skip = {compact(x) for x in skip}
    by_date = {}
    for title, rows in grids.items():
        if not re.fullmatch(r'\d{6}', norm(title)):
            continue
        year, month = int(title[:4]), int(title[4:])
        inside = False
        for r, row in enumerate(rows):
            head = ''.join(norm(c) for c in row if isinstance(c, str))
            if '活動予定表' in head:
                inside = True
            elif '予定表' in head:
                inside = False                       # 「プール予定表」など、別の表
            if not inside:
                continue
            for c, v in enumerate(row):
                # その月のシートに書かれた、その月の日だけ使う（前後の月の日は、その月のシートが正）
                if not isinstance(v, datetime.date) or (v.year, v.month) != (year, month):
                    continue
                found = by_date.setdefault(v, [])
                for k in range(1, 8):
                    if r + k >= len(rows) or not norm(rows[r + k][0]).startswith('活動'):
                        break
                    for cc in range(c, min(c + 3, len(rows[r + k]))):
                        raw = rows[r + k][cc]                 # 「初詣①」の丸数字を残すため、文字はそのまま使う
                        text = re.sub(r'\s+', ' ', '' if raw is None else str(raw)).strip()
                        if text and compact(text) not in skip and text not in found:
                            found.append(text)
    out = {}
    for start in week_starts:
        days = {}
        for i in range(7):
            acts = by_date.get(start + datetime.timedelta(days=i))
            if acts:
                days[str(i + 1)] = acts
        out[start.isoformat()] = days
    return out


# ------------------------------------------------------------
# 方面（住所の一覧から、市区と町名までを取り出す。番地は持たない）
#   一覧の形：1行目が見出し（氏名・住所・事業所ごとの列）。事業所の列に何か入っていれば、その事業所の利用者。
# ------------------------------------------------------------
def area_of(address):
    """「広島県広島市西区己斐本町1丁目2-3」→「広島市西区 己斐本町」。読めなければ None"""
    a = re.sub(r'^\s*(〒?\d{3}-?\d{4})?\s*(広島県)?\s*', '', norm(address))
    m = re.match(r'(広島市.{1,3}区|廿日市市|.{2,4}?市|.{1,4}?郡.{1,4}?町)\s*(.*)', a)
    if not m:
        return None
    town = re.split(r'[0-9一二三四五六七八九十]+丁目|[0-9]|番地|−|-', m.group(2))[0].strip()
    town = re.sub(r'^五日市町(大字)?|^五日市大字', '', town) or town      # 「五日市町大字美鈴園」→「美鈴園」
    return (m.group(1) + ' ' + town).strip()


def read_areas(source, column=None):
    """[(氏名のすき間なし, 方面)] を返す。column（事業所の列の見出し）があれば、その事業所の人だけ"""
    rows = next(iter(book_grids(source).values()))
    head = {norm(h): i for i, h in enumerate(rows[0]) if h}
    if '氏名' not in head or '住所' not in head:
        raise SystemExit('住所の一覧に「氏名」「住所」の見出しがありません')
    if column and norm(column) not in head:
        raise SystemExit('住所の一覧に「%s」の列がありません' % column)
    out = []
    for r in rows[1:]:
        if column and r[head[norm(column)]] in (None, ''):
            continue
        area = area_of(r[head['住所']])
        if r[head['氏名']] and area:
            out.append((compact(r[head['氏名']]), area))
    return out


def areas_for(people, entries):
    """その週に利用する人（entries）の {名字: 方面}。氏名がぴったり合う人、無ければ名字で1人に決まる人だけ"""
    out = {}
    for e in entries:
        family = norm(e.get('family'))
        full = compact(e.get('name'))
        if not family or family in out:
            continue
        hit = [a for n, a in people if n == full] or [a for n, a in people if n.startswith(compact(family))]
        if len(set(hit)) == 1:
            out[family] = hit[0]
    return out


# ------------------------------------------------------------
# Dropbox から取りよせる
# ------------------------------------------------------------
def http(url, data=None, headers=None):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            return res.read()
    except urllib.error.HTTPError as e:
        raise SystemExit('Dropbox から読めませんでした（%s %s）: %s' % (e.code, url.split('/')[-1], e.read().decode('utf-8', 'replace')[:400]))


def dropbox_download(target):
    key = os.environ.get('DROPBOX_APP_KEY', '')
    refresh = os.environ.get('DROPBOX_REFRESH_TOKEN', '')
    if not key or not refresh:
        raise SystemExit('DROPBOX_APP_KEY と DROPBOX_REFRESH_TOKEN がありません（データ用リポジトリの Secrets に入れます）')
    form = {'grant_type': 'refresh_token', 'refresh_token': refresh, 'client_id': key}
    if os.environ.get('DROPBOX_APP_SECRET'):
        form['client_secret'] = os.environ['DROPBOX_APP_SECRET']
    token = json.loads(http('https://api.dropboxapi.com/oauth2/token', urllib.parse.urlencode(form).encode()))['access_token']
    auth = {'Authorization': 'Bearer ' + token}
    # チームのフォルダにあるファイルは、「チーム全体の入口」から数えた場所を言わないと見つからない
    account = json.loads(http('https://api.dropboxapi.com/2/users/get_current_account', b'null', {**auth, 'Content-Type': 'application/json'}))
    root = (account.get('root_info') or {}).get('root_namespace_id')
    headers = {**auth, 'Dropbox-API-Arg': json.dumps({'path': target})}
    if root:
        headers['Dropbox-API-Path-Root'] = json.dumps({'.tag': 'root', 'root': root})
    return io.BytesIO(http('https://content.dropboxapi.com/2/files/download', b'', headers))


def month_weeks(ym):
    """その月にかかる週の月曜（前後の日を見て来る日・帰る日を決めるので、前後1週ずつ多く）"""
    y, m = (int(x) for x in ym.split('-'))
    first = datetime.date(y, m, 1)
    last = (first.replace(day=28) + datetime.timedelta(days=4)).replace(day=1) - datetime.timedelta(days=1)
    start = first - datetime.timedelta(days=first.weekday() + 7)
    end = last - datetime.timedelta(days=last.weekday()) + datetime.timedelta(days=7)
    out = []
    while start <= end:
        out.append(start)
        start += datetime.timedelta(days=7)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--xlsx')
    ap.add_argument('--dropbox', help='Dropbox のファイルの id（id:xxxx）か、場所（/フォルダ/ファイル名）')
    ap.add_argument('--out', required=True)
    ap.add_argument('--facility', required=True)
    ap.add_argument('--only-next', action='store_true', help='来週のぶんだけ読む（今週はさわらない）')
    ap.add_argument('--ahead', type=int, default=1, help='来週から、なん週さきまで読むか（1＝来週だけ、2＝再来週も）')
    ap.add_argument('--activities', help='月間予定表（活動予定表）：Dropbox の id か場所。--xlsx のときは手もとのファイル')
    ap.add_argument('--activities-skip', action='append', help='活動から、はずす言葉（生産活動）。書かなければ「内職」')
    ap.add_argument('--staff-extra', action='append', default=[], help='職員の表にいないが、運転手のボタンに出す人（例外）。何回でも書ける')
    ap.add_argument('--staff-skip', action='append', default=[], help='運転手のボタンに出さない人の名字（調理・事務・退職した人）。何回でも書ける')
    ap.add_argument('--areas', help='住所の一覧（利用者情報_統合一覧）：Dropbox の id か場所。--xlsx のときは手もとのファイル')
    ap.add_argument('--areas-column', help='住所の一覧の、その事業所の列の見出し（「ファニー」など）')
    ap.add_argument('--month', action='append', help='その月にかかる週をぜんぶ読む（YYYY-MM）。ショートステイの1か月の表に使う。2つ書けば2か月ぶん')
    ap.add_argument('--today', help='たしかめ用：今日の日付（YYYY-MM-DD）。ふつうは付けない')
    a = ap.parse_args()

    jst = datetime.timezone(datetime.timedelta(hours=9))
    now = datetime.datetime.now(jst)
    today = datetime.date.fromisoformat(a.today) if a.today else now.date()
    if today.weekday() == 6:                         # 日曜に動かしたら、翌日からの週を「今週」とする（アプリと同じ決まり）
        today += datetime.timedelta(days=1)
    monday = today - datetime.timedelta(days=today.weekday())
    source = a.xlsx if a.xlsx else dropbox_download(a.dropbox)
    ahead = [monday + datetime.timedelta(days=7 * k) for k in range(1, max(1, a.ahead) + 1)]
    starts = ahead if a.only_next else [monday] + ahead
    if a.month:
        starts = sorted({d for ym in a.month for d in month_weeks(ym)})
    weeks = read_weeks(source, starts, known_families(a.out, a.facility))

    # 月間予定表の活動。読めなくても利用予定は書き出し、さいごに「失敗」で終わる（知らせが飛ぶ）
    activities, activities_error = {}, ''
    if a.activities:
        try:
            activities = read_activities(a.activities if a.xlsx else dropbox_download(a.activities), starts, a.activities_skip or ACTIVITY_SKIP)
        except (SystemExit, Exception) as e:
            activities_error = '月間予定表を読めませんでした：%s' % e
    people = None
    if a.areas:
        try:
            people = read_areas(a.areas if a.xlsx else dropbox_download(a.areas), a.areas_column)
        except (SystemExit, Exception) as e:
            activities_error = (activities_error + ' ／ ' if activities_error else '') + '住所の一覧を読めませんでした：%s' % e

    folder = os.path.join(a.out, 'data', a.facility, 'attendance')
    os.makedirs(folder, exist_ok=True)
    for w in weeks:
        w.update({'schemaVersion': 1, 'facilityId': a.facility, 'readAt': now.isoformat(timespec='minutes'),
                  'source': '利用記録兼シフト（Dropbox）' if a.dropbox else '利用記録兼シフト（ファイル）'})
        if a.activities and not activities_error:
            w['activities'] = activities.get(w['weekStart'], {})
            w['activitiesReadAt'] = now.isoformat(timespec='minutes')
        pick_staff(w, a.staff_extra, a.staff_skip)
        if people is not None:
            w['areas'] = areas_for(people, [e for d in w['days'].values() for e in d])
        count = sum(1 for d in w['days'].values() for e in d if not e.get('absent'))
        if w.get('missing') and not count:
            print('%s の週：その月のシートがまだ無いので、とばしました' % w['weekStart'])
            continue
        with open(os.path.join(folder, w['weekStart'] + '.json'), 'w', encoding='utf-8') as f:
            json.dump(w, f, ensure_ascii=False, indent=1)
            f.write('\n')
        print('%s の週：のべ %d 人ぶんの利用予定を書き出しました' % (w['weekStart'], count))
    if activities_error:
        print(activities_error)
        sys.exit(1)


if __name__ == '__main__':
    main()
