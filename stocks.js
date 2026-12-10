// === Cổ phiếu: Tín hiệu / Danh mục / Mô phỏng ===
// Tín hiệu + Danh mục: giá thật mới nhất, danh mục thật anh tự ghi (Mua ở Tín hiệu, Bán ở Danh mục).
//   Dữ liệu: GET /api/stocks/signals (trạng thái từng mã, gợi ý mua, danh mục thật), sửa danh mục: POST /api/stocks/book.
// Mô phỏng: kết quả backtest của 2 hệ từ 06/11/2017 (GET /api/stocks/sim).
// Máy chủ tính bằng code của D:\quant-trading (stocks_api.py, stocks_engine.py). Dùng escapeHtml, showToast,
// updateAccountHeader và biến activeView của app.js.

const STOCK_TABS = {
  signals:   { label: 'Tín hiệu', nav: 'nav-stock-signals', data: 'live' },
  portfolio: { label: 'Danh mục', nav: 'nav-stock-portfolio', data: 'live' },
  sim:       { label: 'Mô phỏng', nav: 'nav-stock-sim', data: 'sim' }
};
const STOCK_SERVICE_NAMES = { D: 'Khung ngày', W: 'Khung tuần' };
const STOCK_NEAR_SELL = 0.5;  // EMA chỉ còn cao hơn WMA dưới 0,5% là sát tín hiệu bán
const STOCK_LOT = 100;        // lô chẵn HOSE
const STOCK_ICON = {
  edit: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>'
};

let stockTab = 'signals';
let stockService = localStorage.getItem('lc-stock-service') === 'W' ? 'W' : 'D';
const stockData = { live: null, sim: null };
let stockRequestSeq = 0;
let stockEquityChart = null;
let stockUpdatePoll = null;
let stockUpdateWasRunning = false;
let stockLastError = null;
let stockLastUpdate = null;   // trạng thái cập nhật giá mới nhất từ máy chủ
let stockCapEdit = false;     // đang sửa ô vốn đầu tư
let stockModal = null;        // hộp Mua / Sửa / Bán đang mở

// ---------------------------------------------------------------- điều hướng
function switchStockSidebarTab(tab) {
  if (!STOCK_TABS[tab]) tab = 'signals';
  activeView = 'stock';
  stockTab = tab;
  stockCapEdit = false;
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
  document.getElementById('view-calendar').style.display = 'none';
  document.getElementById('view-forex-analysis').style.display = 'none';
  document.getElementById('view-coming-soon').style.display = 'none';
  document.getElementById('view-stock').style.display = 'flex';
  document.querySelector('.content-header').style.display = 'flex';
  const breadcrumbContainer = document.getElementById('header-breadcrumbs-container');
  if (breadcrumbContainer) breadcrumbContainer.style.display = 'flex';
  const filterTrigger = document.getElementById('filter-dropdown-trigger');
  if (filterTrigger) filterTrigger.style.display = 'none';
  setBreadcrumb(`Cổ phiếu / ${STOCK_TABS[tab].label}`);

  renderStockServiceSwitch();
  loadStockTab(tab);
}

function selectStockService(key) {
  stockService = key === 'W' ? 'W' : 'D';
  localStorage.setItem('lc-stock-service', stockService);
  stockCapEdit = false;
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
  const key = STOCK_TABS[tab].data;
  const seq = ++stockRequestSeq;
  if (force) stockData[key] = null;
  if (stockData[key]) {
    renderStockTab();
  } else {
    document.getElementById('stk-content').innerHTML = `
      <div class="chart-panel stk-loading">
        <div class="stk-spinner"></div>
        <div>Đang tính bằng code quant-trading…<br><small>Lần đầu, hoặc sau khi có giá mới, mất khoảng 10 giây.</small></div>
      </div>`;
  }
  try {
    const res = await fetch(key === 'sim' ? '/api/stocks/sim' : '/api/stocks/signals');
    const data = await res.json().catch(() => ({}));
    if (data.update) handleStockUpdateStatus(data.update);
    if (!res.ok) throw new Error(data.error || `Máy chủ trả lỗi ${res.status}`);
    stockData[key] = data;
    stockLastError = null;
  } catch (err) {
    stockLastError = err.message;
  }
  if (seq === stockRequestSeq && activeView === 'stock' && STOCK_TABS[stockTab].data === key) renderStockTab();
}

