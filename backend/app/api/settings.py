from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import and_
from typing import List, Optional
from datetime import datetime, timedelta
import re
from ..database import get_db
from ..models import SystemSetting, ApiKey
from ..schemas.system_setting import SystemSetting as SystemSettingSchema, SystemSettingUpdate
from ..schemas.api_key import ApiKey as ApiKeySchema, ApiKeyCreate
from ..core.security import verify_token, generate_api_key
from ..core.rbac import UserAccess, require_permission
from ..core.utils import get_hkt_now, hkt_naive_now
from ..core.system_settings import get_api_key_expiry_days, get_system_name, invalidate_settings_cache
from ..core.email_service import DEFAULT_EMAIL_CONFIG, send_email
import logging

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/admin", tags=["System Settings"])

@router.get("/settings", response_model=dict)
async def get_system_settings(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("settings.view", "settings.manage")),
):
    """Get all system settings (with email secrets masked)."""
    settings = db.query(SystemSetting).all()

    settings_dict = {}
    for setting in settings:
        if setting.category not in settings_dict:
            settings_dict[setting.category] = {}
        settings_dict[setting.category][setting.key] = setting.value

    email_map = settings_dict.setdefault("email", {})
    for key in (
        "provider",
        "smtp_server",
        "smtp_port",
        "smtp_use_tls",
        "smtp_username",
        "sender_email",
        "sender_name",
        "reset_base_url",
    ):
        if key not in email_map or email_map[key] is None:
            default_val = DEFAULT_EMAIL_CONFIG[key]
            email_map[key] = (
                "true" if default_val is True else ("false" if default_val is False else str(default_val))
            )

    has_smtp_pw = bool((email_map.get("smtp_password") or "").strip())
    has_mt_token = bool((email_map.get("mailtrap_api_token") or "").strip())
    email_map["smtp_password"] = ""
    email_map["smtp_password_set"] = has_smtp_pw
    email_map["mailtrap_api_token"] = ""
    email_map["mailtrap_api_token_set"] = has_mt_token

    return settings_dict


_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_EMAIL_SECRET_KEYS = {"smtp_password", "mailtrap_api_token"}
_EMAIL_READONLY_FLAGS = {"smtp_password_set", "mailtrap_api_token_set"}
_INT_SETTING_BOUNDS = {
    ("general", "max_file_size"): (1, 5000, "最大檔案大小 (MB)"),
    ("security", "api_key_expiry"): (0, 3650, "API 金鑰過期天數"),
    ("security", "max_login_attempts"): (1, 50, "最大登入嘗試次數"),
    ("security", "session_timeout"): (5, 43200, "會話超時時間 (分鐘)"),
    ("email", "smtp_port"): (1, 65535, "SMTP 連接埠"),
}


class EmailTestRequest(BaseModel):
    to_email: str
    config: Optional[dict] = None


@router.put("/settings")
async def update_system_settings(
    settings_data: dict,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("settings.manage")),
):
    """Update system settings"""
    if not isinstance(settings_data, dict):
        raise HTTPException(status_code=422, detail="Invalid settings payload")

    for category, settings_map in settings_data.items():
        if not isinstance(settings_map, dict):
            continue
        for key, value in settings_map.items():
            if category == "email" and key in _EMAIL_READONLY_FLAGS:
                continue

            str_val = "" if value is None else str(value).strip()

            if category == "email" and key in _EMAIL_SECRET_KEYS and str_val == "":
                # 留空代表保留現有密碼 / Token
                continue

            if category == "email":
                if key == "provider":
                    str_val = str_val.lower()
                    if str_val not in ("mailtrap_api", "smtp"):
                        raise HTTPException(status_code=422, detail="郵件提供者必須為 mailtrap_api 或 smtp")
                elif key == "smtp_use_tls":
                    str_val = "true" if str_val.lower() in ("true", "1", "yes", "on") else "false"
                elif key == "sender_email" and str_val and not _EMAIL_RE.match(str_val):
                    raise HTTPException(status_code=422, detail="寄件者信箱格式不正確")

            if category == "mssql_sync" and key in ("sleep_start", "sleep_end"):
                if not _HHMM_RE.match(str_val):
                    raise HTTPException(
                        status_code=422,
                        detail=f"MSSQL 同步時間格式錯誤 ({key}): 請輸入 24 小時制 HH:MM (例如 00:00)",
                    )

            bounds = _INT_SETTING_BOUNDS.get((category, key))
            if bounds is not None:
                min_v, max_v, label = bounds
                try:
                    num = int(float(str_val))
                except (TypeError, ValueError):
                    raise HTTPException(status_code=422, detail=f"{label} 必須為整數")
                if num < min_v or num > max_v:
                    raise HTTPException(status_code=422, detail=f"{label} 須介於 {min_v} 至 {max_v} 之間")
                str_val = str(num)

            setting = db.query(SystemSetting).filter(
                and_(
                    SystemSetting.category == category,
                    SystemSetting.key == key
                )
            ).first()

            if setting:
                setting.value = str_val
                setting.updated_at = get_hkt_now()
            else:
                setting = SystemSetting(
                    category=category,
                    key=key,
                    value=str_val
                )
                db.add(setting)

    db.commit()
    invalidate_settings_cache()
    logger.info("System settings updated and cache invalidated")

    return {"message": "Settings updated successfully"}


