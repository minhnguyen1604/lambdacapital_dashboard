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

2. **Tab từng tài khoản** (`forex_account.js`):
   - 4 thẻ theo luật quỹ (luôn tính trên mọi lệnh): Lãi / lỗ (tiến độ tới mục tiêu), Lỗ ngày (kèm "hôm nay còn
     được lỗ"), Lỗ tổng so với vốn (kèm "còn được lỗ"), Sụt từ đỉnh. Thanh chuyển vàng khi tới 70% giới hạn, đỏ khi tới 90%.
   - Luật quỹ nằm ở `RULES` / `rules_for` trong `ftmo_api.py` và `the5ers_api.py` (mục tiêu, lỗ ngày, lỗ tổng, % vốn ban đầu).
     Lỗ ngày của FTMO 1-Step (tài khoản 10k) tính trên số dư đầu ngày (`daily_base: 'day_start'`), còn lại trên vốn ban đầu.
     "Hôm nay" theo giờ server (UTC+2/+3), chỉ tính lệnh đã đóng.
   - Đường vốn (đường kẻ vốn ban đầu, mục tiêu, mức lỗ tối đa), bảng chỉ số 3 nhóm (Kết quả, Rủi ro, Chất lượng hệ),
     lịch giao dịch có cột tổng tuần (mở sẵn tháng có lệnh cuối, bấm ngày để lọc lịch sử lệnh), lịch sử lệnh.
   - Đường vốn, chỉ số, lịch sử lệnh theo khoảng thời gian đang lọc.

---

## Project Structure

```text
lambdacapital/
├── index.html     # Main markup containing widgets, modals and elements
├── style.css      # Giao diện, theo quy chuẩn trong design/
├── design/        # Quy chuẩn giao diện: ds.css (màu, chữ, khoảng cách, thành phần) + trang mẫu /design/
├── app.js         # Menu, chuyển tab, nạp lệnh, lọc thời gian, tính chỉ số, Tổng quan, dán token
├── forex_account.js  # Ngoại hối / từng tài khoản: thẻ luật quỹ, đường vốn, chỉ số, lịch, lịch sử lệnh
├── forex_analysis.js # Ngoại hối / Hiệu quả phương pháp (theo R: Thực tế / V1)
├── forex_analysis.py # Chạy forex_r_engine.py, lưu kết quả vào forex_r_cache.json
├── forex_r_engine.py # Tính R thực tế + V1 bằng code của pa-trading-optimization
├── pa_sync.py        # Tải lệnh + nến FTMO mới về pa-trading khi dán token
├── stocks.js      # Tab Cổ phiếu: Tín hiệu / Danh mục / Mô phỏng
├── calendar.js    # Tab Lịch kinh tế: tin tuần này, lọc theo mức tin, đồng tiền, ngày
├── summary.js     # Tab Tổng quan: tiền lãi từ các tài khoản thật theo ngày / tuần / tháng
├── calendar_api.py # Tải lịch từ Forex Factory (file công khai), lưu tạm calendar_cache.json
├── stocks_api.py  # Cổ phiếu: lưu tạm kết quả, nút Cập nhật giá, danh mục thật
├── stocks_events.py # Cổ phiếu: lịch cổ tức VNDirect, tự cộng cổ phiếu thưởng / cổ tức tiền vào danh mục thật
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

## Ngoại hối: Hiệu quả phương pháp

Mục **Hiệu quả phương pháp** (đầu nhóm Ngoại hối) phân tích chất lượng lệnh **theo R**, không dùng tiền.
Số liệu lấy từ dự án `pa-trading-optimization` (đặt đường dẫn bằng biến môi trường `PA_TRADING_DIR`,
mặc định `D:\pa-trading-optimization`): lệnh FTMO đã gộp trùng giữa các tài khoản, R tính theo SL ban đầu.

Cả 2 chế độ xét cùng một tập lệnh: các cặp của v1 (XAUUSD, BTCUSD, USDJPY), có SL ban đầu và có nến M1.

- **Thực tế:** R của lệnh tự quản lý.
- **Theo V1:** cùng điểm vào + SL ban đầu, quản lý theo bộ quy tắc v1, mô phỏng trên nến M1.

Chưa chọn khoảng thời gian thì mặc định tính từ 01/05/2026 (ngày bắt đầu có quy tắc). `forex_r_engine.py` chạy
code của pa-trading trong tiến trình con; kết quả lưu ở `forex_r_cache.json` và chỉ tính lại khi dữ liệu bên đó đổi.

**Tự cập nhật lệnh mới:** mỗi lần dán token FTMO (Cập nhật dữ liệu), dashboard chạy nền `pa_sync.py`: tìm tài khoản
FTMO mới có lệnh (thêm vào `accounts.json` của pa-trading), tải lịch sử lệnh, SL ban đầu, gộp lệnh trùng, tải nến M1,
rồi tính lại. Thanh trên cùng của tab hiện tiến độ. Token chỉ truyền qua biến môi trường, không ghi ra file.
Token FTMO sống ~5 phút: hết hạn giữa chừng thì phần đã tải được giữ, lần dán token sau tải tiếp.
Lệnh mới quá chưa đủ nến để V1 đóng lệnh thì hiện "+N lệnh chờ nến" và chưa đưa vào phân tích.

## Cổ phiếu: Tín hiệu, Danh mục, Mô phỏng

Ba tab trong mục **Cổ phiếu** lấy kết quả từ chính code của dự án `D:\quant-trading`
(`analysis/research/tf_engine.py`, cùng logic với `current_positions.py`). Dashboard không chép code chiến lược:
anh sửa chiến lược bên quant-trading thì dashboard tự dùng bản mới.

| Hệ | Khung | Tín hiệu | Quy tắc chung |
|---|---|---|---|
| Khung ngày | nến ngày | EMA20 cắt WMA50 | tối đa 12 mã, chia đều vốn, cắt lỗ 25%, chỉ mua mới khi VNINDEX tuần (EMA9/WMA45) cho phép |
| Khung tuần | nến tuần | EMA9 cắt WMA45 | như trên |

Mỗi hệ có **một danh mục thật riêng** (vốn, mã đang giữ, lệnh đã chốt), chọn hệ bằng nút Khung ngày / Khung tuần.

- **Tín hiệu**: gợi ý mua theo giá thật mới nhất. Nhập vốn đầu tư; mỗi mã gợi ý có số cổ phiếu
  (vốn chia 12, làm tròn lô 100, không quá tiền mặt còn). Bấm **Mua** mở hộp điền sẵn giá đóng cửa và số cổ phiếu,
  anh sửa theo giá khớp thật rồi xác nhận: mã đó vào tab Danh mục. Mã trong danh mục cần bán thì hiện cảnh báo ở đây.
- **Danh mục**: danh mục thật anh tự ghi: tổng tài sản, cổ phiếu / tiền mặt, lãi/lỗ đang mở và đã chốt.
  Mỗi mã có hành động theo hệ (Giữ / Sát tín hiệu bán / BÁN / Chạm cắt lỗ 25%) và nút **Bán** (bán hết hoặc bớt),
  sửa, xoá (khi ghi nhầm). Phí tính giống backtest: mua 0,15%, bán 0,25% (gồm thuế).
  Dữ liệu lưu ở `stocks_book.json` cạnh `server.py` (không đưa lên git).
- **Mô phỏng**: backtest 1 tỷ từ 06/11/2017 của cả 2 hệ, so với VNINDEX: lãi kép, sụt giảm tối đa, số lệnh,
  tỉ lệ thắng, đường tài sản, lãi/lỗ từng năm, danh mục mô phỏng hiện tại và lệnh đã đóng gần đây.
- Nút **Cập nhật giá** chạy `scripts/run_daily_update.py` của quant-trading (tải lại giá toàn sàn HOSE từ KBS/SSI,
  mất vài phút) và bổ sung các phiên mới vào `analysis/vnindex_daily.csv` (lấy từ SSI).
- Lần tính đầu mất khoảng 10 giây; kết quả được lưu ở `stocks_cache.json` và chỉ tính lại khi file giá thay đổi.
- Đổi thư mục quant-trading bằng biến môi trường `QUANT_TRADING_DIR` (mặc định `D:\quant-trading`).
