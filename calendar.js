// === Lịch kinh tế: tin USD / JPY của tuần này từ Forex Factory ===
// Số liệu: GET /api/calendar (calendar_api.py). Giờ hiển thị theo giờ Việt Nam.
// Dùng escapeHtml, updateAccountHeader, setBreadcrumb, activeView của app.js và fmtNum của stocks.js.

const CAL_TZ = 'Asia/Ho_Chi_Minh';
const CAL_IMPACT = {
  High: { label: 'Tin đỏ', cls: 'high' },
  Medium: { label: 'Tin vàng', cls: 'medium' },
  Holiday: { label: 'Ngày lễ', cls: 'holiday' }
};
const CAL_FILTERS = [
  { key: 'all', label: 'Tất cả' },
  { key: 'high', label: 'Chỉ tin đỏ' }
];

let calData = null;
let calError = null;
let calLoading = false;
let calFilter = localStorage.getItem('lc-cal-filter') === 'high' ? 'high' : 'all';
let calTimer = null;

function switchCalendar() {
  activeView = 'calendar';
  updateAccountHeader(null);
  document.querySelectorAll('.nav-nested-item, .nav-sub-item, .nav-item').forEach(el => el.classList.remove('active'));
  const nav = document.getElementById('nav-calendar');
  if (nav) nav.classList.add('active');

  ['view-forex-account', 'view-forex-analysis', 'view-stock', 'view-summary', 'view-coming-soon'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  document.getElementById('view-calendar').style.display = 'flex';
  document.querySelector('.content-header').style.display = 'flex';
  const breadcrumbContainer = document.getElementById('header-breadcrumbs-container');
  if (breadcrumbContainer) breadcrumbContainer.style.display = 'flex';
  const filterTrigger = document.getElementById('filter-dropdown-trigger');
  if (filterTrigger) filterTrigger.style.display = 'none';
  setBreadcrumb('Lịch kinh tế');
  localStorage.setItem('lc-last-account', 'calendar');

  loadCalendar(false);
  // Cập nhật "còn bao lâu" và làm mờ tin đã qua mỗi phút
  clearInterval(calTimer);
  calTimer = setInterval(() => {
    if (activeView !== 'calendar') { clearInterval(calTimer); calTimer = null; return; }
    renderCalendar();
  }, 60000);
}

async function loadCalendar(refresh) {
  calLoading = true;
  if (!calData) {
    document.getElementById('cal-content').innerHTML =
      `<div class="chart-panel stk-loading"><div class="stk-spinner"></div><div>Đang tải lịch kinh tế…</div></div>`;
  } else {
    renderCalendar();
  }
  try {
    const res = await fetch(`/api/calendar${refresh ? '?refresh=1' : ''}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Máy chủ trả lỗi ${res.status}`);
    calData = data;
    calError = data.error || null;
  } catch (err) {
    calError = err.message;
  }
  calLoading = false;
  renderCalendar();
}

function setCalFilter(key) {
  calFilter = key;
  localStorage.setItem('lc-cal-filter', key);
  renderCalendar();
}

// Ngày lễ: Forex Factory ghi 00:00 giờ New York, chỉ lấy phần ngày. Tin khác: đổi sang giờ Việt Nam.
function calDayKey(e) {
  if (e.impact === 'Holiday') return e.date.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAL_TZ }).format(new Date(e.date));
}