@router.post("/settings/email/test")
async def test_email_settings(
    payload: EmailTestRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("settings.manage")),
):
    """使用目前資料庫或表單傳入的暫存設定發送一封測試郵件"""
    to_email = (payload.to_email or "").strip()
    if not to_email or not _EMAIL_RE.match(to_email):
        raise HTTPException(status_code=422, detail="請輸入有效的測試收件信箱")

    system_name = get_system_name(db)
    now_str = get_hkt_now().strftime("%Y-%m-%d %H:%M:%S HKT")
    html_body = f"""
    <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 520px; padding: 24px; border: 1px solid #e2e8f0; border-radius: 10px; color: #1e293b; background-color: #ffffff;">
      <h3 style="color: #4f46e5; margin-top: 0;">[{system_name}] 郵件伺服器連線測試</h3>
      <p style="font-size: 14px; line-height: 1.6;">
        如果您收到這封信件，表示系統的郵件發送設定已驗證成功，可正常用於忘記密碼通知等系統郵件。
      </p>
      <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">
        發送時間：{now_str}
      </p>
    </div>
    """

    try:
        result = send_email(
            db,
            to_email=to_email,
            subject=f"[{system_name}] 郵件連線測試成功",
            html_content=html_body,
            category="Email Test",
            overrides=payload.config,
        )
        return {
            "status": "success",
            "detail": f"測試郵件已成功發送至 {to_email}",
            "provider": result.get("provider"),
        }
    except Exception as exc:
        logger.warning(f"測試郵件發送失敗: {exc}")
        raise HTTPException(status_code=400, detail=f"測試郵件發送失敗：{str(exc)}")

# API Key Management
@router.get("/api-keys", response_model=List[ApiKeySchema])
async def list_api_keys(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("settings.view", "settings.manage")),
):
    """List all API keys"""
    keys = db.query(ApiKey).order_by(ApiKey.created_at.desc()).all()
    return keys

@router.post("/api-keys", response_model=dict)
async def create_api_key(
    key_data: ApiKeyCreate,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("settings.manage")),
):
    """Create new API key"""
    
    # Generate unique key
    api_key_value = generate_api_key()
    expires_at = key_data.expires_at
    if expires_at is None:
        expiry_days = get_api_key_expiry_days(db)
        if expiry_days > 0:
            expires_at = hkt_naive_now() + timedelta(days=expiry_days)

    api_key = ApiKey(
        name=key_data.name,
        key=api_key_value,
        description=key_data.description,
        expires_at=expires_at
    )
    
    db.add(api_key)
    db.commit()
    db.refresh(api_key)
    
    logger.info(f"Created API key: {api_key.name}")
    
    # Return the key only once
    return {
        "id": api_key.id,
        "name": api_key.name,
        "key": api_key_value,
        "message": "Save this key securely. It will not be shown again."
    }

@router.post("/api-keys/{key_id}/revoke")
async def revoke_api_key(
    key_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("settings.manage")),
):
    """Revoke API key"""
    
    api_key = db.query(ApiKey).filter(ApiKey.id == key_id).first()
    
    if not api_key:
        raise HTTPException(
            status_code=404,
            detail="API key not found"
        )
    
    api_key.is_active = False
    api_key.revoked_at = get_hkt_now()
    db.commit()
    
    logger.info(f"Revoked API key: {api_key.name}")
    
    return {"message": "API key revoked successfully"}