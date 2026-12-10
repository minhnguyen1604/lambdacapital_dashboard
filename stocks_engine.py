"""Tinh trang thai 2 he giao dich co phieu bang chinh code cua du an quant-trading.

Chay rieng mot tien trinh (do stocks_api.py goi), in ra JSON:
    python stocks_engine.py <thu_muc_quant_trading>

Logic giong het analysis/research/current_positions.py: cung vu tru ma (chung khoan + ngan hang tu nhan,
bo VCB/BID/CTG), cung 2 he (khung ngay EMA20/WMA50, khung tuan EMA9/WMA45), cung quy tac 12 vi the,
cat lo 25%, loc thi truong theo VNINDEX tuan EMA9/WMA45.
"""
import json
import math
import sys
from pathlib import Path

QUANT_DIR = Path(sys.argv[1] if len(sys.argv) > 1 else r'D:\quant-trading')
sys.path.insert(0, str(QUANT_DIR / 'analysis' / 'research'))

# tf_engine in thong bao ra stdout khi nap; giu stdout sach de chi in JSON
_real_stdout = sys.stdout
sys.stdout = sys.stderr
import numpy as np  # noqa: E402
import tf_engine as T_  # noqa: E402
cm = T_.cm
sys.stdout = _real_stdout

NEAR_SELL = 0.005  # EMA chi con cao hon WMA duoi 0.5% => sat tin hieu ban
SERVICES = [
    ('D', 'Khung ngày', 'EMA20/WMA50', dict(fast=20, slow=50, leader='weekly', window=40, sl=.25, N=12)),
    ('W', 'Khung tuần', 'EMA9/WMA45', dict(fast=9, slow=45, leader='weekly', window=8, sl=.25, N=12)),
]


def num(x, nd=4):
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else round(x, nd)


def day(ts):
    return None if ts is None else ts.strftime('%Y-%m-%d')


def market_state(D, W):
    vw = W.vni_w
    e9, w45 = cm.ema(vw.values, 9)[-1], cm.wma(vw.values, 45)[-1]
    vd = D.vni
    return dict(
        week=day(vw.index[-1]), close=num(vw.iloc[-1], 2), ema9=num(e9, 2), wma45=num(w45, 2),
        up=bool(e9 > w45), gap_pct=num((e9 / w45 - 1) * 100, 2),
        last_date=day(T_.pd.Timestamp(vd.index[-1])),
    )


