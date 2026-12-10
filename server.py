import http.server
import socketserver
import urllib.parse
import json
import sqlite3
import os
import sys
import zipfile
import xml.etree.ElementTree as ET
import re

import ftmo_api
import the5ers_api
import stocks_api
import forex_analysis
import calendar_api

# Reconfigure stdout/stderr to support Vietnamese characters on Windows terminal
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
if hasattr(sys.stderr, 'reconfigure'):
    sys.stderr.reconfigure(encoding='utf-8')

PORT = 3000
DB_FTMO_CHALLENGE = 'FTMO_Challenge'
DB_FTMO_FUNDED = 'FTMO_Funded'
DB_THE5ERS_CHALLENGE = 'the5ers_Challenge'
DB_THE5ERS_FUNDED = 'the5ers_Funded'
DB_PATH = DB_FTMO_CHALLENGE
DB_THE5ERS = DB_THE5ERS_CHALLENGE
EXCEL_PATH = os.path.join('data', 'FTMO_10k_Challenge.xlsx')
EXCEL_100K = os.path.join('data', 'FTMO_100k_1_Challenge.xlsx')

# Anh xa tuong minh account_id -> file Excel du phong.
# Tranh viec so khop chuoi lam '100k' bi nham thanh '10k'.
EXCEL_BY_ACCOUNT = {
    'challenge-ftmo-10k':     os.path.join('data', 'FTMO_10k_Challenge.xlsx'),
    'challenge-ftmo-100k-1':  os.path.join('data', 'FTMO_100k_1_Challenge.xlsx'),
    'challenge-the5ers-5k':   os.path.join('data', 'the5ers_5k_Challenge.xlsx'),
    'ftmo-10k':               os.path.join('data', 'FTMO_10k_Funded.xlsx'),
    'ftmo-100k-1':            os.path.join('data', 'FTMO_100k_1_Funded.xlsx'),
    'the5ers-5k':             os.path.join('data', 'the5ers_5k_Funded.xlsx'),
}

# Fallback mock data for accounts other than ftmo-10k and ftmo-100k-1
MOCK_TRADES = {
    'ftmo-100k-2': [],
    'ftmo-100k-3': [],
    'ftmo-100k-4': [],
    # 'the5ers-5k' (Funded) da bo du lieu mau: de trong cho den khi co giao dich that
    'the5ers-5k': [],
    'personal-1': [
        {'id': 30001, 'date': '2026-06-02', 'symbol': 'EURUSD', 'direction': 'BUY', 'amount': 150.0, 'rr': 1.5, 'duration': 12600},
        {'id': 30002, 'date': '2026-06-04', 'symbol': 'XAUUSD', 'direction': 'SELL', 'amount': 80.0, 'rr': 2.0, 'duration': 15300}
    ],
    'personal-2': [
        {'id': 40001, 'date': '2026-06-03', 'symbol': 'GBPUSD', 'direction': 'SELL', 'amount': -200.0, 'rr': 1.0, 'duration': 28800},
        {'id': 40002, 'date': '2026-06-06', 'symbol': 'EURUSD', 'direction': 'BUY', 'amount': 450.0, 'rr': 2.2, 'duration': 22500}
    ]
}

