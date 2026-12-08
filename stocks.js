// === Cổ phiếu: Tín hiệu / Danh mục ===
// Dữ liệu lấy từ /api/stocks/signals và /api/stocks/portfolio. Máy chủ tính bằng chính code của
// D:\quant-trading (xem stocks_api.py, stocks_engine.py). Dùng escapeHtml, showToast, updateAccountHeader
// và biến activeView của app.js.

const STOCK_TABS = {
  signals:   { label: 'Tín hiệu', nav: 'nav-stock-signals' },
  portfolio: { label: 'Danh mục', nav: 'nav-stock-portfolio' }
};
const STOCK_ACTIONS = {
  sell: { text: 'BÁN phiên tới', cls: 'sell' },
  near: { text: 'Sát tín hiệu bán', cls: 'near' },
  hold: { text: 'Giữ', cls: 'hold' }
};
const STOCK_STALE_DAYS = 4;   // giá cũ hơn số ngày này thì nhắc cập nhật

let stockTab = 'signals';
let stockService = localStorage.getItem('lc-stock-service') === 'W' ? 'W' : 'D';
const stockData = { signals: null, portfolio: null };
let stockRequestSeq = 0;
let stockEquityChart = null;
let stockUpdatePoll = null;
let stockUpdateWasRunning = false;
let stockLastError = null;
let stockLastUpdate = null;   // trạng thái cập nhật giá mới nhất từ máy chủ

// ---------------------------------------------------------------- điều hướng
function switchStockSidebarTab(tab) {
  if (!STOCK_TABS[tab]) tab = 'signals';
  activeView = 'stock';
  stockTab = tab;
  updateAccountHeader(null);

  document.querySelectorAll('.nav-nested-item, .nav-sub-item, .nav-item').forEach(el => el.classList.remove('active'));
  const navStock = document.getElementById('nav-stock');
  if (navStock) navStock.classList.add('active');
  const stockSub = document.getElementById('stock-sub');
  if (stockSub) stockSub.style.maxHeight = '400px';
  const navItem = document.getElementById(STOCK_TABS[tab].nav);
  if (navItem) navItem.classList.add('active');

  document.getElementById('view-forex-account').style.display = 'none';
  document.getElementById('view-summary').style.display = 'none';
  document.getElementById('view-coming-soon').style.display = 'none';
  document.getElementById('view-stock').style.display = 'flex';
  document.querySelector('.content-header').style.display = 'flex';
  const breadcrumbContainer = document.getElementById('header-breadcrumbs-container');
  if (breadcrumbContainer) breadcrumbContainer.style.display = 'flex';
  const filterTrigger = document.getElementById('filter-dropdown-trigger');
  if (filterTrigger) filterTrigger.style.display = 'none';
  document.getElementById('current-breadcrumb-path').textContent = `Cổ phiếu / ${STOCK_TABS[tab].label}`;

  renderStockServiceSwitch();
  loadStockTab(tab);
}

function selectStockService(key) {
  stockService = key === 'W' ? 'W' : 'D';
  localStorage.setItem('lc-stock-service', stockService);
  renderStockServiceSwitch();
  renderStockTab();
}

function renderStockServiceSwitch() {
  document.querySelectorAll('#stk-service-switch .segment-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.service === stockService);
  });
}

// ---------------------------------------------------------------- tải dữ liệu
async function loadStockTab(tab, force = false) {
  const seq = ++stockRequestSeq;
  if (force) stockData[tab] = null;
  if (stockData[tab]) {
    renderStockTab();
  } else {
    document.getElementById('stk-content').innerHTML = `
      <div class="chart-panel stk-loading">
        <div class="stk-spinner"></div>
        <div>Đang tính tín hiệu bằng code quant-trading…<br><small>Lần đầu, hoặc sau khi có giá mới, mất khoảng 10 giây.</small></div>
      </div>`;
  }
  try {
    const res = await fetch(`/api/stocks/${tab}`);
    const data = await res.json().catch(() => ({}));
    if (data.update) handleStockUpdateStatus(data.update);
    if (!res.ok) throw new Error(data.error || `Máy chủ trả lỗi ${res.status}`);
    stockData[tab] = data;
    stockLastError = null;
  } catch (err) {
    stockLastError = err.message;
  }
  if (seq === stockRequestSeq && activeView === 'stock' && stockTab === tab) renderStockTab();
}

