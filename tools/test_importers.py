#!/usr/bin/env python3
"""
取りこみの道具（import_excel.py・import_attendance.py）のたしかめ。
3つの事業所の Excel の形を、架空の名字だけで小さく作って読ませる。

  python tools/test_importers.py

（node test/run.js とは別。openpyxl が要る）
"""
import datetime, io, os, sys
import openpyxl

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import import_excel as ie
import import_attendance as ia

MON = datetime.date(2026, 11, 23)
T = datetime.time
fails = 0


def check(label, ok):
    global fails
    print(('OK   ' if ok else 'だめ ') + label)
    if not ok:
        fails += 1


def week_sheet(date_row, header):
    """date_row：日付を書く行。header：車の見出しの書き方（'≪ハイエース≫' か 'ハイエース'）"""
    wb = openpyxl.Workbook()
    ws = wb.active
    for i, c in enumerate(ie.DAY_COLS):
        ws.cell(date_row, c, datetime.datetime.combine(MON + datetime.timedelta(days=i), T(0)))
    ws.cell(5, 2, header)
    ws.cell(6, 2, '森本')                 # 迎えの運転手
    ws.cell(7, 2, '井上様'); ws.cell(7, 3, T(8, 30))
    ws.cell(8, 2, '岡田(ホームA)'); ws.cell(8, 3, T(8, 45))
    ws.cell(9, 2, '川口')                 # 送りの運転手
    ws.cell(10, 2, '井上様'); ws.cell(10, 3, T(15, 40))
    return wb, ws


def trip(w):
    return w['days']['1']['trips']['v1']


# ファニー：日付は2行目、見出しは ≪ ≫
wb, ws = week_sheet(2, '≪ハイエース≫')
w = ie.parse_sheet(ws)
check('ファニーの形：週の月曜', w and w['weekStart'] == MON.isoformat())
check('ファニーの形：迎え2人・送り1人・運転手', w and len(trip(w)['out']['rows']) == 2 and len(trip(w)['ret']['rows']) == 1
      and trip(w)['out']['driver'] == '森本' and trip(w)['ret']['driver'] == '川口')
ws.cell(12, 2, 'ハイエース点検')        # ≪ ≫ のある表では、連絡らんの車の名前を見出しにしない
w = ie.parse_sheet(ws, {'ハイエース'})
check('ファニーの形：連絡らんの車の名前は見出しにしない', w and len(w['vans']) == 1)

# ひといき：日付は3行目
wb, ws = week_sheet(3, '≪ハイエース≫')
w = ie.parse_sheet(ws)
check('ひといきの形：日付が3行目でも読める', w and w['weekStart'] == MON.isoformat() and len(trip(w)['out']['rows']) == 2)

# ふぃっと：日付は1行目、見出しはかこみ無し、「朝　残り」から下は車ではない
wb, ws = week_sheet(1, 'ハイエース　運動会')
ws.cell(20, 2, '朝　残り'); ws.cell(21, 2, '小林'); ws.cell(21, 3, T(9, 0))
w = ie.parse_sheet(ws, {'ハイエース'})
check('ふぃっとの形：かこみ無しの見出し（書き足しつき）', w and [v['name'] for v in w['vans']] == ['ハイエース'])
check('ふぃっとの形：「朝　残り」から下は読まない', w and len(trip(w)['out']['rows']) == 2)
check('ふぃっとの形：--seats が無いと車が見つからない', not ie.parse_sheet(ws)['vans'])


# 利用記録兼シフト：日の見出しが数字（ファニー・ふぃっと）でも日付（ひといき）でも読める
def month_sheet(as_date):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.cell(3, 2, '氏　名')
    for d in range(1, 31):
        ws.cell(3, 2 + d, datetime.datetime(2026, 11, d) if as_date else d)
    ws.cell(4, 2, '山田 一郎'); ws.cell(4, 2 + 23, '予'); ws.cell(5, 2 + 23, '西区送り')
    ws.cell(6, 2, '森本 花子'); ws.cell(6, 2 + 24, '欠')
    ws.cell(8, 2, 'デイ利用者数')
    return ws


for as_date in (False, True):
    days = ia.read_month(month_sheet(as_date), 2026, 11)
    label = '日付の見出し' if as_date else '数字の見出し'
    d23 = days.get(datetime.date(2026, 11, 23), [])
    d24 = days.get(datetime.date(2026, 11, 24), [])
    check('利用予定（%s）：予定と送り場所' % label, len(d23) == 1 and d23[0].get('retPlace') == '西区')
    check('利用予定（%s）：欠席' % label, len(d24) == 1 and d24[0].get('absent'))

