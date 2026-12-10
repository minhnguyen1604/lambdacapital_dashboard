// Tab từng tài khoản FTMO / The5ers: 4 thẻ theo luật quỹ, đường vốn, chỉ số, lịch, lịch sử lệnh.
// app.js nạp lệnh (currentAccountTrades), lọc theo khoảng thời gian rồi gọi renderAccountView.
// Dùng của app.js: ACCOUNTS_CONFIG, currentAccountId, calculateKPIs, escapeHtml, dateRangeStart/End;
// của stocks.js: nfVi, fmtNum, fmtSigned, signCls, fmtDateVi.

const ACC_WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
// Giờ server MT5 của FTMO / The5ers = giờ New York + 7 (UTC+2, mùa hè UTC+3, đổi giờ theo lịch Mỹ):
// ngày của lệnh và "hôm nay" tính theo giờ này
const ACC_NY_TZ = 'America/New_York';
const ACC_SQN = [[5, 'Rất hiếm'], [3, 'Xuất sắc'], [2.5, 'Rất tốt'], [2, 'Tốt'], [1.6, 'Trung bình'], [-Infinity, 'Yếu']];
const ACC_GREEN = '#059669', ACC_RED = '#e11d48';

// month: tháng anh chọn ('YYYY-MM', null = tháng có lệnh cuối); shown: tháng đang hiện; day: ngày đang lọc lịch sử lệnh
const accState = { accountId: null, month: null, shown: null, day: null };
let accChart = null;

// ---------------------------------------------------------------- định dạng
function fmtUsd(v, signed = false, digits = 2) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  const s = '$' + nfVi(digits).format(Math.abs(v));
  if (v < 0 && Math.abs(v) >= 0.5 * Math.pow(10, -digits)) return '\u2212' + s;
  return (signed && v > 0 ? '+' : '') + s;
}
function accPct(v, digits = 1) {
  if (v === null || !isFinite(v)) return '—';
  const r = +v.toFixed(digits);
  return nfVi(digits).format(r === 0 ? 0 : r) + '%';     // không hiện "−0,0%"
}
function accHold(sec) {
  if (!sec || !isFinite(sec) || sec <= 0) return '—';
  const h = sec / 3600;
  if (h < 1) return `${Math.max(1, Math.round(sec / 60))} phút`;
  return h < 48 ? `${fmtNum(h, 1)} giờ` : `${fmtNum(h / 24, 1)} ngày`;
}
function accDays(ms) {
  const d = ms / 86400000;
  return d < 1 ? 'dưới 1 ngày' : `${fmtNum(d, 0)} ngày`;
}
function accTime(t) { return t.close_time || t.date || ''; }
function accDate(s) { return new Date(String(s).replace(' ', 'T')); }
// Bây giờ theo giờ server, cùng dạng với close_time ('YYYY-MM-DD HH:MM:SS')
function accNowServer() {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: ACC_NY_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach(x => { p[x.type] = +x.value; });
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour + 7, p.minute, p.second)).toISOString().slice(0, 19).replace('T', ' ');
}
function accToday() { return accNowServer().slice(0, 10); }
function accSorted(trades) { return trades.slice().sort((a, b) => accTime(a).localeCompare(accTime(b))); }
function accDir(t) { return String(t.direction || '').toUpperCase() === 'BUY' ? 'Mua' : 'Bán'; }

