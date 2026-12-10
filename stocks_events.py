"""Cổ phiếu: tự điều chỉnh danh mục thật theo cổ tức / cổ phiếu thưởng.

Nguồn: lịch sự kiện công khai của VNDirect (api-finfo.vndirect.com.vn/v4/events), tải khi bấm "Cập nhật giá"
cho cả danh sách mã hệ đang theo dõi (không chỉ mã đang giữ), lưu ở stocks_events.json (không đưa lên git).

- STOCKDIV / KINDDIV "tỷ lệ 100:10": từ ngày giao dịch không hưởng quyền, cứ 100 cp nhận thêm 10 cp
  (làm tròn xuống). Tổng tiền mua giữ nguyên nên giá mua trung bình giảm.
- DIVIDEND "(500 đ/cp)": số cổ phiếu đang giữ trước ngày không hưởng quyền x 500 đ, trừ 5% thuế TNCN,
  vào tiền mặt từ ngày trả.
- ISSUE "... cho CĐHH, giá 15000 đ/cp" (quyền mua): không tự làm, chỉ nhắc, vì anh phải quyết định mua hay không.
- Sự kiện không đọc được tỷ lệ / số tiền: không đoán, chỉ nhắc để anh tự sửa.

Không đổi dữ liệu anh đã ghi: lần điều chỉnh đầu, số cổ phiếu và giá mua gốc được giữ ở "orig";
mỗi điều chỉnh ghi một dòng trong "adj". Sửa lệnh mua = sửa số gốc, các điều chỉnh tính lại từ đầu.
"""
import datetime as dt
import json
import math
import os
import re
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
EVENTS_FILE = HERE / 'stocks_events.json'
EVENTS_URL = 'https://api-finfo.vndirect.com.vn/v4/events'
USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
TYPES = ('DIVIDEND', 'STOCKDIV', 'KINDDIV', 'ISSUE')
DIVIDEND_TAX = 0.05           # thuế TNCN 5% trên cổ tức tiền, công ty trừ trước khi trả
BATCH = 20                    # số mã mỗi lần gọi

_RATIO = re.compile(r'(\d+(?:[.,]\d+)?)\s*:\s*(\d+(?:[.,]\d+)?)')
_CASH = re.compile(r'([\d.,]+)\s*(?:đ|đồng|vnd)\s*/\s*cp', re.I)


def _num(s):
    return float(s.replace(',', '.'))


def parse(raw: dict) -> dict | None:
    """Sự kiện VNDirect -> {id, ticker, kind: stock|cash|rights|unknown, ex_date, pay_date, ...}."""
    typ, note = raw.get('type'), (raw.get('note') or '').strip()
    ex = (raw.get('effectiveDate') or '')[:10] or None
    if typ not in TYPES or not ex:
        return None
    ev = {'id': str(raw.get('id') or f"{raw.get('code')}-{typ}-{ex}"), 'ticker': str(raw.get('code') or '').upper(),
          'type': typ, 'ex_date': ex, 'pay_date': (raw.get('actualDate') or '')[:10] or None, 'note': note}
    if typ in ('STOCKDIV', 'KINDDIV'):
        m = _RATIO.search(note)
        a, b = (_num(m.group(1)), _num(m.group(2))) if m else (0, 0)
        if a > 0 and b > 0:
            ev.update(kind='stock', ratio_a=a, ratio_b=b, ratio=f"{m.group(1)}:{m.group(2)}")
        else:
            ev['kind'] = 'unknown'
    elif typ == 'DIVIDEND':
        m = _CASH.search(note)
        per = _num(m.group(1).replace('.', '').replace(',', '')) if m else 0
        if per > 0:
            ev.update(kind='cash', per_share=per)
        else:
            ev['kind'] = 'unknown'
    else:   # ISSUE: chỉ quan tâm phát hành cho cổ đông hiện hữu (quyền mua)
        if 'CĐHH' not in note.upper() and 'HIỆN HỮU' not in note.upper():
            return None
        ev['kind'] = 'rights'
    return ev


def _get(params):
    url = f'{EVENTS_URL}?{urllib.parse.urlencode(params)}'
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode('utf-8'))


def fetch(tickers, since: str) -> list[dict]:
    """Mọi sự kiện cổ tức / thưởng / quyền mua của các mã, từ ngày since (YYYY-MM-DD)."""
    out, tickers = {}, sorted(set(tickers))
    for i in range(0, len(tickers), BATCH):
        q = (f"code:{','.join(tickers[i:i + BATCH])}~type:{','.join(TYPES)}"
             f"~locale:VN~effectiveDate:gte:{since}")
        page, pages = 1, 1
        while page <= pages:
            data = _get({'q': q, 'sort': 'effectiveDate:asc', 'size': 500, 'page': page})
            pages = int(data.get('totalPages') or 1)
            for raw in data.get('data') or []:
                ev = parse(raw)
                if ev:
                    out[ev['id']] = ev
            page += 1
    return sorted(out.values(), key=lambda e: (e['ex_date'], e['ticker']))


