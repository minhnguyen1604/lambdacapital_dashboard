// === Lịch kinh tế: tin của tuần này từ Forex Factory ===
// Số liệu: GET /api/calendar (calendar_api.py, đủ mọi đồng tiền và mức tin). Trang tự lọc theo 3 ô chọn:
// Mức tin, Đồng tiền (chọn nhiều, nhớ qua lần mở sau) và Ngày (Cả tuần hoặc một ngày). Giờ hiển thị theo giờ Việt Nam.
// Dùng escapeHtml, updateAccountHeader, setBreadcrumb, activeView của app.js.

const CAL_TZ = 'Asia/Ho_Chi_Minh';
const CAL_IMPACT = {
  High: { label: 'Tin đỏ', short: 'Đỏ', cls: 'high' },
  Medium: { label: 'Tin vàng', short: 'Vàng', cls: 'medium' },
  Low: { label: 'Tin thấp', short: 'Thấp', cls: 'low' },
  Holiday: { label: 'Ngày lễ', short: 'Lễ', cls: 'holiday' }
};
const CAL_IMPACT_KEYS = Object.keys(CAL_IMPACT);
const CAL_CURRENCY_ORDER = ['USD', 'JPY', 'EUR', 'GBP', 'AUD', 'CAD', 'CHF', 'NZD', 'CNY'];

let calData = null;
let calError = null;
let calLoading = false;
let calImpacts = calLoadSet('lc-cal-impacts', localStorage.getItem('lc-cal-filter') === 'high' ? ['High'] : ['High', 'Medium', 'Holiday']);
let calCurrencies = calLoadSet('lc-cal-currencies', ['USD', 'JPY']);
let calDay = 'week';          // 'week' hoặc ngày dạng YYYY-MM-DD (giờ Việt Nam); không nhớ vì mỗi tuần một khác
let calOpenMenu = null;       // ô chọn đang mở: 'impact' | 'currency' | 'day'
let calTimer = null;

function calLoadSet(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(v)) return v;
  } catch (e) { /* bản lưu hỏng: dùng mặc định */ }
  return fallback;
}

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
  // Cập nhật "còn bao lâu" và làm mờ tin đã qua mỗi phút (không vẽ lại khi đang mở ô chọn)
  clearInterval(calTimer);
  calTimer = setInterval(() => {
    if (activeView !== 'calendar') { clearInterval(calTimer); calTimer = null; return; }
    if (!calOpenMenu) renderCalendar();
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

// --- Ô chọn ---
function toggleCalMenu(name, event) {
  event.stopPropagation();
  calOpenMenu = calOpenMenu === name ? null : name;
  renderCalendar();
}

function toggleCalSet(kind, value) {
  const set = kind === 'impact' ? calImpacts : calCurrencies;
  const i = set.indexOf(value);
  if (i >= 0) set.splice(i, 1); else set.push(value);
  calSaveSet(kind);
}

function setCalAll(kind, all, event) {
  event.stopPropagation();
  const set = kind === 'impact' ? calImpacts : calCurrencies;
  set.splice(0, set.length, ...(all ? (kind === 'impact' ? CAL_IMPACT_KEYS : calCurrencyList()) : []));
  calSaveSet(kind);
}

function calSaveSet(kind) {
  localStorage.setItem(kind === 'impact' ? 'lc-cal-impacts' : 'lc-cal-currencies',
    JSON.stringify(kind === 'impact' ? calImpacts : calCurrencies));
  renderCalendar();
}

function setCalDay(key) {
  calDay = key;
  calOpenMenu = null;
  renderCalendar();
}

document.addEventListener('click', (e) => {
  if (calOpenMenu && !e.target.closest('.cal-dd')) {
    calOpenMenu = null;
    renderCalendar();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && calOpenMenu) {
    calOpenMenu = null;
    renderCalendar();
  }
});

// --- Ngày giờ ---
// Ngày lễ: Forex Factory ghi 00:00 giờ New York, chỉ lấy phần ngày. Tin khác: đổi sang giờ Việt Nam.
function calDayKey(e) {
  if (e.impact === 'Holiday') return e.date.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: CAL_TZ }).format(new Date(e.date));
}

