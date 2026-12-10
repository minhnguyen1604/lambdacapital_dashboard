// === Tổng quan: theo dõi tiền lãi nhận được từ các tài khoản thật (nhóm live) ===
// Chỉ cộng tiền lãi / lỗ của các tài khoản, không gộp lệnh để phân tích (các tài khoản đánh cùng lệnh)
// và không cộng vốn / số dư (vốn quỹ cấp, không phải tiền của mình).
// Ngày = ngày đóng lệnh theo giờ server (trường date), giống lịch ở tab Tài khoản.
// Dùng của app.js: FOREX_ACCOUNTS, ACCOUNTS_CONFIG, getTradesForAccount, switchAccount, escapeHtml, activeView,
// dateRangeStart/End; của forex_account.js: fmtUsd, accToday, accSorted; của forex_analysis.js: FA_CHART_OPTS;
// của stocks.js: fmtNum, signCls, fmtDateVi.

const SUM_PERIODS = [
  { key: 'day', label: 'Ngày' },
  { key: 'week', label: 'Tuần' },
  { key: 'month', label: 'Tháng' }
];
const SUM_ACC_COLORS = ['#ff7a00', '#2563eb', '#0d9488', '#a855f7'];   // màu từng tài khoản (chart-1, chart-2, …)
const SUM_TOTAL_COLOR = '#334155';

let sumPeriod = ['day', 'week', 'month'].includes(localStorage.getItem('lc-sum-period')) ? localStorage.getItem('lc-sum-period') : 'week';
let sumCharts = [];
let sumCache = null;          // { accounts: [{ id, name, color, trades }] } của lần tải gần nhất

// ---------------------------------------------------------------- nạp dữ liệu
async function sumLoadTrades(accId) {
  try {
    if (window.location.protocol !== 'file:') {
      const res = await fetch(`/api/trades?account=${encodeURIComponent(accId)}`);
      if (res.ok) return await res.json();
    }
  } catch (err) {
    console.warn(`Không tải được lệnh của ${accId}, dùng bản trong máy:`, err);
  }
  return getTradesForAccount(accId);
}

async function renderSummaryView() {
  const view = document.getElementById('sum-content');
  if (!view) return;
  if (!sumCache) view.innerHTML = `<div class="chart-panel stk-loading"><div class="stk-spinner"></div><div>Đang tải các tài khoản thật…</div></div>`;
  const live = FOREX_ACCOUNTS.filter(a => a.group === 'live');
  const accounts = await Promise.all(live.map(async (a, i) => {
    const cfg = ACCOUNTS_CONFIG[a.id] || {};
    const trades = (await sumLoadTrades(a.id)).filter(t => t.date).map(t => ({ ...t, acc: a.id }));
    return { id: a.id, name: cfg.name || a.name, color: SUM_ACC_COLORS[i % SUM_ACC_COLORS.length], trades };
  }));
  sumCache = { accounts };
  sumRender();
}

function setSumPeriod(key) {
  sumPeriod = key;
  localStorage.setItem('lc-sum-period', key);
  sumRender();
}

