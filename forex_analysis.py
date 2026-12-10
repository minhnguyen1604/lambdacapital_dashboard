"""Ngoại hối / Hiệu quả phương pháp: phân tích lệnh theo R (thực tế và theo bộ quy tắc v1).

Số liệu lấy từ dự án pa-trading-optimization (biến môi trường PA_TRADING_DIR, mặc định
D:\\pa-trading-optimization), giống tab Cổ phiếu lấy từ quant-trading:
- output/ftmo_unique_trades.xlsx: lệnh FTMO đã gộp trùng giữa các tài khoản, có SL ban đầu.
- data/candles/: nến M1 để mô phỏng v1.
forex_r_engine.py chạy trong tiến trình con và in JSON. Kết quả được lưu ở forex_r_cache.json,
chỉ tính lại khi dữ liệu hoặc code bên pa-trading thay đổi.

Cập nhật lệnh mới: mỗi lần dán token FTMO (server.py gọi start_update), pa_sync.py chạy nền để tải
lệnh + SL ban đầu + nến M1 về pa-trading, xong thì tính lại. Trạng thái: update_status().
"""
import datetime as dt
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / 'forex_r_engine.py'
SYNC = HERE / 'pa_sync.py'
CACHE_FILE = HERE / 'forex_r_cache.json'
PA_DIR = Path(os.environ.get('PA_TRADING_DIR', r'D:\pa-trading-optimization'))
_lock = threading.Lock()
_status_lock = threading.Lock()
_status = {'running': False, 'step': None, 'error': None, 'started_at': None, 'finished_at': None}
STEP_LABELS = {'accounts': 'Tìm tài khoản mới', 'crawl': 'Tải lịch sử lệnh', 'details': 'Tải SL ban đầu',
               'merge': 'Gộp lệnh trùng', 'candles': 'Tải nến M1', 'compute': 'Tính R'}


class AnalysisError(Exception):
    pass


def _xlsx():
    return PA_DIR / 'output' / 'ftmo_unique_trades.xlsx'


def python_exe():
    for sub in ('.venv', 'venv'):
        p = PA_DIR / sub / 'Scripts' / 'python.exe'
        if p.exists():
            return str(p)
    return sys.executable


def _sig(p):
    return f'{p.stat().st_mtime_ns}:{p.stat().st_size}' if p.exists() else 'missing'


def _stamp():
    parts = [str(PA_DIR)] + [_sig(p) for p in (_xlsx(), PA_DIR / 'analyze.py', PA_DIR / 'backtest.py', ENGINE)]
    n, newest = 0, 0
    candles = PA_DIR / 'data' / 'candles'
    if candles.exists():
        for f in candles.rglob('*.json'):
            n += 1
            newest = max(newest, f.stat().st_mtime_ns)
    parts.append(f'candles:{n}:{newest}')
    return '|'.join(parts)


def _read_cache():
    try:
        return json.loads(CACHE_FILE.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def build():
    if not PA_DIR.exists():
        raise AnalysisError(f'Không tìm thấy thư mục pa-trading-optimization: {PA_DIR}')
    if not _xlsx().exists():
        raise AnalysisError(f'Chưa có {_xlsx()}. Chạy "python ftmo.py" bên pa-trading-optimization trước.')
    if update_status()['running']:          # đang ghi dữ liệu bên pa-trading: trả bản cũ nếu có
        cached = _read_cache()
        if cached:
            return {**cached, 'update': update_status()}
    with _lock:
        stamp = _stamp()
        cached = _read_cache()
        if cached and cached.get('stamp') == stamp:
            return {**cached, 'update': update_status()}
        env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUNBUFFERED='1')
        try:
            res = subprocess.run([python_exe(), str(ENGINE), str(PA_DIR)], capture_output=True,
                                 timeout=600, env=env, cwd=str(PA_DIR))
        except subprocess.TimeoutExpired:
            raise AnalysisError('Tính R quá lâu (hơn 10 phút), đã dừng.')
        if res.returncode != 0:
            tail = res.stderr.decode('utf-8', 'replace').strip().splitlines()[-3:]
            raise AnalysisError('Lỗi khi chạy code pa-trading: ' + ' | '.join(tail))
        data = json.loads(res.stdout.decode('utf-8'))
        data['stamp'] = stamp
        data['computed_at'] = dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        tmp = CACHE_FILE.with_suffix('.tmp')
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
        os.replace(tmp, CACHE_FILE)
        return {**data, 'update': update_status()}


# ---------------------------------------------------------------- cập nhật lệnh mới
def update_status():
    with _status_lock:
        st = dict(_status)
    st['step_label'] = STEP_LABELS.get(st['step'] or '', '')
    return st


def _set(**kw):
    with _status_lock:
        _status.update(kw)


def start_update(token, accounts):
    """Chạy nền pa_sync.py với token FTMO vừa dán. accounts: [{'login', 'size'}]. Token chỉ nằm trong
    biến môi trường của tiến trình con, không ghi ra file hay log."""
    if not PA_DIR.exists():
        return False
    with _status_lock:
        if _status['running']:
            return False
        _status.update(running=True, step='accounts', error=None,
                       started_at=dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S'), finished_at=None)
    threading.Thread(target=_run_update, args=(token, accounts), daemon=True).start()
    return True


def _run_update(token, accounts):
    error = None
    try:
        env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUNBUFFERED='1',
                   PA_FTMO_TOKEN=token, PA_FTMO_ACCOUNTS=json.dumps(accounts))
        proc = subprocess.Popen([python_exe(), str(SYNC), str(PA_DIR)], cwd=str(PA_DIR), env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        tail = []
        for raw in proc.stdout:
            line = raw.decode('utf-8', 'replace').rstrip()
            if line.startswith('STEP '):
                _set(step=line[5:].strip())
            elif line.startswith('ERROR '):
                error = line[6:].strip()
            if line:
                print(f'[pa-trading] {line}')
                tail = (tail + [line])[-3:]
        proc.wait(timeout=60)
        if proc.returncode != 0 and not error:
            error = 'Lỗi khi tải lệnh: ' + ' | '.join(tail)
    except Exception as e:
        error = f'Lỗi khi tải lệnh: {e}'
    _set(step='compute')
    try:
        _set(running=False)
        build()                             # tính sẵn để lần mở tab sau có ngay
    except Exception as e:
        error = error or str(e)
    _set(running=False, step=None, error=error, finished_at=dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
