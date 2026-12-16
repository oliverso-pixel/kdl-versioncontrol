from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
import os
import logging
from datetime import datetime
from .config import settings
from sqlalchemy import text
from .database import engine, Base, SessionLocal
from .api import admin, statistics, database_mgmt, settings as settings_api
from .api.v2 import websocket as v2_websocket
from .api.v2 import version_check as v2_version_check
from .api.v2 import screen_control as v2_screen_control
from .api.v2 import mdm as v2_mdm
from .api.v2 import auth as v2_auth, users as v2_users, roles as v2_roles
from .core.rbac import seed_rbac_defaults
from .core.system_settings import get_max_file_size_mb, get_system_name
from .core.utils import ensure_directory_exists, setup_logging, get_hkt_now
from .core.redis_manager import redis_manager
from .core.address_backfill import backfill_loop
import asyncio

# Setup logging
setup_logging()
logger = logging.getLogger(__name__)

# Create database tables
Base.metadata.create_all(bind=engine)

# Idempotently ensure new schema columns/indexes exist on existing MySQL schemas
try:
    with engine.connect() as conn:
        if not conn.execute(text("SHOW COLUMNS FROM versions LIKE 'scheduled_at'")).first():
            conn.execute(text("ALTER TABLE versions ADD COLUMN scheduled_at DATETIME NULL"))
            conn.commit()
            logger.info("✅ Added column versions.scheduled_at")

        if not conn.execute(text("SHOW COLUMNS FROM devices LIKE 'department_code'")).first():
            conn.execute(text(
                "ALTER TABLE devices ADD COLUMN department_code "
                "VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL"
            ))
            conn.commit()
            logger.info("✅ Added column devices.department_code")

        if not conn.execute(text("SHOW INDEX FROM devices WHERE Key_name = 'idx_devices_department_code'")).first():
            conn.execute(text("ALTER TABLE devices ADD INDEX idx_devices_department_code (department_code)"))
            conn.commit()
            logger.info("✅ Added index devices.idx_devices_department_code")

        if not conn.execute(text("SHOW COLUMNS FROM devices LIKE 'assigned_user_id'")).first():
            conn.execute(text("ALTER TABLE devices ADD COLUMN assigned_user_id INT NULL"))
            conn.commit()
            logger.info("✅ Added column devices.assigned_user_id")

        if not conn.execute(text("SHOW INDEX FROM devices WHERE Key_name = 'idx_devices_assigned_user_id'")).first():
            conn.execute(text("ALTER TABLE devices ADD INDEX idx_devices_assigned_user_id (assigned_user_id)"))
            conn.commit()
            logger.info("✅ Added index devices.idx_devices_assigned_user_id")

        if not conn.execute(text("SHOW COLUMNS FROM device_location_history LIKE 'wifi_ssid'")).first():
            conn.execute(text("ALTER TABLE device_location_history ADD COLUMN wifi_ssid VARCHAR(100) NULL"))
            conn.commit()
            logger.info("✅ Added column device_location_history.wifi_ssid")

        null_check = conn.execute(text("""
            SELECT COUNT(*) AS cnt
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'device_location_history'
              AND COLUMN_NAME IN ('latitude', 'longitude')
              AND IS_NULLABLE = 'NO'
        """)).scalar()
        if null_check and int(null_check) > 0:
            conn.execute(text(
                "ALTER TABLE device_location_history "
                "MODIFY COLUMN latitude DECIMAL(10,8) NULL, "
                "MODIFY COLUMN longitude DECIMAL(11,8) NULL"
            ))
            conn.commit()
            logger.info("✅ Made device_location_history.latitude/longitude nullable")

        if not conn.execute(text("SHOW INDEX FROM device_location_history WHERE Key_name = 'idx_dlh_device_time'")).first():
            conn.execute(text(
                "ALTER TABLE device_location_history "
                "ADD INDEX idx_dlh_device_time (device_id, gps_time, created_at)"
            ))
            conn.commit()
            logger.info("✅ Added index device_location_history.idx_dlh_device_time")

        if not conn.execute(text("SHOW COLUMNS FROM mdm_notifications LIKE 'channels'")).first():
            conn.execute(text("ALTER TABLE mdm_notifications ADD COLUMN channels VARCHAR(30) NOT NULL DEFAULT 'both'"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM mdm_notifications LIKE 'effective_start_at'")).first():
            conn.execute(text("ALTER TABLE mdm_notifications ADD COLUMN effective_start_at DATETIME NULL"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM mdm_notifications LIKE 'effective_end_at'")).first():
            conn.execute(text("ALTER TABLE mdm_notifications ADD COLUMN effective_end_at DATETIME NULL"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM mdm_notifications LIKE 'is_revoked'")).first():
            conn.execute(text("ALTER TABLE mdm_notifications ADD COLUMN is_revoked TINYINT(1) NOT NULL DEFAULT 0"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM mdm_notifications LIKE 'revoked_at'")).first():
            conn.execute(text("ALTER TABLE mdm_notifications ADD COLUMN revoked_at DATETIME NULL"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM mdm_notifications LIKE 'revoked_by'")).first():
            conn.execute(text("ALTER TABLE mdm_notifications ADD COLUMN revoked_by VARCHAR(100) NULL"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM mdm_notification_deliveries LIKE 'acknowledged_at'")).first():
            conn.execute(text("ALTER TABLE mdm_notification_deliveries ADD COLUMN acknowledged_at DATETIME NULL"))
            conn.commit()

        # 工廠室內 Wi-Fi 定位欄位：devices + device_location_history
        for col_name, col_def in (
            ("wifi_bssid", "VARCHAR(32) NULL"),
            ("wifi_rssi", "INT NULL"),
            ("wifi_frequency", "INT NULL"),
            ("indoor_building", "VARCHAR(100) NULL"),
            ("indoor_floor", "VARCHAR(30) NULL"),
            ("indoor_zone", "VARCHAR(100) NULL"),
            ("indoor_elevation_m", "DECIMAL(8,2) NULL"),
            ("indoor_x", "DECIMAL(10,3) NULL"),
            ("indoor_y", "DECIMAL(10,3) NULL"),
            ("indoor_updated_at", "DATETIME NULL"),
        ):
            if not conn.execute(text(f"SHOW COLUMNS FROM devices LIKE '{col_name}'")).first():
                conn.execute(text(f"ALTER TABLE devices ADD COLUMN {col_name} {col_def}"))
                conn.commit()
                logger.info(f"✅ Added column devices.{col_name}")

        for col_name, col_def in (
            ("wifi_bssid", "VARCHAR(32) NULL"),
            ("wifi_rssi", "INT NULL"),
            ("wifi_frequency", "INT NULL"),
            ("wifi_scan_json", "TEXT NULL"),
            ("indoor_building", "VARCHAR(100) NULL"),
            ("indoor_floor", "VARCHAR(30) NULL"),
            ("indoor_zone", "VARCHAR(100) NULL"),
            ("indoor_elevation_m", "DECIMAL(8,2) NULL"),
            ("indoor_x", "DECIMAL(10,3) NULL"),
            ("indoor_y", "DECIMAL(10,3) NULL"),
        ):
            if not conn.execute(text(f"SHOW COLUMNS FROM device_location_history LIKE '{col_name}'")).first():
                conn.execute(text(f"ALTER TABLE device_location_history ADD COLUMN {col_name} {col_def}"))
                conn.commit()
                logger.info(f"✅ Added column device_location_history.{col_name}")

        # 即時充電狀態欄位：devices + device_location_history
        for tbl_name in ("devices", "device_location_history"):
            for col_name, col_def in (
                ("is_charging", "TINYINT(1) NULL"),
                ("charging_type", "VARCHAR(20) NULL"),
            ):
                if not conn.execute(text(f"SHOW COLUMNS FROM {tbl_name} LIKE '{col_name}'")).first():
                    conn.execute(text(f"ALTER TABLE {tbl_name} ADD COLUMN {col_name} {col_def}"))
                    conn.commit()
                    logger.info(f"✅ Added column {tbl_name}.{col_name}")

        if not conn.execute(text("SHOW COLUMNS FROM admin_users LIKE 'display_name'")).first():
            conn.execute(text("ALTER TABLE admin_users ADD COLUMN display_name VARCHAR(100) NULL AFTER username"))
            conn.commit()
            logger.info("✅ Added column admin_users.display_name")
        conn.execute(text(
            "UPDATE admin_users SET display_name = username "
            "WHERE display_name IS NULL OR TRIM(display_name) = ''"
        ))
        conn.commit()

        if not conn.execute(text("SHOW COLUMNS FROM admin_users LIKE 'dept_id'")).first():
            conn.execute(text("ALTER TABLE admin_users ADD COLUMN dept_id INT NULL AFTER department_code"))
            conn.commit()
            logger.info("✅ Added column admin_users.dept_id")
        if not conn.execute(text("SHOW INDEX FROM admin_users WHERE Key_name = 'idx_admin_users_dept_id'")).first():
            conn.execute(text("ALTER TABLE admin_users ADD INDEX idx_admin_users_dept_id (dept_id)"))
            conn.commit()
        if not conn.execute(text("SHOW COLUMNS FROM admin_users LIKE 'role_id'")).first():
            conn.execute(text("ALTER TABLE admin_users ADD COLUMN role_id INT NULL AFTER dept_id"))
            conn.commit()
            logger.info("✅ Added column admin_users.role_id")
        if not conn.execute(text("SHOW INDEX FROM admin_users WHERE Key_name = 'idx_admin_users_role_id'")).first():
            conn.execute(text("ALTER TABLE admin_users ADD INDEX idx_admin_users_role_id (role_id)"))
            conn.commit()

        email_defaults = (
            ("email", "provider", "mailtrap_api", "郵件發送模式 (mailtrap_api / smtp)"),
            ("email", "smtp_server", "sandbox.smtp.mailtrap.io", "SMTP 伺服器位址"),
            ("email", "smtp_port", "2525", "SMTP 連接埠"),
            ("email", "smtp_use_tls", "true", "是否啟用 STARTTLS/TLS"),
            ("email", "smtp_username", "", "SMTP 帳號"),
            ("email", "smtp_password", "", "SMTP 密碼"),
            ("email", "mailtrap_api_token", "430db30b3ffbfe9a158640c034607db0", "Mailtrap API Token"),
            ("email", "sender_email", "hello@demomailtrap.co", "寄件者信箱"),
            ("email", "sender_name", "維記牛奶後台系統", "寄件者顯示名稱（留空則沿用系統名稱）"),
            ("email", "reset_base_url", "http://localhost:3000", "重設密碼連結前端網址"),
        )
        for cat, key, val, desc in email_defaults:
            exists = conn.execute(
                text("SELECT id FROM system_settings WHERE category = :c AND `key` = :k LIMIT 1"),
                {"c": cat, "k": key},
            ).first()
            if not exists:
                conn.execute(
                    text(
                        "INSERT INTO system_settings (category, `key`, value, description, created_at, updated_at) "
                        "VALUES (:c, :k, :v, :d, NOW(), NOW())"
                    ),
                    {"c": cat, "k": key, "v": val, "d": desc},
                )
                conn.commit()
except Exception as e:
    logger.warning(f"⚠️ Could not auto-ensure schema migrations: {e}")

try:
    with SessionLocal() as _seed_db:
        seed_rbac_defaults(_seed_db)
        logger.info("✅ Ensured RBAC default roles, policies, and user backfills")
except Exception as e:
    logger.warning(f"⚠️ Could not seed RBAC defaults: {e}")

# Ensure directories exist
ensure_directory_exists(settings.APK_STORAGE_PATH)
ensure_directory_exists("./logs")
ensure_directory_exists("./backups")

app = FastAPI(
    title="Version Control Center",
    description="Central version control system for Android applications",
    version=settings.API_VERSION,
    docs_url="/api/docs",
    redoc_url="/api/redoc"
)

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["*"]
)

# Exception handlers
@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    logger.error(f"HTTP error: {exc.status_code} - {exc.detail}")
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail}
    )

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    logger.error(f"Validation error: {exc}")
    return JSONResponse(
        status_code=422,
        content={"detail": exc.errors()}
    )

# Include routers
app.include_router(admin.router, tags=["Admin"])
app.include_router(statistics.router, tags=["Statistics"])
app.include_router(database_mgmt.router, tags=["Database Management"])
app.include_router(settings_api.router, tags=["System Settings"])

app.include_router(v2_mdm.router, prefix="/api/v2")
app.include_router(v2_version_check.router, prefix="/api/v2", tags=["Version Check (V2)"])
app.include_router(v2_websocket.router, prefix="/api/v2", tags=["WebSocket (V2)"])

app.include_router(v2_auth.router, prefix="/api/v2")
app.include_router(v2_users.router, prefix="/api/v2")
app.include_router(v2_roles.router, prefix="/api/v2")

app.include_router(v2_screen_control.router, prefix="/api/v2")

# Serve APK files
@app.get("/api/download/{app_id}/{branch}/{filename}")
async def download_apk(app_id: str, branch: str, filename: str):
    """Download APK file"""
    file_path = os.path.join(settings.APK_STORAGE_PATH, app_id, branch, filename)
    
    if not os.path.exists(file_path):
        logger.warning(f"File not found: {file_path}")
        return JSONResponse(
            status_code=404,
            content={"error": "File not found"}
        )
    
    logger.info(f"Serving APK: {filename}")
    
    return FileResponse(
        path=file_path,
        media_type="application/vnd.android.package-archive",
        filename=filename
    )

@app.get("/health")
async def health_check():
    """Health check endpoint"""
    return {
        "status": "healthy",
        "version": settings.API_VERSION,
        "timestamp": get_hkt_now().isoformat()
    }

@app.get("/api/meta")
async def get_meta():
    """供前端顯示：目前 API 版本、執行環境 (pro / dev) 與系統名稱"""
    system_name = "版本控制中心"
    max_file_size_mb = max(1, int(settings.MAX_FILE_SIZE // (1024 * 1024)))
    db = None
    try:
        db = SessionLocal()
        system_name = get_system_name(db)
        max_file_size_mb = get_max_file_size_mb(db)
    except Exception as exc:
        logger.debug(f"/api/meta 讀取系統設定失敗，使用預設值: {exc}")
    finally:
        if db is not None:
            db.close()

    return {
        "api_version": settings.API_VERSION,
        "env": settings.ENV,
        "is_prod": settings.IS_PROD,
        "system_name": system_name,
        "max_file_size_mb": max_file_size_mb,
    }

@app.get("/")
async def root():
    return {
        "message": "Version Control Center API",
        "version": settings.API_VERSION,
        "documentation": "/api/docs",
        "endpoints": {
            "auth": "/api/auth/token",
            "check_version": "/api/check-version",
            "admin": "/api/admin/*",
            "statistics": "/api/admin/statistics",
            "database": "/api/admin/database/*",
            "settings": "/api/admin/settings",
            "websocket": "/ws/{app_id}/{branch}",
            "health": "/health"
        }
    }

_backfill_task = None

@app.on_event("startup")
async def startup_event():
    logger.info(f"Server starting on {settings.HOST}:{settings.PORT}")
    logger.info(f"APK storage path: {settings.APK_STORAGE_PATH}")
    logger.info(f"Database: {settings.DB_HOST}:{settings.DB_PORT}/{settings.DB_NAME}")

    # 地址回填背景任務 (補 device_location_history 中 address 為 NULL 的紀錄)
    global _backfill_task
    _backfill_task = asyncio.create_task(backfill_loop())

    try:
        await redis_manager.initialize()
    except Exception as e:
        logger.error(f"Redis 初始化失敗，部分功能可能受限: {e}")

@app.on_event("shutdown")
async def shutdown_event():
    if _backfill_task:
        _backfill_task.cancel()
    logger.info("Server shutting down")
    await redis_manager.close()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "app.main:app",
        host=settings.HOST,
        port=settings.PORT,
        reload=True,
        log_level="info"
    )