// ---------------------------------------------------------------- trạng thái theo luật quỹ (mọi lệnh)
function accRisk(acc, trades) {
  const cap = acc.capital || 0;
  const rules = acc.rules || null;
  let bal = cap, peak = cap, low = cap, maxDD = 0, maxDDPct = 0;
  const daily = {}, dayStart = {};
  accSorted(trades).forEach(t => {
    if (t.date && !(t.date in dayStart)) dayStart[t.date] = bal;   // số dư đầu ngày (lệnh đã đóng)
    bal += t.amount;
    peak = Math.max(peak, bal);
    low = Math.min(low, bal);
    if (peak - bal > maxDD) { maxDD = peak - bal; maxDDPct = peak > 0 ? maxDD / peak * 100 : 0; }
    if (t.date) daily[t.date] = (daily[t.date] || 0) + t.amount;
  });
  // Lỗ ngày tính trên vốn ban đầu, hoặc trên số dư đầu ngày (FTMO 1-Step: rules.daily_base = 'day_start').
  // Ngày lỗ nhất = ngày lỗ nhiều nhất so với mức tính đó.
  const fromDayStart = !!rules && rules.daily_base === 'day_start';
  const base = d => (fromDayStart ? (d in dayStart ? dayStart[d] : bal) : cap);
  let worstDay = 0, worstDate = null, worstRatio = 0;
  Object.entries(daily).forEach(([d, v]) => {
    const ratio = base(d) > 0 ? -v / base(d) : 0;
    if (v < 0 && ratio > worstRatio) { worstRatio = ratio; worstDay = v; worstDate = d; }
  });
  const today = accToday();
  return {
    cap, rules, balance: bal, profit: bal - cap, peak, low, maxDD, maxDDPct, worstDay, worstDate,
    fromDayStart, worstBase: worstDate ? base(worstDate) : cap, todayBase: base(today),
    today: daily[today] || 0, active: acc.group !== 'ended',
    lossInit: Math.max(0, cap - low),
  };
}

// Thanh tiến độ tới giới hạn: xanh, tới 70% chuyển vàng, tới 90% chuyển đỏ
function accBar(used, limit, kind = 'risk') {
  if (!limit || limit <= 0) return '';
  const ratio = Math.max(0, used) / limit;
  const cls = kind === 'target' ? 'acc-bar-target' : ratio >= 0.9 ? 'acc-bar-red' : ratio >= 0.7 ? 'acc-bar-amber' : 'acc-bar-ok';
  return `<div class="acc-bar"><i class="${cls}" style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></i></div>`;
}

function accCard(title, value, valueCls, side, bar, foot, tip = '') {
  return `<div class="kpi-card acc-kpi"${tip ? ` title="${escapeHtml(tip)}"` : ''}>
    <span class="kpi-title">${title}</span>
    <div class="acc-kpi-main"><span class="kpi-value ${valueCls}">${value}</span><span class="acc-kpi-side">${side}</span></div>
    ${bar || '<div class="acc-bar acc-bar-none"></div>'}
    <div class="acc-kpi-foot">${foot}</div></div>`;
}