def service(key, name, pair, tf, kw, U):
    fast, slow = kw['fast'], kw['slow']
    E, T, X = T_.run(tf, U, **kw)
    last = tf.IDX[-1]
    i = len(tf.IDX) - 1
    O = T[T.exit.isna()].copy()
    O['val'] = O.cost * (1 + O.ret)
    O['pl'] = O.val - O.cost
    # Khung tuần: nhãn nến là thứ 2 nhưng giá là phiên cuối tuần -> xếp vào năm theo thứ 6 của tuần đó
    when = E.index + T_.pd.Timedelta(days=4) if tf.freq == 'W' else E.index
    before = E[when < T_.pd.Timestamp(f'{when[-1].year}-01-01')]
    ytd = E.iloc[-1] / before.iloc[-1] - 1 if len(before) else None

    UP, DN = tf.signals(fast, slow)
    positions = []
    for _, r in O.sort_values('entry').iterrows():
        j = tf.TK.index(r.t)
        df = tf.data[r.t]
        c = df.Close.values
        ef, ws = cm.ema(c, fast)[-1], cm.wma(c, slow)[-1]
        px = df.Open.iloc[df.index.get_loc(r.entry)]
        gap = ef / ws - 1
        action = 'sell' if DN[i, j] else ('near' if gap < NEAR_SELL else 'hold')
        positions.append(dict(
            ticker=r.t, entry_date=day(r.entry), entry_price=num(px, 2), price=num(c[-1], 2),
            price_date=day(df.index[-1]), stop_price=num(px * (1 - kw['sl']), 2),
            cost_tr=num(r.cost * 1000, 2), value_tr=num(r.val * 1000, 2),
            pl_pct=num(r.ret * 100, 2), pl_tr=num(r.pl * 1000, 2),
            ema_vs_wma_pct=num(gap * 100, 2), bars=int(r.bars), action=action,
        ))

    # Giống hệt mô phỏng (run(leader='weekly')): trạng thái VNINDEX tuần đã đóng nến, áp từ tuần sau
    vu_, vs_ = tf.vstate(9, 45, weekly=True)
    market_ok = bool(vu_[i] == 0 or (not np.isnan(vs_[i]) and vs_[i] <= kw['window']))
    market_up = bool(vu_[i] == 1)
    held = set(O.t)
    sells = sorted(t for t in held if DN[i, tf.TK.index(t)])
    liq_min = 0.2 if tf.freq == 'D' else 1.0

    # Trạng thái từng mã ở nến cuối: để tính danh mục thật (mã anh tự mua) và gợi ý mua
    quotes = {}
    for t in U:
        j = tf.TK.index(t)
        df = tf.data[t]
        c = df.Close.values
        ef, ws = cm.ema(c, fast)[-1], cm.wma(c, slow)[-1]
        quotes[t] = dict(price=num(c[-1], 2), date=day(df.index[-1]), gap=num((ef / ws - 1) * 100, 2),
                         up=bool(UP[i, j]), down=bool(DN[i, j]))
    # Mọi mã vừa cắt lên, đủ thanh khoản, mạnh nhất (gần đỉnh nhất) lên trước; chưa trừ mã đang giữ
    fresh = [tf.TK[j] for j in np.where(UP[i])[0] if tf.TK[j] in U and tf.liq[i, j] >= liq_min]
    fresh.sort(key=lambda t: tf.dist[i, tf.TK.index(t)])
    ideas = [dict(ticker=t, price=quotes[t]['price'], ema_vs_wma_pct=quotes[t]['gap'],
                  liq_ty=num(tf.liq[i, tf.TK.index(t)], 2), dist_high_pct=num((tf.dist[i, tf.TK.index(t)] - 1) * 100, 2))
             for t in fresh]

    # Số liệu backtest (cùng hàm summary của quant-trading)
    S = T_.summary(tf, E, T, X)
    C = T[T.exit.notna()]
    yearly = {}
    for y in sorted(set(when.year)):
        prev = E[when.year < y]
        base = prev.iloc[-1] if len(prev) else E.iloc[0]
        yearly[str(y)] = num((E[when.year == y].iloc[-1] / base - 1) * 100, 2)
    stats = dict(
        cagr_pct=num(S['CAGR'], 2), mdd_pct=num(S['MDD'], 2), trades=int(len(C)), trades_per_year=num(S['Lệnh_năm'] * len(C) / len(T), 1) if len(T) else None,   # chỉ lệnh đã đóng
        win_pct=num(S['Thắng'], 1), rr=num(S['RR'], 2), avg_trade_pct=num(S['TB_lệnh'], 2),
        avg_win_pct=num(C.ret[C.ret > 0].mean() * 100, 2), avg_loss_pct=num(C.ret[C.ret <= 0].mean() * 100, 2),
        median_hold_days=num(S['Phiên_giữ_TV'], 0), exposure_pct=num(S['Vốn_trong_CP'], 1), yearly=yearly,
    )
    free = kw['N'] - len(held) + len(sells)
    cand = [tf.TK[j] for j in np.where(UP[i])[0]
            if tf.TK[j] in U and tf.TK[j] not in held and tf.liq[i, j] >= liq_min]
    cand.sort(key=lambda t: tf.dist[i, tf.TK.index(t)])
    buys = cand[:free] if market_ok and free > 0 else []
    candidates = []
    for t in cand:
        j = tf.TK.index(t)
        c = tf.data[t].Close.values
        ef, ws = cm.ema(c, fast)[-1], cm.wma(c, slow)[-1]
        candidates.append(dict(
            ticker=t, price=num(c[-1], 2), ema_vs_wma_pct=num((ef / ws - 1) * 100, 2),
            liq_ty=num(tf.liq[i, j], 2), dist_high_pct=num((tf.dist[i, j] - 1) * 100, 2),
            buy=t in buys,
        ))

    closed = T[T.exit.notna()].sort_values('exit').tail(15).iloc[::-1]
    recent = [dict(ticker=r.t, entry_date=day(r.entry), exit_date=day(r.exit), ret_pct=num(r.ret * 100, 2),
                   pl_tr=num(r.cost * r.ret * 1000, 2), why=r.why) for _, r in closed.iterrows()]

    # Duong tai san: lay mau theo tuan de bieu do nhe
    Ew = E.groupby(E.index - T_.pd.to_timedelta(E.index.weekday, unit='D')).last()
    stock_value = float(O.val.sum())
    return dict(
        key=key, name=name, pair=pair, freq=tf.freq, data_date=day(last),
        equity_ty=num(E.iloc[-1]), stock_ty=num(stock_value), cash_ty=num(E.iloc[-1] - stock_value),
        ytd_pct=num(ytd * 100, 2) if ytd is not None else None,
        from_peak_pct=num((E.iloc[-1] / E.max() - 1) * 100, 2),
        peak_ty=num(E.max()), max_positions=kw['N'], stop_loss_pct=kw['sl'] * 100,
        positions=positions,
        totals=dict(cost_tr=num(O.cost.sum() * 1000, 2), value_tr=num(stock_value * 1000, 2),
                    pl_tr=num(O.pl.sum() * 1000, 2),
                    pl_pct=num(O.pl.sum() / O.cost.sum() * 100, 2) if len(O) else None),
        signals=dict(market_ok=market_ok, free_slots=int(free), sells=sells,
                     near=[p['ticker'] for p in positions if p['action'] == 'near'],
                     buys=buys, candidates=candidates),
        market_ok=market_ok, market_up=market_up, ideas=ideas, quotes=quotes, stats=stats,
        recent_closed=recent,
        equity_curve=[[day(d), num(v)] for d, v in Ew.items()],
    )


