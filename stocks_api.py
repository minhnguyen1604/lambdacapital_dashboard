"""Cổ phiếu: tín hiệu và danh mục của 2 hệ EMA/WMA, tính bằng code của dự án quant-trading.

- get_state(): kết quả của stocks_engine.py (chạy trong tiến trình riêng, ~6-10 giây), lưu ở
  stocks_cache.json và chỉ tính lại khi file giá (data_prices.db, vnindex_daily.csv) thay đổi.
- start_update(): chạy nền "Cập nhật giá" = scripts/run_daily_update.py của quant-trading
  (tải lại giá toàn sàn HOSE từ KBS/SSI rồi lưu vào data_prices.db) + tải VNINDEX từ SSI
  để cập nhật analysis/vnindex_daily.csv. update_status() cho biết tiến độ.

- Danh mục thật (mã anh tự mua từ tab Tín hiệu): get_book() / book_action(), lưu ở stocks_book.json
  (không đưa lên git). Mỗi hệ (D, W) một danh mục riêng: vốn, vị thế đang giữ, lệnh đã chốt, cổ tức tiền.
  Cổ tức / cổ phiếu thưởng tự điều chỉnh theo lịch sự kiện (stocks_events.py), tải lúc "Cập nhật giá".

Đổi thư mục quant-trading bằng biến môi trường QUANT_TRADING_DIR.
"""
import csv
import datetime as dt
import json
import os
import re
import subprocess
import sys
import threading
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import stocks_events

QUANT_DIR = Path(os.environ.get('QUANT_TRADING_DIR', r'D:\quant-trading'))
HERE = Path(__file__).resolve().parent
CACHE_FILE = HERE / 'stocks_cache.json'
BOOK_FILE = HERE / 'stocks_book.json'
ENGINE = HERE / 'stocks_engine.py'
ENGINE_VERSION = 2

SSI_CHART_URL = 'https://iboard-api.ssi.com.vn/statistics/charts/history'
USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
VN_TZ = dt.timezone(dt.timedelta(hours=7))
MARKET_CLOSE_HOUR = 15

_compute_lock = threading.Lock()
_status_lock = threading.Lock()
_status = {'running': False, 'stage': '', 'done': 0, 'total': 0, 'error': None,
           'started_at': None, 'finished_at': None, 'failed_tickers': []}


class StocksError(Exception):
    pass


def db_path():
    return QUANT_DIR / 'data_prices.db'


def vnindex_path():
    return QUANT_DIR / 'analysis' / 'vnindex_daily.csv'


def python_exe():
    """Ưu tiên môi trường ảo của quant-trading nếu có, như run_daily.bat."""
    for sub in ('.venv', 'venv'):
        p = QUANT_DIR / sub / 'Scripts' / 'python.exe'
        if p.exists():
            return str(p)
    return sys.executable


def _child_env():
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUNBUFFERED='1')
    env.pop('PRICES_DB', None)
    env.pop('VNINDEX_CSV', None)
    return env


def _stamp():
    parts = [str(ENGINE_VERSION), str(QUANT_DIR)]
    for p in (db_path(), vnindex_path(), ENGINE):
        parts.append(f'{p.stat().st_mtime_ns}:{p.stat().st_size}' if p.exists() else 'missing')
    return '|'.join(parts)


def _check_paths():
    if not QUANT_DIR.exists():
        raise StocksError(f'Không tìm thấy thư mục quant-trading: {QUANT_DIR}')
    if not db_path().exists():
        raise StocksError(f'Không tìm thấy file giá {db_path()}. Bấm "Cập nhật giá" để tải.')
    if not vnindex_path().exists():
        raise StocksError(f'Không tìm thấy file VNINDEX {vnindex_path()}. Bấm "Cập nhật giá" để tải.')


