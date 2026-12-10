"""
Lay du lieu FTMO bang token (JWT) copy tu F12, khong can file Excel.

Mot token FTMO doc duoc MOI tai khoan trong ho so, nen chi can dan 1 lan:
  1. GET  /api/v1/account/overview          -> danh sach tai khoan + vong thi + trang thai
  2. POST /api/v1/trading-journal/{login}   -> lich su lenh da dong cua tung tai khoan

Du lieu luu vao SQLite 'FTMO' (da nam trong .gitignore):
  - bang ftmo_accounts: moi login FTMO tra ve, kem vong thi / trang thai
  - bang ftmo_trades:   lenh da dong, theo login

Token chi dung trong luc goi API: khong ghi xuong file, khong in ra log
(JWT cua FTMO chua ho ten + email).
"""

from __future__ import annotations

import base64
import json
import os
import re
import sqlite3
import time
import urllib.error
import urllib.request
from datetime import datetime

DB_FTMO = 'FTMO'
# Cho phep tro sang server gia lap khi kiem thu; mac dinh la API that cua FTMO.
API_BASE = os.environ.get('FTMO_API_BASE', 'https://gw2.ftmo.com').rstrip('/')
OVERVIEW_PATH = '/api/v1/account/overview'
JOURNAL_PATH = '/api/v1/trading-journal/{login}'
# Body bo loc ma trang Trading Journal gui (khong loc, sap xep theo gio dong lenh)
JOURNAL_BODY = '{"filters":[],"sort":[{"key":"closeAt","direction":"desc"}]}'
PAGE_SIZE = 100
MAX_PAGES = 200

CRYPTO_METALS = {"XAUUSD", "XAGUSD", "BTCUSD", "ETHUSD", "XPTUSD", "XPDUSD"}


