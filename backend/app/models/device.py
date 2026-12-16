from sqlalchemy import Column, Integer, String, DateTime, Text, Boolean, Numeric, JSON
from sqlalchemy.orm import relationship
from datetime import datetime
from ..database import Base
from ..core.utils import get_hkt_now

class Device(Base):
    __tablename__ = "devices"
    
    id = Column(Integer, primary_key=True, index=True)
    android_id = Column(String(100), unique=True, index=True, nullable=False)
    imei = Column(String(100), nullable=True)
    serial_number = Column(String(100), nullable=True)

    hardware_id = Column(String(100), unique=True, nullable=True)

    device_api_key = Column(String(100), unique=True, nullable=True)

    device_model = Column(String(200))
    os_version = Column(String(50))
    app_signature = Column(JSON, nullable=True)
    last_check_time = Column(DateTime, default=get_hkt_now)
    additional_info = Column(Text)  # JSON field for extra data
    notes = Column(Text)  # Admin notes
    department_code = Column(String(50), nullable=True, index=True)
    assigned_user_id = Column(Integer, nullable=True, index=True)
    is_active = Column(Boolean, default=True)

    is_online = Column(Boolean, default=False)
    battery_level = Column(Integer, nullable=True)
    is_charging = Column(Boolean, nullable=True)
    charging_type = Column(String(20), nullable=True)
    latitude = Column(Numeric(10, 8), nullable=True)
    longitude = Column(Numeric(11, 8), nullable=True)

    route = Column(String(100), nullable=True)
    altitude = Column(Numeric(10, 2), nullable=True)
    address = Column(Text, nullable=True)
    satellites = Column(Integer, nullable=True)
    gps_time = Column(DateTime, nullable=True)
    boot_time = Column(DateTime, nullable=True)          # 裝置開機時間
    location_source = Column(String(20), nullable=True)  # fused / gps / network / passive

    # 工廠室內 Wi-Fi 定位欄位（樓層 / 高度 / 區域 / 預留平面座標）
    wifi_bssid = Column(String(32), nullable=True)
    wifi_rssi = Column(Integer, nullable=True)
    wifi_frequency = Column(Integer, nullable=True)
    indoor_building = Column(String(100), nullable=True)
    indoor_floor = Column(String(30), nullable=True)
    indoor_zone = Column(String(100), nullable=True)
    indoor_elevation_m = Column(Numeric(8, 2), nullable=True)
    indoor_x = Column(Numeric(10, 3), nullable=True)
    indoor_y = Column(Numeric(10, 3), nullable=True)
    indoor_updated_at = Column(DateTime, nullable=True)

    created_at = Column(DateTime, default=get_hkt_now)
    updated_at = Column(DateTime, default=get_hkt_now, onupdate=get_hkt_now)
    
    update_logs = relationship("UpdateLog", back_populates="device")