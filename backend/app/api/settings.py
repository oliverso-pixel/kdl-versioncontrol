from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import and_
from typing import List
from datetime import datetime, timedelta
import re
from ..database import get_db
from ..models import SystemSetting, ApiKey
from ..schemas.system_setting import SystemSetting as SystemSettingSchema, SystemSettingUpdate
from ..schemas.api_key import ApiKey as ApiKeySchema, ApiKeyCreate
from ..core.security import verify_token, generate_api_key
from ..core.utils import get_hkt_now, hkt_naive_now
from ..core.system_settings import get_api_key_expiry_days, invalidate_settings_cache
import logging

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/admin", tags=["System Settings"])

@router.get("/settings", response_model=dict)
async def get_system_settings(
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token)
):
    """Get all system settings"""
    settings = db.query(SystemSetting).all()
    
    # Convert to dictionary grouped by category
    settings_dict = {}
    for setting in settings:
        if setting.category not in settings_dict:
            settings_dict[setting.category] = {}
        settings_dict[setting.category][setting.key] = setting.value
    
    return settings_dict

_HHMM_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
_INT_SETTING_BOUNDS = {
    ("general", "max_file_size"): (1, 5000, "最大檔案大小 (MB)"),
    ("security", "api_key_expiry"): (0, 3650, "API 金鑰過期天數"),
    ("security", "max_login_attempts"): (1, 50, "最大登入嘗試次數"),
    ("security", "session_timeout"): (5, 43200, "會話超時時間 (分鐘)"),
}


@router.put("/settings")
async def update_system_settings(
    settings_data: dict,
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token)
):
    """Update system settings"""
    if not isinstance(settings_data, dict):
        raise HTTPException(status_code=422, detail="Invalid settings payload")

    for category, settings_map in settings_data.items():
        if not isinstance(settings_map, dict):
            continue
        for key, value in settings_map.items():
            str_val = "" if value is None else str(value).strip()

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

# API Key Management
@router.get("/api-keys", response_model=List[ApiKeySchema])
async def list_api_keys(
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token)
):
    """List all API keys"""
    keys = db.query(ApiKey).order_by(ApiKey.created_at.desc()).all()
    return keys

@router.post("/api-keys", response_model=dict)
async def create_api_key(
    key_data: ApiKeyCreate,
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token)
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
    token_payload: dict = Depends(verify_token)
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