// ---------------------------------------------------------------- định dạng
const nfVi = (digits = 0) => new Intl.NumberFormat('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
function fmtNum(v, digits = 0) { return v === null || v === undefined ? '—' : nfVi(digits).format(v); }
function fmtSigned(v, digits = 1, suffix = '') {
  if (v === null || v === undefined) return '—';
  return (v > 0 ? '+' : '') + nfVi(digits).format(v) + suffix;
}
function signCls(v) { return v > 0 ? 'positive' : (v < 0 ? 'negative' : ''); }
function fmtDateVi(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
function parseIsoDate(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); }
function isoOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function daysSince(iso) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((today - parseIsoDate(iso)) / 86400000);
}
// Phiên áp dụng tín hiệu: phiên giao dịch kế tiếp (khung ngày) hoặc tuần kế tiếp (khung tuần)
function nextSessionText(svc) {
  const d = parseIsoDate(svc.data_date);
  if (svc.freq === 'W') {
    d.setDate(d.getDate() + 7);
    return `đầu tuần ${fmtDateVi(isoOf(d))}`;
  }
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return `phiên ${fmtDateVi(isoOf(d))}`;
}
// Nến tuần đang dở: phiên cuối có giá chưa tới thứ Sáu của tuần đó
function weekNotFinished(data, svc) {
  if (svc.freq !== 'W' || !data.market || !data.market.last_date) return false;
  const friday = parseIsoDate(svc.data_date);
  friday.setDate(friday.getDate() + 4);
  return parseIsoDate(data.market.last_date) < friday;
}
function dataDateText(svc) {
  return svc.freq === 'W' ? `tuần ${fmtDateVi(svc.data_date)}` : `phiên ${fmtDateVi(svc.data_date)}`;
}

// ---------------------------------------------------------------- hiển thị
function currentStockService(data) {
  const services = (data && data.services) || [];
  return services.find(s => s.key === stockService) || services[0] || null;
}

function renderStockTab() {
  if (activeView !== 'stock') return;
  const content = document.getElementById('stk-content');
  const data = stockData[stockTab];
  const info = document.getElementById('stk-data-info');
  renderStockAlert(data);

  if (!data) {
    info.textContent = '';
    content.innerHTML = `
      <div class="chart-panel stk-empty">
        <div class="stk-empty-title">Chưa xem được ${STOCK_TABS[stockTab].label.toLowerCase()}</div>
        <div>${escapeHtml(stockLastError || 'Chưa có dữ liệu.')}</div>
        <button class="btn btn-secondary" onclick="loadStockTab('${stockTab}', true)">Thử lại</button>
      </div>`;
    return;
  }
  const svc = currentStockService(data);
  if (!svc) { content.innerHTML = ''; return; }
  info.innerHTML = `Giá đến <b>${dataDateText(svc)}</b>`;
  if (stockEquityChart) { stockEquityChart.destroy(); stockEquityChart = null; }
  content.innerHTML = stockTab === 'signals' ? renderSignalsHtml(data, svc) : renderPortfolioHtml(data, svc);
  if (stockTab === 'portfolio') drawStockEquityChart(svc);
}

