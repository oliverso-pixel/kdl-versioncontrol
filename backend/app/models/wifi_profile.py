from sqlalchemy import Boolean, Column, DateTime, Integer, String, Text

from ..core.utils import get_hkt_now
from ..database import Base


class WifiProfile(Base):
    """企業 Wi-Fi 設定檔（密碼以對稱加密存於 password_enc），支援單機測試與批次派送"""

    __tablename__ = "wifi_profiles"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    ssid = Column(String(64), nullable=False, index=True)
    security_type = Column(String(20), nullable=False, default="WPA2")  # WPA2 | OPEN
    password_enc = Column(Text, nullable=True)
    description = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)

    # 測試驗證狀態：untested | testing | passed | failed
    test_status = Column(String(20), default="untested", nullable=False)
    last_test_device_id = Column(String(100), nullable=True)
    last_test_task_id = Column(String(100), nullable=True, index=True)
    last_test_at = Column(DateTime, nullable=True)
    last_test_message = Column(Text, nullable=True)
    updated_by = Column(String(100), nullable=True)

    created_at = Column(DateTime, default=get_hkt_now)
    updated_at = Column(DateTime, default=get_hkt_now, onupdate=get_hkt_now)
