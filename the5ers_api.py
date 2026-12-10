"""
Lay du lieu The5ers bang token (JWT) copy tu F12, khong can file Excel.

Mot token The5ers doc duoc MOI tai khoan cua nguoi dung, nen chi can dan 1 lan:
  1. GET /account/paginate?page=&limit=   -> danh sach tai khoan (loai, trang thai, chuong trinh)
  2. GET /program-config/{id}             -> ten chuong trinh, co tai khoan, vong may (luu cache)
  3. GET /position/all/{so tai khoan}     -> lich su lenh cua tung tai khoan

Du lieu luu vao SQLite 'the5ers' (da nam trong .gitignore):
  - the5ers_accounts, the5ers_programs, the5ers_trades

Token chi dung trong luc goi API: khong ghi xuong file, khong in ra log.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from ftmo_api import JWT_RE, size_label, token_seconds_left

DB_THE5ERS = 'the5ers'
# Cho phep tro sang server gia lap khi kiem thu; mac dinh la API that cua The5ers.
API_BASE = os.environ.get('THE5ERS_API_BASE', 'https://api.the5ers.com').rstrip('/')
ACCOUNTS_LIMIT = 50
POSITIONS_LIMIT = 100
MAX_PAGES = 200


class The5ersError(Exception):
    """Loi co thong bao tieng Viet de hien thang cho nguoi dung."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# --------------------------------------------------------------------------- #
# Token + goi API
# --------------------------------------------------------------------------- #
def extract_token(text: str) -> str:
    match = JWT_RE.search(text or '')
    if match:
        return match.group(0)
    token = re.sub(r'^\s*(authorization:\s*)?(bearer\s+)?', '', text or '', flags=re.I).strip()
    if not token:
        raise The5ersError("Chưa có token. Hãy copy giá trị authorization (Bearer eyJ...) từ F12.")
    return token


def _request(token: str, path: str):
    req = urllib.request.Request(API_BASE + path)
    req.add_header('Authorization', f'Bearer {token}')
    req.add_header('x-brand', '5ers')
    req.add_header('Accept', 'application/json')
    req.add_header('Origin', 'https://hub.the5ers.com')
    req.add_header('Referer', 'https://hub.the5ers.com/')
    req.add_header('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise The5ersError("The5ers từ chối token (hết hạn hoặc sai). F5 trang The5ers Hub rồi copy token mới.",
                               status=401)
        raise The5ersError(f"The5ers trả lỗi HTTP {e.code} khi gọi {path.split('?')[0]}.", status=502)
    except urllib.error.URLError as e:
        raise The5ersError(f"Không kết nối được tới The5ers ({e.reason}).", status=502)


def _results(data) -> list:
    if isinstance(data, dict):
        inner = data.get('data')
        if isinstance(inner, dict) and isinstance(inner.get('results'), list):
            return inner['results']
        if isinstance(inner, list):
            return inner
    if isinstance(data, list):
        return data
    raise The5ersError("Phản hồi của The5ers không đúng định dạng (không có data.results).", status=502)


def _paginate(token: str, path: str, limit: int, key) -> list:
    """Tai het cac trang. 'total' cua The5ers khong dang tin (co khi la so dong cua trang),
    nen dung khi trang tra ve it hon limit hoac khong con ban ghi moi."""
    items, seen = [], set()
    sep = '&' if '?' in path else '?'
    for page in range(1, MAX_PAGES + 1):
        batch = _results(_request(token, f"{path}{sep}page={page}&limit={limit}"))
        new = [x for x in batch if isinstance(x, dict) and key(x) not in seen]
        for x in new:
            seen.add(key(x))
        items.extend(new)
        if len(batch) < limit or not new:
            break
    return items


def fetch_accounts(token: str) -> list[dict]:
    return _paginate(token, '/account/paginate', ACCOUNTS_LIMIT, key=lambda a: a.get('_id'))


def fetch_program(token: str, config_id: str) -> dict:
    data = _request(token, f'/program-config/{config_id}')
    return data.get('data') if isinstance(data, dict) and isinstance(data.get('data'), dict) else {}