# ショートステイ（八幡が丘）の送迎表：日付は4行目、月〜日、「送り出し」「迎え」「他事業所対応」
wb = openpyxl.Workbook()
ws = wb.active
for i, c in enumerate(ie.STAY_DAY_COLS):
    ws.cell(4, c, datetime.datetime.combine(MON + datetime.timedelta(days=i), T(0)))
ws.cell(7, 2, '送り出し')
ws.cell(8, 14, '森本')
ws.cell(9, 14, '井上　ホームA'); ws.cell(9, 15, T(9, 30))
ws.cell(10, 14, '岡田　自宅'); ws.cell(10, 15, T(10, 0))
ws.cell(20, 2, '他事業所対応')
ws.cell(21, 14, '小林様　ほかの事業所が送る')
ws.cell(31, 2, '迎え')
ws.cell(32, 8, '川口')
ws.cell(33, 8, '山田　ホームB'); ws.cell(33, 9, T(15, 30))
check('八幡が丘の形：見分けられる', ie.is_stay_sheet(ws) and not ie.is_stay_sheet(week_sheet(2, '≪ハイエース≫')[1]))
w = ie.parse_stay_sheet(ws)
sun, thu = w['days']['7']['trips']['v1'], w['days']['4']['trips']['v1']
check('八幡が丘の形：週の月曜', w['weekStart'] == MON.isoformat())
check('八幡が丘の形：日曜の送り出し（名字と行き先、自宅は空）', [(r['name'], r['place']) for r in sun['out']['rows']] == [('井上', 'ホームA'), ('岡田', '')] and sun['out']['driver'] == '森本')
check('八幡が丘の形：木曜の迎え', [r['name'] for r in thu['ret']['rows']] == ['山田'] and thu['ret']['driver'] == '川口')
check('八幡が丘の形：他事業所対応は連絡らんへ', w['days']['7']['notes'] == ['小林様 ほかの事業所が送る'])   # 全角のすき間は半角になる

# ショートステイの泊まりの表：部屋ごとに 氏名／短期入所サービス／送迎／食事
wb = openpyxl.Workbook()
ws = wb.active
for d in range(1, 31):
    ws.cell(3, 2 + d, d)
ws.cell(10, 1, '1号室')
ws.cell(10, 2 + 26, '井上太郎'); ws.cell(10, 2 + 27, '井上太郎'); ws.cell(10, 2 + 28, '山田花子')
ws.cell(11, 2, '短期入所サービス')
ws.cell(12, 2, '送迎加算'); ws.cell(12, 2 + 26, '迎'); ws.cell(12, 2 + 27, '送'); ws.cell(12, 2 + 28, 'なし')
ws.cell(13, 2, '食事')
# 同じ部屋の下の段：名前の段にメモ（「9時迎え」）だけが書いてある
ws.cell(14, 2, '氏名'); ws.cell(14, 2 + 28, '9時迎え')
ws.cell(15, 2, '短期入所サービス'); ws.cell(16, 2, '送迎加算'); ws.cell(17, 2, '食事')
check('泊まりの表：見分けられる', ia.is_stay_month(ws))
days = ia.read_stay_month(ws, 2026, 11, known={'井上'})
d26, d27, d28 = (days.get(datetime.date(2026, 11, n), []) for n in (26, 27, 28))
check('泊まりの表：「迎」は午後の便（ret）、名字は送迎表から', len(d26) == 1 and d26[0]['family'] == '井上' and d26[0]['ret'] and not d26[0]['out'])
check('泊まりの表：「送」は午前の便（out）', len(d27) == 1 and d27[0]['out'] and not d27[0]['ret'])
check('泊まりの表：「なし」は送迎しない・名字が分からなければフルネーム', len(d28) == 1 and not d28[0]['out'] and not d28[0]['ret'] and d28[0]['family'] == '山田花子')
check('泊まりの表：部屋の番号は「1号室」から', d26[0]['room'] == 1)
check('泊まりの表：名前の段のメモは人として数えず、同じ部屋の人のメモにする', len(d28) == 1 and d28[0].get('note') == '9時迎え')
mw = ia.month_weeks('2026-12')
check('--month：その月にかかる週の月曜を、前後1週ずつ多く', mw[0] == datetime.date(2026, 11, 23) and mw[-1] == datetime.date(2027, 1, 4) and len(mw) == 7)

# 月間予定表（活動予定表）：日付の行の下に 活動①〜④。内職ははずす。下の「プール予定表」は読まない
wb = openpyxl.Workbook()
ws = wb.active
ws.title = '202701'
ws.cell(1, 13, 'ふぃっと活動予定表')
D = lambda m, d: datetime.datetime(2027 if m == 1 else 2026, m, d)
for i, c in enumerate((2, 5, 8, 11, 14, 17, 20)):
    ws.cell(4, c, D(12, 27 + i) if 27 + i <= 31 else D(1, i - 4))     # 12/27（日）〜 1/2（土）
    ws.cell(9, c, D(1, 3 + i))                                        # 1/3（日）〜 1/9（土）
