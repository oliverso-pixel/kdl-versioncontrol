from datetime import date, datetime, timedelta
from decimal import Decimal
import csv
import io
import json
import logging
import os
import shutil
import subprocess
import threading
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..config import settings
from ..core.security import verify_token
from ..core.utils import ensure_directory_exists, get_hkt_now, hkt_naive_now, hkt_naive_to_iso
from ..database import SessionLocal, get_db

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/admin/database", tags=["Database Management"])

BACKUP_DIR = "./backups"
_ALLOWED_BACKUP_EXTS = (".zip", ".sql", ".gz")
_SENSITIVE_COLUMNS = {"hashed_password", "password_enc", "device_api_key"}

_TABLE_CATEGORIES = {
    "applications": "核心業務",
    "branches": "核心業務",
    "versions": "核心業務",
    "devices": "核心業務",
    "device_installed_apps": "核心業務",
    "device_app_configs": "核心業務",
    "departments": "核心業務",
    "admin_users": "核心業務",
    "wifi_profiles": "核心業務",
    "wifi_ap_anchors": "核心業務",
    "update_logs": "遙測與日誌",
    "device_location_history": "遙測與日誌",
    "device_command_results": "遙測與日誌",
    "device_pending_commands": "遙測與日誌",
    "screen_control_sessions": "遙測與日誌",
    "screen_control_logs": "遙測與日誌",
    "system_settings": "通知與設定",
    "api_keys": "通知與設定",
    "mdm_notifications": "通知與設定",
    "mdm_notification_deliveries": "通知與設定",
    "mdm_notification_web_acks": "通知與設定",
}

_CLEANUP_TARGET_LABELS = {
    "device_location_history": "設備定位與電量歷史 (device_location_history)",
    "device_command_results": "遠端指令執行結果 (device_command_results)",
    "device_pending_commands": "已送達之待派送指令佇列 (device_pending_commands)",
    "update_logs": "版本檢查與下載日誌 (update_logs)",
    "screen_control_logs": "遠端螢幕操控日誌 (screen_control_logs)",
    "orphan_apks": "已無版本關聯之過期 APK 檔案",
}

_backup_lock = threading.Lock()
_backup_state: Dict[str, Any] = {
    "status": "idle",  # idle | running | completed | failed
    "last_backup_file": None,
    "last_backup_at": None,
    "last_backup_error": None,
}


def _require_superuser(token_payload: dict) -> None:
    if not token_payload.get("is_superuser"):
        raise HTTPException(status_code=403, detail="僅超級管理員可執行資料庫管理操作")


def _get_existing_tables(db: Session) -> List[str]:
    rows = db.execute(
        text(
            "SELECT TABLE_NAME FROM information_schema.TABLES "
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' "
            "ORDER BY TABLE_NAME ASC"
        )
    ).fetchall()
    return [str(r[0]) for r in rows]


def _validate_table_name(db: Session, table_name: str) -> str:
    allowed = _get_existing_tables(db)
    if table_name not in allowed:
        raise HTTPException(status_code=404, detail=f"找不到資料表：{table_name}")
    return table_name


def _validate_backup_filename(filename: str) -> str:
    if not filename or os.path.basename(filename) != filename or "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="無效的備份檔名")
    if not filename.lower().endswith(_ALLOWED_BACKUP_EXTS):
        raise HTTPException(status_code=400, detail="不支援的備份檔案格式")
    path = os.path.abspath(os.path.join(BACKUP_DIR, filename))
    base_dir = os.path.abspath(BACKUP_DIR)
    if not path.startswith(base_dir + os.sep):
        raise HTTPException(status_code=400, detail="無效的備份檔案路徑")
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="找不到指定的備份檔案")
    return path


def _serialize_cell(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, (bytes, bytearray)):
        return f"<bytes:{len(val)}>"
    return val


def _mask_row(table_name: str, keys: List[str], row_values: Any) -> List[Any]:
    out = []
    for col, val in zip(keys, row_values):
        is_sensitive = (col in _SENSITIVE_COLUMNS) or (table_name == "api_keys" and col == "key")
        if is_sensitive and val is not None:
            out.append("***")
        else:
            out.append(_serialize_cell(val))
    return out