def parse_excel_pure_python(excel_path):
    trades = []
    if not os.path.exists(excel_path):
        return trades
        
    try:
        with zipfile.ZipFile(excel_path, 'r') as z:
            # Load shared strings
            shared_strings = []
            if 'xl/sharedStrings.xml' in z.namelist():
                ss_xml = z.read('xl/sharedStrings.xml')
                root_ss = ET.fromstring(ss_xml)
                ns = {'ns': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
                for si in root_ss.findall('ns:si', ns):
                    t_nodes = si.findall('.//ns:t', ns)
                    if t_nodes:
                        text_val = "".join([t.text for t in t_nodes if t.text])
                        shared_strings.append(text_val)
                    else:
                        shared_strings.append('')
            
            # Load sheet1
            sheet_xml = z.read('xl/worksheets/sheet1.xml')
            root_sheet = ET.fromstring(sheet_xml)
            ns = {'ns': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
            
            rows_data = []
            for row in root_sheet.findall('.//ns:row', ns):
                row_idx = int(row.get('r'))
                row_cells = {}
                for c in row.findall('ns:c', ns):
                    r_ref = c.get('r')
                    col_letter = re.sub(r'\d+', '', r_ref)
                    val_type = c.get('t')
                    if val_type == 'inlineStr':
                        # Cell luu chuoi truc tiep trong <is><t> (file do openpyxl ghi ra)
                        is_node = c.find('ns:is', ns)
                        t_nodes = is_node.findall('.//ns:t', ns) if is_node is not None else []
                        val = "".join([t.text for t in t_nodes if t.text]) if t_nodes else None
                    else:
                        v = c.find('ns:v', ns)
                        val = v.text if v is not None else None
                    
                    if val is not None:
                        if val_type == 's':
                            val = shared_strings[int(val)]
                        elif val_type in ('inlineStr', 'str'):
                            pass
                        else:
                            try:
                                if '.' in val:
                                    val = float(val)
                                else:
                                    val = int(val)
                            except ValueError:
                                pass
                    row_cells[col_letter] = val
                rows_data.append((row_idx, row_cells))
            
            rows_data.sort(key=lambda x: x[0])
            
            if not rows_data:
                return trades
                
            headers_row = rows_data[0][1]
            headers_map = {}
            for col, val in headers_row.items():
                headers_map[val] = col
                
            for idx, r_data in rows_data[1:]:
                row = r_data
                
                def get_val(header_name):
                    col = headers_map.get(header_name)
                    return row.get(col) if col else None
                
                trade_id = get_val('Mã số giao dịch')
                if not trade_id:
                    continue
                    
                open_time = get_val('Mở')
                close_time = get_val('Đóng')
                order_type = get_val('Lệnh')
                volume = get_val('Khối lượng')
                symbol = get_val('Mã')
                open_price = get_val('Giá mở lệnh')
                close_price = get_val('Giá đóng lệnh')
                sl = get_val('Cắt Lỗ')
                tp = get_val('Chốt Lời')
                swap = get_val('Phí qua đêm') or 0.0
                commission = get_val('Tiền hoa hồng') or 0.0
                profit = get_val('Lợi nhuận') or 0.0
                pips = get_val('Píp')
                duration = get_val('Thời lượng giao dịch tính bằng giây')
                
                # Format to correct types
                volume_val = float(volume) if volume is not None else 0.0
                open_price_val = float(open_price) if open_price is not None else 0.0
                close_price_val = float(close_price) if close_price is not None else 0.0
                sl_val = float(sl) if sl is not None else None
                tp_val = float(tp) if tp is not None else None
                swap_val = float(swap) if swap is not None else 0.0
                commission_val = float(commission) if commission is not None else 0.0
                profit_val = float(profit) if profit is not None else 0.0
                pips_val = float(pips) if pips is not None else 0.0
                duration_val = int(duration) if duration is not None else 0
                
                net_profit = round(profit_val + commission_val + swap_val, 2)
                
                # Calculate R:R
                rr = 2.0
                if sl_val and open_price_val and abs(open_price_val - sl_val) > 0:
                    risk = abs(open_price_val - sl_val)
                    reward = abs(tp_val - open_price_val) if tp_val else abs(close_price_val - open_price_val)
                    calculated_rr = reward / risk
                    rr = round(min(max(calculated_rr, 0.5), 5.0), 1)
                
                trades.append({
                    'id': int(trade_id),
                    'date': str(close_time or open_time).split(' ')[0] if (close_time or open_time) else None,
                    'symbol': str(symbol).upper() if symbol else '',
                    'direction': str(order_type).upper() if order_type else 'BUY',
                    'amount': net_profit,
                    'rr': rr,
                    'duration': duration_val
                })
    except Exception as e:
        print(f"Error parsing Excel fallback: {e}")
        
    return trades

class CustomHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        # Mute logging to keep stdout cleaner
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def do_GET(self):
        parsed_url = urllib.parse.urlparse(self.path)
        
        # API Endpoint: GET /api/trades?account=<account_id>
        if parsed_url.path == '/api/trades':
            self.handle_api_trades(parsed_url)
            return
        elif parsed_url.path == '/api/accounts':
            self.handle_api_accounts()
            return
        elif parsed_url.path == '/api/forex/analysis/status':
            self.send_json(forex_analysis.update_status())
            return
        elif parsed_url.path == '/api/forex/analysis':
            try:
                self.send_json(forex_analysis.build())
            except forex_analysis.AnalysisError as e:
                self.send_json({'error': str(e)}, status=500)
            except Exception as e:
                print(f"[LOI] Phan tich tong hop: {e}")
                self.send_json({'error': f'Lỗi máy chủ: {e}'}, status=500)
            return
        elif parsed_url.path in ('/api/stocks/signals', '/api/stocks/portfolio', '/api/stocks/sim'):
            self.handle_api_stocks(parsed_url.path.rsplit('/', 1)[1])
            return
        elif parsed_url.path == '/api/stocks/update':
            self.send_json({'update': stocks_api.update_status()})
            return
        elif parsed_url.path == '/api/calendar':
            refresh = urllib.parse.parse_qs(parsed_url.query).get('refresh') == ['1']
            self.send_json(calendar_api.get(refresh=refresh))
            return
            
        super().do_GET()

    def do_POST(self):
        parsed_url = urllib.parse.urlparse(self.path)
        
        # API: POST /api/ftmo/sync, POST /api/the5ers/sync (body {"token": ...})
        if parsed_url.path == '/api/ftmo/sync':
            self.handle_sync(ftmo_api.sync, ftmo_api.FtmoError, 'FTMO', after=self.start_pa_update)
            return
        if parsed_url.path == '/api/the5ers/sync':
            self.handle_sync(the5ers_api.sync, the5ers_api.The5ersError, 'The5ers')
            return
        if parsed_url.path == '/api/stocks/update':
            self.handle_stocks_update()
            return
        if parsed_url.path == '/api/stocks/book':
            self.handle_stocks_book()
            return
            
        self.send_error(404, "Not Found")

    def send_json(self, data, status=200, extra_headers=None):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', len(body))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def handle_api_accounts(self):
        accounts = []
        try:
            accounts.extend(ftmo_api.list_accounts())
        except Exception as e:
            print(f"[LOI] Khong doc duoc danh sach tai khoan FTMO: {e}")
        try:
            accounts.extend(the5ers_api.list_accounts())
        except Exception as e:
            print(f"[LOI] Khong doc duoc danh sach tai khoan The5ers: {e}")
        self.send_json(accounts)

    def handle_sync(self, sync_fn, error_cls, broker, after=None):
        """Nhan token, goi API cua san de tai moi tai khoan + lenh. Token khong duoc in ra log."""
        try:
            length = int(self.headers.get('Content-Length') or 0)
            payload = json.loads(self.rfile.read(length).decode('utf-8') or '{}')
            result = sync_fn(payload.get('token') or '')
            if after:
                after(payload.get('token') or '', result)
            self.send_json(result)
        except error_cls as e:
            print(f"[{broker}] {e}")
            self.send_json({'error': str(e)}, status=e.status)
        except Exception as e:
            print(f"[{broker}] Loi khong mong doi: {type(e).__name__}: {e}")
            self.send_json({'error': f"Lỗi khi lấy dữ liệu {broker}: {e}"}, status=500)

    def start_pa_update(self, token_text, result):
        """Sau khi tai FTMO xong: chay nen viec tai lenh + nen M1 ve pa-trading cho tab Phan tich tong hop."""
        try:
            accounts = [{'login': a['login'], 'size': ftmo_api.size_label(a['capital'])}
                        for a in ftmo_api.list_accounts()]
            result['analysis_update'] = forex_analysis.start_update(ftmo_api.extract_token(token_text), accounts)
        except Exception as e:
            print(f"[LOI] Khong bat dau cap nhat phan tich: {e}")

    def handle_api_trades(self, parsed_url):
        query_params = urllib.parse.parse_qs(parsed_url.query)
        account_id = query_params.get('account', ['ftmo-10k'])[0]

        # Tai khoan lay qua API: 'ftmo-<login>' va 'the5ers-<so tai khoan>'
        m = re.fullmatch(r'(ftmo|the5ers)-(\d{5,})', account_id)
        if m:
            api = ftmo_api if m.group(1) == 'ftmo' else the5ers_api
            trades = api.get_trades(m.group(2))
            self.send_json(trades, extra_headers={'X-Data-Source': 'db' if trades else 'empty'})
            return
        
        trades = []
        db_success = False
        data_source = 'db'
        
        db_file = DB_PATH
        table_name = 'FTMO_10k'
        
        if account_id == 'challenge-ftmo-10k':
            db_file = DB_FTMO_CHALLENGE
            table_name = 'FTMO_10k'
        elif account_id == 'challenge-ftmo-100k-1':
            db_file = DB_FTMO_CHALLENGE
            table_name = 'FTMO_100k_1'
        elif account_id == 'challenge-the5ers-5k':
            db_file = DB_THE5ERS_CHALLENGE
            table_name = 'the5ers_5k'
        elif account_id == 'ftmo-10k':
            db_file = DB_FTMO_FUNDED
            table_name = 'FTMO_10k'
        elif account_id == 'ftmo-100k-1':
            db_file = DB_FTMO_FUNDED
            table_name = 'FTMO_100k_1'
        elif account_id == 'the5ers-5k':
            db_file = DB_THE5ERS_FUNDED
            table_name = 'the5ers_5k'
            
        try:
            if os.path.exists(db_file):
                conn = sqlite3.connect(db_file)
                conn.row_factory = sqlite3.Row
                cursor = conn.cursor()
                
                cursor.execute(f"""
                    SELECT id, trade_id, open_time, close_time, type, 
                           symbol, net_profit, rr, duration 
                    FROM {table_name} 
                    WHERE account_id = ?
                    ORDER BY date(close_time) ASC, close_time ASC
                """, (account_id,))
                
                rows = cursor.fetchall()
                for row in rows:
                    close_time = row['close_time']
                    open_time = row['open_time']
                    trade_date = None
                    
                    if close_time:
                        trade_date = close_time.split(' ')[0]
                    elif open_time:
                        trade_date = open_time.split(' ')[0]
                        
                    trades.append({
                        'id': row['trade_id'] or row['id'],
                        'date': trade_date,
                        'open_time': open_time,
                        'close_time': close_time,
                        'symbol': row['symbol'],
                        'direction': row['type'].upper() if row['type'] else 'BUY',
                        'amount': row['net_profit'] or 0.0,
                        'rr': row['rr'] or 2.0,
                        'duration': row['duration'] or 0
                    })
                    
                conn.close()
                if len(trades) > 0:
                    db_success = True
        except Exception as e:
            print(f"Error querying SQLite database '{db_file}' table '{table_name}': {e}")
            db_success = False

        if not db_success:
            print(f"[CANH BAO] Khong doc duoc du lieu tu database cho '{account_id}'. Dang thu doc file Excel...")
            matched_file = EXCEL_BY_ACCOUNT.get(account_id)
            
            if matched_file and os.path.exists(matched_file):
                # parse_excel_pure_python() da tra ve dung dinh dang ma frontend can
                trades = parse_excel_pure_python(matched_file)
                data_source = 'excel'
                print(f"[CANH BAO] '{account_id}' dang hien thi du lieu tu '{matched_file}', KHONG phai tu database.")
            else:
                trades = MOCK_TRADES.get(account_id, [])
                data_source = 'mock' if trades else 'empty'
                if trades:
                    print(f"[CANH BAO] '{account_id}' dang hien thi DU LIEU MAU (mock), khong phai giao dich that.")

        response_data = json.dumps(trades).encode('utf-8')
        
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', len(response_data))
        self.send_header('X-Data-Source', data_source)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()
        self.wfile.write(response_data)

    # ------------------------------------------------------------ Cổ phiếu (quant-trading)
    def stocks_payload(self, part):
        state = stocks_api.get_state()
        meta = {k: state.get(k) for k in ('market', 'portfolio_start', 'computed_at', 'quant_dir')}
        meta['update'] = stocks_api.update_status()
        meta['universe_count'] = len(state.get('universe') or [])
        services = []
        for sv in state.get('services', []):
            base = {k: sv.get(k) for k in ('key', 'name', 'pair', 'freq', 'data_date', 'max_positions', 'stop_loss_pct')}
            if part == 'sim':      # Mô phỏng: kết quả backtest của hệ
                base.update({k: sv.get(k) for k in ('equity_ty', 'stock_ty', 'cash_ty', 'ytd_pct', 'from_peak_pct', 'peak_ty',
                                                     'positions', 'totals', 'recent_closed', 'equity_curve', 'stats')})
            else:                  # Tín hiệu / Danh mục thật: trạng thái từng mã + gợi ý mua
                base.update({k: sv.get(k) for k in ('market_ok', 'market_up', 'ideas', 'quotes')})
            services.append(base)
        if part == 'sim':
            meta['vnindex'] = state.get('vnindex')
        else:
            meta['book'] = stocks_api.get_book()
            meta['book_events'] = stocks_api.book_events()
            meta['costs'] = state.get('costs')
        meta['services'] = services
        return meta

    def handle_api_stocks(self, part):
        try:
            self.send_json(self.stocks_payload(part))
        except stocks_api.StocksError as e:
            self.send_json({'error': str(e), 'update': stocks_api.update_status()}, status=503)
        except Exception as e:
            print(f"[Cổ phiếu] Lỗi: {e}")
            self.send_json({'error': f'Lỗi máy chủ: {e}', 'update': stocks_api.update_status()}, status=500)

    def handle_stocks_book(self):
        """Sửa danh mục thật (vốn, mua, bán, sửa, xoá). Trả lại cả danh mục sau khi sửa."""
        try:
            length = int(self.headers.get('Content-Length') or 0)
            payload = json.loads(self.rfile.read(length).decode('utf-8') or '{}')
            book = stocks_api.book_action(payload)
            self.send_json({'book': book, 'book_events': stocks_api.book_events()})
        except stocks_api.StocksError as e:
            self.send_json({'error': str(e)}, status=400)
        except Exception as e:
            print(f"[Cổ phiếu] Lỗi danh mục: {e}")
            self.send_json({'error': f'Lỗi máy chủ: {e}'}, status=500)

    def handle_stocks_update(self):
        try:
            started = stocks_api.start_update()
        except stocks_api.StocksError as e:
            self.send_json({'error': str(e)}, status=503)
            return
        self.send_json({'started': started, 'update': stocks_api.update_status()})

def run_server():
    # Tu dong quet va cap nhat du lieu tu file Excel vao database khi khoi dong
    try:
        import init_db
        init_db.update_database_from_excel_files()
    except Exception as e:
        print(f"[LOI] Khong the tu dong cap nhat database tu Excel: {e}")

    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    # Nhiều luồng: việc tính tín hiệu cổ phiếu (vài giây) không chặn các trang khác
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    socketserver.ThreadingTCPServer.daemon_threads = True
    with socketserver.ThreadingTCPServer(("", PORT), CustomHandler) as httpd:
        print(f"Server is running at: http://localhost:{PORT}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down server...")
            httpd.server_close()

if __name__ == '__main__':
    run_server()