def _read_cache():
    try:
        return json.loads(CACHE_FILE.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def get_state():
    """Kết quả tính của 2 hệ. Trong lúc đang cập nhật giá thì trả bản cũ (nếu có)."""
    if update_status()['running']:
        cached = _read_cache()
        if cached:
            return cached
        raise StocksError('Đang cập nhật giá, chờ xong rồi xem lại.')
    with _compute_lock:
        _check_paths()
        stamp = _stamp()
        cached = _read_cache()
        if cached and cached.get('stamp') == stamp:
            return cached
        try:
            res = subprocess.run([python_exe(), str(ENGINE), str(QUANT_DIR)], capture_output=True,
                                 timeout=600, env=_child_env(), cwd=str(HERE))
        except subprocess.TimeoutExpired:
            raise StocksError('Tính tín hiệu quá lâu (hơn 10 phút), đã dừng.')
        if res.returncode != 0:
            tail = res.stderr.decode('utf-8', 'replace').strip().splitlines()[-3:]
            raise StocksError('Lỗi khi chạy code quant-trading: ' + ' | '.join(tail))
        data = json.loads(res.stdout.decode('utf-8'))
        data['stamp'] = stamp
        data['computed_at'] = dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        data['quant_dir'] = str(QUANT_DIR)
        tmp = CACHE_FILE.with_suffix('.tmp')
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
        os.replace(tmp, CACHE_FILE)
        return data


# ---------------------------------------------------------------- cập nhật giá
def update_status():
    with _status_lock:
        return dict(_status, failed_tickers=list(_status['failed_tickers']))


def _set(**kw):
    with _status_lock:
        _status.update(kw)


def start_update():
    """Bắt đầu cập nhật giá ở luồng nền. Trả False nếu đang chạy rồi."""
    with _status_lock:
        if _status['running']:
            return False
        if not QUANT_DIR.exists():
            raise StocksError(f'Không tìm thấy thư mục quant-trading: {QUANT_DIR}')
        _status.update(running=True, stage='Tải VNINDEX', done=0, total=0, error=None,
                       started_at=dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S'), finished_at=None,
                       failed_tickers=[])
    threading.Thread(target=_run_update, daemon=True).start()
    return True


def _run_update():
    try:
        update_vnindex()
        _run_daily_update()
        _set(stage='Tính lại tín hiệu')
        with _status_lock:
            _status['running'] = False   # cho phép get_state tính bản mới
        state = get_state()
        _set(stage='Tải lịch cổ tức')
        update_events(state.get('universe') or [])
        _set(stage='Xong')
    except Exception as e:  # noqa: BLE001 - báo mọi lỗi lên giao diện
        _set(error=str(e) or type(e).__name__)
    finally:
        _set(running=False, finished_at=dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S'))


def fetch_vnindex(start, end):
    """Giá đóng cửa VNINDEX theo ngày từ SSI iBoard (đơn vị điểm)."""
    t0 = int(dt.datetime.combine(start, dt.time(), VN_TZ).timestamp())
    t1 = int(dt.datetime.combine(end + dt.timedelta(days=1), dt.time(), VN_TZ).timestamp())
    q = urllib.parse.urlencode({'resolution': '1D', 'symbol': 'VNINDEX', 'from': t0, 'to': t1})
    req = urllib.request.Request(f'{SSI_CHART_URL}?{q}', headers={'User-Agent': USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.loads(r.read().decode('utf-8')).get('data') or {}
    out = {}
    for t, c in zip(data.get('t') or [], data.get('c') or []):
        d = dt.datetime.fromtimestamp(int(t), VN_TZ).date()
        if c:
            out[d] = round(float(c), 2)
    return out


def update_vnindex(today=None):
    """Bổ sung các phiên mới vào analysis/vnindex_daily.csv (giữ nguyên lịch sử cũ)."""
    path = vnindex_path()
    rows = {}
    if path.exists():
        with open(path, newline='', encoding='utf-8-sig') as f:
            for r in csv.DictReader(f):
                rows[dt.date.fromisoformat(r['Date'])] = r['Close']
    now = dt.datetime.now(VN_TZ)
    today = today or now.date()
    start = (max(rows) - dt.timedelta(days=10)) if rows else dt.date(2017, 1, 1)
    new = fetch_vnindex(start, today)
    if not new:
        raise StocksError('Không tải được VNINDEX từ SSI.')
    if now.hour < MARKET_CLOSE_HOUR:   # phiên hôm nay chưa đóng cửa
        new.pop(now.date(), None)
    for d, c in new.items():
        rows[d] = str(round(c, 2))
    tmp = path.with_suffix('.tmp')
    with open(tmp, 'w', newline='', encoding='utf-8') as f:
        f.write('Date,Close\r\n')
        for d in sorted(rows):
            f.write(f'{d.isoformat()},{rows[d]}\r\n')
    os.replace(tmp, path)
    return max(rows)


_PROGRESS = re.compile(r'tickers:\s*\d+%.*?(\d+)/(\d+)')


def _run_daily_update():
    _set(stage='Tải giá cổ phiếu')
    cmd = [python_exe(), '-u', str(QUANT_DIR / 'scripts' / 'run_daily_update.py')]
    proc = subprocess.Popen(cmd, cwd=str(QUANT_DIR), env=_child_env(), stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT)
    tail, buf, failed, in_failed = [], b'', [], False
    while True:
        chunk = proc.stdout.read1(4096) if hasattr(proc.stdout, 'read1') else proc.stdout.read(4096)
        if not chunk:
            break
        buf += chunk
        parts = re.split(rb'[\r\n]', buf)
        buf = parts.pop()
        for raw in parts:
            line = raw.decode('utf-8', 'replace').strip()
            if not line:
                continue
            tail = (tail + [line])[-5:]
            m = _PROGRESS.search(line)
            if m:
                _set(done=int(m.group(1)), total=int(m.group(2)))
            elif 'STORING DAILY' in line:
                _set(stage='Lưu giá ngày vào CSDL')
            elif 'STORING WEEKLY' in line:
                _set(stage='Lưu giá tuần vào CSDL')
            elif line.startswith('Failed to download'):
                in_failed = True
            elif in_failed and line.startswith('- '):
                failed.append(line[2:].strip())
                _set(failed_tickers=failed[:50])
            elif line.startswith('---') or line.startswith('Running:'):
                in_failed = False
    code = proc.wait()
    if code != 0:
        raise StocksError('Cập nhật giá lỗi: ' + ' | '.join(tail[-3:]))


# ---------------------------------------------------------------- danh mục thật
_book_lock = threading.RLock()
SERVICE_KEYS = ('D', 'W')


def _empty_book():
    return {k: {'capital': None, 'positions': [], 'closed': [], 'dividends': []} for k in SERVICE_KEYS}


def _today_vn():
    return dt.datetime.now(VN_TZ).date().isoformat()


def get_book():
    """Danh mục đã áp cổ tức / cổ phiếu thưởng tới hôm nay (lưu lại nếu có điều chỉnh mới)."""
    with _book_lock:
        try:
            book = json.loads(BOOK_FILE.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return _empty_book()
        for k in SERVICE_KEYS:
            book.setdefault(k, {'capital': None, 'positions': [], 'closed': []})
            book[k].setdefault('dividends', [])
        if stocks_events.apply(book, stocks_events.load().get('events') or [], _today_vn()):
            _save_book(book)
        return book


def book_events():
    """Thời điểm tải lịch cổ tức + các sự kiện anh cần tự xử lý (quyền mua, không đọc được tỷ lệ)."""
    ev = stocks_events.load()
    return {'fetched_at': ev.get('fetched_at'),
            'notices': stocks_events.notices(get_book(), ev.get('events') or [], _today_vn())}


def update_events(universe):
    """Tải lịch cổ tức cho mọi mã hệ theo dõi (+ mã đang có trong danh mục). Lỗi mạng thì giữ bản cũ."""
    book = get_book()
    tickers, dates = set(universe), []
    for b in book.values():
        for item in b.get('positions', []) + b.get('closed', []):
            tickers.add(item['ticker'])
            dates.append(item['buy_date'])
    since = min(dates + [(dt.date.fromisoformat(_today_vn()) - dt.timedelta(days=365)).isoformat()])
    try:
        stocks_events.refresh(tickers, since)
    except Exception as e:  # noqa: BLE001 - không làm hỏng cả lần cập nhật giá
        print(f'[Cổ phiếu] Không tải được lịch cổ tức: {e}')
        return
    get_book()      # áp ngay các sự kiện mới


def _drop_dividends(b, lot_id):
    b['dividends'] = [d for d in b.get('dividends', []) if d.get('lot') != lot_id]


def _save_book(book):
    tmp = BOOK_FILE.with_suffix('.tmp')
    tmp.write_text(json.dumps(book, ensure_ascii=False, indent=1), encoding='utf-8')
    os.replace(tmp, BOOK_FILE)


def _date(v):
    v = str(v or '')
    try:
        dt.date.fromisoformat(v)
    except ValueError:
        raise StocksError('Ngày không hợp lệ.')
    return v


def _pos_num(v, what, integer=False):
    try:
        x = float(v)
    except (TypeError, ValueError):
        raise StocksError(f'{what} không hợp lệ.')
    if not x > 0 or (integer and x != int(x)):
        raise StocksError(f'{what} phải là số {"nguyên " if integer else ""}lớn hơn 0.')
    return int(x) if integer else round(x, 2)


def _find(items, item_id):
    for it in items:
        if it.get('id') == item_id:
            return it
    raise StocksError('Không tìm thấy lệnh này (có thể đã bị xoá).')


def book_action(p: dict) -> dict:
    """Sửa danh mục thật. p = {service, action, ...}:
    capital {capital} · buy {ticker, date, price, qty} · edit {id, date, price, qty}
    sell {id, date, price, qty} (bán bớt hoặc bán hết) · delete {id, kind: position|closed}."""
    key = p.get('service')
    if key not in SERVICE_KEYS:
        raise StocksError('Hệ không hợp lệ.')
    action = p.get('action')
    with _book_lock:
        book = get_book()
        b = book[key]
        if action == 'capital':
            b['capital'] = _pos_num(p.get('capital'), 'Vốn đầu tư')
        elif action == 'buy':
            ticker = str(p.get('ticker') or '').strip().upper()
            if not re.fullmatch(r'[A-Z0-9]{3,5}', ticker):
                raise StocksError('Mã cổ phiếu không hợp lệ.')
            b['positions'].append({'id': uuid.uuid4().hex[:10], 'ticker': ticker, 'buy_date': _date(p.get('date')),
                                   'buy_price': _pos_num(p.get('price'), 'Giá mua'),
                                   'qty': _pos_num(p.get('qty'), 'Số cổ phiếu', integer=True)})
        elif action == 'edit':
            # Sửa = sửa số gốc lúc mua; cổ tức / cổ phiếu thưởng tính lại từ đầu
            pos = _find(b['positions'], p.get('id'))
            pos.update(buy_date=_date(p.get('date')), buy_price=_pos_num(p.get('price'), 'Giá mua'),
                       qty=_pos_num(p.get('qty'), 'Số cổ phiếu', integer=True))
            pos.pop('orig', None)
            pos.pop('adj', None)
            _drop_dividends(b, pos['id'])
        elif action == 'sell':
            pos = _find(b['positions'], p.get('id'))
            qty = _pos_num(p.get('qty'), 'Số cổ phiếu bán', integer=True)
            if qty > pos['qty']:
                raise StocksError(f"Chỉ đang giữ {pos['qty']} cổ phiếu {pos['ticker']}.")
            sell_date = _date(p.get('date'))
            if sell_date < pos['buy_date']:
                raise StocksError('Ngày bán không được trước ngày mua.')
            b['closed'].append({'id': uuid.uuid4().hex[:10], 'ticker': pos['ticker'], 'buy_date': pos['buy_date'],
                                'buy_price': pos['buy_price'], 'qty': qty, 'sell_date': sell_date,
                                'sell_price': _pos_num(p.get('price'), 'Giá bán'),
                                'adj': [dict(a) for a in pos.get('adj', [])]})   # cổ tức đã tính thì không tính lại
            pos['qty'] -= qty
            if pos['qty'] == 0:
                b['positions'].remove(pos)
        elif action == 'delete':
            items = b['closed'] if p.get('kind') == 'closed' else b['positions']
            items.remove(_find(items, p.get('id')))
            _drop_dividends(b, p.get('id'))
        else:
            raise StocksError('Thao tác không hợp lệ.')
        stocks_events.apply(book, stocks_events.load().get('events') or [], _today_vn())
        _save_book(book)
        return book