function accKpisHtml(r) {
  const R = r.rules, cap = r.cap;
  const dailyLimit = R ? r.worstBase * R.daily / 100 : 0;           // giới hạn của ngày lỗ nhất
  const todayLimit = R ? r.todayBase * R.daily / 100 : 0;           // giới hạn hôm nay
  const dailyOf = r.fromDayStart ? 'số dư đầu ngày' : 'vốn ban đầu';
  const maxLimit = R ? cap * R.max / 100 : 0;

  // 1. Lãi / lỗ + tiến độ tới mục tiêu
  const target = R && R.target ? cap * R.target / 100 : 0;
  let foot1 = `Số dư <b>${fmtUsd(r.balance)}</b>`;
  if (target && r.profit >= target) foot1 = `<b class="positive">Đạt mục tiêu ${R.target}%</b> · số dư ${fmtUsd(r.balance)}`;
  else if (target && r.active) foot1 = `Còn <b>${fmtUsd(target - r.profit)}</b> tới mục tiêu ${R.target}%`;
  const c1 = accCard('Lãi / lỗ', fmtUsd(r.profit, true), signCls(r.profit), fmtSigned(cap ? r.profit / cap * 100 : 0, 1, '%'),
    target ? accBar(r.profit, target, 'target') : '', foot1,
    `Số dư ${fmtUsd(r.balance)}${target ? ` · mục tiêu ${R.target}% = ${fmtUsd(target)}` : ''}`);

  // 2. Lỗ trong ngày
  const left = todayLimit - Math.max(0, -r.today);
  const foot2 = r.active && R
    ? `Hôm nay còn được lỗ <b class="${left < todayLimit * 0.3 ? 'negative' : ''}">${fmtUsd(Math.max(0, left))}</b>`
    : (r.worstDate ? `Ngày lỗ nhất: ${fmtDateVi(r.worstDate)}` : 'Chưa có ngày lỗ');
  const c2 = accCard(R ? `Lỗ ngày · tối đa ${R.daily}%` : 'Lỗ ngày lớn nhất', fmtUsd(r.worstDay), r.worstDay < 0 ? 'negative' : '',
    accPct(r.worstBase ? -r.worstDay / r.worstBase * 100 : 0), accBar(-r.worstDay, dailyLimit), foot2,
    `Ngày lỗ nhiều nhất (lệnh đã đóng, theo giờ server).` +
    (R ? ` Giới hạn ${R.daily}% ${dailyOf}${r.fromDayStart && r.worstDate ? ` = ${fmtUsd(dailyLimit)} ngày ${fmtDateVi(r.worstDate)}` : ` = ${fmtUsd(dailyLimit)}`}.` : '') +
    (r.active && R && r.fromDayStart ? ` Hôm nay: ${R.daily}% của ${fmtUsd(r.todayBase)} = ${fmtUsd(todayLimit)}.` : '') +
    (r.active && R ? ` "Hôm nay" chỉ tính lệnh đã đóng hôm nay, chưa gồm lệnh đang mở.` : ''));

  // 3. Lỗ so với vốn ban đầu
  const room = r.balance - (cap - maxLimit);
  const foot3 = r.active && R ? `Còn được lỗ <b class="${room < maxLimit * 0.3 ? 'negative' : ''}">${fmtUsd(Math.max(0, room))}</b>`
    : `Số dư thấp nhất ${fmtUsd(r.low)}`;
  const c3 = accCard(R ? `Lỗ tổng · tối đa ${R.max}%` : 'Lỗ so với vốn', fmtUsd(-r.lossInit), r.lossInit > 0 ? 'negative' : '',
    accPct(cap ? r.lossInit / cap * 100 : 0), accBar(r.lossInit, maxLimit), foot3,
    `Số dư thấp nhất so với vốn ban đầu.${R ? ` Giới hạn ${R.max}% = số dư không được dưới ${fmtUsd(cap - maxLimit)}.` : ''}`);

  // 4. Sụt từ đỉnh
  const fromPeak = r.peak - r.balance;
  const c4 = accCard('Sụt từ đỉnh', fmtUsd(-r.maxDD), r.maxDD > 0 ? 'negative' : '', accPct(r.maxDDPct),
    accBar(r.maxDD, maxLimit), fromPeak > 0.005 ? `Hiện cách đỉnh <b>${fmtUsd(fromPeak)}</b>` : 'Đang ở đỉnh',
    'Mức sụt lớn nhất tính từ số dư cao nhất trước đó (lệnh đã đóng).');
  return `<div class="kpi-grid acc-kpis">${c1}${c2}${c3}${c4}</div>`;
}

// ---------------------------------------------------------------- chỉ số (theo khoảng thời gian đang lọc)
// Thời gian dài nhất số dư nằm dưới đỉnh cũ, tới khi vượt lại đỉnh. Chưa vượt lại: tính tới lệnh cuối
// (tài khoản đã kết thúc) hoặc tới hôm nay (tài khoản còn chạy).
function accUnderwater(startBal, trades, active) {
  let peak = startBal, bal = startBal, since = null, longest = 0;
  trades.forEach(t => {
    bal += t.amount;
    const at = accDate(accTime(t)).getTime();
    if (bal >= peak) {
      if (since !== null) longest = Math.max(longest, at - since);
      peak = bal; since = null;
    } else if (since === null) {
      since = at;
    }
  });
  if (since !== null && trades.length) {
    const end = accDate(active ? accNowServer() : accTime(trades[trades.length - 1])).getTime();
    longest = Math.max(longest, end - since);
  }
  return longest;
}