// ---------------------------------------------------------------- ngày, kỳ
function sumInRange(t) {
  if (!dateRangeStart && !dateRangeEnd) return true;
  const d = new Date(t.date);
  return !(dateRangeStart && d < dateRangeStart) && !(dateRangeEnd && d > dateRangeEnd);
}
function sumIsoAdd(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function sumMonday(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return sumIsoAdd(iso, -((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7));
}
function sumDM(iso) { return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`; }
function sumPeriodKey(date, period) {
  if (period === 'month') return date.slice(0, 7);
  if (period === 'week') return sumMonday(date);
  return date;
}
function sumPeriodLabel(key, period, short = false) {
  if (period === 'month') return short ? `T${+key.slice(5, 7)}` : `Tháng ${+key.slice(5, 7)}/${key.slice(0, 4)}`;
  if (period === 'week') return short ? sumDM(key) : `${sumDM(key)} – ${sumDM(sumIsoAdd(key, 6))}`;
  return short ? sumDM(key) : fmtDateVi(key);
}
function sumSum(trades) { return trades.reduce((a, t) => a + t.amount, 0); }

// Các kỳ có lệnh, cũ -> mới: lãi từng tài khoản, tổng, lũy kế
function sumPeriods(trades, period, accounts) {
  const map = {};
  trades.forEach(t => { const k = sumPeriodKey(t.date, period); (map[k] = map[k] || []).push(t); });
  let cum = 0;
  return Object.keys(map).sort().map(k => {
    const byAcc = {};
    accounts.forEach(a => {
      const list = map[k].filter(t => t.acc === a.id);
      byAcc[a.id] = list.length ? sumSum(list) : null;      // null: kỳ đó tài khoản không có lệnh
    });
    const total = sumSum(map[k]);
    cum += total;
    return { key: k, byAcc, total, cum };
  });
}

// ---------------------------------------------------------------- hiển thị
function sumRender() {
  if (activeView !== 'summary' || !sumCache) return;
  sumCharts.forEach(c => c.destroy());
  sumCharts = [];
  const view = document.getElementById('sum-content');
  const accounts = sumCache.accounts;
  if (!accounts.length) {
    view.innerHTML = `<div class="chart-panel stk-empty"><div class="stk-empty-title">Chưa có tài khoản thật</div>
      <div>Tài khoản FTMO / The5ers đang chạy tiền thật sẽ hiện ở đây.</div></div>`;
    return;
  }
  const all = accSorted(accounts.flatMap(a => a.trades));
  const trades = all.filter(sumInRange);
  const filtered = trades.length !== all.length;

  view.innerHTML = [
    sumKpisHtml(accounts, all),
    sumAccountsHtml(accounts, trades, filtered),
    trades.length ? `<div class="chart-panel"><div class="fa-panel-head"><h2 class="panel-title">Lãi lũy kế</h2>${sumLegend(accounts, true)}</div>
      <div class="fa-chart sum-chart"><canvas id="sum-equity"></canvas></div></div>` : '',
    trades.length ? sumPeriodHtml(trades, accounts)
      : `<div class="chart-panel stk-empty"><div class="stk-empty-title">Không có lệnh nào trong khoảng thời gian này</div></div>`
  ].join('');
  if (trades.length) {
    sumDrawEquity(accounts, trades);
    sumDrawPeriods(trades, accounts);
  }
}

// Thẻ: tổng lãi từ trước tới nay, tháng này, tuần này, hôm nay (giờ server). Dòng phụ: lãi chia theo tài khoản.
function sumKpisHtml(accounts, all) {
  const today = accToday();
  const split = list => accounts.map(a => {
    const mine = list.filter(t => t.acc === a.id);
    return `<span class="sum-split"><i style="background:${a.color}"></i>${mine.length ? `<span class="${signCls(sumSum(mine))}">${fmtUsd(sumSum(mine), true)}</span>` : '—'}</span>`;
  }).join('');
  const card = (title, list, tip) => {
    const v = sumSum(list);
    return `<div class="kpi-card" title="${escapeHtml(tip)}"><span class="kpi-title">${title}</span>
      <span class="kpi-value ${list.length ? signCls(v) : ''}">${list.length ? fmtUsd(v, true) : '$0'}</span>
      <span class="stk-sub sum-splits">${list.length ? split(list) : 'Chưa có lệnh đóng'}</span></div>`;
  };
  const month = today.slice(0, 7), monday = sumMonday(today);
  return `<div class="kpi-grid sum-kpis">
    ${card('Tổng lãi', all, `Lãi / lỗ đã đóng của ${accounts.length} tài khoản thật từ trước tới nay`)}
    ${card(`Tháng ${+month.slice(5)}`, all.filter(t => t.date.slice(0, 7) === month), 'Lệnh đóng trong tháng này (giờ server)')}
    ${card('Tuần này', all.filter(t => t.date >= monday), `Lệnh đóng từ thứ 2, ${sumDM(monday)} (giờ server)`)}
    ${card('Hôm nay', all.filter(t => t.date === today), 'Lệnh đóng hôm nay (giờ server)')}
  </div>`;
}

// Tiền đến từ tài khoản nào: lãi, tỷ trọng trong tổng lãi, lãi tháng này / tuần này
function sumAccountsHtml(accounts, trades, filtered) {
  const today = accToday(), month = today.slice(0, 7), monday = sumMonday(today);
  const rows = accounts.map(a => {
    const mine = trades.filter(t => t.acc === a.id);
    const allMine = a.trades;
    return { a, total: sumSum(mine), n: mine.length,
      month: sumSum(allMine.filter(t => t.date.slice(0, 7) === month)), week: sumSum(allMine.filter(t => t.date >= monday)),
      last: allMine.length ? allMine.map(t => t.date).sort().pop() : null };
  });
  const total = rows.reduce((x, r) => x + r.total, 0);
  const posSum = rows.reduce((x, r) => x + Math.max(0, r.total), 0);
  const body = rows.map(r => {
    const share = r.total > 0 && posSum > 0 ? r.total / posSum * 100 : 0;
    return `<tr class="sum-row" data-account="${escapeHtml(r.a.id)}" onclick="switchAccount(this.dataset.account)" title="Xem tài khoản">
      <td><span class="sum-dot" style="background:${r.a.color}"></span><b>${escapeHtml(r.a.name)}</b></td>
      <td class="num fa-strong ${signCls(r.total)}">${r.n ? fmtUsd(r.total, true) : '—'}</td>
      <td class="sum-share-cell"><div class="sum-share"><div class="sum-share-bar"><i style="width:${share}%;background:${r.a.color}"></i></div>
        <span>${r.total > 0 ? fmtNum(share, 0) + '%' : '—'}</span></div></td>
      <td class="num ${signCls(r.month)}">${r.month ? fmtUsd(r.month, true) : '—'}</td>
      <td class="num ${signCls(r.week)}">${r.week ? fmtUsd(r.week, true) : '—'}</td>
      <td class="num acc-muted">${r.last ? fmtDateVi(r.last) : '—'}</td>
    </tr>`;
  }).join('');
  return `<div class="chart-panel"><h2 class="panel-title">Theo tài khoản${filtered ? ' <span class="fa-muted">· trong khoảng đang lọc</span>' : ''}</h2>
    <div class="stk-table-wrap"><table class="stk-table sum-atable">
      <thead><tr><th>Tài khoản</th><th class="num">Lãi / lỗ</th><th>Tỷ trọng lãi</th><th class="num">Tháng này</th><th class="num">Tuần này</th><th class="num">Lệnh cuối</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td><b>Tổng</b></td><td class="num fa-strong ${signCls(total)}">${fmtUsd(total, true)}</td><td></td>
        ${['month', 'week'].map(k => { const v = rows.reduce((x, r) => x + r[k], 0); return `<td class="num ${signCls(v)}">${v ? fmtUsd(v, true) : '—'}</td>`; }).join('')}<td></td></tr></tfoot>
    </table></div></div>`;
}

function sumLegend(accounts, withTotal) {
  return `<div class="fa-legend">${withTotal ? `<span><i style="background:${SUM_TOTAL_COLOR}"></i>Tổng</span>` : ''}${accounts.map(a =>
    `<span><i style="background:${a.color}"></i>${escapeHtml(a.name)}</span>`).join('')}</div>`;
}

function sumPeriodHtml(trades, accounts) {
  const rows = sumPeriods(trades, sumPeriod, accounts);
  const unit = SUM_PERIODS.find(p => p.key === sumPeriod).label;
  const seg = `<div class="segmented-control">${SUM_PERIODS.map(p =>
    `<button class="segment-btn ${sumPeriod === p.key ? 'active' : ''}" onclick="setSumPeriod('${p.key}')">${p.label}</button>`).join('')}</div>`;
  const up = rows.filter(r => r.total > 0).length, down = rows.filter(r => r.total < 0).length;
  const head = `<tr><th>${unit}</th>${accounts.map(a => `<th class="num">${escapeHtml(a.name)}</th>`).join('')}
    <th class="num">Tổng</th><th class="num">Lũy kế</th></tr>`;
  const body = rows.slice().reverse().map(r => `<tr>
    <td><b>${sumPeriodLabel(r.key, sumPeriod)}</b></td>
    ${accounts.map(a => `<td class="num ${signCls(r.byAcc[a.id])}">${r.byAcc[a.id] === null ? '—' : fmtUsd(r.byAcc[a.id], true)}</td>`).join('')}
    <td class="num fa-strong ${signCls(r.total)}">${fmtUsd(r.total, true)}</td>
    <td class="num ${signCls(r.cum)}">${fmtUsd(r.cum, true)}</td>
  </tr>`).join('');
  return `<div class="chart-panel">
    <div class="fa-panel-head"><h2 class="panel-title">Lãi theo ${unit.toLowerCase()}</h2>${seg}</div>
    <div class="fa-panel-head"><div class="sum-period-sub">${rows.length} ${unit.toLowerCase()} có lệnh · <span class="positive">${up} lãi</span> · <span class="negative">${down} lỗ</span></div>${sumLegend(accounts, false)}</div>
    <div class="fa-chart sum-chart"><canvas id="sum-period-chart"></canvas></div>
    <div class="stk-table-wrap"><table class="stk-table sum-ptable"><thead>${head}</thead><tbody>${body}</tbody></table></div>
  </div>`;
}

// ---------------------------------------------------------------- biểu đồ
function sumChartOpts() {
  const o = FA_CHART_OPTS();
  o.animation = false;
  o.scales.y.ticks.callback = v => fmtUsd(v, true, 0);
  o.scales.y.grid.color = ctx => ctx.tick && ctx.tick.value === 0 ? '#cbd5e1' : '#f1f5f9';
  return o;
}

// Lãi lũy kế theo thời gian: tổng (đậm) và từng tài khoản
function sumDrawEquity(accounts, trades) {
  const canvas = document.getElementById('sum-equity');
  if (!canvas || typeof Chart === 'undefined') return;
  const run = Object.fromEntries(accounts.map(a => [a.id, 0]));
  let total = 0;
  const pts = [{ t: null, total: 0, ...run }];
  trades.forEach(t => {
    total += t.amount; run[t.acc] += t.amount;
    pts.push({ t, total: +total.toFixed(2), ...Object.fromEntries(accounts.map(a => [a.id, +run[a.id].toFixed(2)])) });
  });
  const many = pts.length > 40;
  const opts = sumChartOpts();
  opts.plugins.tooltip = {
    callbacks: {
      title: items => { const t = pts[items[0].dataIndex].t; return t ? fmtDateVi(t.date) : 'Bắt đầu'; },
      label: ctx => `${ctx.dataset.label}: ${fmtUsd(ctx.parsed.y, true)}`
    }
  };
  sumCharts.push(new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: pts.map(p => p.t ? sumDM(p.t.date) : ''),
      datasets: [
        { label: 'Tổng', data: pts.map(p => p.total), borderColor: SUM_TOTAL_COLOR, borderWidth: 2,
          pointRadius: many ? 0 : 2, pointBackgroundColor: SUM_TOTAL_COLOR, pointBorderWidth: 0, tension: 0.15 },
        ...accounts.map(a => ({ label: a.name, data: pts.map(p => p[a.id]), borderColor: a.color, borderWidth: 1.5,
          pointRadius: 0, fill: false, tension: 0.15 }))
      ]
    },
    options: opts
  }));
}

// Lãi mỗi kỳ: cột chồng theo tài khoản, thấy ngay tiền kỳ đó đến từ đâu
function sumDrawPeriods(trades, accounts) {
  const canvas = document.getElementById('sum-period-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const rows = sumPeriods(trades, sumPeriod, accounts);
  const opts = sumChartOpts();
  opts.scales.x.stacked = true;
  opts.scales.y.stacked = true;
  opts.plugins.tooltip = {
    filter: item => item.raw !== null,
    callbacks: {
      title: items => sumPeriodLabel(rows[items[0].dataIndex].key, sumPeriod),
      label: ctx => `${ctx.dataset.label}: ${fmtUsd(ctx.parsed.y, true)}`,
      footer: items => `Tổng: ${fmtUsd(rows[items[0].dataIndex].total, true)}`
    }
  };
  sumCharts.push(new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: rows.map(r => sumPeriodLabel(r.key, sumPeriod, true)),
      datasets: accounts.map(a => ({ label: a.name, data: rows.map(r => r.byAcc[a.id] === null ? null : +r.byAcc[a.id].toFixed(2)),
        backgroundColor: a.color, borderRadius: 2, maxBarThickness: 36 }))
    },
    options: opts
  }));
}
