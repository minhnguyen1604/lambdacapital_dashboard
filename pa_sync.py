"""Tải lệnh FTMO mới về pa-trading-optimization bằng token dashboard vừa nhận, để tab Hiệu quả phương pháp
tự cập nhật. Chỉ ĐỌC tài khoản FTMO: dùng lại đúng code ftmo.py (chỉ GET, POST duy nhất là bộ lọc
trading-journal).

    python pa_sync.py <thu-muc-pa-trading>

- Token lấy từ biến môi trường PA_FTMO_TOKEN (không ghi ra file nào, không in ra).
- PA_FTMO_ACCOUNTS: JSON [{"login": "...", "size": "100k"}, ...] = mọi tài khoản FTMO dashboard biết.
  Tài khoản chưa có trong accounts.json mà đã có lệnh -> dò server MT5 rồi thêm vào (người dùng đã chọn
  phân tích mọi tài khoản FTMO).
- Các bước: crawl -> details (SL/TP ban đầu) -> merge (gộp lệnh trùng) -> candles (nến M1).
  Mỗi bước in "STEP <tên>" ra stdout để dashboard hiện tiến độ. Lỗi: dòng "ERROR <thông báo>", mã thoát 2.
- Token chỉ sống ~5 phút. Hết hạn giữa chừng thì phần đã tải vẫn được giữ, lần sau tải tiếp.
"""
import argparse
import json
import os
import sys
from pathlib import Path

pa_dir = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(pa_dir))
os.chdir(pa_dir)
import ftmo  # noqa: E402

SERVERS = [f'mt5_live{i}' for i in range(1, 9)]


def say(kind, text=''):
    print(f'{kind} {text}'.rstrip(), flush=True)


class Abort(Exception):
    pass


def fail(msg):
    raise Abort(msg)


def friendly(msg):
    m = str(msg)
    if 'het han' in m or 'HTTP 401' in m or 'HTTP 403' in m:
        return 'Token FTMO hết hạn giữa chừng. Phần đã tải được giữ lại, lần cập nhật sau sẽ tải tiếp.'
    return m.removeprefix('[!] ')


def setup_token():
    token = os.environ.get('PA_FTMO_TOKEN', '').strip()
    if not token:
        fail('Thiếu token FTMO.')
    base = os.environ.get('FTMO_API_BASE', '').rstrip('/')
    if base:                                    # kiểm thử với server giả lập
        for name in ('TRADES_URL', 'DETAIL_URL', 'CANDLES_URL'):
            setattr(ftmo, name, getattr(ftmo, name).replace('https://gw2.ftmo.com', base))
    headers = {'authorization': f'Bearer {token}', 'content-type': 'application/json',
               'origin': 'https://trader.ftmo.com', 'referer': 'https://trader.ftmo.com/'}
    ftmo.check_token_expiry(headers)
    # ftmo.py đọc token từ token_curl.txt; ở đây đưa thẳng token vào, không ghi file
    ftmo.load_curl = lambda *a, **k: (dict(headers), ftmo.DEFAULT_BODY)
    return headers


def add_new_accounts(headers, delay):
    """Tài khoản FTMO chưa có trong accounts.json: có lệnh thì dò server MT5 và thêm vào."""
    import requests
    wanted = json.loads(os.environ.get('PA_FTMO_ACCOUNTS') or '[]')
    path = ftmo.ACCOUNTS_FILE
    accounts = json.loads(path.read_text(encoding='utf-8-sig'))
    known = {str(a.get('login')) for a in accounts}
    session = requests.Session()
    session.headers.update(headers)
    added = []
    for w in wanted:
        login = str(w.get('login') or '')
        if not login.isdigit() or login in known:
            continue
        acc = {'name': f"{w.get('size') or 'ftmo'}_{login}", 'trades_url': ftmo.TRADES_URL.format(login=login)}
        items = ftmo.crawl_account(session, acc, ftmo.DEFAULT_BODY, 100, delay)
        if not items:
            print(f'    #{login}: chưa có lệnh, bỏ qua')
            continue
        session.headers.pop('content-type', None)
        server = None
        for srv in SERVERS:
            r = session.get(ftmo.DETAIL_URL.format(server=srv, login=login, ticket=items[0]['ticket']), timeout=30)
            if r.status_code in (401, 403):
                fail(friendly(f'HTTP {r.status_code}'))
            if r.status_code == 200:
                server = srv
                break
        session.headers['content-type'] = 'application/json'
        if not server:
            print(f'    #{login}: không dò được server MT5, bỏ qua')
            continue
        accounts.append({'name': acc['name'], 'login': int(login), 'server': server, 'enabled': True})
        known.add(login)
        added.append(f"{acc['name']} ({server})")
    if added:
        path.write_text(json.dumps(accounts, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('    thêm vào accounts.json: ' + ', '.join(added))


def main():
    args = argparse.Namespace(
        page_size=100, delay=0.7, tolerance_min=10, match_exit=False, candles_from=ftmo.CANDLES_FROM,
        before_min=60, after_hours=72, sides='BID,ASK', htf='', candle_limit=1000,
        raw_dir=str(ftmo.RAW_DIR), out_dir=str(ftmo.OUT_DIR))
    try:
        headers = setup_token()
        say('STEP', 'accounts')
        add_new_accounts(headers, args.delay)
        for step in ('crawl', 'details', 'merge', 'candles'):
            say('STEP', step)
            getattr(ftmo, f'cmd_{step}')(args)
    except Abort as e:
        say('ERROR', str(e))
        sys.exit(2)
    except SystemExit as e:                     # ftmo.py dừng bằng sys.exit("[!] ...")
        if e.code in (0, None):
            raise
        say('ERROR', friendly(e.code))
        sys.exit(2)
    except Exception as e:                      # lỗi mạng...
        say('ERROR', f'{type(e).__name__}: {e}')
        sys.exit(2)
    say('DONE')


if __name__ == '__main__':
    main()
