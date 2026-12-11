from pydantic import BaseModel
from datetime import datetime
from typing import Optional, Dict

class DeviceBase(BaseModel):
    android_id: str
    device_model: Optional[str] = None
    os_version: Optional[str] = None
    app_version: Optional[str] = None

class DeviceInfo(DeviceBase):
    additional_info: Optional[Dict] = None

class DeviceCreate(DeviceBase):
    additional_info: Optional[Dict] = None
    notes: Optional[str] = None
    department_code: Optional[str] = None
    assigned_user_id: Optional[int] = None
    imei: Optional[str] = None
    serial_number: Optional[str] = None

class DeviceUpdate(BaseModel):
    device_model: Optional[str] = None
    os_version: Optional[str] = None
    app_version: Optional[str] = None
    additional_info: Optional[Dict] = None
    notes: Optional[str] = None
    department_code: Optional[str] = None
    assigned_user_id: Optional[int] = None
    imei: Optional[str] = None
    serial_number: Optional[str] = None
    is_active: Optional[bool] = None

class Device(DeviceBase):
    id: int
    last_check_time: datetime
    additional_info: Optional[str] = None
    notes: Optional[str] = None
    department_code: Optional[str] = None
    assigned_user_id: Optional[int] = None
    imei: Optional[str] = None
    serial_number: Optional[str] = None
    is_active: bool
    device_api_key: Optional[str] = None
    is_online: Optional[bool] = False
    battery_level: Optional[int] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    route: Optional[str] = None
    altitude: Optional[float] = None
    address: Optional[str] = None
    satellites: Optional[int] = None
    gps_time: Optional[datetime] = None
    boot_time: Optional[datetime] = None
    location_source: Optional[str] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    
    class Config:
        from_attributes = True

class DeviceWithLogs(Device):
    recent_logs: Optional[list] = []
    total_checks: int = 0
    last_version: Optional[str] = None
    installed_apps: Optional[list] = []