for r, label in ((5, '活動①'), (6, '活動②'), (10, '活動①'), (11, '活動②'), (12, '活動③')):
    ws.cell(r, 1, label)
ws.cell(6, 17, '年末のそうじ')              # 1/1（金）＝この月の日
ws.cell(5, 5, '12月の活動')                 # 12/28＝前の月の日。12月のシートが正なので読まない
ws.cell(10, 5, 'クッキング'); ws.cell(11, 5, '内職'); ws.cell(12, 5, '西村(納品) AM')
ws.cell(10, 8, '内職'); ws.cell(11, 8, '新年会')
ws.cell(20, 13, 'プール予定表')
ws.cell(22, 5, D(1, 4)); ws.cell(23, 1, '活動①'); ws.cell(23, 5, 'プールの日')
buf = io.BytesIO(); wb.save(buf)
acts = ia.read_activities(io.BytesIO(buf.getvalue()), [datetime.date(2027, 1, 4), datetime.date(2026, 12, 28)])
check('活動予定表：その日の活動を読む・内職ははずす', acts['2027-01-04'] == {'1': ['クッキング', '西村(納品) AM'], '2': ['新年会']})
check('活動予定表：前の月の日は読まない・下の別の表は読まない', acts['2026-12-28'] == {'5': ['年末のそうじ']})
check('活動予定表：はずす言葉は変えられる', ia.read_activities(io.BytesIO(buf.getvalue()), [datetime.date(2027, 1, 4)], skip=('新年会',))['2027-01-04']['2'] == ['内職'])

# 方面：住所の一覧から、市区と町名までを取り出す（番地は持たない）
check('方面：番地を落として、市区と町名にする', ia.area_of('〒733-0000 広島県広島市西区己斐本町1丁目2-3') == '広島市西区 己斐本町')
check('方面：廿日市市・五日市町大字の形', ia.area_of('廿日市市宮内4丁目1-1') == '廿日市市 宮内' and ia.area_of('広島市佐伯区五日市町大字美鈴園10') == '広島市佐伯区 美鈴園')
wb = openpyxl.Workbook()
ws = wb.active
for c, h in enumerate(('No', '氏名', '住所', 'ファニー', 'ふいっと'), 1):
    ws.cell(1, c, h)
for r, row in enumerate(((1, '森　太郎', '広島市西区己斐本町1-2-3', '○', None), (2, '森　花子', '廿日市市宮内4丁目', None, '○'), (3, '川口 一郎', '広島市南区宇品神田2-1', '○', None), (4, '石田 二郎', '広島市中区江波南1-1', '○', None), (5, '石田 三郎', '広島市中区光南2-2', '○', None)), 2):
    for c, v in enumerate(row, 1):
        ws.cell(r, c, v)
buf = io.BytesIO(); wb.save(buf)
people = ia.read_areas(io.BytesIO(buf.getvalue()), 'ファニー')
got = ia.areas_for(people, [{'name': '森 太郎', 'family': '森'}, {'name': '川口 一郎', 'family': '川口'}, {'name': '石田', 'family': '石田'}, {'name': '西村 四郎', 'family': '西村'}])
check('方面：その事業所の人だけ・氏名が合う人・名字が2人いて決まらない人は入れない', got == {'森': '広島市西区 己斐本町', '川口': '広島市南区 宇品神田'})

# 職員の表：名字だけを上から順に。社員番号・ヘルプ・利用者は入れない
wb = openpyxl.Workbook()
ws = wb.active
ws.cell(1, 2, '10日休み')
ws.cell(2, 3, datetime.datetime(2027, 1, 1))              # 見出しに「氏名」が無い形（ファニー）
for r, v in ((4, '森　太郎'), (5, 53), (6, '川口 花子'), (8, '【ヘルプ】'), (10, '森　次郎'), (12, 'ポー'), (14, '人数'), (16, '氏　　名'), (18, '石田 一郎')):
    ws.cell(r, 2, v)
ws.cell(16, 3, 1)
check('職員の表：名字だけ・番号とヘルプと利用者は入れない', ia.read_staff(ws, 1) == ['森', '川口', 'ポー'])
ws.cell(14, 2).value = None
check('職員の表：「人数」の行が無ければ読まない', ia.read_staff(ws, 1) == [])

w = {'staff': ['森', '川口', '石田']}
ia.pick_staff(w, ['西村', '森'], ['川口'])
check('職員の表：対象外の人をはずし、例外の人を足す', w == {'staff': ['森', '石田', '西村'], 'staffSkip': ['川口']})

print('だめが %d 件' % fails if fails else 'すべて OK')
sys.exit(1 if fails else 0)