class FtmoError(Exception):
    """Loi co thong bao tieng Viet de hien thang cho nguoi dung."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# --------------------------------------------------------------------------- #
# Token
# --------------------------------------------------------------------------- #
JWT_RE = re.compile(r'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+')


def extract_token(text: str) -> str:
    """Nhan token tran, 'Bearer ...', dong 'authorization: Bearer ...' hoac ca cURL."""
    match = JWT_RE.search(text or '')
    if not match:
        raise FtmoError("Không tìm thấy token trong nội dung đã dán. Hãy copy giá trị "
                        "Authorization (bắt đầu bằng 'Bearer eyJ...') hoặc 'Copy as cURL (bash)'.")
    return match.group(0)


def token_seconds_left(token: str) -> int | None:
    """Doc han token tu JWT (chi giai ma local, khong gui di dau). None neu khong doc duoc."""
    try:
        payload = token.split('.')[1]
        payload += '=' * (-len(payload) % 4)
        exp = json.loads(base64.urlsafe_b64decode(payload))['exp']
        return int(exp - time.time())
    except Exception:
        return None


# --------------------------------------------------------------------------- #
# Goi API
# --------------------------------------------------------------------------- #
def _request(token: str, path: str, body: str | None = None):
    req = urllib.request.Request(API_BASE + path, data=body.encode('utf-8') if body else None,
                                 method='POST' if body else 'GET')
    req.add_header('Authorization', f'Bearer {token}')
    req.add_header('Accept', 'application/json')
    req.add_header('Content-Type', 'application/json')
    req.add_header('Origin', 'https://trader.ftmo.com')
    req.add_header('Referer', 'https://trader.ftmo.com/')
    req.add_header('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise FtmoError("FTMO từ chối token (hết hạn hoặc sai). F5 trang FTMO rồi copy token mới.",
                            status=401)
        raise FtmoError(f"FTMO trả lỗi HTTP {e.code} khi gọi {path.split('?')[0]}.", status=502)
    except urllib.error.URLError as e:
        raise FtmoError(f"Không kết nối được tới FTMO ({e.reason}).", status=502)


def fetch_overview(token: str) -> list[dict]:
    data = _request(token, OVERVIEW_PATH)
    items = data.get('accountOverviewItems') if isinstance(data, dict) else None
    if items is None:
        raise FtmoError("Phản hồi account/overview của FTMO không đúng định dạng.", status=502)
    return items


def fetch_journal(token: str, login) -> list[dict]:
    items: list[dict] = []
    for page in range(1, MAX_PAGES + 1):
        path = JOURNAL_PATH.format(login=login) + f'?page={page}&size={PAGE_SIZE}'
        data = _request(token, path, JOURNAL_BODY)
        batch = data.get('items', []) if isinstance(data, dict) else []
        items.extend(batch)
        total = (data.get('pageInfo') or {}).get('total') if isinstance(data, dict) else None
        if not batch or (total is not None and len(items) >= total):
            break
    return items


# --------------------------------------------------------------------------- #
# Chuyen doi du lieu
# --------------------------------------------------------------------------- #
def _num(v):
    """FTMO tra so theo 3 kieu:
    - tien: {'value': 1000000, 'decimal': 2, 'currency': 'USD'}  -> so nguyen tinh theo xu = 10000.00
    - gia:  {'value': 159.674, 'formattedNumber': '159.674'}     -> 159.674
    - so tran."""
    if isinstance(v, dict):
        decimal = v.get('decimal')
        v = v.get('value')
        if isinstance(decimal, int) and isinstance(v, int):
            return v / (10 ** decimal)
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def _time(v):
    # Journal FTMO ghi gio server (khong offset), dang '2026-11-30T09:29:14'
    return v.replace('T', ' ')[:19] if isinstance(v, str) else None


def pip_size(symbol: str) -> float:
    """Pip theo quy uoc FTMO: cap JPY 0.01, FX 0.0001, vang/chi so/crypto 1.0.
    (pipProfit cua FTMO sai voi nhieu lenh FX cu nen tu tinh lai.)"""
    s = str(symbol or '').upper().split('.')[0]
    if 'JPY' in s:
        return 0.01
    if len(s) == 6 and s.isalpha() and s not in CRYPTO_METALS:
        return 0.0001
    return 1.0


def journal_to_trade(item: dict) -> dict:
    direction = str(item.get('orderType') or 'buy').upper()
    open_price = _num(item.get('openPrice')) or 0.0
    close_price = _num(item.get('closePrice')) or 0.0
    sl = _num(item.get('stopLoss'))
    tp = _num(item.get('profitTarget'))
    sign = 1 if direction == 'BUY' else -1
    pips = round(sign * (close_price - open_price) / pip_size(item.get('symbol')), 1)

    # R:R giu dung cong thuc dang dung voi file Excel (init_db.py), de so lieu khong doi.
    # Luu y: SL/TP trong journal la gia tri CUOI CUNG (thuong da doi ve hoa von).
    rr = 2.0
    if sl and open_price and abs(open_price - sl) > 0:
        risk = abs(open_price - sl)
        reward = abs(tp - open_price) if tp else abs(close_price - open_price)
        rr = round(min(max(reward / risk, 0.5), 5.0), 1)

    swap = float(item.get('realizedSwap') or 0.0)
    commission = float(item.get('realizedCommission') or 0.0)
    profit = float(item.get('realizedProfit') or 0.0)
    net = item.get('netProfit')
    net_profit = round(float(net), 2) if net is not None else round(profit + swap + commission, 2)

    return {
        'trade_id': int(item['ticket']),
        'open_time': _time(item.get('openedAt')),
        'close_time': _time(item.get('closedAt')),
        'type': direction,
        'volume': float(item.get('volume') or 0.0),
        'symbol': str(item.get('symbol') or '').upper(),
        'open_price': open_price,
        'close_price': close_price,
        'sl': sl,
        'tp': tp,
        'swap': swap,
        'commission': commission,
        'profit': profit,
        'net_profit': net_profit,
        'pips': pips,
        'rr': rr,
        'duration': int(item.get('duration') or 0),
    }


def size_label(capital) -> str:
    if not capital:
        return ''
    if capital >= 1000 and capital % 1000 == 0:
        return f"{int(capital // 1000)}k"
    return f"{capital:,.0f}"


STAGE_NAMES = {'challenge': 'Challenge', 'verification': 'Verification', 'ftmo_account': 'FTMO Account'}


# Luat quy FTMO (% von ban dau): muc tieu loi nhuan, lo toi da trong ngay, lo toi da.
# None = khong co muc tieu (tai khoan that).
# daily_base: lo ngay tinh tren von ban dau ('initial', mac dinh) hay so du dau ngay ('day_start', 1-Step).
RULES = {
    ('two_step', 'challenge'):    {'target': 10, 'daily': 5, 'max': 10},
    ('two_step', 'verification'): {'target': 5,  'daily': 5, 'max': 10},
    ('two_step', 'ftmo_account'): {'target': None, 'daily': 5, 'max': 10},
    ('one_step', 'challenge'):    {'target': 10, 'daily': 3, 'max': 10, 'daily_base': 'day_start'},
    ('one_step', 'verification'): {'target': 10, 'daily': 3, 'max': 10, 'daily_base': 'day_start'},
    ('one_step', 'ftmo_account'): {'target': None, 'daily': 3, 'max': 10, 'daily_base': 'day_start'},
}


def rules_for(acc: dict):
    return RULES.get(((acc.get('product_line') or '').lower(), (acc.get('type') or '').lower()))


def classify(acc: dict) -> dict:
    """Xep tai khoan vao nhom live / challenge / ended va dat nhan vong thi."""
    typ = (acc.get('type') or '').lower()
    status = (acc.get('status') or '').lower()
    result = (acc.get('result') or '').lower()
    line = (acc.get('product_line') or '').lower()

    if typ == 'ftmo_account':
        stage = 'FTMO Account'
    elif line == 'one_step':
        stage = f"1-Step · {STAGE_NAMES.get(typ, typ or '?')}"
    elif typ == 'challenge':
        stage = 'Vòng 1 · Challenge'
    elif typ == 'verification':
        stage = 'Vòng 2 · Verification'
    else:
        stage = typ or 'Không rõ'

    ended = status == 'ended' or result not in ('', 'ongoing')
    if ended:
        group = 'ended'
        outcome = {'passed': 'Đạt', 'failed': 'Trượt'}.get(result, result or 'Đã kết thúc')
        state = outcome
    elif typ == 'ftmo_account':
        group, state = 'live', 'Đang chạy'
    else:
        group = 'challenge'
        state = 'Chưa giao dịch' if status == 'ready' else 'Đang thi'
    return {'group': group, 'stage': stage, 'state': state}


# --------------------------------------------------------------------------- #
# Database
# --------------------------------------------------------------------------- #
def _connect(db_file=DB_FTMO):
    conn = sqlite3.connect(db_file)
    conn.row_factory = sqlite3.Row
    conn.execute("""
        CREATE TABLE IF NOT EXISTS ftmo_accounts (
            login INTEGER PRIMARY KEY,
            platform TEXT,
            type TEXT,
            status TEXT,
            result TEXT,
            product_line TEXT,
            initial_balance REAL,
            currency TEXT,
            end_at TEXT,
            last_seen TEXT,
            last_sync TEXT,
            trades_count INTEGER DEFAULT 0
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS ftmo_trades (
            login INTEGER NOT NULL,
            trade_id INTEGER NOT NULL,
            open_time TEXT,
            close_time TEXT,
            type TEXT,
            volume REAL,
            symbol TEXT,
            open_price REAL,
            close_price REAL,
            sl REAL,
            tp REAL,
            swap REAL,
            commission REAL,
            profit REAL,
            net_profit REAL,
            pips REAL,
            rr REAL,
            duration INTEGER,
            PRIMARY KEY (login, trade_id)
        )
    """)
    return conn


def list_accounts(db_file=DB_FTMO) -> list[dict]:
    if not os.path.exists(db_file):
        return []
    conn = _connect(db_file)
    rows = [dict(r) for r in conn.execute("SELECT * FROM ftmo_accounts")]
    conn.close()
    out = []
    for r in rows:
        info = classify(r)
        capital = r['initial_balance'] or 0
        out.append({
            'id': f"ftmo-{r['login']}",
            'broker': 'FTMO',
            'login': str(r['login']),
            'name': f"FTMO {size_label(capital)}".strip(),
            'capital': capital,
            'group': info['group'],
            'stage': info['stage'],
            'state': info['state'],
            'end_at': r['end_at'],
            'rules': rules_for(r),
            'last_sync': r['last_sync'],
            'trades_count': r['trades_count'] or 0,
        })
    return out


def get_trades(login, db_file=DB_FTMO) -> list[dict]:
    if not os.path.exists(db_file):
        return []
    conn = _connect(db_file)
    rows = conn.execute("""
        SELECT * FROM ftmo_trades WHERE login = ?
        ORDER BY close_time ASC, trade_id ASC
    """, (int(login),)).fetchall()
    conn.close()
    trades = []
    for r in rows:
        trades.append({
            'id': r['trade_id'],
            'date': (r['close_time'] or r['open_time'] or '').split(' ')[0] or None,
            'open_time': r['open_time'],
            'close_time': r['close_time'],
            'symbol': r['symbol'],
            'direction': r['type'] or 'BUY',
            'volume': r['volume'],
            'open_price': r['open_price'],
            'close_price': r['close_price'],
            'pips': r['pips'],
            'amount': r['net_profit'] or 0.0,
            'rr': r['rr'] if r['rr'] is not None else 2.0,
            'duration': r['duration'] or 0,
        })
    return trades


# --------------------------------------------------------------------------- #
# Dong bo
# --------------------------------------------------------------------------- #
def sync(token_text: str, db_file=DB_FTMO, log=print) -> dict:
    token = extract_token(token_text)
    left = token_seconds_left(token)
    if left is not None and left <= 0:
        raise FtmoError(f"Token đã hết hạn {(-left) // 60} phút trước (token FTMO chỉ sống ~5 phút). "
                        "F5 trang FTMO rồi copy token mới.", status=401)

    overview = fetch_overview(token)
    now = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    conn = _connect(db_file)
    known = {r['login']: dict(r) for r in conn.execute("SELECT * FROM ftmo_accounts")}

    report = []
    for item in overview:
        if item.get('isCanceled') or item.get('isVisible') is False:
            continue
        try:
            login = int(item['login'])
        except (KeyError, TypeError, ValueError):
            continue
        acc = {
            'login': login,
            'platform': item.get('platform'),
            'type': item.get('type'),
            'status': item.get('status'),
            'result': item.get('result'),
            'product_line': item.get('productLine'),
            'initial_balance': _num(item.get('initialBalance')),
            'currency': (item.get('initialBalance') or {}).get('currency') if isinstance(item.get('initialBalance'), dict) else None,
            'end_at': item.get('end'),
        }
        prev = known.get(login)
        conn.execute("""
            INSERT INTO ftmo_accounts (login, platform, type, status, result, product_line,
                                       initial_balance, currency, end_at, last_seen)
            VALUES (:login, :platform, :type, :status, :result, :product_line,
                    :initial_balance, :currency, :end_at, :now)
            ON CONFLICT(login) DO UPDATE SET
                platform=excluded.platform, type=excluded.type, status=excluded.status,
                result=excluded.result, product_line=excluded.product_line,
                initial_balance=excluded.initial_balance, currency=excluded.currency,
                end_at=excluded.end_at, last_seen=excluded.last_seen
        """, {**acc, 'now': now})
        conn.commit()

        info = classify(acc)
        # Tai khoan da ket thuc tu lan tai truoc va van ket thuc: lenh khong doi nua, bo qua.
        already_final = (prev is not None and prev.get('last_sync')
                         and (prev.get('status') or '').lower() == 'ended'
                         and (acc.get('status') or '').lower() == 'ended')
        entry = {'login': str(login), 'group': info['group'], 'stage': info['stage'],
                 'state': info['state'], 'skipped': bool(already_final)}
        if already_final:
            entry['trades'] = prev.get('trades_count') or 0
            report.append(entry)
            continue

        try:
            trades = [journal_to_trade(x) for x in fetch_journal(token, login)]
        except FtmoError as e:
            if e.status == 401:
                conn.close()
                raise
            entry['error'] = str(e)
            report.append(entry)
            log(f"[FTMO] #{login}: loi {e}")
            continue

        conn.execute("DELETE FROM ftmo_trades WHERE login = ?", (login,))
        conn.executemany("""
            INSERT OR REPLACE INTO ftmo_trades (login, trade_id, open_time, close_time, type, volume,
                symbol, open_price, close_price, sl, tp, swap, commission, profit, net_profit,
                pips, rr, duration)
            VALUES (:login, :trade_id, :open_time, :close_time, :type, :volume, :symbol,
                    :open_price, :close_price, :sl, :tp, :swap, :commission, :profit,
                    :net_profit, :pips, :rr, :duration)
        """, [{**t, 'login': login} for t in trades])
        conn.execute("UPDATE ftmo_accounts SET last_sync = ?, trades_count = ? WHERE login = ?",
                     (now, len(trades), login))
        conn.commit()
        entry['trades'] = len(trades)
        report.append(entry)
        log(f"[FTMO] #{login} ({info['stage']}, {info['state']}): {len(trades)} lenh")

    conn.close()
    return {'synced_at': now, 'accounts': report}