// ---------------------------------------------------------------- định dạng
// Số kiểu Việt Nam; số âm dùng dấu trừ − (U+2212) theo quy chuẩn giao diện
const nfVi = (digits = 0) => {
  const f = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return { format: v => f.format(v).replace('-', '\u2212') };
};
function fmtNum(v, digits = 0) { return v === null || v === undefined || Number.isNaN(v) ? '—' : nfVi(digits).format(v); }
function fmtSigned(v, digits = 1, suffix = '') {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return (v > 0 ? '+' : '') + nfVi(digits).format(v) + suffix;
}
// Tiền (đồng) gọn: 1,25 tỷ / 125,4 tr
function fmtMoney(v, signed = false) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const big = Math.abs(v) >= 1e9;
  const s = nfVi(big ? 2 : 1).format(big ? v / 1e9 : v / 1e6) + (big ? ' tỷ' : ' tr');
  return signed && v > 0 ? '+' + s : s;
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
function isWeekend(d) { return d.getDay() === 0 || d.getDay() === 6; }
// Phiên gần nhất đã có giá đóng cửa: hôm nay nếu là ngày thường và đã qua 15h, không thì ngày thường trước đó
// (chưa tính ngày lễ)
function lastClosedSession() {
  const now = new Date(), d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (isWeekend(d) || now.getHours() < 15) do { d.setDate(d.getDate() - 1); } while (isWeekend(d));
  return d;
}
// Số phiên (ngày thường) đã đóng cửa mà dữ liệu chưa có
function sessionsBehind(lastIso) {
  const d = parseIsoDate(lastIso), end = lastClosedSession();
  let n = 0;
  for (d.setDate(d.getDate() + 1); d <= end; d.setDate(d.getDate() + 1)) if (!isWeekend(d)) n++;
  return n;
}
// Phiên áp dụng tín hiệu: phiên giao dịch kế tiếp (khung ngày) hoặc tuần kế tiếp (khung tuần),
// không sớm hơn phiên kế tiếp tính từ hôm nay (khi giá chưa cập nhật)
function nextSessionText(svc) {
  const d = parseIsoDate(svc.data_date);
  const earliest = lastClosedSession();
  do { earliest.setDate(earliest.getDate() + 1); } while (isWeekend(earliest));
  if (svc.freq === 'W') {
    d.setDate(d.getDate() + 7);
    while (d < earliest) d.setDate(d.getDate() + 7);
    return `đầu tuần ${fmtDateVi(isoOf(d))}`;
  }
  do { d.setDate(d.getDate() + 1); } while (isWeekend(d));
  return `phiên ${fmtDateVi(isoOf(d < earliest ? earliest : d))}`;
}
// Nến tuần đang dở: phiên cuối có giá chưa tới thứ Sáu của tuần đó
function weekNotFinished(data, svc) {
  if (svc.freq !== 'W' || !data.market || !data.market.last_date) return false;
  const friday = parseIsoDate(svc.data_date);
  friday.setDate(friday.getDate() + 4);
  return parseIsoDate(data.market.last_date) < friday;
}
function weekWarnHtml(data, svc) {
  return weekNotFinished(data, svc) ? `<div class="stk-alert warn"><b>Tuần chưa đóng nến</b> (giá đến ${fmtDateVi(data.market.last_date)}): tín hiệu tuần chỉ chốt sau phiên thứ Sáu.</div>` : '';
}
function dataDateText(svc) {
  return svc.freq === 'W' ? `tuần ${fmtDateVi(svc.data_date)}` : `phiên ${fmtDateVi(svc.data_date)}`;
}

// ---------------------------------------------------------------- hiển thị chung
function currentStockService(data) {
  const services = (data && data.services) || [];
  return services.find(s => s.key === stockService) || services[0] || null;
}

function renderStockTab() {
  if (activeView !== 'stock') return;
  const content = document.getElementById('stk-content');
  const data = stockData[STOCK_TABS[stockTab].data];
  const info = document.getElementById('stk-data-info');
  renderStockAlert(data);
  if (stockEquityChart) { stockEquityChart.destroy(); stockEquityChart = null; }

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
  if (stockTab === 'signals') content.innerHTML = renderSignalsHtml(data, svc);
  else if (stockTab === 'portfolio') content.innerHTML = renderBookHtml(data, svc);
  else { content.innerHTML = renderSimHtml(data, svc); drawStockEquityChart(data); }
  const capInput = document.getElementById('stk-cap-input');
  if (capInput && stockCapEdit) capInput.focus();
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
           (pct !== null ? `<div class="stk-progress"><span style="width:${pct}%"></span></div>` : '');
  } else if (stockTab !== 'sim' && data && data.market && data.market.last_date) {
    const late = sessionsBehind(data.market.last_date);
    if (late > 0) {
      cls = 'warn';
      html = `<b>Giá chậm ${late} phiên</b> (mới đến ${fmtDateVi(data.market.last_date)}). Bấm <b>Cập nhật giá</b> trước khi đặt lệnh.`;
    }
  }
  box.className = `stk-alert ${cls}`;
  box.innerHTML = html;
  box.style.display = html ? '' : 'none';
}

function stockTable(head, rows, foot = '') {
  return `<div class="stk-table-wrap"><table class="stk-table"><thead><tr>${head}</tr></thead>
    <tbody>${rows}</tbody>${foot}</table></div>`;
}

// ---------------------------------------------------------------- danh mục thật
// Tính lại danh mục thật của một hệ theo giá mới nhất. Phí giống backtest (mua 0,15%; bán 0,25% gồm thuế).
function stockBook(data, svc) {
  const b = (data.book && data.book[svc.key]) || { capital: null, positions: [], closed: [], dividends: [] };
  const fb = (data.costs && data.costs.buy) || 0.0015;
  const fs = (data.costs && data.costs.sell) || 0.0025;
  const quotes = svc.quotes || {};
  const positions = b.positions.map(p => {
    const q = quotes[p.ticker] || null;
    const cost = p.qty * p.buy_price * (1 + fb);
    const price = q ? q.price : null;
    const value = price !== null ? p.qty * price : null;
    const pl = value !== null ? value - cost : null;
    const stop = p.buy_price * (1 - svc.stop_loss_pct / 100);
    let action = 'hold';
    if (!q) action = 'noprice';
    else if (price <= stop) action = 'stop';
    else if (q.gap <= 0) action = 'sell';
    else if (q.gap < STOCK_NEAR_SELL) action = 'near';
    return { ...p, cost, price, value, pl, pl_pct: pl !== null ? pl / cost * 100 : null, stop, gap: q ? q.gap : null, action };
  });
  const closed = b.closed.map(c => {
    const cost = c.qty * c.buy_price * (1 + fb);
    const proceeds = c.qty * c.sell_price * (1 - fs);
    return { ...c, cost, proceeds, pl: proceeds - cost, pl_pct: (proceeds / cost - 1) * 100 };
  }).sort((a, b2) => b2.sell_date.localeCompare(a.sell_date));
  const openCost = positions.reduce((s, p) => s + p.cost, 0);
  const value = positions.reduce((s, p) => s + (p.value !== null ? p.value : p.cost), 0);
  const realized = closed.reduce((s, c) => s + c.pl, 0);
  // Cổ tức tiền (đã trừ thuế 5%): vào tiền mặt từ ngày trả
  const today = todayIso();
  const dividends = (b.dividends || []).map(d => ({ ...d, paid: !!d.pay_date && d.pay_date <= today }));
  const divPaid = dividends.filter(d => d.paid).reduce((s, d) => s + d.amount, 0);
  const cash = b.capital !== null ? b.capital - openCost + realized + divPaid : null;
  const total = cash !== null ? cash + value : null;
  const tickers = new Set(positions.map(p => p.ticker));
  // Mã có tín hiệu bán / chạm cắt lỗ ở mọi lần mua: phiên tới bán ra, chỗ đó mua được mã mới (giống hệ mô phỏng)
  const leaving = [...tickers].filter(t => positions.every(p => p.ticker !== t || p.action === 'sell' || p.action === 'stop')).length;
  return {
    capital: b.capital, positions, closed, openCost, value, realized, cash, total, tickers, fb, fs, dividends, divPaid,
    openPl: value - openCost,
    free: Math.max(0, svc.max_positions - tickers.size + leaving),
    perStock: total !== null ? Math.min(total / svc.max_positions, Math.max(cash, 0)) : null
  };
}