function calTime(e) {
  if (e.impact === 'Holiday') return 'Cả ngày';
  return new Intl.DateTimeFormat('vi-VN', { timeZone: CAL_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(e.date));
}

function calDayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${wd === 0 ? 'Chủ nhật' : 'Thứ ' + (wd + 1)}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

// Số của Forex Factory viết kiểu Mỹ (4.25%, -0.1%, 180K) -> kiểu Việt Nam (4,25%, −0,1%, 180K)
function calNum(v) {
  if (!v) return '—';
  return /^-?\d+(\.\d+)?[%KMBT]?$/.test(v) ? v.replace('.', ',').replace('-', '\u2212') : escapeHtml(v);
}

function calLeft(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `còn ${min} phút`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return `còn ${h} giờ${m ? ` ${m} phút` : ''}`;
  const d = Math.floor(h / 24), hh = h % 24;
  return `còn ${d} ngày${hh ? ` ${hh} giờ` : ''}`;
}

function renderCalendar() {
  if (activeView !== 'calendar') return;
  const content = document.getElementById('cal-content');
  const now = Date.now();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: CAL_TZ }).format(new Date(now));

  const seg = `<div class="segmented-control">${CAL_FILTERS.map(f =>
    `<button class="segment-btn ${calFilter === f.key ? 'active' : ''}" onclick="setCalFilter('${f.key}')">${f.label}</button>`).join('')}</div>`;
  const fetched = calData && calData.fetched_at
    ? `Cập nhật lúc ${calTime({ date: calData.fetched_at })}, ${calDayKey({ date: calData.fetched_at }).slice(5).split('-').reverse().join('/')}`
    : '';
  const toolbar = `<div class="chart-panel stk-toolbar">
    ${seg}
    <div class="stk-toolbar-right"><span class="cal-muted">${fetched}</span>
      <button class="btn btn-secondary" onclick="loadCalendar(true)" ${calLoading ? 'disabled' : ''}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"></path><path d="M21 3v5h-5"></path></svg>
        ${calLoading ? 'Đang tải…' : 'Tải lại'}</button></div>
  </div>`;

  if (!calData) {
    content.innerHTML = toolbar + `<div class="chart-panel stk-empty"><div class="stk-empty-title">Chưa xem được lịch</div>
      <div>${escapeHtml(calError || 'Chưa có dữ liệu.')}</div></div>`;
    return;
  }

  const all = calData.events || [];
  const next = all.find(e => e.impact === 'High' && new Date(e.date).getTime() > now);
  const nextSame = next ? all.filter(e => e.impact === 'High' && e.date === next.date && e.country === next.country) : [];
  const nextBox = next
    ? `<div class="stk-alert cal-next"><span class="cal-dot high"></span><div><b>Tin đỏ tiếp theo:</b>
        ${escapeHtml(nextSame.map(e => e.title).join(', '))} (${next.country}) ·
        ${calTime(next)} ${calDayLabel(calDayKey(next)).toLowerCase()} · <b>${calLeft(new Date(next.date).getTime() - now)}</b></div></div>`
    : `<div class="stk-alert info">Tuần này không còn tin đỏ nào của USD, JPY.</div>`;
  const errBox = calError ? `<div class="stk-alert warn">${escapeHtml(calError)}</div>` : '';

  const list = all.filter(e => calFilter === 'all' || e.impact === 'High');
  const days = [];
  list.forEach(e => {
    const k = calDayKey(e);
    if (!days.length || days[days.length - 1].key !== k) days.push({ key: k, events: [] });
    days[days.length - 1].events.push(e);
  });

  const rows = days.map(d => {
    const isToday = d.key === today;
    const head = `<tr class="cal-day ${isToday ? 'today' : ''}"><td colspan="6">${calDayLabel(d.key)}${isToday ? ' <span class="cal-today">Hôm nay</span>' : ''}</td></tr>`;
    const body = d.events.map(e => {
      const imp = CAL_IMPACT[e.impact];
      const past = e.impact === 'Holiday' ? d.key < today : new Date(e.date).getTime() <= now;
      return `<tr class="cal-row ${imp.cls} ${past ? 'past' : ''}">
        <td class="cal-time">${calTime(e)}</td>
        <td><b>${escapeHtml(e.country)}</b></td>
        <td><span class="cal-impact"><span class="cal-dot ${imp.cls}"></span>${imp.label}</span></td>
        <td class="cal-title">${escapeHtml(e.title)}</td>
        <td class="num">${calNum(e.forecast)}</td>
        <td class="num">${calNum(e.previous)}</td>
      </tr>`;
    }).join('');
    return head + body;
  }).join('');

  const table = days.length
    ? `<div class="stk-table-wrap"><table class="stk-table cal-table">
        <colgroup><col class="cal-c-time"><col class="cal-c-cur"><col class="cal-c-imp"><col><col class="cal-c-num"><col class="cal-c-num"></colgroup>
        <thead><tr><th>Giờ VN</th><th>Tiền tệ</th><th>Mức</th><th>Tin</th><th class="num">Dự báo</th><th class="num">Kỳ trước</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`
    : `<div class="stk-empty"><div class="stk-empty-title">Tuần này không có ${calFilter === 'high' ? 'tin đỏ' : 'tin đỏ, tin vàng hay ngày lễ'} nào của USD, JPY</div></div>`;

  content.innerHTML = toolbar + errBox + nextBox +
    `<div class="chart-panel"><h2 class="panel-title">USD và JPY tuần này</h2>${table}</div>`;
}