def fetch_positions(token: str, ts_account: str) -> list[dict]:
    return _paginate(token, f'/position/all/{ts_account}', POSITIONS_LIMIT,
                     key=lambda p: p.get('id') or p.get('externalId') or p.get('_id'))


# --------------------------------------------------------------------------- #
# Chuyen doi du lieu
# --------------------------------------------------------------------------- #
def _float(v, default=None):
    try:
        return float(v) if v is not None else default
    except (TypeError, ValueError):
        return default


def _time(v):
    # The5ers tra gio UTC dang '2026-10-21T13:07:16.750Z' -> '2026-10-21 13:07:16' (giu nhu code cu)
    return v.replace('T', ' ').replace('Z', '').split('.')[0][:19] if isinstance(v, str) else None


def position_to_trade(item: dict) -> dict | None:
    trade_id = item.get('id') or item.get('externalId') or item.get('_id')
    if not trade_id or item.get('isClosed') is False:
        return None
    side = str(item.get('side') or 'Buy').upper()
    direction = 'SELL' if ('SELL' in side or 'SHORT' in side) else 'BUY'
    open_time = _time(item.get('openDate') or item.get('createdAt'))
    close_time = _time(item.get('closeDate') or item.get('updatedAt'))
    open_price = _float(item.get('entry'), 0.0)
    close_price = _float(item.get('exit'), 0.0)
    sl = _float(item.get('sl'))
    tp = _float(item.get('tp'))
    swap = _float(item.get('swap'), 0.0)
    fee = _float(item.get('fee'), 0.0)
    # profitAndLoss cua The5ers da tru swap va phi (giu dung quy uoc cua code cu)
    net_profit = round(_float(item.get('profitAndLoss'), 0.0), 2)

    duration = 0
    if open_time and close_time:
        try:
            duration = int((datetime.strptime(close_time, '%Y-%m-%d %H:%M:%S')
                            - datetime.strptime(open_time, '%Y-%m-%d %H:%M:%S')).total_seconds())
        except ValueError:
            duration = int(((item.get('tradeScore') or {}).get('metrics') or {}).get('durationMinutes') or 0) * 60

    # R:R giu dung cong thuc dang dung o cac nguon khac (SL/TP la gia tri cuoi cung)
    rr = 2.0
    if sl and open_price and abs(open_price - sl) > 0:
        risk = abs(open_price - sl)
        reward = abs(tp - open_price) if tp else abs(close_price - open_price)
        rr = round(min(max(reward / risk, 0.5), 5.0), 1)

    return {
        'trade_id': str(trade_id),
        'open_time': open_time,
        'close_time': close_time,
        'type': direction,
        'volume': _float(item.get('quantity'), 0.0),
        'symbol': str(item.get('symbol') or '').upper(),
        'open_price': open_price,
        'close_price': close_price,
        'sl': sl,
        'tp': tp,
        'swap': swap,
        'commission': fee,
        'profit': round(net_profit - swap - fee, 2),
        'net_profit': net_profit,
        'pips': _float(item.get('pips'), 0.0),
        'rr': rr,
        'duration': duration,
    }


def is_paused(acc: dict) -> bool:
    """Tam khoa (khong phai huy): The5ers khoa tai khoan vi vuot so tai khoan cung loai duoc giu,
    giu nguyen so du va mo lai khi tai khoan kia ket thuc. Du lieu ghi
    disableReason = 'Maximum accounts notification' (dong thoi terminationReason = 'Cancelled')."""
    return 'maximum account' in str(acc.get('disable_reason') or '').lower()


def is_cancelled(acc: dict) -> bool:
    if is_paused(acc):
        return False
    return str(acc.get('termination_reason') or '').strip().lower() in ('cancelled', 'canceled')


def program_family(name: str) -> str:
    """'$5K High Stakes  - 2' -> 'High Stakes'; '$200K High Stakes 10% V' -> 'High Stakes'."""
    if not name:
        return ''
    if 'high stakes' in name.lower():
        return 'High Stakes'
    clean = re.sub(r'^\$?\s*[\d.,]+\s*[kKmM]?\s*', '', name)
    clean = re.sub(r'\s*-\s*(funded|\d+)\s*$', '', clean, flags=re.I)
    return re.sub(r'\s+', ' ', clean).strip()