function suggestedQty(amount, price, fb) {
  if (!amount || !price) return 0;
  return Math.floor(amount / (price * (1 + fb)) / STOCK_LOT) * STOCK_LOT;
}

function capitalCardHtml(bk, svc, sub) {
  const name = STOCK_SERVICE_NAMES[svc.key] || svc.name;
  if (bk.capital === null || stockCapEdit) {
    return `<div class="kpi-card stk-cap-card">
      <span class="kpi-title">Vốn đầu tư · ${escapeHtml(name)}</span>
      <form class="stk-cap-form" onsubmit="saveStockCapital(event)">
        <input id="stk-cap-input" class="form-control" type="number" min="1" step="any" placeholder="VD 500"
               value="${bk.capital !== null ? bk.capital / 1e6 : ''}">
        <span class="stk-cap-unit">triệu</span>
        <button class="btn btn-primary" type="submit">Lưu</button>
        ${bk.capital !== null ? '<button class="btn btn-secondary" type="button" onclick="cancelStockCapital()">Huỷ</button>' : ''}
      </form>
    </div>`;
  }
  return `<div class="kpi-card">
    <span class="kpi-title">Vốn đầu tư · ${escapeHtml(name)} <button class="stk-link" onclick="editStockCapital()">Sửa</button></span>
    <span class="kpi-value">${fmtMoney(bk.capital)}</span>
    <span class="stk-sub">${sub}</span>
  </div>`;
}

// ---------------------------------------------------------------- tab Tín hiệu
function renderSignalsHtml(data, svc) {
  const m = data.market || {};
  const bk = stockBook(data, svc);
  const next = nextSessionText(svc);
  const ideas = svc.ideas || [];
  const toSell = bk.positions.filter(p => p.action === 'sell' || p.action === 'stop');

  let slot = 0;
  const rows = ideas.map(c => {
    const held = bk.tickers.has(c.ticker);
    let status;
    if (held) status = '<span class="stk-badge hold">Đang giữ</span>';
    else if (!svc.market_ok) status = '<span class="stk-badge muted">Thị trường chưa cho phép</span>';
    else if (slot++ < bk.free) status = `<span class="stk-badge buy">MUA ${next}</span>`;
    else status = '<span class="stk-badge muted">Hết chỗ</span>';
    const qty = held ? 0 : suggestedQty(bk.perStock, c.price, bk.fb);
    return `<tr>
      <td class="stk-ticker">${escapeHtml(c.ticker)}</td>
      <td class="num">${fmtNum(c.price)}</td>
      <td class="num ${signCls(c.ema_vs_wma_pct)}">${fmtSigned(c.ema_vs_wma_pct, 2, '%')}</td>
      <td class="num stk-col-opt">${fmtNum(c.liq_ty, 1)}</td>
      <td class="num stk-col-opt">${fmtSigned(c.dist_high_pct, 1, '%')}</td>
      <td class="num">${qty ? fmtNum(qty) : '—'}</td>
      <td class="num">${qty ? fmtMoney(qty * c.price * (1 + bk.fb)) : '—'}</td>
      <td>${status}</td>
      <td class="stk-row-actions">${held ? '' : `<button class="stk-btn primary" onclick="openStockBuy('${escapeHtml(c.ticker)}')">Mua</button>`}</td>
    </tr>`;
  }).join('');

  return `
    <div class="kpi-grid stk-kpis">
      <div class="kpi-card">
        <span class="kpi-title">Thị trường · VNINDEX tuần</span>
        <span class="kpi-value ${svc.market_ok ? 'positive' : 'negative'}">${svc.market_ok ? 'Được mua' : 'Chưa được mua'}</span>
        <span class="stk-sub" title="Quy tắc dùng tuần đã đóng nến gần nhất, giống mô phỏng">${fmtNum(m.close, 2)} · tuần trước EMA9 ${(svc.market_up ?? m.up) ? '>' : '<'} WMA45</span>
      </div>
      ${capitalCardHtml(bk, svc, `mỗi mã ~${fmtMoney(bk.total !== null ? bk.total / svc.max_positions : null)}`)}
      <div class="kpi-card">
        <span class="kpi-title">Tiền mặt</span>
        <span class="kpi-value ${bk.cash !== null && bk.cash < 0 ? 'negative' : ''}">${fmtMoney(bk.cash)}</span>
        <span class="stk-sub">${bk.capital === null ? 'nhập vốn để tính' : 'sau các mã đang giữ'}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Chỗ trống</span>
        <span class="kpi-value">${bk.free}/${svc.max_positions}</span>
        <span class="stk-sub">đang giữ ${bk.tickers.size} mã</span>
      </div>
    </div>

    ${toSell.length ? `<div class="stk-alert error stk-alert-row">
      <span><b>Danh mục có ${toSell.length} mã cần bán ${next}:</b> ${toSell.map(p => escapeHtml(p.ticker)).join(', ')}</span>
      <button class="btn btn-secondary" onclick="switchStockSidebarTab('portfolio')">Mở Danh mục</button>
    </div>` : ''}

    <div class="chart-panel">
      <h2 class="panel-title">Gợi ý mua · ${dataDateText(svc)}</h2>
      ${weekWarnHtml(data, svc)}
      ${ideas.length ? stockTable(
        `<th>Mã</th><th class="num">Giá</th><th class="num">EMA/WMA</th><th class="num stk-col-opt">Thanh khoản (tỷ/${svc.freq === 'W' ? 'tuần' : 'phiên'})</th>
         <th class="num stk-col-opt">So với đỉnh 1 năm</th><th class="num">Số CP gợi ý</th><th class="num">Tiền</th><th>Kết luận</th><th></th>`, rows)
        : `<div class="stk-none">Không có mã nào vừa cắt lên ở ${dataDateText(svc)}.</div>`}
    </div>`;
}