def _folder_stats(path: str) -> Dict[str, Any]:
    count = 0
    total_bytes = 0
    if path and os.path.exists(path):
        for root, _, files in os.walk(path):
            for fname in files:
                fpath = os.path.join(root, fname)
                try:
                    total_bytes += os.path.getsize(fpath)
                    count += 1
                except OSError:
                    pass
    return {
        "file_count": count,
        "size_mb": round(total_bytes / (1024 * 1024), 2),
    }


def _backup_files_list() -> List[Dict[str, Any]]:
    ensure_directory_exists(BACKUP_DIR)
    items = []
    for fname in os.listdir(BACKUP_DIR):
        if not fname.lower().endswith(_ALLOWED_BACKUP_EXTS):
            continue
        fpath = os.path.join(BACKUP_DIR, fname)
        if not os.path.isfile(fpath):
            continue
        stat = os.stat(fpath)
        items.append({
            "filename": fname,
            "size_bytes": stat.st_size,
            "size_mb": round(stat.st_size / (1024 * 1024), 2),
            "created_at": datetime.fromtimestamp(stat.st_mtime).isoformat(),
        })
    items.sort(key=lambda x: x["created_at"], reverse=True)
    return items


@router.get("/stats")
async def get_database_stats(
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """取得全資料庫資料表狀態、MariaDB 資訊、磁碟與備份狀態"""
    rows = db.execute(
        text(
            """
            SELECT
                TABLE_NAME,
                ENGINE,
                TABLE_ROWS,
                ROUND(IFNULL(DATA_LENGTH, 0) / 1024 / 1024, 2) AS data_mb,
                ROUND(IFNULL(INDEX_LENGTH, 0) / 1024 / 1024, 2) AS index_mb,
                ROUND((IFNULL(DATA_LENGTH, 0) + IFNULL(INDEX_LENGTH, 0)) / 1024 / 1024, 2) AS total_mb,
                ROUND(IFNULL(DATA_FREE, 0) / 1024 / 1024, 2) AS data_free_mb,
                TABLE_COLLATION,
                UPDATE_TIME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
            ORDER BY (IFNULL(DATA_LENGTH, 0) + IFNULL(INDEX_LENGTH, 0)) DESC, TABLE_NAME ASC
            """
        )
    ).fetchall()

    table_stats = []
    total_data_mb = 0.0
    total_index_mb = 0.0
    total_size_mb = 0.0
    total_free_mb = 0.0
    total_rows = 0

    for r in rows:
        tname = str(r[0])
        est_rows = int(r[2] or 0)
        exact_rows = est_rows
        if est_rows < 200000:
            try:
                exact_rows = int(db.execute(text(f"SELECT COUNT(*) FROM `{tname}`")).scalar() or 0)
            except Exception:
                exact_rows = est_rows

        data_mb = float(r[3] or 0)
        index_mb = float(r[4] or 0)
        t_mb = float(r[5] or 0)
        free_mb = float(r[6] or 0)

        total_data_mb += data_mb
        total_index_mb += index_mb
        total_size_mb += t_mb
        total_free_mb += free_mb
        total_rows += exact_rows

        table_stats.append({
            "name": tname,
            "engine": r[1],
            "row_count": exact_rows,
            "data_mb": round(data_mb, 2),
            "index_mb": round(index_mb, 2),
            "total_mb": round(t_mb, 2),
            "data_free_mb": round(free_mb, 2),
            "size": f"{round(t_mb, 2)} MB",
            "collation": r[7],
            "updated_at": hkt_naive_to_iso(r[8]) if r[8] else None,
            "category": _TABLE_CATEGORIES.get(tname, "其他"),
        })

    db_version = None
    db_name = settings.DB_NAME
    uptime_seconds = None
    threads_connected = None
    try:
        db_version = db.execute(text("SELECT VERSION()")).scalar()
        db_name = db.execute(text("SELECT DATABASE()")).scalar() or settings.DB_NAME
        up_row = db.execute(text("SHOW GLOBAL STATUS LIKE 'Uptime'")).fetchone()
        if up_row:
            uptime_seconds = int(up_row[1])
        th_row = db.execute(text("SHOW GLOBAL STATUS LIKE 'Threads_connected'")).fetchone()
        if th_row:
            threads_connected = int(th_row[1])
    except Exception as exc:
        logger.debug(f"讀取 MariaDB 狀態略過: {exc}")

    backup_files = _backup_files_list()
    backup_total_mb = round(sum(b["size_mb"] for b in backup_files), 2)
    apk_storage = _folder_stats(settings.APK_STORAGE_PATH)
    disk = shutil.disk_usage(".")

    with _backup_lock:
        backup_info = dict(_backup_state)

    return {
        "total_size": f"{round(total_size_mb, 2)} MB",
        "total_size_mb": round(total_size_mb, 2),
        "total_data_mb": round(total_data_mb, 2),
        "total_index_mb": round(total_index_mb, 2),
        "total_free_mb": round(total_free_mb, 2),
        "total_rows": total_rows,
        "table_count": len(table_stats),
        "table_stats": table_stats,
        "server_info": {
            "database": db_name,
            "version": db_version,
            "uptime_seconds": uptime_seconds,
            "threads_connected": threads_connected,
        },
        "storage_info": {
            "backup_count": len(backup_files),
            "backup_size_mb": backup_total_mb,
            "apk_count": apk_storage["file_count"],
            "apk_size_mb": apk_storage["size_mb"],
            "disk_free_gb": round(disk.free / (1024 ** 3), 2),
            "disk_total_gb": round(disk.total / (1024 ** 3), 2),
        },
        "backup_status": backup_info["status"],
        "backup_info": backup_info,
    }


@router.get("/backups")
async def list_backups(
    token_payload: dict = Depends(verify_token),
):
    """列出歷史資料庫備份檔案"""
    _require_superuser(token_payload)
    with _backup_lock:
        info = dict(_backup_state)
    return {
        "backups": _backup_files_list(),
        "backup_info": info,
    }


def _sql_literal(val: Any) -> str:
    if val is None:
        return "NULL"
    if isinstance(val, bool):
        return "1" if val else "0"
    if isinstance(val, (int, float, Decimal)):
        return str(val)
    if isinstance(val, (datetime, date)):
        return "'" + val.strftime("%Y-%m-%d %H:%M:%S" if isinstance(val, datetime) else "%Y-%m-%d") + "'"
    if isinstance(val, (bytes, bytearray)):
        return "X'" + bytes(val).hex() + "'"
    escaped = (
        str(val)
        .replace("\\", "\\\\")
        .replace("'", "\\'")
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\x00", "")
    )
    return f"'{escaped}'"


def _python_dump_sql(sql_path: str) -> None:
    """當系統沒有 mysqldump 時的純 Python SQL 匯出後備方案"""
    db = SessionLocal()
    try:
        tables = _get_existing_tables(db)
        with open(sql_path, "w", encoding="utf-8") as f:
            f.write(f"-- KDL MDM Python Fallback Backup ({get_hkt_now().isoformat()})\n")
            f.write("SET FOREIGN_KEY_CHECKS=0;\n\n")
            for t in tables:
                create_row = db.execute(text(f"SHOW CREATE TABLE `{t}`")).fetchone()
                if create_row and len(create_row) >= 2:
                    f.write(f"DROP TABLE IF EXISTS `{t}`;\n")
                    f.write(f"{create_row[1]};\n\n")
                res = db.execute(text(f"SELECT * FROM `{t}`"))
                cols = list(res.keys())
                col_list = ", ".join(f"`{c}`" for c in cols)
                while True:
                    chunk = res.fetchmany(500)
                    if not chunk:
                        break
                    values_sql = ",\n".join(
                        "(" + ", ".join(_sql_literal(v) for v in row) + ")"
                        for row in chunk
                    )
                    f.write(f"INSERT INTO `{t}` ({col_list}) VALUES\n{values_sql};\n")
                f.write("\n")
            f.write("SET FOREIGN_KEY_CHECKS=1;\n")
    finally:
        db.close()


def _perform_backup_job():
    ensure_directory_exists(BACKUP_DIR)
    timestamp = get_hkt_now().strftime("%Y%m%d_%H%M%S")
    sql_path = os.path.join(BACKUP_DIR, f"backup_{timestamp}.sql")
    zip_name = f"backup_{timestamp}.zip"
    try:
        mysqldump_bin = shutil.which("mysqldump")
        if mysqldump_bin:
            cmd = [
                mysqldump_bin,
                f"--host={settings.DB_HOST}",
                f"--port={settings.DB_PORT}",
                f"--user={settings.DB_USER}",
                "--single-transaction",
                "--quick",
                settings.DB_NAME,
            ]
            env = dict(os.environ)
            if settings.DB_PASSWORD:
                env["MYSQL_PWD"] = settings.DB_PASSWORD
            with open(sql_path, "wb") as f:
                subprocess.run(cmd, stdout=f, stderr=subprocess.PIPE, env=env, check=True)
        else:
            _python_dump_sql(sql_path)

        shutil.make_archive(
            sql_path.replace(".sql", ""),
            "zip",
            BACKUP_DIR,
            os.path.basename(sql_path),
        )
        if os.path.exists(sql_path):
            os.remove(sql_path)

        with _backup_lock:
            _backup_state["status"] = "completed"
            _backup_state["last_backup_file"] = zip_name
            _backup_state["last_backup_at"] = get_hkt_now().isoformat()
            _backup_state["last_backup_error"] = None
        logger.info(f"Database backup completed: {zip_name}")
    except Exception as exc:
        if os.path.exists(sql_path):
            try:
                os.remove(sql_path)
            except OSError:
                pass
        err_msg = str(exc)
        if isinstance(exc, subprocess.CalledProcessError) and exc.stderr:
            err_msg = exc.stderr.decode("utf-8", errors="ignore").strip() or err_msg
        with _backup_lock:
            _backup_state["status"] = "failed"
            _backup_state["last_backup_error"] = err_msg
        logger.error(f"Database backup failed: {err_msg}")


@router.post("/backup")
async def backup_database(
    background_tasks: BackgroundTasks,
    token_payload: dict = Depends(verify_token),
):
    """觸發背景資料庫備份（mysqldump + zip）"""
    _require_superuser(token_payload)
    with _backup_lock:
        if _backup_state["status"] == "running":
            raise HTTPException(status_code=409, detail="已有備份任務正在進行中，請稍候完成")
        _backup_state["status"] = "running"
        _backup_state["last_backup_error"] = None

    background_tasks.add_task(_perform_backup_job)
    return {"message": "Backup started", "status": "running"}


@router.get("/backups/{filename}/download")
async def download_backup_file(
    filename: str,
    token_payload: dict = Depends(verify_token),
):
    """下載指定備份檔"""
    _require_superuser(token_payload)
    fpath = _validate_backup_filename(filename)
    return FileResponse(path=fpath, filename=filename, media_type="application/zip")


@router.delete("/backups/{filename}")
async def delete_backup_file(
    filename: str,
    token_payload: dict = Depends(verify_token),
):
    """刪除指定備份檔"""
    _require_superuser(token_payload)
    fpath = _validate_backup_filename(filename)
    os.remove(fpath)
    return {"status": "success", "deleted": filename}


@router.get("/tables/{table_name}/preview")
async def preview_table_data(
    table_name: str,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """分頁預覽指定資料表資料（自動遮蔽密碼與 API 金鑰敏感欄位）"""
    _require_superuser(token_payload)
    tname = _validate_table_name(db, table_name)

    total_count = int(db.execute(text(f"SELECT COUNT(*) FROM `{tname}`")).scalar() or 0)
    col_rows = db.execute(
        text(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS "
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :tname "
            "ORDER BY ORDINAL_POSITION ASC"
        ),
        {"tname": tname},
    ).fetchall()
    col_names = [str(c[0]) for c in col_rows]
    order_clause = "ORDER BY `id` DESC" if "id" in col_names else ""

    res = db.execute(
        text(f"SELECT * FROM `{tname}` {order_clause} LIMIT :lim OFFSET :off"),
        {"lim": limit, "off": offset},
    )
    keys = list(res.keys())
    rows = [_mask_row(tname, keys, r) for r in res.fetchall()]
    return {
        "table": tname,
        "columns": keys,
        "rows": rows,
        "total_count": total_count,
        "limit": limit,
        "offset": offset,
    }


@router.get("/export")
async def export_data(
    table: str,
    format: str = "csv",
    limit: int = Query(50000, ge=1, le=200000),
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """匯出指定資料表資料（支援 CSV 與 JSON，自動遮蔽敏感欄位）"""
    _require_superuser(token_payload)
    tname = _validate_table_name(db, table)
    fmt = (format or "csv").strip().lower()
    if fmt not in ("csv", "json"):
        raise HTTPException(status_code=400, detail="Unsupported format. Use csv or json")

    result = db.execute(text(f"SELECT * FROM `{tname}` LIMIT :lim"), {"lim": limit})
    keys = list(result.keys())
    raw_rows = result.fetchall()
    masked_rows = [_mask_row(tname, keys, r) for r in raw_rows]
    date_tag = get_hkt_now().strftime("%Y%m%d")

    if fmt == "csv":
        output = io.StringIO()
        output.write("\ufeff")  # UTF-8 BOM 方便 Excel 直接開啟中文
        writer = csv.writer(output)
        writer.writerow(keys)
        for row in masked_rows:
            writer.writerow(row)
        return Response(
            content=output.getvalue().encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f"attachment; filename={tname}_{date_tag}.csv"},
        )

    json_items = [dict(zip(keys, row)) for row in masked_rows]
    return Response(
        content=json.dumps(json_items, ensure_ascii=False, indent=2).encode("utf-8"),
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename={tname}_{date_tag}.json"},
    )


class CleanupRequestPayload(BaseModel):
    days: int = Field(90, ge=1, le=3650)
    targets: List[str] = Field(
        default_factory=lambda: [
            "device_location_history",
            "device_command_results",
            "device_pending_commands",
            "update_logs",
            "screen_control_logs",
        ]
    )


def _find_orphan_apks(db: Session, cutoff_dt: datetime) -> List[str]:
    apk_dir = settings.APK_STORAGE_PATH
    if not apk_dir or not os.path.exists(apk_dir):
        return []
    referenced = set()
    rows = db.execute(text("SELECT apk_file_path FROM versions WHERE apk_file_path IS NOT NULL")).fetchall()
    for (p,) in rows:
        if p:
            referenced.add(os.path.abspath(str(p)))

    orphans = []
    cutoff_ts = cutoff_dt.timestamp()
    for root, _, files in os.walk(apk_dir):
        for fname in files:
            fpath = os.path.abspath(os.path.join(root, fname))
            if fpath in referenced:
                continue
            try:
                if os.path.getmtime(fpath) < cutoff_ts:
                    orphans.append(fpath)
            except OSError:
                pass
    return orphans


def _preview_cleanup_counts(db: Session, days: int, targets: List[str]) -> tuple[datetime, Dict[str, int]]:
    cutoff = hkt_naive_now() - timedelta(days=days)
    counts: Dict[str, int] = {}
    existing = set(_get_existing_tables(db))

    for t in targets:
        if t not in _CLEANUP_TARGET_LABELS:
            continue
        if t == "orphan_apks":
            counts[t] = len(_find_orphan_apks(db, cutoff))
            continue
        if t not in existing:
            counts[t] = 0
            continue
        if t == "device_location_history":
            sql = "SELECT COUNT(*) FROM device_location_history WHERE COALESCE(gps_time, created_at) < :cutoff"
        elif t == "device_command_results":
            sql = "SELECT COUNT(*) FROM device_command_results WHERE created_at < :cutoff"
        elif t == "device_pending_commands":
            sql = "SELECT COUNT(*) FROM device_pending_commands WHERE delivered_at IS NOT NULL AND delivered_at < :cutoff"
        elif t == "update_logs":
            sql = "SELECT COUNT(*) FROM update_logs WHERE created_at < :cutoff"
        elif t == "screen_control_logs":
            sql = "SELECT COUNT(*) FROM screen_control_logs WHERE created_at < :cutoff"
        else:
            continue
        counts[t] = int(db.execute(text(sql), {"cutoff": cutoff}).scalar() or 0)
    return cutoff, counts


@router.post("/cleanup/preview")
async def preview_cleanup_database(
    payload: CleanupRequestPayload,
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """預覽清理過期資料將會影響的筆數"""
    _require_superuser(token_payload)
    cutoff, counts = _preview_cleanup_counts(db, payload.days, payload.targets)
    return {
        "days": payload.days,
        "cutoff_date": hkt_naive_to_iso(cutoff),
        "counts": counts,
        "labels": _CLEANUP_TARGET_LABELS,
        "total_count": sum(counts.values()),
    }


@router.post("/cleanup")
async def cleanup_database(
    payload: Optional[CleanupRequestPayload] = None,
    days: int = Query(90, ge=1, le=3650),
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """精準清理指定類別的過期紀錄（不刪除 devices 主檔資料）"""
    _require_superuser(token_payload)
    eff_days = payload.days if payload is not None else days
    eff_targets = payload.targets if payload is not None else ["update_logs", "orphan_apks"]
    cutoff = hkt_naive_now() - timedelta(days=eff_days)
    existing = set(_get_existing_tables(db))

    deleted: Dict[str, int] = {}
    for t in eff_targets:
        if t not in _CLEANUP_TARGET_LABELS:
            continue
        if t == "orphan_apks":
            removed = 0
            for fpath in _find_orphan_apks(db, cutoff):
                try:
                    os.remove(fpath)
                    removed += 1
                except Exception as exc:
                    logger.error(f"Failed to delete orphan APK {fpath}: {exc}")
            deleted[t] = removed
            continue
        if t not in existing:
            deleted[t] = 0
            continue
        if t == "device_location_history":
            sql = "DELETE FROM device_location_history WHERE COALESCE(gps_time, created_at) < :cutoff"
        elif t == "device_command_results":
            sql = "DELETE FROM device_command_results WHERE created_at < :cutoff"
        elif t == "device_pending_commands":
            sql = "DELETE FROM device_pending_commands WHERE delivered_at IS NOT NULL AND delivered_at < :cutoff"
        elif t == "update_logs":
            sql = "DELETE FROM update_logs WHERE created_at < :cutoff"
        elif t == "screen_control_logs":
            sql = "DELETE FROM screen_control_logs WHERE created_at < :cutoff"
        else:
            continue
        res = db.execute(text(sql), {"cutoff": cutoff})
        deleted[t] = int(res.rowcount or 0)

    db.commit()
    total_deleted = sum(deleted.values())
    return {
        "days": eff_days,
        "cutoff_date": hkt_naive_to_iso(cutoff),
        "deleted": deleted,
        "deleted_logs": deleted.get("update_logs", 0),
        "deleted_devices": 0,
        "deleted_apk_files": deleted.get("orphan_apks", 0),
        "total_deleted": total_deleted,
        "message": f"已完成清理 {eff_days} 天前之過期資料（共 {total_deleted} 筆）",
    }


class OptimizeTablesPayload(BaseModel):
    tables: Optional[List[str]] = None


@router.post("/optimize")
async def optimize_database_tables(
    payload: Optional[OptimizeTablesPayload] = None,
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """對指定或含有碎片空間的資料表執行 OPTIMIZE TABLE"""
    _require_superuser(token_payload)
    existing = _get_existing_tables(db)
    req_tables = payload.tables if (payload and payload.tables) else None

    if req_tables:
        target_tables = [t for t in req_tables if t in existing]
        if not target_tables:
            raise HTTPException(status_code=400, detail="指定的資料表均不存在")
    else:
        frag_rows = db.execute(
            text(
                "SELECT TABLE_NAME FROM information_schema.TABLES "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND IFNULL(DATA_FREE, 0) > 0"
            )
        ).fetchall()
        target_tables = [str(r[0]) for r in frag_rows] or existing

    results = []
    for tname in target_tables:
        try:
            opt_rows = db.execute(text(f"OPTIMIZE TABLE `{tname}`")).fetchall()
            status_msgs = "; ".join(f"{r[2]}: {r[3]}" for r in opt_rows if len(r) >= 4)
            results.append({"table": tname, "status": "ok", "message": status_msgs or "OK"})
        except Exception as exc:
            results.append({"table": tname, "status": "error", "message": str(exc)})

    return {
        "optimized_count": len(results),
        "results": results,
    }
