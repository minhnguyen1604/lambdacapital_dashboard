"""Cổ phiếu: tín hiệu và danh mục của 2 hệ EMA/WMA, tính bằng code của dự án quant-trading.

- get_state(): kết quả của stocks_engine.py (chạy trong tiến trình riêng, ~6-10 giây), lưu ở
  stocks_cache.json và chỉ tính lại khi file giá (data_prices.db, vnindex_daily.csv) thay đổi.
- start_update(): chạy nền "Cập nhật giá" = scripts/run_daily_update.py của quant-trading
  (tải lại giá toàn sàn HOSE từ KBS/SSI rồi lưu vào data_prices.db) + tải VNINDEX từ SSI
  để cập nhật analysis/vnindex_daily.csv. update_status() cho biết tiến độ.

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
from pathlib import Path

QUANT_DIR = Path(os.environ.get('QUANT_TRADING_DIR', r'D:\quant-trading'))
HERE = Path(__file__).resolve().parent
CACHE_FILE = HERE / 'stocks_cache.json'
ENGINE = HERE / 'stocks_engine.py'
ENGINE_VERSION = 1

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
        get_state()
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