// ---------------------------------------------------------------- tab Danh mục (thật)
const BOOK_ACTIONS = {
  stop:    { text: 'Chạm cắt lỗ', cls: 'sell', rank: 0 },
  sell:    { text: 'BÁN', cls: 'sell', rank: 1 },
  near:    { text: 'Sát tín hiệu bán', cls: 'near', rank: 2 },
  hold:    { text: 'Giữ', cls: 'hold', rank: 3 },
  noprice: { text: 'Không có giá', cls: 'muted', rank: 4 }
};

function renderBookHtml(data, svc) {
  const bk = stockBook(data, svc);
  const next = nextSessionText(svc);
  const positions = [...bk.positions].sort((a, b) =>
    BOOK_ACTIONS[a.action].rank - BOOK_ACTIONS[b.action].rank || a.buy_date.localeCompare(b.buy_date));
  const totalPct = bk.capital ? (bk.total / bk.capital - 1) * 100 : null;
  const stockPct = bk.total ? bk.value / bk.total * 100 : null;

  const rows = positions.map(p => {
    const act = BOOK_ACTIONS[p.action];
    const label = p.action === 'sell' ? `BÁN ${svc.freq === 'W' ? 'tuần tới' : 'phiên tới'}` : act.text;
    const tip = p.action === 'sell' || p.action === 'stop' ? ` title="Bán ${next}"` : '';
    return `<tr>
      <td class="stk-ticker" title="Mua ngày ${fmtDateVi(p.buy_date)} · ${fmtNum(p.qty)} cổ phiếu">${escapeHtml(p.ticker)}</td>
      <td class="stk-col-opt">${fmtDateVi(p.buy_date)}</td>
      <td class="num stk-col-opt"${p.orig ? ` title="Lúc mua ${fmtNum(p.orig.qty)} CP giá ${fmtNum(p.orig.buy_price)}, đã cộng cổ phiếu thưởng"` : ''}>${fmtNum(p.qty)}${p.orig ? ' <span class="stk-dim">*</span>' : ''}</td>
      <td class="num">${fmtNum(p.buy_price)}</td>
      <td class="num">${fmtNum(p.price)}</td>
      <td class="num stk-col-opt">${fmtMoney(p.value)}</td>
      <td class="num ${signCls(p.pl_pct)}">${fmtSigned(p.pl_pct, 1, '%')}</td>
      <td class="num ${signCls(p.pl)}">${p.pl === null ? '—' : fmtMoney(p.pl, true)}</td>
      <td class="num stk-col-opt ${signCls(p.gap)}">${fmtSigned(p.gap, 2, '%')}</td>
      <td class="num">${fmtNum(p.stop)}</td>
      <td><span class="stk-badge ${act.cls}"${tip}>${label}</span></td>
      <td class="stk-row-actions">
        <button class="stk-btn sell" onclick="openStockSell('${p.id}')">Bán</button>
        <button class="stk-btn icon" title="Sửa lệnh mua" onclick="openStockEdit('${p.id}')">${STOCK_ICON.edit}</button>
        <button class="stk-btn icon danger" title="Xoá lệnh ghi nhầm" onclick="deleteStockItem('${p.id}', 'position')">${STOCK_ICON.trash}</button>
      </td>
    </tr>`;
  }).join('');
  const foot = positions.length ? `<tfoot><tr><td>Tổng</td><td class="stk-col-opt"></td><td class="stk-col-opt"></td><td colspan="2"></td><td class="num stk-col-opt">${fmtMoney(bk.value)}</td>
    <td class="num ${signCls(bk.openPl)}">${fmtSigned(bk.openCost ? bk.openPl / bk.openCost * 100 : 0, 1, '%')}</td>
    <td class="num ${signCls(bk.openPl)}">${fmtMoney(bk.openPl, true)}</td><td class="stk-col-opt"></td><td colspan="2"></td><td class="stk-row-actions"></td></tr></tfoot>` : '';

  const closedRows = bk.closed.map(c => `<tr>
      <td class="stk-ticker">${escapeHtml(c.ticker)}</td>
      <td>${fmtDateVi(c.buy_date)}</td>
      <td>${fmtDateVi(c.sell_date)}</td>
      <td class="num">${fmtNum(c.qty)}</td>
      <td class="num">${fmtNum(c.buy_price)}</td>
      <td class="num">${fmtNum(c.sell_price)}</td>
      <td class="num ${signCls(c.pl_pct)}">${fmtSigned(c.pl_pct, 1, '%')}</td>
      <td class="num ${signCls(c.pl)}">${fmtMoney(c.pl, true)}</td>
      <td class="stk-row-actions"><button class="stk-btn icon danger" title="Xoá lệnh ghi nhầm" onclick="deleteStockItem('${c.id}', 'closed')">${STOCK_ICON.trash}</button></td>
    </tr>`).join('');

  return `
    <div class="kpi-grid stk-kpis">
      ${capitalCardHtml(bk, svc, `tối đa ${svc.max_positions} mã`)}
      <div class="kpi-card">
        <span class="kpi-title">Tổng tài sản</span>
        <span class="kpi-value">${fmtMoney(bk.total)}</span>
        <span class="stk-sub ${signCls(totalPct)}">${totalPct === null ? 'nhập vốn để tính' : fmtSigned(totalPct, 1, '% so với vốn')}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Cổ phiếu / Tiền mặt</span>
        <span class="kpi-value">${fmtMoney(bk.value)} / ${fmtMoney(bk.cash)}</span>
        <span class="stk-sub">${stockPct === null ? '—' : fmtNum(stockPct, 0) + '%'} đang trong cổ phiếu</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-title">Lãi/lỗ đang mở · đã chốt</span>
        <span class="kpi-value"><span class="${signCls(bk.openPl)}">${fmtMoney(bk.openPl, true)}</span> · <span class="${signCls(bk.realized)}">${fmtMoney(bk.realized, true)}</span></span>
        <span class="stk-sub">${bk.closed.length} lệnh đã chốt${bk.divPaid ? ` · cổ tức <span class="positive">${fmtMoney(bk.divPaid, true)}</span>` : ''}</span>
      </div>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Đang giữ (${bk.tickers.size}/${svc.max_positions})</h2>
      ${weekWarnHtml(data, svc)}
      ${positions.length ? stockTable(
        `<th>Mã</th><th class="stk-col-opt">Ngày mua</th><th class="num stk-col-opt">Số CP</th><th class="num">Giá mua</th><th class="num">Giá hiện tại</th>
         <th class="num stk-col-opt">Giá trị</th><th class="num">Lãi/lỗ</th><th class="num">Lãi/lỗ (tiền)</th><th class="num stk-col-opt">EMA/WMA</th>
         <th class="num">Giá cắt lỗ</th><th>Hành động</th><th></th>`, rows, foot)
        : `<div class="stk-empty-inline">Chưa giữ mã nào.
             <button class="btn btn-secondary" onclick="switchStockSidebarTab('signals')">Xem gợi ý mua</button></div>`}
    </div>

    ${bookEventsHtml(data, bk)}

    ${closedRows ? `<div class="chart-panel">
      <h2 class="panel-title">Đã chốt</h2>
      ${stockTable(`<th>Mã</th><th>Ngày mua</th><th>Ngày bán</th><th class="num">Số CP</th><th class="num">Giá mua</th>
        <th class="num">Giá bán</th><th class="num">Lãi/lỗ</th><th class="num">Lãi/lỗ (tiền)</th><th></th>`, closedRows)}
    </div>` : ''}`;
}

