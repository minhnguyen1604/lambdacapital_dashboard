"""Lịch kinh tế: tin của tuần này, lấy từ file lịch công khai mà Forex Factory xuất ra
(nfs.faireconomy.media/ff_calendar_thisweek.json, cùng dữ liệu với trang forexfactory.com/calendar).

- Giữ mọi đồng tiền và mọi mức tin (High, Medium, Low, Holiday); trang tự lọc theo lựa chọn của người xem.
- File chỉ có tuần hiện tại, có Dự báo và Kỳ trước, không có số Thực tế.
- Lưu tạm ở calendar_cache.json. Tự tải lại sau 1 giờ; nút "Tải lại" tải ngay nhưng không quá 1 lần / 5 phút
  (nguồn giới hạn số lần tải). Tải lỗi thì trả bản đã lưu kèm thông báo lỗi.
"""
import datetime as dt
import json
import threading
import urllib.request
from pathlib import Path

FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json'
HERE = Path(__file__).resolve().parent
CACHE_FILE = HERE / 'calendar_cache.json'
IMPACTS = ('High', 'Medium', 'Low', 'Holiday')
CACHE_VERSION = 2                                  # đổi khi đổi cách lọc, để bỏ bản lưu cũ
MAX_AGE = dt.timedelta(hours=1)
MIN_REFRESH = dt.timedelta(minutes=5)
USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

_lock = threading.Lock()


def _now():
    return dt.datetime.now(dt.timezone.utc)


def _read_cache():
    try:
        return json.loads(CACHE_FILE.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def _fetch():
    req = urllib.request.Request(FEED_URL, headers={'User-Agent': USER_AGENT, 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=20) as res:
        rows = json.loads(res.read().decode('utf-8'))
    events = [
        {'date': r.get('date'), 'country': r.get('country'), 'impact': r.get('impact'), 'title': r.get('title') or '',
         'forecast': r.get('forecast') or '', 'previous': r.get('previous') or ''}
        for r in rows
        if r.get('country') and r.get('impact') in IMPACTS and r.get('date')
    ]
    events.sort(key=lambda e: e['date'])
    return {'v': CACHE_VERSION, 'fetched_at': _now().isoformat(timespec='seconds'), 'events': events}


def get(refresh=False):
    with _lock:
        cache = _read_cache()
        if cache and cache.get('v') != CACHE_VERSION:
            cache = None
        age = _now() - dt.datetime.fromisoformat(cache['fetched_at']) if cache else None
        if cache and age < (MIN_REFRESH if refresh else MAX_AGE):
            return {**cache, 'error': None}
        try:
            data = _fetch()
        except Exception as e:                      # mạng lỗi / nguồn từ chối: dùng bản đã lưu
            print(f"[Lịch kinh tế] Không tải được: {e}")
            if cache:
                return {**cache, 'error': 'Không tải được lịch mới, đang hiện bản đã lưu.'}
            return {'fetched_at': None, 'events': [], 'error': 'Không tải được lịch từ Forex Factory.'}
        tmp = CACHE_FILE.with_suffix('.tmp')
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
        tmp.replace(CACHE_FILE)
        return {**data, 'error': None}
