"""Tính R từng lệnh (thực tế + mô phỏng v1) bằng code của pa-trading-optimization, in JSON ra stdout.

    python forex_r_engine.py <thu-muc-pa-trading>

Dashboard (forex_analysis.py) chạy file này như một tiến trình con, giống stocks_engine.py, để dùng
đúng môi trường và đúng quy tắc của pa-trading:
- Lệnh unique (đã gộp lệnh trùng giữa các tài khoản), R = (giá đóng - giá vào) / rủi ro theo SL BAN ĐẦU.
- v1: cùng điểm vào + SL ban đầu, quản lý theo backtest.V1 trên nến M1 thật. Chỉ các mã backtest.ALLOWED.
- mfe / mae: giá đã chạy có lợi / ngược tối đa (R) trong lúc giữ lệnh. Thực tế lấy từ FTMO,
  v1 tính trên nến M1 từ lúc vào tới lúc v1 đóng lệnh.
"""
import json
import sys
from pathlib import Path

ENGINE_VERSION = 4

pa_dir = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(pa_dir))
_stdout, sys.stdout = sys.stdout, sys.stderr      # thư viện in gì thì cũng không lẫn vào JSON
try:
    import numpy as np                     # noqa: E402
    import pandas as pd                    # noqa: E402
    import analyze                         # noqa: E402
    import backtest as bt                  # noqa: E402
finally:
    sys.stdout = _stdout

VN = pd.Timedelta(hours=7)
BE = 0.05                                   # |R| <= 0.05 coi là hòa


def num(x, nd=3):
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return None if np.isnan(x) else round(x, nd)


def ts(x):
    return None if x is None or pd.isna(x) else pd.Timestamp(x).strftime('%Y-%m-%d %H:%M')


def actual_exit(exit_type, r):
    if exit_type == 'tp':
        return 'tp'
    if exit_type == 'sl':
        return 'sl' if r < -BE else ('sl_be' if r <= BE else 'sl_profit')
    return 'manual'


def v1_exit(why, r):
    if why == 'sl':
        return 'sl' if r < -0.5 else ('sl_be' if r < 0.5 else 'sl_lock')
    return why


def candles_complete(r):
    f = bt.CANDLES_DIR / r.source_account / f'{r.source_ticket}.json'
    try:
        return bool(json.loads(f.read_text(encoding='utf-8')).get('complete'))
    except (OSError, ValueError):
        return False


def main():
    d = analyze.load(start=None)
    d = d[d['R'].notna()].reset_index(drop=True)
    trades = []
    for r in d.itertuples():
        open_vn = r.open_vn
        close_vn = pd.Timestamp(r.closed_utc).tz_convert(None) + VN
        t = {
            'id': int(r.trade_id),
            'open_vn': ts(open_vn),
            'close_vn': ts(close_vn),
            'symbol': str(r.symbol),
            'dir': 'BUY' if r.sign > 0 else 'SELL',
            'accounts': str(r.accounts),
            'R': num(r.R),
            'exit': actual_exit(r.exit_type, r.R),
            'hold_h': num(r.hold_h, 2),
            'mfe': num(r.mfe_R), 'mae': num(r.mae_R),
            'v1_R': None, 'v1_exit': None, 'v1_hold_h': None, 'v1_close_vn': None, 'v1_pending': False,
            'v1_mfe': None, 'v1_mae': None,
        }
        if r.symbol in bt.ALLOWED:
            p = bt.load_path(r)
            res = bt.simulate_v(p, **bt.V1) if p is not None else None
            if res is None or (res['why'] == 'open_end' and not candles_complete(r)):
                # Chưa có nến, hoặc v1 vẫn còn giữ lệnh ở cây nến cuối đã tải -> chờ lần tải nến sau
                # (ftmo.py chỉ tải nến cho lệnh từ ngày có quy tắc)
                t['v1_pending'] = open_vn >= pd.Timestamp(analyze.DEFAULT_START)
            else:
                t0 = pd.Timestamp(r.opened_utc).tz_convert(None)
                t1 = pd.Timestamp(p.t[res['i']])
                t['v1_R'] = num(res['R'])
                t['v1_exit'] = v1_exit(res['why'], res['R'])
                t['v1_hold_h'] = num((t1 - pd.Timestamp(p.t[0])) / pd.Timedelta(hours=1), 2)
                t['v1_close_vn'] = ts(max(t1, t0) + VN)
                # Các nến trước nến đóng lệnh + chính mức đóng (nến đóng chỉ chạy tới mức SL/TP/giá thoát)
                i = res['i']
                t['v1_mfe'] = num(max(0.0, float(np.max(p.best[:i])) if i else 0.0, res['R']))
                t['v1_mae'] = num(min(0.0, float(np.min(p.worst[:i])) if i else 0.0, res['R']))
        trades.append(t)
    out = {
        'engine_version': ENGINE_VERSION,
        'default_start': analyze.DEFAULT_START,
        'v1_symbols': list(bt.ALLOWED),
        'v1_rule': bt.V1_NAME,
        'data_until': max((t['open_vn'] for t in trades), default=None),
        'trades': trades,
    }
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


if __name__ == '__main__':
    main()