// Cổ tức tiền + cổ phiếu thưởng đã tự điều chỉnh, và sự kiện anh cần tự xử lý (quyền mua, không đọc được tỷ lệ)
function bookEventsHtml(data, bk) {
  const ev = data.book_events || {};
  const notes = (ev.notices || []).filter(n => bk.tickers.has(n.ticker)).map(n => n.kind === 'rights'
    ? `<div class="stk-alert info"><b>${escapeHtml(n.ticker)}</b> phát hành thêm cho cổ đông hiện hữu, ngày không hưởng quyền ${fmtDateVi(n.ex_date)}: ${escapeHtml(n.note)}. Nếu anh đăng ký mua thì ghi thêm một lệnh mua.</div>`
    : `<div class="stk-alert warn"><b>${escapeHtml(n.ticker)}</b>: chưa đọc được tỷ lệ của sự kiện "${escapeHtml(n.note)}" (${fmtDateVi(n.ex_date)}). Anh kiểm tra rồi tự sửa số cổ phiếu nếu cần.</div>`).join('');
  const missing = bk.positions.length && !ev.fetched_at
    ? '<div class="stk-alert info">Chưa tải lịch cổ tức: bấm <b>Cập nhật giá</b> để tự điều chỉnh cổ tức, cổ phiếu thưởng.</div>' : '';
  const rows = [];
  bk.positions.concat(bk.closed).forEach(p => (p.adj || []).forEach(a => {
    if (a.kind === 'stock') rows.push({ date: a.ex_date, ticker: p.ticker, what: `Cổ phiếu thưởng / cổ tức cổ phiếu ${a.ratio.replace('.', ',')}`,
      value: `+${fmtNum(a.added)} CP`, status: 'Đã cộng' });
  }));
  bk.dividends.forEach(d => rows.push({ date: d.ex_date, ticker: d.ticker,
    what: `Cổ tức tiền ${fmtNum(d.per_share)} đ/CP × ${fmtNum(d.qty)} CP, trừ 5% thuế`,
    value: `<span class="positive">${fmtMoney(d.amount, true)}</span>`,
    status: d.paid ? `Đã trả ${fmtDateVi(d.pay_date)}` : (d.pay_date ? `Trả ngày ${fmtDateVi(d.pay_date)}` : 'Chưa có ngày trả') }));
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const table = rows.length ? `<div class="chart-panel">
      <h2 class="panel-title">Cổ tức và cổ phiếu thưởng</h2>
      ${stockTable('<th>Ngày không hưởng quyền</th><th>Mã</th><th>Nội dung</th><th class="num">Nhận</th><th>Trạng thái</th>',
        rows.map(r => `<tr><td>${fmtDateVi(r.date)}</td><td class="stk-ticker">${escapeHtml(r.ticker)}</td><td>${r.what}</td>
          <td class="num">${r.value}</td><td>${r.status}</td></tr>`).join(''))}
    </div>` : '';
  return notes + missing + table;
}

// ---------------------------------------------------------------- tab Mô phỏng (backtest)
const SIM_SERIES = [
  { key: 'D', label: 'Khung ngày', color: '#ff7a00' },
  { key: 'W', label: 'Khung tuần', color: '#2563eb' },
  { key: 'VNI', label: 'VNINDEX', color: '#94a3b8' }
];