def refresh(tickers, since: str) -> dict:
    data = {'fetched_at': dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S'), 'since': since,
            'events': fetch(tickers, since)}
    tmp = EVENTS_FILE.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    os.replace(tmp, EVENTS_FILE)
    return data


def load() -> dict:
    try:
        return json.loads(EVENTS_FILE.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {'fetched_at': None, 'events': []}


# ---------------------------------------------------------------- áp vào danh mục
def _done(item, ev_id):
    return any(a['event'] == ev_id for a in item.get('adj', []))


def _cash_record(ev, item, qty):
    amount = round(qty * ev['per_share'] * (1 - DIVIDEND_TAX))
    return {'event': ev['id'], 'lot': item['id'], 'ticker': item['ticker'], 'ex_date': ev['ex_date'],
            'pay_date': ev['pay_date'], 'per_share': ev['per_share'], 'qty': qty, 'amount': amount}


def apply(book: dict, events: list[dict], today: str) -> bool:
    """Áp các sự kiện đã tới ngày không hưởng quyền vào danh mục (mọi hệ). Trả True nếu có thay đổi.
    Cùng ngày: cổ tức tiền tính trên số cổ phiếu trước khi nhận cổ phiếu thưởng."""
    by_ticker = {}
    for ev in events:
        if ev.get('kind') in ('stock', 'cash') and ev['ex_date'] <= today:
            by_ticker.setdefault(ev['ticker'], []).append(ev)
    for evs in by_ticker.values():
        evs.sort(key=lambda e: (e['ex_date'], 0 if e['kind'] == 'cash' else 1))
    changed = False
    for b in book.values():
        if not isinstance(b, dict):
            continue
        divs = b.setdefault('dividends', [])
        for pos in b.get('positions', []):
            for ev in by_ticker.get(pos['ticker'], []):
                if ev['ex_date'] <= pos['buy_date'] or _done(pos, ev['id']):
                    continue
                pos.setdefault('orig', {'qty': pos['qty'], 'buy_price': pos['buy_price']})
                if ev['kind'] == 'stock':
                    # Nhiều đợt cùng ngày đều tính trên số cổ phiếu trước ngày đó
                    base = pos['qty'] - sum(x['added'] for x in pos.get('adj', [])
                                            if x['kind'] == 'stock' and x['ex_date'] == ev['ex_date'])
                    added = math.floor(base * ev['ratio_b'] / ev['ratio_a'])
                    cost = pos['qty'] * pos['buy_price']
                    pos['qty'] += added
                    pos['buy_price'] = round(cost / pos['qty'], 2)
                    pos.setdefault('adj', []).append({'event': ev['id'], 'kind': 'stock', 'ex_date': ev['ex_date'],
                                                      'ratio': ev['ratio'], 'added': added})
                else:
                    divs.append(_cash_record(ev, pos, pos['qty']))
                    pos.setdefault('adj', []).append({'event': ev['id'], 'kind': 'cash', 'ex_date': ev['ex_date'],
                                                      'per_share': ev['per_share']})
                changed = True
        # Lệnh đã bán sau ngày không hưởng quyền vẫn được nhận cổ tức tiền
        for row in b.get('closed', []):
            for ev in by_ticker.get(row['ticker'], []):
                if (ev['kind'] != 'cash' or not row['buy_date'] < ev['ex_date'] <= row['sell_date']
                        or _done(row, ev['id'])):
                    continue
                divs.append(_cash_record(ev, row, row['qty']))
                row.setdefault('adj', []).append({'event': ev['id'], 'kind': 'cash', 'ex_date': ev['ex_date'],
                                                  'per_share': ev['per_share']})
                changed = True
    return changed


def notices(book: dict, events: list[dict], today: str) -> list[dict]:
    """Sự kiện cần anh tự xử lý, của mã đang giữ, trong 60 ngày qua hoặc sắp tới:
    quyền mua, hoặc cổ tức không đọc được tỷ lệ / số tiền."""
    recent = (dt.date.fromisoformat(today) - dt.timedelta(days=60)).isoformat()
    held = {}
    for key, b in book.items():
        if not isinstance(b, dict):
            continue
        for pos in b.get('positions', []):
            first = held.get(pos['ticker'])
            held[pos['ticker']] = pos['buy_date'] if first is None else min(first, pos['buy_date'])
    return [ev for ev in events
            if ev.get('kind') in ('rights', 'unknown') and ev['ticker'] in held
            and ev['ex_date'] > held[ev['ticker']] and ev['ex_date'] >= recent]
