// === Ngoại hối / Phân tích tổng hợp: phân tích lệnh theo R ===
// Số liệu: GET /api/forex/analysis (forex_analysis.py -> code của pa-trading-optimization).
// Lệnh FTMO đã gộp trùng giữa các tài khoản, R tính theo SL ban đầu. Cả 2 chế độ xét cùng một tập lệnh
// (lệnh có kết quả v1: cặp của v1, có SL ban đầu, có nến M1):
//   Thực tế: R của lệnh tự quản lý.   V1: cùng điểm vào + SL, quản lý theo bộ quy tắc v1 (mô phỏng nến M1).
// Dùng escapeHtml, updateAccountHeader, activeView, dateRangeStart/End của app.js
// và nfVi, fmtNum, fmtSigned, signCls, fmtDateVi của stocks.js.

const FA_MODES = [
  { key: 'real', label: 'Thực tế', short: 'Thực tế', field: 'R' },
  { key: 'v1', label: 'Theo V1', short: 'V1', field: 'v1_R' }
];
const FA_BE = 0.05;                     // |R| <= 0.05 tính là hòa
const FA_FEW = 5;                       // nhóm dưới 5 lệnh: làm mờ, chưa đủ để kết luận
const FA_EXITS = {
  real: { tp: 'Chạm TP', sl: 'Chạm SL', sl_be: 'SL ở hòa vốn', sl_profit: 'SL dời lên lãi',
          manual_win: 'Chốt lời tay', manual_be: 'Đóng tay hòa', manual_loss: 'Cắt lỗ tay' },
  v1: {
    tp: 'TP 2,5R', sl: 'SL gốc', sl_be: 'SL ở hòa vốn', friday: 'Đóng tối T6', back_to_entry: 'Quay về entry',
    struct_break: 'Gãy cấu trúc', false_break: 'Phá vỡ giả', open_end: 'Hết nến'
  }
};
// Phân bố R: lãi đến từ vài lệnh lớn hay nhiều lệnh nhỏ
const FA_RBINS = [
  { label: '≥ +2R', test: r => r >= 2 },
  { label: '+1 → +2R', test: r => r >= 1 && r < 2 },
  { label: '0 → +1R', test: r => r > FA_BE && r < 1 },
  { label: 'Hòa', test: r => Math.abs(r) <= FA_BE },
  { label: '−0,5 → 0R', test: r => r < -FA_BE && r > -0.5 },
  { label: '≤ −0,5R', test: r => r <= -0.5 }
];
const FA_DAYS = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const FA_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
// Phiên theo giờ Việt Nam (giờ vào lệnh)
const FA_SESSIONS = [
  { label: 'Á', sub: '6–14h', test: h => h >= 6 && h < 14 },
  { label: 'Âu', sub: '14–19h', test: h => h >= 14 && h < 19 },
  { label: 'Mỹ', sub: '19–24h', test: h => h >= 19 },
  { label: 'Đêm', sub: '0–6h', test: h => h < 6 }
];
const FA_HOLDS = [
  { label: '< 4 giờ', test: h => h < 4 },
  { label: '4 – 24 giờ', test: h => h >= 4 && h < 24 },
  { label: '1 – 2 ngày', test: h => h >= 24 && h < 48 },
  { label: '> 2 ngày', test: h => h >= 48 }
];
// Quản lý lệnh: giá đã chạy có lợi (MFE) / ngược (MAE) tối đa bao nhiêu R trong lúc giữ lệnh
const FA_MFE_BINS = [
  { label: 'Từ 2R', test: x => x >= 2 },
  { label: '1–2R', test: x => x >= 1 && x < 2 },
  { label: '0,5–1R', test: x => x >= 0.5 && x < 1 },
  { label: 'Dưới 0,5R', test: x => x < 0.5 }
];
const FA_MAE_BINS = [
  { label: 'Dưới 0,25R', test: x => x > -0.25 },
  { label: '0,25–0,5R', test: x => x <= -0.25 && x > -0.5 },
  { label: '0,5–0,75R', test: x => x <= -0.5 && x > -0.75 },
  { label: 'Từ 0,75R', test: x => x <= -0.75 }
];
const FA_ROLL = 10;                     // độ ổn định: kỳ vọng của 10 lệnh gần nhất
const FA_ORANGE = '#ff7a00', FA_GREY = '#94a3b8';