function renderStockAlert(data) {
  const box = document.getElementById('stk-alert');
  const update = stockLastUpdate || (data && data.update) || null;
  let html = '', cls = '';
  if (stockUpdateWasRunning && update && update.running) {
    const pct = update.total ? Math.round(update.done / update.total * 100) : null;
    cls = 'info';
    html = `<b>Đang cập nhật giá:</b> ${escapeHtml(update.stage || '')}` +
           (update.total ? ` · ${update.done}/${update.total} mã` : '') + '…' +
           (pct !== null ? `<div class="stk-progress"><span style="width:${pct}%"></span></div>` : '') +
           `<small>Tải lại giá toàn sàn HOSE mất vài phút. Anh vẫn xem được số cũ trong lúc chờ.</small>`;
  } else if (data && data.market && data.market.last_date) {
    const late = daysSince(data.market.last_date);
    if (late > STOCK_STALE_DAYS) {
      cls = 'warn';
      html = `<b>Giá đang cũ:</b> dữ liệu mới đến ${fmtDateVi(data.market.last_date)} (cách đây ${late} ngày), ` +
             `nên tín hiệu bên dưới là của thời điểm đó. Bấm <b>"Cập nhật giá"</b> để tải giá mới.`;
    }
  }
  box.className = `stk-alert ${cls}`;
  box.innerHTML = html;
  box.style.display = html ? '' : 'none';
}

function tickerChips(list, cls, empty) {
  if (!list.length) return `<div class="stk-none">${empty}</div>`;
  return `<div class="stk-chips">${list.map(t => `<span class="stk-chip ${cls}">${escapeHtml(t)}</span>`).join('')}</div>`;
}

function renderSignalsHtml(data, svc) {
  const m = data.market || {};
  const sig = svc.signals || {};
  const positions = svc.positions || [];
  const near = positions.filter(p => p.action === 'near');
  const candidates = sig.candidates || [];
  const next = nextSessionText(svc);

  const candRows = candidates.map(c => {
    let status;
    if (c.buy) status = '<span class="stk-badge buy">MUA ' + next + '</span>';
    else if (!sig.market_ok) status = '<span class="stk-badge muted">Thị trường chưa cho phép</span>';
    else status = '<span class="stk-badge muted">Hết chỗ trong danh mục</span>';
    return `<tr>
      <td class="stk-ticker">${escapeHtml(c.ticker)}</td>
      <td class="num">${fmtNum(c.price)}</td>
      <td class="num ${signCls(c.ema_vs_wma_pct)}">${fmtSigned(c.ema_vs_wma_pct, 2, '%')}</td>
      <td class="num">${fmtNum(c.liq_ty, 1)}</td>
      <td class="num">${fmtSigned(c.dist_high_pct, 1, '%')}</td>
      <td>${status}</td></tr>`;
  }).join('');

  const nearRows = near.map(p => `<tr>
      <td class="stk-ticker">${escapeHtml(p.ticker)}</td>
      <td class="num">${fmtNum(p.price)}</td>
      <td class="num ${signCls(p.ema_vs_wma_pct)}">${fmtSigned(p.ema_vs_wma_pct, 2, '%')}</td>
      <td class="num ${signCls(p.pl_pct)}">${fmtSigned(p.pl_pct, 1, '%')}</td>
      <td class="num">${fmtNum(p.stop_price)}</td></tr>`).join('');

  return `
    <div class="kpi-grid stk-kpis">
      <div class="kpi-card">
        <span class="kpi-title">VNINDEX tuần ${fmtDateVi(m.week)}</span>
        <span class="kpi-value">${fmtNum(m.close, 2)}</span>
        <span class="stk-sub">EMA9 ${fmtNum(m.ema9, 1)} ${m.up ? '>' : '<'} WMA45 ${fmtNum(m.wma45, 1)}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Mở vị thế mới</span>
        <span class="kpi-value ${sig.market_ok ? 'positive' : 'negative'}">${sig.market_ok ? 'Được phép' : 'Chưa được'}</span>
        <span class="stk-sub">${m.up ? 'VNINDEX đã cắt lên' : 'VNINDEX còn yếu (EMA9 dưới WMA45)'}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Đang giữ</span>
        <span class="kpi-value">${positions.length}/${svc.max_positions}</span>
        <span class="stk-sub">mã trong danh mục</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Chỗ trống sau khi bán</span>
        <span class="kpi-value">${fmtNum(sig.free_slots)}</span>
        <span class="stk-sub">tối đa ${svc.max_positions} mã, chia đều vốn</span>
      </div>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Việc cần làm ${next}</h2>
      <p class="stk-note">Theo giá đóng cửa ${dataDateText(svc)}, đặt lệnh ở giá mở cửa ${next}.</p>
      ${weekNotFinished(data, svc) ? `<div class="stk-alert warn"><b>Tuần này chưa kết thúc</b> (giá mới đến ${fmtDateVi(data.market.last_date)}):
        nến tuần còn thay đổi, tín hiệu tuần chỉ chốt sau phiên thứ Sáu.</div>` : ''}
      <div class="stk-two-col">
        <div class="stk-action-box sell">
          <div class="stk-action-title">BÁN (EMA cắt xuống WMA)</div>
          ${tickerChips(sig.sells || [], 'sell', 'Không có lệnh bán')}
        </div>
        <div class="stk-action-box buy">
          <div class="stk-action-title">MUA (EMA cắt lên WMA)</div>
          ${tickerChips(sig.buys || [], 'buy', sig.market_ok ? 'Không có lệnh mua' : 'Không mua: thị trường chưa cho phép')}
        </div>
      </div>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Sát tín hiệu bán</h2>
      <p class="stk-note">Mã đang giữ có EMA chỉ còn cao hơn WMA dưới 0,5%: có thể phải bán ở phiên tới.</p>
      ${near.length ? `<div class="stk-table-wrap"><table class="stk-table">
        <thead><tr><th>Mã</th><th class="num">Giá hiện tại</th><th class="num">EMA so với WMA</th><th class="num">Lãi/lỗ</th><th class="num">Giá cắt lỗ</th></tr></thead>
        <tbody>${nearRows}</tbody></table></div>` : '<div class="stk-none">Không có mã nào sát tín hiệu bán.</div>'}
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Tín hiệu mua tại ${dataDateText(svc)}</h2>
      <p class="stk-note">Mã vừa có EMA cắt lên WMA, đủ thanh khoản, xếp theo mức gần đỉnh nhất (mã mạnh nhất lên trước).</p>
      ${candidates.length ? `<div class="stk-table-wrap"><table class="stk-table">
        <thead><tr><th>Mã</th><th class="num">Giá</th><th class="num">EMA so với WMA</th><th class="num">Thanh khoản (tỷ/${svc.freq === 'W' ? 'tuần' : 'phiên'})</th><th class="num">So với đỉnh 1 năm</th><th>Kết luận</th></tr></thead>
        <tbody>${candRows}</tbody></table></div>` : '<div class="stk-none">Không có tín hiệu mua mới.</div>'}
    </div>

    ${stockRulesHtml(data, svc)}`;
}