function renderSimHtml(data, svc) {
  const byKey = {};
  (data.services || []).forEach(s => { byKey[s.key] = s; });
  const vni = (data.vnindex && data.vnindex.stats) || {};
  const st = k => (byKey[k] && byKey[k].stats) || {};
  const sv = (k, f) => byKey[k] ? byKey[k][f] : null;
  const cell = (v, html) => `<td class="num ${signCls(v)}">${html}</td>`;
  const pct = (v, d = 1) => fmtSigned(v, d, '%');
  const row = (label, f, vniHtml = '—') => `<tr><td>${label}</td>${['D', 'W'].map(k => f(k)).join('')}<td class="num">${vniHtml}</td></tr>`;

  const compare = [
    row('1 tỷ thành', k => `<td class="num"><b>${fmtNum(sv(k, 'equity_ty'), 2)} tỷ</b></td>`, `${fmtNum(vni.end, 2)} tỷ`),
    row('Lãi kép mỗi năm', k => cell(st(k).cagr_pct, pct(st(k).cagr_pct)), `<span class="${signCls(vni.cagr_pct)}">${pct(vni.cagr_pct)}</span>`),
    row('Sụt giảm tối đa', k => cell(st(k).mdd_pct, pct(st(k).mdd_pct)), `<span class="negative">${pct(vni.mdd_pct)}</span>`),
    row('Từ đầu năm', k => cell(sv(k, 'ytd_pct'), pct(sv(k, 'ytd_pct'))), `<span class="${signCls(vni.ytd_pct)}">${pct(vni.ytd_pct)}</span>`),
    row('So với đỉnh', k => cell(sv(k, 'from_peak_pct'), pct(sv(k, 'from_peak_pct'))), `<span class="${signCls(vni.from_peak_pct)}">${pct(vni.from_peak_pct)}</span>`),
    row('Số lệnh', k => `<td class="num">${fmtNum(st(k).trades)} <span class="stk-dim">· ${fmtNum(st(k).trades_per_year, 1)}/năm</span></td>`),
    row('Tỉ lệ thắng', k => `<td class="num">${fmtNum(st(k).win_pct, 1)}%</td>`),
    row('Lãi TB thắng / lỗ TB thua', k => `<td class="num"><span class="positive">${pct(st(k).avg_win_pct)}</span> / <span class="negative">${pct(st(k).avg_loss_pct)}</span></td>`),
    row('Lãi TB mỗi lệnh', k => cell(st(k).avg_trade_pct, pct(st(k).avg_trade_pct))),
    row('Giữ trung vị', k => `<td class="num">${fmtNum(st(k).median_hold_days)} phiên</td>`),
    row('Vốn trong cổ phiếu (TB)', k => `<td class="num">${fmtNum(st(k).exposure_pct, 0)}%</td>`)
  ].join('');

  const years = Object.keys(st('D').yearly || {}).reverse();   // năm mới nhất lên trước
  const yearOf = k => (k === 'VNI' ? vni.yearly : st(k).yearly) || {};
  const yearly = years.map(yr => `<tr><td>${yr}</td>${SIM_SERIES.map(s => cell(yearOf(s.key)[yr], pct(yearOf(s.key)[yr]))).join('')}</tr>`).join('');
  const seriesHead = `<th></th>${SIM_SERIES.map(s => `<th class="num"><span class="stk-dot" style="background:${s.color}"></span>${s.label}</th>`).join('')}`;

  const positions = svc.positions || [];
  const t = svc.totals || {};
  const posRows = positions.map(p => `<tr>
      <td class="stk-ticker" title="Mua ngày ${fmtDateVi(p.entry_date)}">${escapeHtml(p.ticker)}</td>
      <td class="stk-col-opt">${fmtDateVi(p.entry_date)}</td>
      <td class="num">${fmtNum(p.entry_price)}</td>
      <td class="num">${fmtNum(p.price)}</td>
      <td class="num">${fmtNum(p.value_tr)}</td>
      <td class="num ${signCls(p.pl_pct)}">${fmtSigned(p.pl_pct, 1, '%')}</td>
      <td class="num stk-col-opt ${signCls(p.ema_vs_wma_pct)}">${fmtSigned(p.ema_vs_wma_pct, 2, '%')}</td>
      <td><span class="stk-badge ${p.action === 'sell' ? 'sell' : (p.action === 'near' ? 'near' : 'hold')}">${p.action === 'sell' ? 'BÁN' : (p.action === 'near' ? 'Sát tín hiệu bán' : 'Giữ')}</span></td></tr>`).join('');
  const closedRows = (svc.recent_closed || []).map(c => `<tr>
      <td class="stk-ticker">${escapeHtml(c.ticker)}</td>
      <td>${fmtDateVi(c.entry_date)}</td>
      <td>${fmtDateVi(c.exit_date)}</td>
      <td class="num ${signCls(c.ret_pct)}">${fmtSigned(c.ret_pct, 1, '%')}</td>
      <td class="num ${signCls(c.pl_tr)}">${fmtSigned(c.pl_tr, 0)}</td>
      <td>${c.why === 'stop' ? 'Cắt lỗ 25%' : 'EMA cắt xuống'}</td></tr>`).join('');

  return `
    <div class="stk-sim-head">
      <span><b>Backtest</b> · vốn 1 tỷ từ ${fmtDateVi(data.portfolio_start)} · mua bán đúng tín hiệu, có phí và thuế</span>
      <span class="stk-rule-chips">
        <span>Mua: EMA cắt lên WMA</span><span>Bán: EMA cắt xuống</span><span>Cắt lỗ ${fmtNum(svc.stop_loss_pct)}%</span>
        <span>Tối đa ${svc.max_positions} mã</span><span>VNINDEX tuần cho phép</span>
      </span>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">So sánh 2 hệ với VNINDEX</h2>
      ${stockTable(seriesHead, compare)}
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Tài sản (tỷ)</h2>
      <div class="stk-chart-box"><canvas id="stk-equity-chart"></canvas></div>
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Lãi/lỗ từng năm</h2>
      ${stockTable(seriesHead, yearly)}
    </div>

    <div class="chart-panel">
      <h2 class="panel-title">Danh mục mô phỏng · ${escapeHtml(STOCK_SERVICE_NAMES[svc.key] || svc.name)} (${positions.length}/${svc.max_positions})</h2>
      ${weekWarnHtml(data, svc)}
      <div class="stk-sim-line">Tổng ${fmtNum(svc.equity_ty, 3)} tỷ · cổ phiếu ${fmtNum(svc.stock_ty, 3)} · tiền mặt ${fmtNum(svc.cash_ty, 3)}</div>
      ${positions.length ? stockTable(
        `<th>Mã</th><th class="stk-col-opt">Ngày mua</th><th class="num">Giá mua</th><th class="num">Giá hiện tại</th><th class="num">Giá trị (tr)</th>
         <th class="num">Lãi/lỗ</th><th class="num stk-col-opt">EMA/WMA</th><th>Hành động</th>`, posRows,
        `<tfoot><tr><td>Tổng</td><td class="stk-col-opt"></td><td colspan="2"></td><td class="num">${fmtNum(t.value_tr)}</td><td class="num ${signCls(t.pl_pct)}">${fmtSigned(t.pl_pct, 1, '%')}</td><td class="stk-col-opt"></td><td></td></tr></tfoot>`)
        : '<div class="stk-none">Đang để toàn bộ tiền mặt.</div>'}
    </div>

    ${closedRows ? `<div class="chart-panel">
      <h2 class="panel-title">Lệnh mô phỏng đã đóng gần đây</h2>
      ${stockTable('<th>Mã</th><th>Ngày mua</th><th>Ngày bán</th><th class="num">Lãi/lỗ</th><th class="num">Lãi/lỗ (tr)</th><th>Lý do bán</th>', closedRows)}
    </div>` : ''}`;
}