def step_number(initials: str, name: str):
    m = re.match(r'^[A-Z]*?(\d+)-', initials or '')
    if m:
        return int(m.group(1))
    m = re.search(r'-\s*(\d+)\s*$', name or '')
    return int(m.group(1)) if m else 1


def rules_for(acc: dict):
    """Luat High Stakes (% von ban dau): vong 1 muc tieu 8%, vong 2 5%, funded khong co muc tieu;
    lo ngay 5%, lo toi da 10%. Chuong trinh khac: chua biet luat."""
    if program_family(acc.get('program_name') or '') != 'High Stakes':
        return None
    if (acc.get('type') or '').lower() == 'funded' or (acc.get('initials') or '').upper().startswith('F'):
        target = None
    else:
        target = 8 if step_number(acc.get('initials'), acc.get('program_name')) == 1 else 5
    return {'target': target, 'daily': 5, 'max': 10}


def classify(acc: dict) -> dict:
    """Xep tai khoan vao nhom live / challenge / ended va dat nhan vong thi."""
    typ = (acc.get('type') or '').lower()
    active = (acc.get('status') or '').lower() == 'active' and not acc.get('terminated')
    family = program_family(acc.get('program_name') or '')
    funded = typ == 'funded' or (acc.get('initials') or '').upper().startswith('F')

    if funded:
        stage = f"{family} · Funded" if family else 'Funded'
    else:
        n = step_number(acc.get('initials'), acc.get('program_name'))
        stage = f"{family} · Vòng {n}" if family else f"Vòng {n}"

    if is_paused(acc):
        # Van con (so du giu nguyen), chi tam dung: xep cung nhom voi luc dang chay
        return {'group': 'live' if funded else 'challenge', 'stage': stage,
                'state': 'Tạm khóa', 'paused': True}
    if active:
        return {'group': 'live' if funded else 'challenge', 'stage': stage,
                'state': 'Đang chạy' if funded else 'Đang thi'}
    if acc.get('target'):
        state = 'Đạt'
    elif acc.get('terminated'):
        state = 'Trượt · daily loss' if acc.get('daily_loss') else 'Trượt'
    else:
        state = 'Đã kết thúc'
    return {'group': 'ended', 'stage': stage, 'state': state}


