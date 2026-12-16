from sqlalchemy import Boolean, Column, DateTime, Integer, String, Text, UniqueConstraint

from ..core.utils import get_hkt_now
from ..database import Base


class Role(Base):
    __tablename__ = "roles"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    code = Column(String(50), unique=True, nullable=False, index=True)
    name_zh = Column(String(100), nullable=False)
    name_en = Column(String(100), nullable=True)
    description = Column(Text, nullable=True)
    rank = Column(Integer, default=10, nullable=False)
    data_scope = Column(String(20), default="self", nullable=False)  # all | department | self
    is_system = Column(Boolean, default=False, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime, default=get_hkt_now)
    updated_at = Column(DateTime, default=get_hkt_now, onupdate=get_hkt_now)


class RolePermission(Base):
    __tablename__ = "role_permissions"
    __table_args__ = (UniqueConstraint("role_id", "permission_key", name="uq_role_perm"),)

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    role_id = Column(Integer, index=True, nullable=False)
    permission_key = Column(String(100), nullable=False)


class DepartmentRolePolicy(Base):
    __tablename__ = "department_role_policies"
    __table_args__ = (
        UniqueConstraint("dept_id", "role_id", "permission_key", name="uq_dept_role_perm"),
    )

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    dept_id = Column(Integer, index=True, nullable=False)
    role_id = Column(Integer, index=True, nullable=False)
    permission_key = Column(String(100), nullable=False)
    effect = Column(String(10), nullable=False)  # allow | deny
    created_at = Column(DateTime, default=get_hkt_now)
    updated_at = Column(DateTime, default=get_hkt_now, onupdate=get_hkt_now)
