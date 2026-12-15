from sqlalchemy import Boolean, Column, DateTime, Integer, Numeric, String, Text

from ..core.utils import get_hkt_now
from ..database import Base


class WifiApAnchor(Base):
    """企業級 Wi-Fi AP 室內錨點：將 BSSID 對應至棟別、樓層、區域、高度與預留平面座標"""

    __tablename__ = "wifi_ap_anchors"

    id = Column(Integer, primary_key=True, index=True)
    bssid = Column(String(32), unique=True, index=True, nullable=False)
    ssid = Column(String(100), nullable=True)
    ap_name = Column(String(100), nullable=True)
    building = Column(String(100), nullable=True)
    floor_code = Column(String(30), nullable=True, index=True)
    zone_name = Column(String(100), nullable=True)
    elevation_m = Column(Numeric(8, 2), nullable=True)
    pos_x = Column(Numeric(10, 3), nullable=True)
    pos_y = Column(Numeric(10, 3), nullable=True)
    notes = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True, nullable=False)
    last_seen_at = Column(DateTime, nullable=True)

    created_at = Column(DateTime, default=get_hkt_now)
    updated_at = Column(DateTime, default=get_hkt_now, onupdate=get_hkt_now)