function stockRulesHtml(data, svc) {
  return `<div class="stk-rules">
    <b>Quy tắc hệ ${escapeHtml(svc.name.toLowerCase())} (${escapeHtml(svc.pair)}):</b>
    mua ở giá mở cửa phiên sau khi EMA cắt lên WMA; bán khi EMA cắt xuống; cắt lỗ ${fmtNum(svc.stop_loss_pct)}% dưới giá mua;
    tối đa ${svc.max_positions} mã, mỗi mã một phần vốn bằng nhau; chỉ mua mới khi VNINDEX tuần cho phép.
    Danh sách theo dõi: ${fmtNum(data.universe_count)} mã chứng khoán và ngân hàng tư nhân (bỏ VCB, BID, CTG).
    Tính bằng code ở <code>${escapeHtml(data.quant_dir || 'D:\\quant-trading')}</code>, lúc ${escapeHtml(data.computed_at || '')}.
  </div>`;
}

function renderPortfolioHtml(data, svc) {
  const positions = svc.positions || [];
  const t = svc.totals || {};
  const rows = positions.map(p => {
    const act = STOCK_ACTIONS[p.action] || STOCK_ACTIONS.hold;
    return `<tr>
      <td class="stk-ticker">${escapeHtml(p.ticker)}</td>
      <td>${fmtDateVi(p.entry_date)}</td>
      <td class="num">${fmtNum(p.entry_price)}</td>
      <td class="num">${fmtNum(p.price)}</td>
      <td class="num">${fmtNum(p.cost_tr)}</td>
      <td class="num">${fmtNum(p.value_tr)}</td>
      <td class="num ${signCls(p.pl_pct)}">${fmtSigned(p.pl_pct, 1, '%')}</td>
      <td class="num ${signCls(p.pl_tr)}">${fmtSigned(p.pl_tr, 0)}</td>
      <td class="num ${signCls(p.ema_vs_wma_pct)}">${fmtSigned(p.ema_vs_wma_pct, 2, '%')}</td>
      <td class="num">${fmtNum(p.stop_price)}</td>
      <td><span class="stk-badge ${act.cls}">${act.text}</span></td></tr>`;
  }).join('');
  const closedRows = (svc.recent_closed || []).map(c => `<tr>
      <td class="stk-ticker">${escapeHtml(c.ticker)}</td>
      <td>${fmtDateVi(c.entry_date)}</td>
      <td>${fmtDateVi(c.exit_date)}</td>
      <td class="num ${signCls(c.ret_pct)}">${fmtSigned(c.ret_pct, 1, '%')}</td>
      <td class="num ${signCls(c.pl_tr)}">${fmtSigned(c.pl_tr, 0)}</td>
      <td>${c.why === 'stop' ? 'Cắt lỗ 25%' : 'EMA cắt xuống'}</td></tr>`).join('');
  const stockPct = svc.equity_ty ? svc.stock_ty / svc.equity_ty * 100 : 0;

  return `
    <div class="stk-sim-note">
      <b>Danh mục mô phỏng</b>: vốn giả định 1 tỷ từ ${fmtDateVi(data.portfolio_start)}, mua bán đúng theo tín hiệu của hệ.
      Đây không phải danh mục thật anh đang nắm giữ.
    </div>
    <div class="kpi-grid stk-kpis">
      <div class="kpi-card">
        <span class="kpi-title">Tổng tài sản</span>
        <span class="kpi-value">${fmtNum(svc.equity_ty, 3)} tỷ</span>
        <span class="stk-sub">từ 1 tỷ ban đầu</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Cổ phiếu / Tiền mặt</span>
        <span class="kpi-value">${fmtNum(svc.stock_ty, 3)} / ${fmtNum(svc.cash_ty, 3)}</span>
        <span class="stk-sub">tỷ · ${fmtNum(stockPct, 0)}% vốn đang trong cổ phiếu</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Từ đầu năm</span>
        <span class="kpi-value ${signCls(svc.ytd_pct)}">${fmtSigned(svc.ytd_pct, 1, '%')}</span>
        <span class="stk-sub">so với cuối năm trước</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">So với đỉnh</span>
        <span class="kpi-value ${signCls(svc.from_peak_pct)}">${fmtSigned(svc.from_peak_pct, 1, '%')}</span>
        <span class="stk-sub">đỉnh ${fmtNum(svc.peak_ty, 3)} tỷ</span>
      </div>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Vị thế đang mở (${positions.length}/${svc.max_positions})</h2>
      ${positions.length ? `<div class="stk-table-wrap"><table class="stk-table">
        <thead><tr><th>Mã</th><th>Ngày mua</th><th class="num">Giá mua</th><th class="num">Giá hiện tại</th>
          <th class="num">Tiền mua (tr)</th><th class="num">Giá trị (tr)</th><th class="num">Lãi/lỗ</th><th class="num">Lãi/lỗ (tr)</th>
          <th class="num">EMA so với WMA</th><th class="num">Giá cắt lỗ</th><th>Hành động</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="4">Tổng</td><td class="num">${fmtNum(t.cost_tr)}</td><td class="num">${fmtNum(t.value_tr)}</td>
          <td class="num ${signCls(t.pl_pct)}">${fmtSigned(t.pl_pct, 1, '%')}</td><td class="num ${signCls(t.pl_tr)}">${fmtSigned(t.pl_tr, 0)}</td><td colspan="3"></td></tr></tfoot>
        </table></div>` : '<div class="stk-none">Đang để toàn bộ tiền mặt, chưa giữ mã nào.</div>'}
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Tài sản danh mục mô phỏng (tỷ)</h2>
      <div class="stk-chart-box"><canvas id="stk-equity-chart"></canvas></div>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Lệnh đã đóng gần đây</h2>
      ${closedRows ? `<div class="stk-table-wrap"><table class="stk-table">
        <thead><tr><th>Mã</th><th>Ngày mua</th><th>Ngày bán</th><th class="num">Lãi/lỗ</th><th class="num">Lãi/lỗ (tr)</th><th>Lý do bán</th></tr></thead>
        <tbody>${closedRows}</tbody></table></div>` : '<div class="stk-none">Chưa có lệnh nào đóng.</div>'}
    </div>

    ${stockRulesHtml(data, svc)}`;
}