def vnindex(D):
    """VNINDEX quy về 1 (tỷ) ở ngày bắt đầu mô phỏng, lấy mẫu theo tuần, để so với 2 hệ."""
    v = D.vni[D.vni.index >= T_.P0]
    v = v / v.iloc[0]
    vw = v.groupby(v.index - T_.pd.to_timedelta(v.index.weekday, unit='D')).last()
    yrs = (v.index[-1] - v.index[0]).days / 365.25
    yearly = {}
    for y in sorted(set(v.index.year)):
        prev = v[v.index.year < y]
        base = prev.iloc[-1] if len(prev) else v.iloc[0]
        yearly[str(y)] = num((v[v.index.year == y].iloc[-1] / base - 1) * 100, 2)
    before = v[v.index < f'{v.index[-1].year}-01-01']
    return dict(
        curve=[[day(d), num(x)] for d, x in vw.items()],
        stats=dict(cagr_pct=num((v.iloc[-1] ** (1 / yrs) - 1) * 100, 2), mdd_pct=num(cm.mdd(v.values) * 100, 2),
                   end=num(v.iloc[-1]), from_peak_pct=num((v.iloc[-1] / v.max() - 1) * 100, 2),
                   ytd_pct=num((v.iloc[-1] / before.iloc[-1] - 1) * 100, 2) if len(before) else None, yearly=yearly),
    )


def main():
    D = T_.TF('D')
    W = T_.TF('W')
    G = cm.groups(D.data)
    U = [t for t in G['Chứng khoán'] + G['Ngân hàng']
         if t not in {'VCB', 'BID', 'CTG'} and t in D.data and t in W.data]
    out = dict(
        costs=dict(buy=T_.BUY_COST, sell=T_.SELL_COST),
        vnindex=vnindex(D),
        market=market_state(D, W),
        universe=sorted(U),
        portfolio_start=day(T_.P0),
        services=[service(k, n, p, D if k == 'D' else W, kw, U) for k, n, p, kw in SERVICES],
    )
    sys.stdout.write(json.dumps(out, ensure_ascii=True))


if __name__ == '__main__':
    main()
