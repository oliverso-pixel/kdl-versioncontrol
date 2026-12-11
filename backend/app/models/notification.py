from sqlalchemy import Column, Integer, String, DateTime, Text, Boolean, UniqueConstraint
from ..database import Base
from ..core.utils import hkt_naive_now


class MdmNotification(Base):
    __tablename__ = "mdm_notifications"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    title = Column(String(200), nullable=False)
    body = Column(Text, nullable=False)
    priority = Column(String(20), nullable=False, default="normal")  # normal | high | urgent
    channels = Column(String(30), nullable=False, default="both")  # both | app | web
    target_type = Column(String(30), nullable=False)  # all | devices | department | user
    target_value = Column(Text, nullable=True)  # None / JSON device_ids / dept_code / user_id
    target_label = Column(String(255), nullable=True)
    sender_username = Column(String(100), nullable=True)
    expires_in_hours = Column(Integer, nullable=False, default=24)
    effective_start_at = Column(DateTime, nullable=True, index=True)
    effective_end_at = Column(DateTime, nullable=True, index=True)
    is_revoked = Column(Boolean, nullable=False, default=False, index=True)
    revoked_at = Column(DateTime, nullable=True)
    revoked_by = Column(String(100), nullable=True)
    total_targets = Column(Integer, nullable=False, default=0)
    sent_online = Column(Integer, nullable=False, default=0)
    queued_offline = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=hkt_naive_now, index=True)


class MdmNotificationDelivery(Base):
    __tablename__ = "mdm_notification_deliveries"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    notification_id = Column(Integer, nullable=False, index=True)
    device_id = Column(Integer, nullable=False, index=True)
    android_id = Column(String(100), nullable=False, index=True)
    task_id = Column(String(120), nullable=False, index=True)
    status = Column(String(30), nullable=False, default="queued")  # sent | queued | delivered | failed
    error_message = Column(Text, nullable=True)
    sent_at = Column(DateTime, nullable=True)
    delivered_at = Column(DateTime, nullable=True)
    acknowledged_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=hkt_naive_now)


class MdmNotificationWebAck(Base):
    __tablename__ = "mdm_notification_web_acks"
    __table_args__ = (
        UniqueConstraint("notification_id", "user_id", name="uq_noti_web_ack_noti_user"),
    )

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    notification_id = Column(Integer, nullable=False, index=True)
    user_id = Column(Integer, nullable=False, index=True)
    username = Column(String(100), nullable=True)
    acknowledged_at = Column(DateTime, default=hkt_naive_now)