function accMetricsHtml(acc, trades, startBal) {
  if (!trades.length) return `<div class="acc-none">Không có lệnh trong khoảng thời gian này</div>`;
  const s = calculateKPIs(startBal, trades);     // sụt giảm % tính từ số dư đầu kỳ đang lọc
  const n = s.totalTrades;
  const pf = s.profitFactor === Infinity ? '∞' : fmtNum(s.profitFactor, 2);
  const sqn = s.sqnScore && s.sqnText !== 'N/A'
    ? `${fmtNum(s.sqnScore, 2)} <span class="acc-muted">${ACC_SQN.find(([min]) => s.sqnScore >= min)[1]}</span>` : '—';
  const under = accUnderwater(startBal, trades, acc.group !== 'ended');
  const row = (label, value, tip = '') => `<tr${tip ? ` title="${escapeHtml(tip)}"` : ''}><td>${label}</td><td class="num">${value}</td></tr>`;
  const group = (title, rows) => `<tr class="acc-mgroup"><td colspan="2">${title}</td></tr>${rows.join('')}`;
  return `<table class="acc-metrics"><tbody>
    ${group('Kết quả', [
      row('Số lệnh', `${n} <span class="acc-muted">· Mua ${s.longTradesCount} / Bán ${s.shortTradesCount}</span>`),
      row('Tỷ lệ thắng', `${accPct(s.winrate, 0)} <span class="acc-muted">(${s.wins}/${n})</span>`),
      row('Thắng khi Mua / Bán', `${accPct(s.longWinRate, 0)} / ${accPct(s.shortWinRate, 0)}`),
      row('Kỳ vọng / lệnh', `<span class="${signCls(s.expectancy)}">${fmtUsd(s.expectancy, true)}</span>`, 'Lãi/lỗ trung bình mỗi lệnh'),
      row('TB thắng / thua', `<span class="positive">${fmtUsd(s.avgWin, true)}</span> / <span class="negative">${fmtUsd(-s.avgLoss)}</span>`),
      row('Hệ số lợi nhuận', pf, 'Tổng lãi / tổng lỗ'),
    ])}
    ${group('Rủi ro', [
      row('Sụt giảm tối đa', `${fmtUsd(-s.maxDDAmount)} <span class="acc-muted">(${accPct(s.maxDDPercent)})</span>`),
      row('Lâu nhất dưới đỉnh', under ? accDays(under) : '—', 'Thời gian dài nhất từ lúc rời đỉnh tới khi vượt lại đỉnh'),
      row('Chuỗi thắng / thua', `${s.maxWinsStreak} / ${s.maxLossesStreak} lệnh`),
      row('Hệ số hồi phục', s.maxDDAmount > 0 ? fmtNum(s.recoveryFactor, 2) : '—', 'Lãi ròng / sụt giảm tối đa'),
      row('Tập trung lợi nhuận', s.profit > 0 ? accPct(s.concentration, 0) : '—', 'Lệnh lãi lớn nhất chiếm bao nhiêu % lãi ròng'),
    ])}
    ${group('Chất lượng hệ', [
      row('SQN', sqn, 'System Quality Number (Van Tharp), tính trên tối đa 100 lệnh'),
      row('Sharpe (theo lệnh)', n > 1 && s.sharpeRatio !== 0 ? fmtNum(s.sharpeRatio, 2) : '—'),
      row('Kelly', fmtSigned(s.kellyPercent, 1, '%'), 'Tỷ lệ vốn tối ưu mỗi lệnh theo công thức Kelly'),
      row('Giữ lệnh TB', accHold(s.avgDuration)),
      row('Giữ lệnh thắng / thua', s.holdRatio > 0 ? `${fmtNum(s.holdRatio, 2)} lần` : '—', 'Thời gian giữ lệnh thắng so với lệnh thua'),
    ])}
  </tbody></table>`;
}