function drawStockEquityChart(svc) {
  const canvas = document.getElementById('stk-equity-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const curve = svc.equity_curve || [];
  stockEquityChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: curve.map(p => fmtDateVi(p[0])),
      datasets: [{
        label: 'Tổng tài sản (tỷ)',
        data: curve.map(p => p[1]),
        borderColor: '#ff7a00',
        backgroundColor: 'rgba(255, 122, 0, 0.08)',
        borderWidth: 2,
        pointRadius: 0,
        fill: true,
        tension: 0.15
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: ctx => `${fmtNum(ctx.parsed.y, 3)} tỷ` } },
        zoom: false
      },
      scales: {
        x: { ticks: { maxTicksLimit: 10, color: '#64748b' }, grid: { display: false } },
        y: { ticks: { color: '#64748b', callback: v => fmtNum(v, 1) }, grid: { color: 'rgba(0,0,0,0.05)' } }
      }
    }
  });
}

// ---------------------------------------------------------------- cập nhật giá
async function startStockPriceUpdate() {
  const btn = document.getElementById('stk-update-btn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/stocks/update', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Máy chủ trả lỗi ${res.status}`);
    stockUpdateWasRunning = true;
    handleStockUpdateStatus(data.update);
    if (!data.started) showToast('Đang cập nhật giá rồi, anh chờ chút.', 'info');
  } catch (err) {
    btn.disabled = false;
    showToast(`Không cập nhật được giá: ${err.message}`, 'error');
  }
}

function handleStockUpdateStatus(update) {
  if (!update) return;
  const btn = document.getElementById('stk-update-btn');
  if (btn) {
    btn.disabled = !!update.running;
    btn.querySelector('span').textContent = update.running ? 'Đang cập nhật…' : 'Cập nhật giá';
  }
  stockLastUpdate = update;

  if (update.running) {
    stockUpdateWasRunning = true;
    if (!stockUpdatePoll) stockUpdatePoll = setInterval(pollStockUpdate, 2000);
  } else {
    if (stockUpdatePoll) { clearInterval(stockUpdatePoll); stockUpdatePoll = null; }
    if (stockUpdateWasRunning) {
      stockUpdateWasRunning = false;
      if (update.error) {
        showToast(`Cập nhật giá lỗi: ${update.error}`, 'error');
      } else {
        const failed = update.failed_tickers || [];
        showToast('Đã cập nhật giá và tính lại tín hiệu' +
                  (failed.length ? ` (không tải được ${failed.length} mã: ${failed.slice(0, 8).join(', ')})` : ''), 'success');
      }
      stockData.signals = null;
      stockData.portfolio = null;
      if (activeView === 'stock') loadStockTab(stockTab, true);
      return;
    }
  }
  if (activeView === 'stock') renderStockAlert(stockData[stockTab]);
}

async function pollStockUpdate() {
  try {
    const res = await fetch('/api/stocks/update');
    const data = await res.json();
    handleStockUpdateStatus(data.update);
  } catch (err) {
    console.warn('Không đọc được tiến độ cập nhật giá:', err.message);
  }
}