# --------------------------------------------------------------------------- #
# Database
# --------------------------------------------------------------------------- #
def _connect(db_file=DB_THE5ERS):
    conn = sqlite3.connect(db_file)
    conn.row_factory = sqlite3.Row
    conn.execute("""
        CREATE TABLE IF NOT EXISTS the5ers_programs (
            config_id TEXT PRIMARY KEY,
            name TEXT,
            initials TEXT,
            account_type TEXT,
            size REAL
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS the5ers_accounts (
            ts_account TEXT PRIMARY KEY,
            account_uid TEXT,
            type TEXT,
            status TEXT,
            terminated INTEGER,
            target INTEGER,
            daily_loss INTEGER,
            termination_reason TEXT,
            disable_reason TEXT,
            program_config_id TEXT,
            initial_funds REAL,
            created_at TEXT,
            last_seen TEXT,
            last_sync TEXT,
            trades_count INTEGER DEFAULT 0
        )
    """)
    # Database tao tu phien ban truoc chua co cot nay
    cols = {r['name'] for r in conn.execute("PRAGMA table_info(the5ers_accounts)")}
    if 'disable_reason' not in cols:
        conn.execute("ALTER TABLE the5ers_accounts ADD COLUMN disable_reason TEXT")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS the5ers_trades (
            ts_account TEXT NOT NULL,
            trade_id TEXT NOT NULL,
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
            PRIMARY KEY (ts_account, trade_id)
        )
    """)
    return conn


def _joined(conn):
    return [dict(r) for r in conn.execute("""
        SELECT a.*, p.name AS program_name, p.initials AS initials, p.size AS program_size
        FROM the5ers_accounts a LEFT JOIN the5ers_programs p ON p.config_id = a.program_config_id
    """)]


def list_accounts(db_file=DB_THE5ERS) -> list[dict]:
    if not os.path.exists(db_file):
        return []
    conn = _connect(db_file)
    rows = _joined(conn)
    conn.close()
    out = []
    for r in rows:
        if is_cancelled(r):
            continue
        info = classify(r)
        capital = r['program_size'] or r['initial_funds'] or 0
        out.append({
            'id': f"the5ers-{r['ts_account']}",
            'broker': 'The5ers',
            'login': r['ts_account'],
            'name': f"The5ers {size_label(capital)}".strip(),
            'capital': capital,
            'group': info['group'],
            'stage': info['stage'],
            'state': info['state'],
            'paused': bool(info.get('paused')),
            'program': r['program_name'],
            'rules': rules_for(r),
            'end_at': r['created_at'],
            'last_sync': r['last_sync'],
            'trades_count': r['trades_count'] or 0,
        })
    return out


# The5ers luu gio UTC; dashboard tinh ngay theo gio server MT5 (giong FTMO) nen doi khi tra ra.
# Gio server = gio New York + 7 (UTC+2, mua he UTC+3, doi gio theo lich My): 17h New York = 0h server.
NEW_YORK = ZoneInfo('America/New_York')


def to_server_time(v):
    """'2026-10-14 21:30:00' (UTC) -> '2026-10-15 00:30:00' (gio server)."""
    if not v:
        return v
    try:
        t = datetime.strptime(v, '%Y-%m-%d %H:%M:%S').replace(tzinfo=timezone.utc)
    except ValueError:
        return v
    return (t.astimezone(NEW_YORK).replace(tzinfo=None) + timedelta(hours=7)).strftime('%Y-%m-%d %H:%M:%S')


def get_trades(ts_account, db_file=DB_THE5ERS) -> list[dict]:
    if not os.path.exists(db_file):
        return []
    conn = _connect(db_file)
    rows = conn.execute("""
        SELECT * FROM the5ers_trades WHERE ts_account = ?
        ORDER BY close_time ASC, trade_id ASC
    """, (str(ts_account),)).fetchall()
    conn.close()
    out = []
    for r in rows:
        open_time, close_time = to_server_time(r['open_time']), to_server_time(r['close_time'])
        out.append({
            'id': int(r['trade_id']) if str(r['trade_id']).isdigit() else r['trade_id'],
            'date': (close_time or open_time or '').split(' ')[0] or None,
            'open_time': open_time,
            'close_time': close_time,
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
    return out


# --------------------------------------------------------------------------- #
# Dong bo
# --------------------------------------------------------------------------- #
def sync(token_text: str, db_file=DB_THE5ERS, log=print) -> dict:
    token = extract_token(token_text)
    left = token_seconds_left(token)
    if left is not None and left <= 0:
        raise The5ersError(f"Token đã hết hạn {(-left) // 60} phút trước. F5 trang The5ers Hub rồi copy token mới.",
                           status=401)

    raw_accounts = fetch_accounts(token)
    now = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    conn = _connect(db_file)
    known = {r['ts_account']: dict(r) for r in conn.execute("SELECT * FROM the5ers_accounts")}
    programs = {r['config_id'] for r in conn.execute("SELECT config_id FROM the5ers_programs")}

    # 1) Luu danh sach tai khoan + thong tin chuong trinh (moi chuong trinh chi tai 1 lan)
    accounts = []
    for item in raw_accounts:
        ts = str(item.get('tsAccount') or item.get('tsAccountId') or '').strip()
        if not ts:
            continue
        state = item.get('state') or {}
        acc = {
            'ts_account': ts,
            'account_uid': item.get('_id'),
            'type': item.get('type'),
            'status': item.get('status'),
            'terminated': 1 if state.get('terminated') else 0,
            'target': 1 if state.get('target') else 0,
            'daily_loss': 1 if state.get('dailyLoss') else 0,
            'termination_reason': item.get('terminationReason'),
            'disable_reason': item.get('disableReason'),
            'program_config_id': item.get('programConfigId'),
            'initial_funds': _float((item.get('metadata') or {}).get('initialFunds')),
            'created_at': item.get('createdAt'),
        }
        cfg = acc['program_config_id']
        if cfg and cfg not in programs and not is_cancelled(acc):
            try:
                p = fetch_program(token, cfg)
                conn.execute("INSERT OR REPLACE INTO the5ers_programs VALUES (?, ?, ?, ?, ?)", (
                    cfg, p.get('name'), (p.get('config') or {}).get('programInitials'),
                    p.get('accountType'), _float((p.get('config') or {}).get('buyingPower'))))
                programs.add(cfg)
            except The5ersError as e:
                if e.status == 401:
                    conn.close()
                    raise
                log(f"[The5ers] Khong lay duoc chuong trinh {cfg}: {e}")
        conn.execute("""
            INSERT INTO the5ers_accounts (ts_account, account_uid, type, status, terminated, target,
                daily_loss, termination_reason, disable_reason, program_config_id, initial_funds,
                created_at, last_seen)
            VALUES (:ts_account, :account_uid, :type, :status, :terminated, :target, :daily_loss,
                    :termination_reason, :disable_reason, :program_config_id, :initial_funds,
                    :created_at, :now)
            ON CONFLICT(ts_account) DO UPDATE SET
                account_uid=excluded.account_uid, type=excluded.type, status=excluded.status,
                terminated=excluded.terminated, target=excluded.target, daily_loss=excluded.daily_loss,
                termination_reason=excluded.termination_reason, disable_reason=excluded.disable_reason,
                program_config_id=excluded.program_config_id, initial_funds=excluded.initial_funds,
                created_at=excluded.created_at, last_seen=excluded.last_seen
        """, {**acc, 'now': now})
        accounts.append(acc)
    conn.commit()

    # 2) Tai lenh cua tung tai khoan
    joined = {r['ts_account']: r for r in _joined(conn)}
    report = []
    for acc in accounts:
        ts = acc['ts_account']
        if is_cancelled(acc):
            continue
        info = classify(joined.get(ts, acc))
        prev = known.get(ts)
        def running(a):
            return (a.get('status') or '').lower() == 'active' and not a.get('terminated')
        # Tai khoan da dung (ket thuc / tam khoa) tu lan tai truoc va van dang dung: lenh khong doi, bo qua.
        # Neu vua duoc mo lai (vd het tam khoa) thi tai lai.
        already_final = (prev is not None and prev.get('last_sync')
                         and not running(prev) and not running(acc))
        entry = {'login': ts, 'group': info['group'], 'stage': info['stage'],
                 'state': info['state'], 'skipped': bool(already_final)}
        if already_final:
            entry['trades'] = prev.get('trades_count') or 0
            report.append(entry)
            continue
        try:
            trades = [t for t in (position_to_trade(p) for p in fetch_positions(token, ts)) if t]
        except The5ersError as e:
            if e.status == 401:
                conn.close()
                raise
            entry['error'] = str(e)
            report.append(entry)
            log(f"[The5ers] #{ts}: loi {e}")
            continue

        conn.execute("DELETE FROM the5ers_trades WHERE ts_account = ?", (ts,))
        conn.executemany("""
            INSERT OR REPLACE INTO the5ers_trades (ts_account, trade_id, open_time, close_time, type,
                volume, symbol, open_price, close_price, sl, tp, swap, commission, profit, net_profit,
                pips, rr, duration)
            VALUES (:ts_account, :trade_id, :open_time, :close_time, :type, :volume, :symbol,
                    :open_price, :close_price, :sl, :tp, :swap, :commission, :profit, :net_profit,
                    :pips, :rr, :duration)
        """, [{**t, 'ts_account': ts} for t in trades])
        conn.execute("UPDATE the5ers_accounts SET last_sync = ?, trades_count = ? WHERE ts_account = ?",
                     (now, len(trades), ts))
        conn.commit()
        entry['trades'] = len(trades)
        report.append(entry)
        log(f"[The5ers] #{ts} ({info['stage']}, {info['state']}): {len(trades)} lenh")

    conn.close()
    return {'synced_at': now, 'accounts': report}