function calTime(e) {
  if (e.impact === 'Holiday') return 'Cả ngày';
  return new Intl.DateTimeFormat('vi-VN', { timeZone: CAL_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(e.date));
}

function calWeekday(key) {
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 'Chủ nhật' : 'Thứ ' + (wd + 1);
}

function calDM(key) {
  return key.slice(5).split('-').reverse().join('/');
}

function calDayLabel(key) {
  return `${calWeekday(key)}, ${calDM(key)}/${key.slice(0, 4)}`;
}

function calAddDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// 7 ngày (Thứ 2 → Chủ nhật, giờ Việt Nam) của tuần trong file lịch
function calWeekDays(events) {
  const first = events.find(e => e.impact !== 'Holiday') || events[0];
  if (!first) return [];
  const key = calDayKey(first);
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const monday = calAddDays(key, -((wd + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => calAddDays(monday, i));
}

function calCurrencyList() {
  const seen = new Set((calData && calData.events || []).map(e => e.country));
  return [...CAL_CURRENCY_ORDER.filter(c => seen.has(c)), ...[...seen].filter(c => !CAL_CURRENCY_ORDER.includes(c)).sort()];
}

// Số của Forex Factory viết kiểu Mỹ (4.25%, -0.1%, 180K) -> kiểu Việt Nam (4,25%, −0,1%, 180K)
function calNum(v) {
  if (!v) return '—';
  return /^-?\d+(\.\d+)?[%KMBT]?$/.test(v) ? v.replace('.', ',').replace('-', '−') : escapeHtml(v);
}

function calLeft(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `còn ${min} phút`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 24) return `còn ${h} giờ${m ? ` ${m} phút` : ''}`;
  const d = Math.floor(h / 24), hh = h % 24;
  return `còn ${d} ngày${hh ? ` ${hh} giờ` : ''}`;
}

function calJoin(list) {
  return list.length <= 1 ? (list[0] || '') : `${list.slice(0, -1).join(', ')} và ${list[list.length - 1]}`;
}

const CAL_CHEVRON = `<svg class="date-range-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;

function calDropdown(name, key, value, items, foot) {
  return `<div class="cal-dd ${calOpenMenu === name ? 'open' : ''}">
    <button class="date-range-trigger cal-dd-btn ${calOpenMenu === name ? 'open' : ''}" onclick="toggleCalMenu('${name}', event)" aria-expanded="${calOpenMenu === name}">
      <span class="cal-dd-key">${key}</span><span class="cal-dd-val">${value}</span>${CAL_CHEVRON}</button>
    <div class="cal-dd-menu">${items}${foot || ''}</div>
  </div>`;
}

function calCheckItem(kind, value, checked, label) {
  return `<label class="cal-dd-item"><input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleCalSet('${kind}', '${value}')">${label}</label>`;
}

function calAllFoot(kind) {
  return `<div class="cal-dd-foot"><button onclick="setCalAll('${kind}', true, event)">Chọn hết</button><button onclick="setCalAll('${kind}', false, event)">Bỏ hết</button></div>`;
}

function renderCalendar() {
  if (activeView !== 'calendar') return;
  const content = document.getElementById('cal-content');
  const now = Date.now();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: CAL_TZ }).format(new Date(now));
  const all = calData ? calData.events || [] : [];
  const weekDays = calWeekDays(all);
  if (calDay !== 'week' && !weekDays.includes(calDay)) calDay = 'week';
  const currencies = calCurrencyList();
  const pickedCur = currencies.filter(c => calCurrencies.includes(c));

  // Ô chọn
  const impVal = calImpacts.length === CAL_IMPACT_KEYS.length ? 'Tất cả'
    : calImpacts.length ? CAL_IMPACT_KEYS.filter(k => calImpacts.includes(k)).map(k => CAL_IMPACT[k].short).join(', ') : 'Chưa chọn';
  const impItems = CAL_IMPACT_KEYS.map(k => calCheckItem('impact', k, calImpacts.includes(k),
    `<span class="cal-dot ${CAL_IMPACT[k].cls}"></span>${CAL_IMPACT[k].label}`)).join('');
  const curVal = currencies.length && pickedCur.length === currencies.length ? 'Tất cả'
    : pickedCur.length > 3 ? `${pickedCur.length} đồng` : pickedCur.length ? pickedCur.join(', ') : 'Chưa chọn';
  const curItems = currencies.map(c => calCheckItem('currency', c, calCurrencies.includes(c), c)).join('');
  const dayVal = calDay === 'week' ? 'Cả tuần' : `${calWeekday(calDay)}, ${calDM(calDay)}`;
  const dayItems = [`<button class="cal-dd-item ${calDay === 'week' ? 'active' : ''}" onclick="setCalDay('week')">Cả tuần</button>`,
    ...weekDays.map(k => `<button class="cal-dd-item ${calDay === k ? 'active' : ''}" onclick="setCalDay('${k}')">${calWeekday(k)}, ${calDM(k)}${k === today ? '<span class="cal-today">Hôm nay</span>' : ''}</button>`)].join('');
  const filters = `<div class="cal-filters">
    ${calDropdown('impact', 'Mức tin', impVal, impItems, calAllFoot('impact'))}
    ${calDropdown('currency', 'Đồng tiền', curVal, curItems, currencies.length ? calAllFoot('currency') : '')}
    ${calDropdown('day', 'Ngày', dayVal, dayItems)}
  </div>`;

  const fetched = calData && calData.fetched_at
    ? `Cập nhật lúc ${calTime({ date: calData.fetched_at })}, ${calDM(calDayKey({ date: calData.fetched_at }))}`
    : '';
  const toolbar = `<div class="chart-panel stk-toolbar cal-toolbar">
    ${filters}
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

  // Tin đỏ tiếp theo của các đồng tiền đang chọn (không phụ thuộc ô Mức tin và Ngày)
  const curLabel = pickedCur.length ? calJoin(pickedCur) : 'đồng tiền nào';
  const next = all.find(e => e.impact === 'High' && calCurrencies.includes(e.country) && new Date(e.date).getTime() > now);
  let nextBox = '';
  if (pickedCur.length && next) {
    const same = all.filter(e => e.impact === 'High' && e.date === next.date && calCurrencies.includes(e.country));
    const byCur = [...new Set(same.map(e => e.country))].map(c =>
      `${escapeHtml(same.filter(e => e.country === c).map(e => e.title).join(', '))} (${c})`).join('; ');
    nextBox = `<div class="stk-alert cal-next"><span class="cal-dot high"></span><div><b>Tin đỏ tiếp theo:</b>
        ${byCur} · ${calTime(next)} ${calDayLabel(calDayKey(next)).toLowerCase()} · <b>${calLeft(new Date(next.date).getTime() - now)}</b></div></div>`;
  } else if (pickedCur.length) {
    nextBox = `<div class="stk-alert info">Tuần này không còn tin đỏ nào của ${curLabel}.</div>`;
  }
  const errBox = calError ? `<div class="stk-alert warn">${escapeHtml(calError)}</div>` : '';

  const list = all.filter(e => calImpacts.includes(e.impact) && calCurrencies.includes(e.country)
    && (calDay === 'week' || calDayKey(e) === calDay));
  const showDays = calDay === 'week' ? weekDays : [calDay];
  const rows = showDays.map(key => {
    const events = list.filter(e => calDayKey(e) === key);
    const weekend = /^(Thứ 7|Chủ nhật)$/.test(calWeekday(key));
    if (!events.length && weekend && calDay === 'week') return '';   // Thứ 7, Chủ nhật trống: bỏ qua
    const isToday = key === today;
    const head = `<tr class="cal-day ${isToday ? 'today' : ''}"><td colspan="6">${calDayLabel(key)}${isToday ? ' <span class="cal-today">Hôm nay</span>' : ''}</td></tr>`;
    if (!events.length) return head + `<tr class="cal-row cal-none"><td colspan="6">Không có tin</td></tr>`;
    return head + events.map(e => {
      const imp = CAL_IMPACT[e.impact];
      const past = e.impact === 'Holiday' ? key < today : new Date(e.date).getTime() <= now;
      return `<tr class="cal-row ${imp.cls} ${past ? 'past' : ''}">
        <td class="cal-time">${calTime(e)}</td>
        <td><b>${escapeHtml(e.country)}</b></td>
        <td><span class="cal-impact"><span class="cal-dot ${imp.cls}"></span>${imp.label}</span></td>
        <td class="cal-title">${escapeHtml(e.title)}</td>
        <td class="num">${calNum(e.forecast)}</td>
        <td class="num">${calNum(e.previous)}</td>
      </tr>`;
    }).join('');
  }).join('');

  // Đồng tiền đang chọn (tối đa 3) mà không có tin nào theo bộ lọc
  const silent = list.length && pickedCur.length <= 3 ? pickedCur.filter(c => !list.some(e => e.country === c)) : [];
  const note = silent.length ? `<div class="cal-muted">Không có tin của ${calJoin(silent)} theo bộ lọc đang chọn.</div>` : '';

  const table = list.length
    ? `<div class="stk-table-wrap"><table class="stk-table cal-table">
        <colgroup><col class="cal-c-time"><col class="cal-c-cur"><col class="cal-c-imp"><col><col class="cal-c-num"><col class="cal-c-num"></colgroup>
        <thead><tr><th>Giờ VN</th><th>Tiền tệ</th><th>Mức</th><th>Tin</th><th class="num">Dự báo</th><th class="num">Kỳ trước</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`
    : `<div class="stk-empty"><div class="stk-empty-title">Không có tin nào theo bộ lọc đang chọn</div></div>`;
  const title = weekDays.length ? `Tuần ${calDM(weekDays[0])} – ${calDM(weekDays[6])}` : 'Tuần này';

  content.innerHTML = toolbar + errBox + nextBox +
    `<div class="chart-panel"><h2 class="panel-title">${title}</h2>${note}${table}</div>`;
}