function drawStockEquityChart(data) {
  const canvas = document.getElementById('stk-equity-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  const curves = {};
  (data.services || []).forEach(s => { curves[s.key] = new Map(s.equity_curve || []); });
  curves.VNI = new Map((data.vnindex && data.vnindex.curve) || []);
  const dates = [...new Set([].concat(...Object.values(curves).map(m => [...m.keys()])))].sort();
  stockEquityChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: dates.map(fmtDateVi),
      datasets: SIM_SERIES.map(s => ({
        label: s.label,
        data: dates.map(d => (curves[s.key] && curves[s.key].has(d) ? curves[s.key].get(d) : null)),
        borderColor: s.color,
        backgroundColor: s.color,
        borderWidth: s.key === 'VNI' ? 1.5 : 2,
        pointRadius: 0,
        spanGaps: true,
        tension: 0.15
      }))
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8, boxHeight: 8, color: '#475569' } },
        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmtNum(ctx.parsed.y, 2)} tỷ` } },
        zoom: false
      },
      scales: {
        x: { ticks: { maxTicksLimit: 10, maxRotation: 0 }, grid: { display: false }, border: { color: '#e5e7eb' } },
        y: { ticks: { callback: v => fmtNum(v, 1) }, grid: { color: '#f1f5f9' }, border: { display: false } }
      }
    }
  });
}

// ---------------------------------------------------------------- sửa danh mục
async function stockBookPost(payload) {
  const res = await fetch('/api/stocks/book', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: stockService, ...payload })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Máy chủ trả lỗi ${res.status}`);
  if (stockData.live) { stockData.live.book = data.book; if (data.book_events) stockData.live.book_events = data.book_events; }
  return data.book;
}

function editStockCapital() { stockCapEdit = true; renderStockTab(); }
function cancelStockCapital() { stockCapEdit = false; renderStockTab(); }

async function saveStockCapital(event) {
  event.preventDefault();
  const v = parseFloat(document.getElementById('stk-cap-input').value);
  if (!(v > 0)) { showToast('Anh nhập số vốn (triệu đồng) lớn hơn 0.', 'error'); return; }
  try {
    await stockBookPost({ action: 'capital', capital: Math.round(v * 1e6) });
    stockCapEdit = false;
    renderStockTab();
    showToast(`Đã lưu vốn ${fmtMoney(v * 1e6)} cho ${STOCK_SERVICE_NAMES[stockService].toLowerCase()}`, 'success');
  } catch (err) {
    showToast(`Không lưu được vốn: ${err.message}`, 'error');
  }
}

async function deleteStockItem(id, kind) {
  const data = stockData.live;
  const b = data && data.book && data.book[stockService];
  const item = b && (kind === 'closed' ? b.closed : b.positions).find(x => x.id === id);
  if (!item) return;
  if (!confirm(`Xoá lệnh ${item.ticker} (${fmtNum(item.qty)} CP)? Dùng khi ghi nhầm, không khôi phục được.`)) return;
  try {
    await stockBookPost({ action: 'delete', id, kind });
    renderStockTab();
    showToast(`Đã xoá lệnh ${item.ticker}`, 'success');
  } catch (err) {
    showToast(`Không xoá được: ${err.message}`, 'error');
  }
}

// ---------------------------------------------------------------- hộp Mua / Sửa / Bán
function todayIso() { return isoOf(new Date()); }

function openStockBuy(ticker) {
  const data = stockData.live, svc = currentStockService(data);
  const bk = stockBook(data, svc);
  const q = (svc.quotes || {})[ticker] || {};
  const warn = [];
  if (bk.capital === null) warn.push('Chưa nhập vốn đầu tư nên chưa tính được tiền mặt.');
  if (!svc.market_ok) warn.push('Thị trường chưa cho phép mua theo hệ.');
  if (bk.free <= 0) warn.push(`Danh mục đã đủ ${svc.max_positions} mã.`);
  openStockModal({
    mode: 'buy', ticker, title: `Mua ${ticker}`, submit: 'Thêm vào danh mục',
    date: todayIso(), price: q.price || '', qty: suggestedQty(bk.perStock, q.price, bk.fb) || STOCK_LOT,
    hint: `Giá đóng cửa ${dataDateText(svc)}: ${fmtNum(q.price)}. Sửa theo giá khớp thật.`,
    warn: warn.join(' '), bk
  });
}

