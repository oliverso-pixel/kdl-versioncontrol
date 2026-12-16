"""Runtime loader & short-TTL cache for the `system_settings` database table."""
import threading
import time as _time
from datetime import time as dt_time
from typing import Dict, Optional, Tuple

from sqlalchemy.orm import Session

from ..config import settings
from ..models.system_setting import SystemSetting
from .utils import get_hkt_now

_CACHE_TTL_SECONDS = 15.0
_cache_lock = threading.Lock()
_cache_loaded_at: float = 0.0
_cache_map: Dict[Tuple[str, str], str] = {}


def invalidate_settings_cache() -> None:
    """Clear the cached settings map so the next read queries the database."""
    global _cache_loaded_at
    with _cache_lock:
        _cache_loaded_at = 0.0
        _cache_map.clear()


def _load_settings_map(db: Session) -> Dict[Tuple[str, str], str]:
    global _cache_loaded_at, _cache_map
    now_mono = _time.monotonic()
    with _cache_lock:
        if _cache_map and (now_mono - _cache_loaded_at) < _CACHE_TTL_SECONDS:
            return dict(_cache_map)

    rows = db.query(SystemSetting).all()
    fresh: Dict[Tuple[str, str], str] = {}
    for row in rows:
        if row.category is not None and row.key is not None and row.value is not None:
            fresh[(str(row.category), str(row.key))] = str(row.value)

    with _cache_lock:
        _cache_map = fresh
        _cache_loaded_at = _time.monotonic()
        return dict(_cache_map)


def get_setting_str(db: Session, category: str, key: str, default: str = "") -> str:
    try:
        mapping = _load_settings_map(db)
        val = mapping.get((category, key))
        if val is not None and val.strip() != "":
            return val.strip()
    except Exception:
        pass
    return default


def get_setting_int(
    db: Session,
    category: str,
    key: str,
    default: int,
    min_val: Optional[int] = None,
    max_val: Optional[int] = None,
) -> int:
    raw = get_setting_str(db, category, key, str(default))
    try:
        parsed = int(float(raw))
    except (TypeError, ValueError):
        parsed = default
    if min_val is not None:
        parsed = max(min_val, parsed)
    if max_val is not None:
        parsed = min(max_val, parsed)
    return parsed


def get_system_name(db: Session) -> str:
    return get_setting_str(db, "general", "system_name", "版本控制中心")


def get_max_file_size_mb(db: Session) -> int:
    default_mb = max(1, int(settings.MAX_FILE_SIZE // (1024 * 1024)))
    return get_setting_int(db, "general", "max_file_size", default_mb, min_val=1, max_val=5000)


def get_max_file_size_bytes(db: Session) -> int:
    return get_max_file_size_mb(db) * 1024 * 1024


def get_api_key_expiry_days(db: Session) -> int:
    return get_setting_int(db, "security", "api_key_expiry", 30, min_val=0, max_val=3650)


def get_max_login_attempts(db: Session) -> int:
    return get_setting_int(db, "security", "max_login_attempts", 5, min_val=1, max_val=50)


def get_session_timeout_minutes(db: Session) -> int:
    return get_setting_int(
        db,
        "security",
        "session_timeout",
        int(settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        min_val=5,
        max_val=43200,
    )


def _parse_hhmm(raw: str, fallback: dt_time) -> Tuple[dt_time, str]:
    try:
        s = raw.strip()
        hr_s, min_s = s.split(":", 1)
        hr, mn = int(hr_s), int(min_s)
        if 0 <= hr <= 23 and 0 <= mn <= 59:
            return dt_time(hr, mn), f"{hr:02d}:{mn:02d}"
    except Exception:
        pass
    return fallback, f"{fallback.hour:02d}:{fallback.minute:02d}"


def get_mssql_sleep_window(db: Session) -> Tuple[str, str]:
    raw_start = get_setting_str(db, "mssql_sync", "sleep_start", "00:00")
    raw_end = get_setting_str(db, "mssql_sync", "sleep_end", "06:00")
    _, start_str = _parse_hhmm(raw_start, dt_time(0, 0))
    _, end_str = _parse_hhmm(raw_end, dt_time(6, 0))
    return start_str, end_str


def is_mssql_sync_allowed_now(db: Session) -> bool:
    """Return True only in production (`ENV=pro`) and outside the MSSQL sleep window."""
    if not settings.IS_PROD:
        return False
    raw_start = get_setting_str(db, "mssql_sync", "sleep_start", "00:00")
    raw_end = get_setting_str(db, "mssql_sync", "sleep_end", "06:00")
    start_t, _ = _parse_hhmm(raw_start, dt_time(0, 0))
    end_t, _ = _parse_hhmm(raw_end, dt_time(6, 0))

    now_t = get_hkt_now().time()
    if start_t == end_t:
        return True
    if start_t < end_t:
        is_sleeping = start_t <= now_t <= end_t
    else:
        is_sleeping = now_t >= start_t or now_t <= end_t
    return not is_sleeping