const faState = { mode: localStorage.getItem('lc-fa-mode') === 'v1' ? 'v1' : 'real' };
let faData = null;
let faError = null;
let faCharts = [];
let faUpdate = null;        // trạng thái tải lệnh mới về pa-trading (chạy nền sau khi dán token FTMO)
let faPollTimer = null;
let faPeriod = '';

// ---------------------------------------------------------------- điều hướng
function switchForexAnalysis() {
  activeView = 'forex-analysis';
  updateAccountHeader(null);
  document.querySelectorAll('.nav-nested-item, .nav-sub-item, .nav-item').forEach(el => el.classList.remove('active'));
  const nav = document.getElementById('nav-forex-analysis');
  if (nav) nav.classList.add('active');
  const forexSub = document.getElementById('forex-sub');
  if (forexSub && forexSub.style.maxHeight === '0px') forexSub.style.maxHeight = '';

  ['view-forex-account', 'view-stock', 'view-summary', 'view-calendar', 'view-coming-soon'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  document.getElementById('view-forex-analysis').style.display = 'flex';
  document.querySelector('.content-header').style.display = 'flex';
  const breadcrumbContainer = document.getElementById('header-breadcrumbs-container');
  if (breadcrumbContainer) breadcrumbContainer.style.display = 'flex';
  const filterTrigger = document.getElementById('filter-dropdown-trigger');
  if (filterTrigger) filterTrigger.style.display = '';
  setBreadcrumb('Ngoại hối / Phân tích tổng hợp');
  localStorage.setItem('lc-last-account', 'forex-analysis');

  loadForexAnalysis(true);
}

async function loadForexAnalysis(force = false) {
  if (faData && !force) { renderForexAnalysis(); return; }
  if (!faData) {
    document.getElementById('fa-content').innerHTML = `
      <div class="chart-panel stk-loading"><div class="stk-spinner"></div><div>Đang tính R từng lệnh…</div></div>`;
  }
  try {
    const res = await fetch('/api/forex/analysis');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Máy chủ trả lỗi ${res.status}`);
    faData = data;
    faError = null;
    faUpdate = data.update || null;
    if (faUpdate && faUpdate.running && !faPollTimer) faPollTimer = setTimeout(faWatchUpdate, 2000);
  } catch (err) {
    faError = err.message;
  }
  renderForexAnalysis();
}

// Theo dõi việc tải lệnh mới (sau khi dán token FTMO). Xong thì tải lại số liệu.
async function faWatchUpdate() {
  clearTimeout(faPollTimer);
  faPollTimer = null;
  try {
    faUpdate = await (await fetch('/api/forex/analysis/status')).json();
  } catch (e) {
    return;
  }
  if (faUpdate.running) {
    faRenderToolbar();
    faPollTimer = setTimeout(faWatchUpdate, 2000);
    return;
  }
  if (faUpdate.error) showToast(`Phân tích tổng hợp: ${faUpdate.error}`, 'error');
  if (activeView === 'forex-analysis') loadForexAnalysis(true);
  else faData = null;
}

function setFaMode(mode) {
  faState.mode = mode;
  localStorage.setItem('lc-fa-mode', mode);
  renderForexAnalysis();
}

// ---------------------------------------------------------------- tính toán
function faDate(s) { return s ? new Date(s.replace(' ', 'T')) : null; }
function faR(v, digits = 2) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  const x = +v.toFixed(digits);
  return fmtSigned(x === 0 ? 0 : x, digits, 'R');       // tránh hiện "−0,00R"
}
function faPct(x, n) { return n ? fmtNum(x / n * 100, 0) + '%' : '—'; }
// "Đóng tay" (thực tế) tách theo kết quả: chốt lời / hòa / cắt lỗ
function faExit(mode, code, r) {
  if (!code) return '';
  if (code === 'manual') code = r > FA_BE ? 'manual_win' : (r < -FA_BE ? 'manual_loss' : 'manual_be');
  return FA_EXITS[mode][code] || code;
}
function faMode(key) { return FA_MODES.find(m => m.key === key); }
function faOther() { return faMode(faState.mode === 'v1' ? 'real' : 'v1'); }

// Tập lệnh chung của 2 chế độ, lọc theo ngày vào lệnh. Chưa chọn khoảng thời gian -> từ default_start.
// Mỗi lệnh thêm r / ex / hold theo chế độ đang chọn.
function faTrades(pending = false) {
  const v1 = faState.mode === 'v1';
  const start = dateRangeStart || (faData.default_start ? faDate(faData.default_start + ' 00:00') : null);
  const end = dateRangeEnd;
  return (faData.trades || [])
    .filter(t => pending ? t.v1_pending : (t.v1_R !== null && t.v1_R !== undefined && t.R !== null && t.R !== undefined))
    .filter(t => {
      const d = faDate(t.open_vn);
      return !(start && d < start) && !(end && d > end);
    })
    .map(t => ({
      ...t, r: v1 ? t.v1_R : t.R, ex: v1 ? t.v1_exit : t.exit, hold: v1 ? t.v1_hold_h : t.hold_h,
      close: v1 ? t.v1_close_vn : t.close_vn, mfe: v1 ? t.v1_mfe : t.mfe, mae: v1 ? t.v1_mae : t.mae
    }))
    .sort((a, b) => a.open_vn.localeCompare(b.open_vn));
}

function faStats(list, field = 'r') {
  const n = list.length;
  let total = 0, win = 0, loss = 0, gw = 0, gl = 0, eq = 0, peak = 0, dd = 0, cur = 0, streak = 0, nw = 0, noWin = 0;
  list.forEach(t => {
    const r = t[field];
    total += r;
    if (r > FA_BE) { win++; gw += r; cur = 0; } else if (r < -FA_BE) { loss++; gl -= r; cur++; } else { cur = 0; }
    nw = r > FA_BE ? 0 : nw + 1;
    streak = Math.max(streak, cur);
    noWin = Math.max(noWin, nw);
    eq += r; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak);
  });
  const avg = n ? total / n : null;
  // Khoảng tin cậy 95% của kỳ vọng (phân phối t, xấp xỉ t ≈ 1,96 + 2,4 / bậc tự do)
  let ci = null;
  if (n >= 3) {
    const sd = Math.sqrt(list.reduce((a, t) => a + (t[field] - avg) ** 2, 0) / (n - 1));
    const h = (1.96 + 2.4 / (n - 1)) * sd / Math.sqrt(n);
    ci = [avg - h, avg + h];
  }
  return {
    n, total, win, loss, be: n - win - loss, streak, noWin, dd, ci, avg,
    avgWin: win ? gw / win : null,
    avgLoss: loss ? -gl / loss : null,
    pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null)
  };
}

// ---------------------------------------------------------------- hiển thị
function renderForexAnalysis() {
  if (activeView !== 'forex-analysis') return;
  faCharts.forEach(c => c.destroy());
  faCharts = [];
  const content = document.getElementById('fa-content');

  if (!faData) {
    faPeriod = '';
    faRenderToolbar();
    content.innerHTML = `<div class="chart-panel stk-empty"><div class="stk-empty-title">Chưa xem được phân tích</div>
      <div>${escapeHtml(faError || 'Chưa có dữ liệu.')}</div>
      <button class="btn btn-secondary" onclick="loadForexAnalysis(true)">Thử lại</button></div>`;
    return;
  }
  const trades = faTrades();
  const pending = faTrades(true).length;
  faPeriod = (trades.length
    ? `${trades.length} lệnh · ${fmtDateVi(trades[0].open_vn.slice(0, 10))} → ${fmtDateVi(trades[trades.length - 1].open_vn.slice(0, 10))}`
    : '') + (pending ? ` · <span title="V1 cần nến M1 tới lúc lệnh đóng theo quy tắc, sẽ tính khi tải được nến">+${pending} lệnh chờ nến</span>` : '');
  faRenderToolbar();
  if (!trades.length) {
    content.innerHTML = `<div class="chart-panel stk-empty"><div class="stk-empty-title">Không có lệnh nào trong khoảng thời gian này</div></div>`;
    return;
  }

  const mode = faState.mode;
  const pairs = faGroupBy(trades, t => t.symbol).sort((a, b) => faStats(b.list).total - faStats(a.list).total);
  content.innerHTML = [
    faKpisHtml(trades),
    `<div class="fa-chart-row">
      <div class="chart-panel"><div class="fa-panel-head"><h2 class="panel-title">R lũy kế</h2>${faLegend()}</div>
        <div class="fa-chart"><canvas id="fa-curve-chart"></canvas></div></div>
      <div class="chart-panel"><div class="fa-panel-head"><h2 class="panel-title">R theo tháng</h2>${faLegend()}</div>
        <div class="fa-chart"><canvas id="fa-month-chart"></canvas></div></div>
    </div>`,
    `<div class="chart-panel"><div class="fa-panel-head"><h2 class="panel-title">Kỳ vọng ${FA_ROLL} lệnh gần nhất</h2>${faLegend()}</div>
      <div class="fa-chart"><canvas id="fa-roll-chart"></canvas></div></div>`,
    `<h2 class="fa-section">Theo nhóm</h2>`,
    `<div class="fa-grid">
      ${faTable('Cặp và chiều', [...pairs,
        { label: 'Mua', list: trades.filter(t => t.dir === 'BUY'), sep: true },
        { label: 'Bán', list: trades.filter(t => t.dir !== 'BUY') }])}
      ${faTable('Phiên vào lệnh', FA_SESSIONS.map(s => ({ label: s.label, sub: s.sub, list: trades.filter(t => s.test(faDate(t.open_vn).getHours())) })))}
      ${faTable('Ngày vào lệnh', FA_DAY_ORDER.map(d => ({ label: FA_DAYS[d], list: trades.filter(t => faDate(t.open_vn).getDay() === d) }))
        .filter(g => g.list.length || (g.label !== 'CN' && g.label !== 'Thứ 7')))}
      ${faTable('Thời gian giữ', FA_HOLDS.map(h => ({ label: h.label, list: trades.filter(t => t.hold !== null && h.test(t.hold)) })))}
      ${faTable('Phân bố R', FA_RBINS.map(b => ({ label: b.label, list: trades.filter(t => b.test(t.r)) })), { share: true })}
      ${faTable('Cách thoát', faGroupBy(trades, t => faExit(mode, t.ex, t.r)), { sort: true, share: true })}
    </div>`,
    `<h2 class="fa-section">Quản lý lệnh</h2>`,
    `<div class="fa-grid">
      ${faExcursionHtml(trades)}
      ${faTable('Có lợi tối đa', FA_MFE_BINS.map(b => ({ label: b.label, list: trades.filter(t => t.mfe !== null && b.test(t.mfe)) })))}
      ${faTable('Ngược tối đa', FA_MAE_BINS.map(b => ({ label: b.label, list: trades.filter(t => t.mae !== null && b.test(t.mae)) })))}
    </div>`,
    `<h2 class="fa-section">Thói quen</h2>`,
    `<div class="fa-grid">
      ${faTable('Sau lệnh trước', faAfterGroups(trades))}
      ${faTable('Lệnh thứ mấy trong ngày', faNthGroups(trades))}
      ${faTable('Số lệnh trong tuần', faWeekGroups(trades))}
    </div>`,
    faTradesHtml(trades)
  ].join('');
  faDrawCurve(trades);
  faDrawMonthly(trades);
  faDrawRolling(trades);
}

// Nút chọn chế độ + số lệnh nằm trên thanh tiêu đề, cạnh đường dẫn (app.js xoá khi rời tab)
function faRenderToolbar() {
  const filters = document.getElementById('header-extra');
  if (!filters || activeView !== 'forex-analysis') return;
  const seg = `<div class="segmented-control fa-seg">${FA_MODES.map(m =>
    `<button class="segment-btn ${faState.mode === m.key ? 'active' : ''}" onclick="setFaMode('${m.key}')">${m.label}</button>`).join('')}</div>`;
  const busy = faUpdate && faUpdate.running
    ? `<span class="fa-busy"><span class="stk-spinner"></span>Đang tải lệnh mới · ${escapeHtml(faUpdate.step_label || '')}</span>` : '';
  filters.innerHTML = seg + `<div class="fa-unit">${busy}${faPeriod}</div>`;
}

function faLegend() {
  return `<div class="fa-legend"><span><i style="background:${FA_ORANGE}"></i>${faMode(faState.mode).label}</span>
    <span><i style="background:${FA_GREY}"></i>${faOther().label}</span></div>`;
}

// Dòng phụ dưới mỗi số = số của chế độ còn lại, để so sánh ngay
function faKpisHtml(trades) {
  const s = faStats(trades), o = faStats(trades, faOther().field), ol = faOther().short;
  const pf = x => x === Infinity ? '∞' : fmtNum(x, 2);
  const kpi = (title, value, cls, other, extra = '') => `<div class="kpi-card ${extra}"><span class="kpi-title">${title}</span>
    <span class="kpi-value ${cls}">${value}</span><span class="stk-sub">${ol}: ${other}</span></div>`;
  const ci = x => x.ci ? `${faR(x.ci[0])} → ${faR(x.ci[1])}` : '—';
  const hold = list => faHours(faMedian(list));
  return `<div class="kpi-grid fa-kpis">
    ${kpi('Tổng', faR(s.total), signCls(s.total), faR(o.total))}
    ${kpi('Kỳ vọng / lệnh', faR(s.avg), signCls(s.avg), faR(o.avg))}
    ${kpi('Kỳ vọng (tin cậy 95%)', ci(s), '', ci(o), 'fa-kpi-pair')}
    ${kpi('Hệ số lợi nhuận', pf(s.pf), s.pf >= 1 ? 'positive' : 'negative', pf(o.pf))}
    ${kpi('Tỷ lệ thắng', faPct(s.win, s.n), '', `${faPct(o.win, o.n)}`)}
    ${kpi('TB thắng / thua', `<span class="positive">${faR(s.avgWin)}</span> <span class="fa-slash">/</span> <span class="negative">${faR(s.avgLoss)}</span>`, '',
      `${faR(o.avgWin)}/${faR(o.avgLoss)}`, 'fa-kpi-pair')}
    ${kpi('Sụt giảm tối đa', faR(s.dd), s.dd < 0 ? 'negative' : '', faR(o.dd))}
    ${kpi('Chuỗi thua', `${s.streak} lệnh`, '', `${o.streak} lệnh`)}
    ${kpi('Chuỗi không thắng', `${s.noWin} lệnh`, '', `${o.noWin} lệnh`)}
    ${kpi('Giữ lệnh trung vị', hold(trades.map(t => t.hold)), '', hold(trades.map(t => faState.mode === 'v1' ? t.hold_h : t.v1_hold_h)))}
  </div>`;
}

function faMedian(xs) {
  const a = xs.filter(x => x !== null && x !== undefined).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function faHours(h) {
  if (h === null) return '—';
  return h < 48 ? `${fmtNum(h, 1)} giờ` : `${fmtNum(h / 24, 1)} ngày`;
}

function faGroupBy(trades, keyFn) {
  const map = {};
  trades.forEach(t => (map[keyFn(t)] = map[keyFn(t)] || []).push(t));
  return Object.entries(map).map(([label, list]) => ({ label, list }));
}

// Mọi bảng cùng 4 cột số, cùng độ rộng cột để 6 thẻ thẳng hàng.
// opts.sort: xếp theo tổng R giảm dần; opts.share: cột thứ 2 là tỷ trọng số lệnh thay cho tỷ lệ thắng
// (với "cách thoát", tỷ lệ thắng luôn là 100% hoặc 0% nên vô nghĩa)
function faTable(title, groups, opts = {}) {
  const rows = groups.map(g => ({ ...g, s: faStats(g.list) }));
  const all = rows.reduce((a, g) => a + g.s.n, 0);
  if (opts.sort) rows.sort((a, b) => b.s.total - a.s.total);
  return `<div class="chart-panel fa-group"><h2 class="panel-title">${title}</h2>
    <table class="stk-table fa-gtable">
    <colgroup><col class="fa-c-label"><col class="fa-c-n"><col class="fa-c-pct"><col class="fa-c-r"><col class="fa-c-r"></colgroup>
    <thead><tr><th></th><th class="num">Lệnh</th><th class="num">${opts.share ? 'Tỷ trọng' : 'Thắng'}</th><th class="num" title="R trung bình mỗi lệnh">TB</th><th class="num">Tổng</th></tr></thead>
    <tbody>${rows.map(g => `<tr class="${g.s.n && g.s.n < FA_FEW ? 'fa-few' : ''} ${g.sep ? 'fa-sep' : ''}"${g.s.n && g.s.n < FA_FEW ? ` title="Dưới ${FA_FEW} lệnh, chưa đủ để kết luận"` : ''}>
      <td><b>${escapeHtml(g.label)}</b>${g.sub ? ` <span class="fa-muted">${g.sub}</span>` : ''}</td>
      <td class="num">${g.s.n || '—'}</td>
      <td class="num">${opts.share ? faPct(g.s.n, all) : faPct(g.s.win, g.s.n)}</td>
      <td class="num ${signCls(g.s.avg)}">${g.s.n ? faR(g.s.avg) : '—'}</td>
      <td class="num fa-strong ${signCls(g.s.total)}">${g.s.n ? faR(g.s.total, 1) : '—'}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

// Trung vị theo kết quả: giá đã chạy có lợi / ngược bao xa, thoát ở đâu, bỏ lại bao nhiêu so với đỉnh
function faExcursionHtml(trades) {
  const groups = [
    { label: 'Thắng', list: trades.filter(t => t.r > FA_BE) },
    { label: 'Hòa', list: trades.filter(t => Math.abs(t.r) <= FA_BE) },
    { label: 'Thua', list: trades.filter(t => t.r < -FA_BE) }
  ].map(g => ({ ...g, list: g.list.filter(t => t.mfe !== null && t.mae !== null) }));
  const med = (g, fn) => g.list.length ? faR(faMedian(g.list.map(fn))) : '—';
  const rows = [
    ['Có lợi tối đa', t => t.mfe, 'Giá đã chạy có lợi xa nhất trong lúc giữ lệnh'],
    ['Ngược tối đa', t => t.mae, 'Giá đã chạy ngược xa nhất trong lúc giữ lệnh'],
    ['Thoát ở', t => t.r, ''],
    ['Bỏ lại từ đỉnh', t => t.mfe - t.r, 'Có lợi tối đa trừ R lúc thoát']
  ];
  return `<div class="chart-panel fa-group"><h2 class="panel-title">Trung vị theo kết quả</h2>
    <table class="stk-table fa-gtable">
    <colgroup><col class="fa-c-label"><col class="fa-c-x"><col class="fa-c-x"><col class="fa-c-x"></colgroup>
    <thead><tr><th></th>${groups.map(g => `<th class="num">${g.label}</th>`).join('')}</tr></thead>
    <tbody><tr><td><b>Lệnh</b></td>${groups.map(g => `<td class="num">${g.list.length || '—'}</td>`).join('')}</tr>
    ${rows.map(([label, fn, tip]) => `<tr${tip ? ` title="${tip}"` : ''}><td><b>${label}</b></td>${groups.map(g =>
      `<td class="num ${g.list.length < FA_FEW ? 'fa-few-cell' : ''}">${med(g, fn)}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>`;
}

// Kết quả lệnh theo lệnh đã đóng ngay trước lúc vào lệnh này (lệnh đầu tiên trong khoảng xem thì bỏ qua)
function faAfterGroups(trades) {
  const byClose = trades.filter(t => t.close).slice().sort((a, b) => a.close.localeCompare(b.close));
  const prevOf = t => { let p = null; for (const c of byClose) { if (c.close <= t.open_vn) p = c; else break; } return p; };
  const g = { win: [], be: [], loss: [] };
  trades.forEach(t => {
    const p = prevOf(t);
    if (!p) return;
    g[p.r > FA_BE ? 'win' : p.r < -FA_BE ? 'loss' : 'be'].push(t);
  });
  return [{ label: 'Sau thắng', list: g.win }, { label: 'Sau hòa', list: g.be }, { label: 'Sau thua', list: g.loss }];
}

// Lệnh thứ 1, 2, 3+ trong cùng ngày (giờ Việt Nam)
function faNthGroups(trades) {
  const seen = {}, g = [[], [], []];
  trades.forEach(t => {
    const d = t.open_vn.slice(0, 10);
    seen[d] = (seen[d] || 0) + 1;
    g[Math.min(seen[d], 3) - 1].push(t);
  });
  return [{ label: 'Lệnh 1', list: g[0] }, { label: 'Lệnh 2', list: g[1] }, { label: 'Lệnh 3+', list: g[2] }];
}

// Mỗi lệnh xếp theo tổng số lệnh của tuần đó (tuần bắt đầu thứ 2)
function faWeekGroups(trades) {
  const week = t => { const d = faDate(t.open_vn.slice(0, 10) + ' 00:00'); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.toDateString(); };
  const count = {};
  trades.forEach(t => { const w = week(t); count[w] = (count[w] || 0) + 1; });
  const n = t => count[week(t)];
  return [
    { label: '1–2 lệnh', list: trades.filter(t => n(t) <= 2) },
    { label: '3–4 lệnh', list: trades.filter(t => n(t) >= 3 && n(t) <= 4) },
    { label: 'Từ 5 lệnh', list: trades.filter(t => n(t) >= 5) }
  ];
}

function faTradesHtml(trades) {
  const v1 = faState.mode === 'v1';
  const rows = trades.slice().reverse().map(t => {
    const diff = t.v1_R - t.R;
    return `<tr>
      <td>${fmtDateVi(t.open_vn.slice(0, 10))} <span class="fa-muted">${t.open_vn.slice(11, 16)}</span></td>
      <td><b>${escapeHtml(t.symbol)}</b> <span class="fa-muted">${t.dir === 'BUY' ? 'Mua' : 'Bán'}</span></td>
      <td class="num ${signCls(t.R)} ${v1 ? '' : 'fa-strong'}">${faR(t.R)}</td><td class="fa-muted fa-exit">${escapeHtml(faExit('real', t.exit, t.R))}</td>
      <td class="num ${signCls(t.v1_R)} ${v1 ? 'fa-strong' : ''}">${faR(t.v1_R)}</td><td class="fa-muted fa-exit">${escapeHtml(faExit('v1', t.v1_exit, t.v1_R))}</td>
      <td class="num ${Math.abs(diff) > FA_BE ? signCls(diff) : 'fa-muted'}">${faR(diff)}</td></tr>`;
  }).join('');
  return `<div class="chart-panel"><h2 class="panel-title">Từng lệnh</h2>
    <div class="stk-table-wrap fa-trades"><table class="stk-table">
      <thead><tr><th>Vào lệnh</th><th>Cặp</th><th class="num">Thực tế</th><th></th><th class="num">V1</th><th></th><th class="num" title="R theo V1 trừ R thực tế">Chênh</th></tr></thead>
      <tbody>${rows}</tbody></table></div></div>`;
}

const FA_CHART_OPTS = () => ({
  responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
  plugins: { zoom: false, legend: { display: false } },
  scales: {
    x: { grid: { display: false }, border: { color: '#e5e7eb' }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 7 } },
    y: { grid: { color: '#f1f5f9' }, border: { display: false }, ticks: { callback: v => fmtSigned(v, 0, 'R') } }
  }
});

function faDrawCurve(trades) {
  const canvas = document.getElementById('fa-curve-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const cur = faMode(faState.mode), oth = faOther();
  const labels = ['', ...trades.map(t => fmtDateVi(t.open_vn.slice(0, 10)))];
  const cum = field => { let s = 0; return [0, ...trades.map(t => +(s += t[field]).toFixed(2))]; };
  const opts = FA_CHART_OPTS();
  opts.plugins.tooltip = {
    callbacks: {
      title: items => { const t = trades[items[0].dataIndex - 1]; return t ? `${labels[items[0].dataIndex]} · ${t.symbol}` : 'Bắt đầu'; },
      label: ctx => `${ctx.dataset.label}: ${faR(ctx.parsed.y)}`
    }
  };
  faCharts.push(new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels, datasets: [
        { label: cur.label, data: cum(cur.field), borderColor: FA_ORANGE, backgroundColor: 'rgba(255,122,0,0.08)', fill: true, borderWidth: 2, pointRadius: 0, tension: 0.15 },
        { label: oth.label, data: cum(oth.field), borderColor: FA_GREY, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, fill: false, tension: 0.15 }
      ]
    },
    options: opts
  }));
}

// Kỳ vọng (R trung bình) của FA_ROLL lệnh gần nhất tại mỗi lệnh: thấy hệ thống đang tốt lên hay xấu đi
function faDrawRolling(trades) {
  const canvas = document.getElementById('fa-roll-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const cur = faMode(faState.mode), oth = faOther();
  const idx = trades.map((_, i) => i).filter(i => i >= FA_ROLL - 1);
  const roll = field => idx.map(i => +(trades.slice(i - FA_ROLL + 1, i + 1).reduce((a, t) => a + t[field], 0) / FA_ROLL).toFixed(3));
  const opts = FA_CHART_OPTS();
  opts.scales.y.ticks.callback = v => fmtSigned(v, 1, 'R');
  opts.scales.y.grid.color = ctx => ctx.tick && ctx.tick.value === 0 ? '#cbd5e1' : '#f1f5f9';
  opts.plugins.tooltip = {
    callbacks: {
      title: items => { const i = idx[items[0].dataIndex]; return `Lệnh ${i - FA_ROLL + 2}–${i + 1} · đến ${fmtDateVi(trades[i].open_vn.slice(0, 10))}`; },
      label: ctx => `${ctx.dataset.label}: ${faR(ctx.parsed.y)} / lệnh`
    }
  };
  if (!idx.length) { canvas.parentElement.innerHTML = `<div class="fa-empty">Cần ít nhất ${FA_ROLL} lệnh</div>`; return; }
  faCharts.push(new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: idx.map(i => fmtDateVi(trades[i].open_vn.slice(0, 10))),
      datasets: [
        { label: cur.label, data: roll(cur.field), borderColor: FA_ORANGE, borderWidth: 2, pointRadius: 0, tension: 0.15 },
        { label: oth.label, data: roll(oth.field), borderColor: FA_GREY, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, tension: 0.15 }
      ]
    },
    options: opts
  }));
}

function faDrawMonthly(trades) {
  const canvas = document.getElementById('fa-month-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const cur = faMode(faState.mode), oth = faOther();
  const months = {};
  trades.forEach(t => {
    const k = t.open_vn.slice(0, 7);
    const m = months[k] = months[k] || { n: 0, cur: 0, oth: 0 };
    m.n++; m.cur += t[cur.field]; m.oth += t[oth.field];
  });
  const keys = Object.keys(months).sort();
  const opts = FA_CHART_OPTS();
  opts.plugins.tooltip = {
    callbacks: {
      title: items => `Tháng ${keys[items[0].dataIndex].slice(5, 7)}/${keys[items[0].dataIndex].slice(0, 4)} · ${months[keys[items[0].dataIndex]].n} lệnh`,
      label: ctx => `${ctx.dataset.label}: ${faR(ctx.parsed.y)}`
    }
  };
  faCharts.push(new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: keys.map(k => `T${+k.slice(5, 7)}`),
      datasets: [
        { label: cur.label, data: keys.map(k => +months[k].cur.toFixed(2)), backgroundColor: keys.map(k => months[k].cur >= 0 ? FA_ORANGE : '#e11d48'), borderRadius: 3 },
        { label: oth.label, data: keys.map(k => +months[k].oth.toFixed(2)), backgroundColor: '#cbd5e1', borderRadius: 3 }
      ]
    },
    options: opts
  }));
}