function openStockEdit(id) {
  const data = stockData.live, svc = currentStockService(data);
  const bk = stockBook(data, svc);
  const p = bk.positions.find(x => x.id === id);
  if (!p) return;
  // Đã có cổ phiếu thưởng: sửa số lúc mua, app tự cộng lại cổ tức
  const o = p.orig || p;
  openStockModal({ mode: 'edit', id, ticker: p.ticker, title: `Sửa lệnh mua ${p.ticker}`, submit: 'Lưu',
                   date: p.buy_date, price: o.buy_price, qty: o.qty, bk, editing: p,
                   hint: p.orig ? `Nhập số lúc mua. Sau cổ phiếu thưởng đang là ${fmtNum(p.qty)} CP giá ${fmtNum(p.buy_price)}, app sẽ tự tính lại.` : undefined });
}

function openStockSell(id) {
  const data = stockData.live, svc = currentStockService(data);
  const bk = stockBook(data, svc);
  const p = bk.positions.find(x => x.id === id);
  if (!p) return;
  openStockModal({ mode: 'sell', id, ticker: p.ticker, title: `Bán ${p.ticker}`, submit: 'Bán',
                   date: todayIso(), price: p.price || p.buy_price, qty: p.qty, max: p.qty, bk, pos: p,
                   hint: `Đang giữ ${fmtNum(p.qty)} CP, mua ${fmtNum(p.buy_price)} ngày ${fmtDateVi(p.buy_date)}.` });
}

function openStockModal(cfg) {
  stockModal = cfg;
  document.getElementById('stk-modal-title').textContent = cfg.title;
  document.getElementById('stk-modal-date').value = cfg.date;
  document.getElementById('stk-modal-price').value = cfg.price;
  const qty = document.getElementById('stk-modal-qty');
  qty.value = cfg.qty;
  if (cfg.max) qty.max = cfg.max; else qty.removeAttribute('max');
  document.getElementById('stk-modal-date-label').textContent = cfg.mode === 'sell' ? 'Ngày bán' : 'Ngày mua';
  document.getElementById('stk-modal-price-label').textContent = cfg.mode === 'sell' ? 'Giá bán (đồng)' : 'Giá mua (đồng)';
  document.getElementById('stk-modal-submit').textContent = cfg.submit;
  document.getElementById('stk-modal-submit').className = `btn-premium-yes${cfg.mode === 'sell' ? ' stk-sell' : ''}`;
  const hint = document.getElementById('stk-modal-hint');
  hint.textContent = cfg.hint || '';
  hint.style.display = cfg.hint ? '' : 'none';
  const warn = document.getElementById('stk-modal-warn');
  warn.textContent = cfg.warn || '';
  warn.style.display = cfg.warn ? '' : 'none';
  updateStockModalPreview();
  document.getElementById('stk-modal').style.display = 'flex';
  requestAnimationFrame(() => document.getElementById('stk-modal').classList.add('active'));
  setTimeout(() => document.getElementById(cfg.mode === 'sell' ? 'stk-modal-price' : 'stk-modal-qty').focus(), 50);
}

function closeStockModal() {
  const modal = document.getElementById('stk-modal');
  modal.classList.remove('active');
  setTimeout(() => { if (!modal.classList.contains('active')) modal.style.display = 'none'; }, 250);
  stockModal = null;
}

function updateStockModalPreview() {
  const cfg = stockModal;
  if (!cfg) return;
  const price = parseFloat(document.getElementById('stk-modal-price').value) || 0;
  const qty = parseInt(document.getElementById('stk-modal-qty').value, 10) || 0;
  const bk = cfg.bk;
  const out = document.getElementById('stk-modal-preview');
  let html;
  if (cfg.mode === 'sell') {
    const proceeds = qty * price * (1 - bk.fs);
    const cost = qty * cfg.pos.buy_price * (1 + bk.fb);
    const pl = proceeds - cost;
    html = `Tiền về <b>${fmtMoney(proceeds)}</b> · lãi/lỗ <b class="${signCls(pl)}">${fmtMoney(pl, true)}</b>` +
           (cost ? ` (${fmtSigned(pl / cost * 100, 1, '%')})` : '');
  } else {
    const cost = qty * price * (1 + bk.fb);
    const before = cfg.mode === 'edit' && bk.cash !== null ? bk.cash + cfg.editing.cost : bk.cash;
    const after = before !== null ? before - cost : null;
    html = `Tiền mua <b>${fmtMoney(cost)}</b> (gồm phí ${fmtNum(bk.fb * 100, 2)}%)` +
           (after !== null ? ` · tiền mặt còn <b class="${after < 0 ? 'negative' : ''}">${fmtMoney(after)}</b>` : '');
  }
  out.innerHTML = html;
}

async function submitStockModal(event) {
  event.preventDefault();
  const cfg = stockModal;
  if (!cfg) return;
  const payload = {
    date: document.getElementById('stk-modal-date').value,
    price: parseFloat(document.getElementById('stk-modal-price').value),
    qty: parseInt(document.getElementById('stk-modal-qty').value, 10)
  };
  if (cfg.mode === 'buy') Object.assign(payload, { action: 'buy', ticker: cfg.ticker });
  else Object.assign(payload, { action: cfg.mode, id: cfg.id });
  const btn = document.getElementById('stk-modal-submit');
  btn.disabled = true;
  try {
    await stockBookPost(payload);
    closeStockModal();
    renderStockTab();
    const msg = cfg.mode === 'buy' ? `Đã thêm ${cfg.ticker} vào Danh mục ${STOCK_SERVICE_NAMES[stockService].toLowerCase()}`
              : cfg.mode === 'sell' ? `Đã bán ${fmtNum(payload.qty)} ${cfg.ticker}` : `Đã sửa lệnh ${cfg.ticker}`;
    showToast(msg, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

document.addEventListener('keydown', e => { if (e.key === 'Escape' && stockModal) closeStockModal(); });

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
      stockData.live = null;
      stockData.sim = null;
      if (activeView === 'stock') loadStockTab(stockTab, true);
      return;
    }
  }
  if (activeView === 'stock') renderStockAlert(stockData[STOCK_TABS[stockTab].data]);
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
