# Lambda Capital Internal Dashboard (LC Dashboard)

A premium, highly interactive internal trading dashboard for **Lambda Capital**. Designed with a luxury dark grey glassmorphic theme and orange accents (matching the corporate identity).

![Theme Accent](https://img.shields.io/badge/Theme-Glassmorphism-orange)
![Tech Stack](https://img.shields.io/badge/Tech-HTML5%20%7C%20CSS3%20%7C%20JS-blue)
![Charts](https://img.shields.io/badge/Charts-Chart.js-green)

---

## Key Features

1. **Multi-Account State Management**:
   - Supports switching between multiple proprietary trading accounts: **FTMO** (10k, 100k #1, #2, #3, #4) and **The5ers** (5k).
   - Dynamic view switching including **Chứng khoán** (mock view) and **Tổng hợp** (aggregated metrics and performance table across all active accounts).

2. **12 Real-Time KPI Cards**:
   - Vốn ban đầu (Initial Capital)
   - Số dư tài khoản (Account Balance)
   - Lợi nhuận (Net Profit)
   - Số lệnh (Total Trades)
   - Số lệnh thắng (Winning Trades)
   - Số lệnh thua (Losing Trades)
   - Winrate (%)
   - R:R trung bình (Average Risk-to-Reward ratio)
   - Lợi nhuận trung bình (Average Win Amount)
   - Khoản lỗ trung bình (Average Loss Amount)
   - Kỳ vọng (Expectancy per trade)
   - Hệ số lợi nhuận (Profit Factor)

3. **High-Fidelity Visualizations**:
   - **Equity Line Chart**: Dynamic line chart mapping daily growth curves in the active month with custom glowing neon styling using **Chart.js**.
   - **Trading Calendar**: A customized, dark-themed calendar grid modeled exactly on the platform's layout displaying daily net profits (green/red badges), trade counts, and highlighting the current day (June 9, 2026).

4. **Add Trade Modal**:
   - Clean glassmorphic overlay containing form inputs for adding new trades (Date, Symbol, Direction BUY/SELL, Profit/Loss amount, R:R ratio).
   - Data persists across browser refreshes using `localStorage`.
   - Option to reset back to seed default mock datasets.

---

## Project Structure

```text
lambdacapital/
├── index.html     # Main markup containing widgets, modals and elements
├── style.css      # Styling sheets (Glassmorphic variables, dark design grid layout)
├── app.js         # Operations core (Calculations, chart configurations, calendar renders)
├── stocks.js      # Tab Cổ phiếu: Tín hiệu / Danh mục
├── stocks_api.py  # Cổ phiếu: lưu tạm kết quả, nút Cập nhật giá
├── stocks_engine.py # Cổ phiếu: chạy code quant-trading, trả JSON
├── package.json   # Package manifest (includes server commands)
└── README.md      # Project documentation
```

---

## Cách chạy

Chạy `start.bat` (hoặc `python server.py`), rồi mở `http://localhost:3000`.
Phần Ngoại hối chỉ dùng thư viện chuẩn của Python. Phần Cổ phiếu chạy code của `D:\quant-trading`,
nên cần các thư viện của dự án đó (`pip install -r D:\quant-trading\requirements.txt`). Phải chạy qua `server.py`
(không mở thẳng `index.html`), vì dữ liệu lấy qua API của server.

## Cập nhật dữ liệu (không cần file Excel)

Bấm nút **Cập nhật dữ liệu** trên header, chọn **FTMO** hoặc **The5ers**, dán token copy từ F12 rồi bấm **Cập nhật**.
Hướng dẫn copy token hiện ngay trong hộp thoại.

**FTMO**: một token cập nhật được **tất cả** tài khoản trong hồ sơ. Server gọi:

| Việc | API |
|---|---|
| Danh sách tài khoản, vòng thi, trạng thái, vốn ban đầu | `GET gw2.ftmo.com/api/v1/account/overview` |
| Lệnh đã đóng của từng tài khoản | `POST gw2.ftmo.com/api/v1/trading-journal/{login}` |

- Tài khoản mới mua hoặc vừa lên vòng sau (mỗi vòng là một login mới) tự hiện trên menu, không cần sửa code.
- Menu bên trái chia 3 nhóm theo dữ liệu FTMO trả về: **LIVE** (`ftmo_account` đang chạy), **Đang thi**
  (`challenge` / `verification` chưa kết thúc), **Đã kết thúc** (đạt hoặc trượt).
- Tài khoản đã kết thúc chỉ tải lệnh một lần, các lần sau bỏ qua để kịp trong 5 phút token còn sống.
- Dữ liệu lưu trong SQLite `FTMO` (bảng `ftmo_accounts`, `ftmo_trades`). File này nằm trong `.gitignore`.
- Token chỉ dùng trong lúc gọi API: không lưu xuống file, không in ra log (JWT của FTMO chứa họ tên và email).
- Code nằm ở `ftmo_api.py`. Biến môi trường `FTMO_API_BASE` cho phép trỏ sang server giả lập khi kiểm thử.

**The5ers**: cũng vậy, một token cập nhật **tất cả** tài khoản. Server gọi:

| Việc | API |
|---|---|
| Danh sách tài khoản (loại, trạng thái, chương trình) | `GET api.the5ers.com/account/paginate?page=&limit=` |
| Tên chương trình, cỡ tài khoản, vòng mấy | `GET api.the5ers.com/program-config/{programConfigId}` |
| Lệnh của từng tài khoản | `GET api.the5ers.com/position/all/{số tài khoản}?page=&limit=` |

- Vòng lấy từ mã chương trình (`HS1` = Vòng 1, `HS2` = Vòng 2, `FHS` = Funded), cỡ tài khoản lấy từ `buyingPower`.
- `state.target` = Đạt, `state.terminated` = Trượt (kèm "daily loss" nếu có cờ `dailyLoss`).
  Tài khoản bị hủy (`terminationReason = Cancelled`) thì ẩn.
- **Tạm khóa**: The5ers khóa tạm tài khoản khi vượt số tài khoản cùng loại được giữ (ví dụ 2 tài khoản $200K),
  số dư giữ nguyên và mở lại khi tài khoản kia kết thúc. Dữ liệu ghi `disableReason = "Maximum accounts notification"`
  (kèm `terminationReason = Cancelled`). Dashboard hiện tài khoản này với nhãn **Tạm khóa** trong nhóm của nó,
  không ẩn. Khi được mở lại, lần cập nhật sau tự tải lại lệnh.
- Dữ liệu lưu trong SQLite `the5ers` (bảng `the5ers_accounts`, `the5ers_programs`, `the5ers_trades`), file nằm trong `.gitignore`.
- Code nằm ở `the5ers_api.py`. Biến môi trường `THE5ERS_API_BASE` cho phép trỏ sang server giả lập khi kiểm thử.

Trang **Overview** chỉ cộng gộp các tài khoản LIVE.

## Cổ phiếu: Tín hiệu và Danh mục

Hai tab trong mục **Cổ phiếu** lấy kết quả từ chính code của dự án `D:\quant-trading`
(`analysis/research/tf_engine.py`, cùng logic với `current_positions.py`). Dashboard không chép code chiến lược:
anh sửa chiến lược bên quant-trading thì dashboard tự dùng bản mới.

| Hệ | Khung | Tín hiệu | Quy tắc chung |
|---|---|---|---|
| Khung ngày | nến ngày | EMA20 cắt WMA50 | tối đa 12 mã, chia đều vốn, cắt lỗ 25%, chỉ mua mới khi VNINDEX tuần (EMA9/WMA45) cho phép |
| Khung tuần | nến tuần | EMA9 cắt WMA45 | như trên |

- **Tín hiệu**: trạng thái VNINDEX, mã cần BÁN / MUA ở phiên tới, mã sát tín hiệu bán, danh sách tín hiệu mua.
- **Danh mục**: danh mục **mô phỏng** (1 tỷ từ 06/11/2017 chạy đúng theo hệ): tổng tài sản, cổ phiếu / tiền mặt,
  lãi từ đầu năm, so với đỉnh, vị thế đang mở, đường tài sản, lệnh đã đóng gần đây.
- Nút **Cập nhật giá** chạy `scripts/run_daily_update.py` của quant-trading (tải lại giá toàn sàn HOSE từ KBS/SSI,
  mất vài phút) và bổ sung các phiên mới vào `analysis/vnindex_daily.csv` (lấy từ SSI).
- Lần tính đầu mất khoảng 10 giây; kết quả được lưu ở `stocks_cache.json` và chỉ tính lại khi file giá thay đổi.
- Đổi thư mục quant-trading bằng biến môi trường `QUANT_TRADING_DIR` (mặc định `D:\quant-trading`).