// ---------------------------------------------------------------- đường vốn
function accDrawEquity(acc, trades, startBal) {
  if (accChart) { accChart.destroy(); accChart = null; }
  const canvas = document.getElementById('acc-equity');
  if (!canvas || !trades.length) return;
  const cap = acc.capital;
  const pts = [{ y: startBal, t: null }];
  let bal = startBal;
  trades.forEach(t => { bal += t.amount; pts.push({ y: bal, t }); });
  const labels = pts.map(p => p.t ? (() => { const d = accDate(accTime(p.t)); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}`; })() : 'Đầu kỳ');
  const many = pts.length > 40;

  // Màu theo vốn ban đầu: trên vốn xanh, dưới vốn đỏ
  const split = (ctx, above, below) => {
    const { chart } = ctx;
    const area = chart.chartArea;
    if (!area) return above;
    const y = chart.scales.y.getPixelForValue(cap);
    const pos = (y - area.top) / (area.bottom - area.top);
    if (pos <= 0) return below;
    if (pos >= 1) return above;
    const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    g.addColorStop(0, above); g.addColorStop(pos, above); g.addColorStop(pos, below); g.addColorStop(1, below);
    return g;
  };
  // Đường ngang: vốn ban đầu, mục tiêu, mức lỗ tối đa (chỉ vẽ khi nằm trong khung)
  const R = acc.rules;
  const levels = [{ y: cap, color: '#64748b', label: 'Vốn' }];
  if (R && R.target) levels.push({ y: cap * (1 + R.target / 100), color: ACC_GREEN, label: `Mục tiêu ${R.target}%` });
  if (R) levels.push({ y: cap * (1 - R.max / 100), color: ACC_RED, label: `Lỗ tối đa ${R.max}%` });
  const levelPlugin = {
    id: 'accLevels',
    afterDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales: { y } } = chart;
      levels.forEach(l => {
        if (l.y < y.min || l.y > y.max) return;
        const py = y.getPixelForValue(l.y);
        ctx.save();
        ctx.strokeStyle = l.color; ctx.setLineDash([5, 5]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
        ctx.setLineDash([]); ctx.fillStyle = l.color; ctx.font = "500 12px Inter, system-ui, sans-serif"; ctx.textAlign = 'right';
        ctx.fillText(l.label, a.right - 4, py - 5);
        ctx.restore();
      });
    }
  };

  accChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    plugins: [levelPlugin],
    data: {
      labels,
      datasets: [{
        data: pts.map(p => p.y),
        borderColor: ctx => split(ctx, ACC_GREEN, ACC_RED),
        backgroundColor: ctx => split(ctx, 'rgba(5,150,105,0.08)', 'rgba(225,29,72,0.08)'),
        fill: { value: cap },
        borderWidth: 2,
        tension: many ? 0 : 0.25,
        pointRadius: many ? 0 : 2.5,
        pointHoverRadius: 4,
        pointBackgroundColor: ctx => (ctx.raw >= cap ? ACC_GREEN : ACC_RED),
        pointBorderWidth: 0,
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false }, zoom: false,
        tooltip: {
          displayColors: false,
          callbacks: {
            title: items => {
              const t = pts[items[0].dataIndex].t;
              if (!t) return 'Đầu kỳ';
              const d = accTime(t);
              return `${fmtDateVi(d.slice(0, 10))} ${d.slice(11, 16)} · ${t.symbol} ${accDir(t)}`;
            },
            label: item => {
              const t = pts[item.dataIndex].t;
              const out = [`Số dư ${fmtUsd(item.raw)}`];
              if (t) out.push(`Lệnh ${fmtUsd(t.amount, true)}`);
              return out;
            }
          }
        }
      },
      scales: {
        x: { grid: { display: false }, border: { color: '#e5e7eb' }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
        y: { grid: { color: '#f1f5f9' }, border: { display: false }, ticks: { maxTicksLimit: 7, callback: v => fmtUsd(v, false, 0) } }
      }
    }
  });
}

// ---------------------------------------------------------------- lịch
// Ô lịch hẹp: từ $100 trở lên bỏ phần xu
function accCalUsd(v) { return fmtUsd(v, true, Math.abs(v) >= 100 ? 0 : 2); }
function accMonthKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
function accIso(d) { return `${accMonthKey(d)}-${String(d.getDate()).padStart(2, '0')}`; }

function accCalendarHtml(allTrades) {
  const daily = {};
  allTrades.forEach(t => {
    if (!t.date) return;
    const d = daily[t.date] = daily[t.date] || { sum: 0, n: 0 };
    d.sum += t.amount; d.n++;
  });
  const lastDay = Object.keys(daily).sort().pop();
  const key = accState.month || (lastDay ? lastDay.slice(0, 7) : accToday().slice(0, 7));
  accState.shown = key;
  const [y, m] = key.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));      // về thứ 2 đầu tuần
  const today = accToday();

  let month = 0, days = 0, html = '';
  const cur = new Date(start);
  while (cur.getMonth() === m - 1 || cur < first) {
    let wSum = 0, wDays = 0;
    for (let i = 0; i < 7; i++) {
      const iso = accIso(cur), d = daily[iso], inMonth = cur.getMonth() === m - 1;
      const cls = ['acc-day', inMonth ? '' : 'acc-day-out', d ? (d.sum >= 0 ? 'acc-day-win' : 'acc-day-loss') : '',
        iso === today ? 'acc-day-today' : '', accState.day === iso ? 'acc-day-sel' : ''].join(' ');
      html += `<div class="${cls}"${d ? ` onclick="accPickDay('${iso}')" title="Xem lệnh ngày ${fmtDateVi(iso)}"` : ''}>
        <span class="acc-day-num">${cur.getDate()}</span>
        ${d ? `<span class="acc-day-sum ${signCls(d.sum)}">${accCalUsd(d.sum)}</span><span class="acc-day-n">${d.n} lệnh</span>` : ''}</div>`;
      if (d && inMonth) { month += d.sum; days++; }
      if (d) { wSum += d.sum; wDays++; }
      cur.setDate(cur.getDate() + 1);
    }
    html += `<div class="acc-week">${wDays ? `<span class="acc-day-sum ${signCls(wSum)}">${accCalUsd(wSum)}</span><span class="acc-day-n">${wDays} ngày</span>` : ''}</div>`;
  }
  const lastKey = lastDay ? lastDay.slice(0, 7) : null;
  return `<div class="chart-panel acc-cal">
    <div class="acc-cal-head">
      <h2 class="panel-title">Lịch giao dịch</h2>
      <div class="acc-cal-nav">
        <button class="calendar-nav-btn" onclick="accShiftMonth(-1)" aria-label="Tháng trước"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"></polyline></svg></button>
        <span class="acc-cal-month">Tháng ${m}/${y}</span>
        <button class="calendar-nav-btn" onclick="accShiftMonth(1)" aria-label="Tháng sau"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg></button>
        ${lastKey && lastKey !== key ? `<button class="btn btn-secondary acc-cal-last" onclick="accGoMonth('${lastKey}')">Tháng có lệnh cuối</button>` : ''}
      </div>
      <div class="acc-cal-stats">
        <span class="acc-chip ${signCls(month)}">${days ? fmtUsd(month, true) : '$0'}</span>
      </div>
    </div>
    <div class="acc-cal-grid">
      ${ACC_WEEKDAYS.map(w => `<div class="acc-cal-wd">${w}</div>`).join('')}<div class="acc-cal-wd">Tuần</div>
      ${html}
    </div></div>`;
}

function accShiftMonth(step) {
  if (!accState.shown) return;
  const [y, m] = accState.shown.split('-').map(Number);
  const d = new Date(y, m - 1 + step, 1);
  accGoMonth(accMonthKey(d));
}
function accGoMonth(key) { accState.month = key; renderAppFiltered(); }
function accPickDay(iso) {
  accState.day = accState.day === iso ? null : iso;
  renderAppFiltered();
  if (accState.day) document.getElementById('acc-history')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------- lịch sử lệnh
function accHistoryHtml(trades) {
  const list = (accState.day ? trades.filter(t => t.date === accState.day) : trades).slice().reverse();
  const digits = t => (/JPY/.test(t.symbol) ? 3 : /XAU|BTC|ETH|US30|NAS|SPX|GER|UK100/.test(t.symbol) ? 2 : 5);
  const price = (v, t) => v === null || v === undefined ? '—' : fmtNum(v, digits(t));
  const hasPips = list.some(t => t.pips);
  const rows = list.map(t => {
    const c = accTime(t), o = t.open_time || '';
    return `<tr>
      <td>${fmtDateVi(c.slice(0, 10))} <span class="acc-muted">${c.slice(11, 16)}</span></td>
      <td title="Giá ${price(t.open_price, t)} → ${price(t.close_price, t)}"><b>${escapeHtml(t.symbol)}</b> <span class="acc-muted">${accDir(t)}</span></td>
      <td class="num">${t.volume ? fmtNum(t.volume, 2) : '—'}</td>
      <td class="num acc-col-price">${price(t.open_price, t)} <span class="acc-muted">→</span> ${price(t.close_price, t)}</td>
      ${hasPips ? `<td class="num ${signCls(t.pips)}">${t.pips === null || t.pips === undefined ? '—' : fmtSigned(t.pips, 1)}</td>` : ''}
      <td class="num" title="Mở lệnh ${o ? fmtDateVi(o.slice(0, 10)) + ' ' + o.slice(11, 16) : '—'}">${accHold(t.duration)}</td>
      <td class="num acc-strong ${signCls(t.amount)}">${fmtUsd(t.amount, true)}</td></tr>`;
  }).join('');
  const sum = list.reduce((a, t) => a + t.amount, 0);
  const chip = accState.day
    ? `<button class="acc-chip acc-chip-x" onclick="accPickDay('${accState.day}')" title="Bỏ lọc ngày">Ngày ${fmtDateVi(accState.day)} ✕</button>` : '';
  return `<div class="chart-panel" id="acc-history">
    <div class="acc-panel-head"><h2 class="panel-title">Lịch sử lệnh</h2>
      <div class="acc-cal-stats">${chip}<span class="acc-chip">${list.length} lệnh</span>${list.length ? `<span class="acc-chip ${signCls(sum)}">${fmtUsd(sum, true)}</span>` : ''}</div></div>
    ${list.length ? `<div class="stk-table-wrap acc-trades"><table class="stk-table">
      <thead><tr><th>Đóng lệnh</th><th>Cặp</th><th class="num">Lot</th><th class="num acc-col-price">Giá vào → ra</th>${hasPips ? '<th class="num">Pips</th>' : ''}<th class="num">Giữ</th><th class="num">Lãi / lỗ</th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : `<div class="acc-none">Không có lệnh trong khoảng thời gian này</div>`}
  </div>`;
}

// ---------------------------------------------------------------- tài khoản chưa có lệnh
function accEmptyHtml(acc) {
  const R = acc.rules, cap = acc.capital;
  const item = (label, value) => `<div class="acc-empty-item"><span>${label}</span><b>${value}</b></div>`;
  return `<div class="chart-panel acc-empty">
    <div class="stk-empty-title">Chưa có lệnh nào</div>
    <div class="acc-empty-grid">
      ${item('Vốn', fmtUsd(cap, false, 0))}
      ${R && R.target ? item(`Mục tiêu ${R.target}%`, fmtUsd(cap * R.target / 100, true, 0)) : ''}
      ${R ? item(`Lỗ ngày tối đa ${R.daily}%`, fmtUsd(-cap * R.daily / 100, false, 0)) : ''}
      ${R ? item(`Lỗ tổng tối đa ${R.max}%`, fmtUsd(-cap * R.max / 100, false, 0)) : ''}
    </div></div>`;
}

// ---------------------------------------------------------------- vẽ cả tab
function renderAccountView(allTrades, filtered) {
  const acc = ACCOUNTS_CONFIG[currentAccountId];
  const view = document.getElementById('view-forex-account');
  if (!acc || !view) return;
  if (accState.accountId !== currentAccountId) {
    accState.accountId = currentAccountId; accState.month = null; accState.day = null;
  }
  if (accChart) { accChart.destroy(); accChart = null; }
  if (!allTrades.length) { view.innerHTML = accEmptyHtml(acc); return; }

  const all = accSorted(allTrades);
  const trades = accSorted(filtered);
  // Số dư đầu kỳ đang lọc = vốn + lãi/lỗ các lệnh trước kỳ
  const firstTime = trades.length ? accTime(trades[0]) : null;
  const startBal = acc.capital + all.filter(t => firstTime && accTime(t) < firstTime).reduce((a, t) => a + t.amount, 0);

  view.innerHTML = `
    ${accKpisHtml(accRisk(acc, all))}
    <div class="acc-row">
      <div class="chart-panel acc-equity-panel"><h2 class="panel-title">Đường vốn</h2>
        ${trades.length ? '<div class="acc-chart"><canvas id="acc-equity"></canvas></div>' : '<div class="acc-none">Không có lệnh trong khoảng thời gian này</div>'}</div>
      <div class="chart-panel acc-metrics-panel"><h2 class="panel-title">Chỉ số</h2>${accMetricsHtml(acc, trades, startBal)}</div>
    </div>
    ${accCalendarHtml(all)}
    ${accHistoryHtml(trades)}`;
  accDrawEquity(acc, trades, startBal);
}
