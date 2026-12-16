"""RBAC permission catalog, department policy resolution, caching, and FastAPI dependencies."""
from dataclasses import dataclass
import threading
import time as _time
from typing import Any, Dict, FrozenSet, Iterable, List, Optional, Tuple

from fastapi import Depends, HTTPException, status
from sqlalchemy import collate
from sqlalchemy.orm import Session

from ..database import get_db
from ..models.admin_user import AdminUser
from ..models.department import Department
from ..models.device import Device
from ..models.rbac import DepartmentRolePolicy, Role, RolePermission
from .security import verify_token

PERMISSION_CATALOG: List[Dict[str, str]] = [
    {
        "key": "dashboard.view",
        "module": "dashboard",
        "module_zh": "營運儀表板",
        "name_zh": "檢視營運儀表板",
        "description": "查看裝置狀態統計與 App 版本分佈",
    },
    {
        "key": "store.view",
        "module": "store",
        "module_zh": "企業商城",
        "name_zh": "檢視企業商城",
        "description": "瀏覽企業內部應用程式清單、頻道與版本紀錄",
    },
    {
        "key": "store.download",
        "module": "store",
        "module_zh": "企業商城",
        "name_zh": "下載商城 APK",
        "description": "下載應用程式 APK 安裝檔",
    },
    {
        "key": "store.manage",
        "module": "store",
        "module_zh": "企業商城",
        "name_zh": "管理企業商城",
        "description": "新增/編輯/刪除 App、頻道、上傳版本、強制更新與硬刪除",
    },
    {
        "key": "devices.view",
        "module": "devices",
        "module_zh": "設備監控",
        "name_zh": "檢視設備監控",
        "description": "依權限範圍瀏覽裝置狀態、電量走勢、定位軌跡與指令記錄",
    },
    {
        "key": "devices.edit",
        "module": "devices",
        "module_zh": "設備監控",
        "name_zh": "編輯與啟停用裝置",
        "description": "修改裝置部門/指派人員/IMEI/備註、啟用或停用裝置及管理 AP 錨點",
    },
    {
        "key": "devices.control",
        "module": "devices",
        "module_zh": "設備監控",
        "name_zh": "發送一般遠端控制",
        "description": "推送安裝 App、同步/修改遠端設定、鎖屏通知與一般指令",
    },
    {
        "key": "devices.screen",
        "module": "devices",
        "module_zh": "設備監控",
        "name_zh": "遠端螢幕控制",
        "description": "開啟裝置即時螢幕串流與執行觸控/按鍵/輸入操作",
    },
    {
        "key": "devices.security_ops",
        "module": "devices",
        "module_zh": "設備監控",
        "name_zh": "高風險裝置安全指令",
        "description": "遠端設定/重設/清除鎖屏密碼、切換 Wi-Fi 與執行 SQL 查詢",
    },
    {
        "key": "notifications.view",
        "module": "notifications",
        "module_zh": "訊息通知",
        "name_zh": "檢視推播通知紀錄",
        "description": "查看已發送通知歷史與送達明細",
    },
    {
        "key": "notifications.send",
        "module": "notifications",
        "module_zh": "訊息通知",
        "name_zh": "發送推播通知",
        "description": "依資料範圍向裝置或部門推送即時或排程通知",
    },
    {
        "key": "notifications.revoke",
        "module": "notifications",
        "module_zh": "訊息通知",
        "name_zh": "撤回緊急廣播/通知",
        "description": "提前結束或撤回生效中的緊急通知",
    },
    {
        "key": "wifi.view",
        "module": "wifi",
        "module_zh": "Wi-Fi 管理",
        "name_zh": "檢視 Wi-Fi 設定檔",
        "description": "查看企業 Wi-Fi 設定檔清單",
    },
    {
        "key": "wifi.manage",
        "module": "wifi",
        "module_zh": "Wi-Fi 管理",
        "name_zh": "管理與發佈 Wi-Fi",
        "description": "新增、編輯、刪除、單機測試及批次發佈 Wi-Fi 設定檔",
    },
    {
        "key": "departments.view",
        "module": "departments",
        "module_zh": "部門管理",
        "name_zh": "檢視部門清單",
        "description": "查看公司部門清單及設備/人員統計",
    },
    {
        "key": "departments.manage",
        "module": "departments",
        "module_zh": "部門管理",
        "name_zh": "管理部門",
        "description": "新增、編輯、刪除企業部門",
    },
    {
        "key": "users.view",
        "module": "users",
        "module_zh": "帳號管理",
        "name_zh": "檢視帳號清單",
        "description": "依資料範圍查看管理員與職員帳號",
    },
    {
        "key": "users.manage",
        "module": "users",
        "module_zh": "帳號管理",
        "name_zh": "管理下屬帳號",
        "description": "建立帳號、啟停用帳號、編輯角色部門與指派 App 權限（受階級與部門限制）",
    },
    {
        "key": "users.delete",
        "module": "users",
        "module_zh": "帳號管理",
        "name_zh": "刪除帳號",
        "description": "永久刪除低於自身階級的帳號",
    },
    {
        "key": "roles.manage",
        "module": "roles",
        "module_zh": "階級與權限",
        "name_zh": "管理階級與部門策略",
        "description": "新增或修改階級角色、配置權限鍵與設定部門覆寫策略",
    },
    {
        "key": "settings.view",
        "module": "settings",
        "module_zh": "系統與資料庫",
        "name_zh": "檢視系統設定",
        "description": "查看系統一般參數、安全設定、郵件與 API 金鑰清單",
    },
    {
        "key": "settings.manage",
        "module": "settings",
        "module_zh": "系統與資料庫",
        "name_zh": "修改系統設定與金鑰",
        "description": "更新系統參數、郵件 SMTP 設定與發行/撤銷 API 金鑰",
    },
    {
        "key": "database.view",
        "module": "settings",
        "module_zh": "系統與資料庫",
        "name_zh": "檢視資料庫狀態",
        "description": "查看資料表筆數與儲存空間統計",
    },
    {
        "key": "database.manage",
        "module": "settings",
        "module_zh": "系統與資料庫",
        "name_zh": "資料庫備份與維護",
        "description": "建立/下載/刪除備份、預覽及匯出資料表、清理日誌與最佳化資料表",
    },
]

ALL_PERMISSION_KEYS: FrozenSet[str] = frozenset(p["key"] for p in PERMISSION_CATALOG)

DEFAULT_ROLES: List[Dict[str, Any]] = [
    {
        "code": "superadmin",
        "name_zh": "超級管理員",
        "name_en": "Super Admin",
        "description": "擁有全系統最高權限，可管理階級角色與各部門權限覆寫策略。",
        "rank": 100,
        "data_scope": "all",
        "is_system": True,
        "permissions": sorted(ALL_PERMISSION_KEYS),
    },
    {
        "code": "admin",
        "name_zh": "系統管理員",
        "name_en": "Admin",
        "description": "跨部門管理人員，企業商城預設僅檢視與下載，並依所屬部門套用額外管理策略（如 IT 部門）。",
        "rank": 70,
        "data_scope": "all",
        "is_system": True,
        "permissions": [
            "dashboard.view",
            "store.view",
            "store.download",
            "devices.view",
            "devices.edit",
            "devices.control",
            "devices.screen",
            "notifications.view",
            "notifications.send",
            "notifications.revoke",
            "wifi.view",
            "departments.view",
            "users.view",
            "users.manage",
        ],
    },
    {
        "code": "dept_manager",
        "name_zh": "部門主管",
        "name_en": "Department Manager",
        "description": "管理所屬部門裝置與普通職員帳號（可對本部門平板執行遠端控制與鎖屏操作）。",
        "rank": 50,
        "data_scope": "department",
        "is_system": True,
        "permissions": [
            "dashboard.view",
            "store.view",
            "store.download",
            "devices.view",
            "devices.edit",
            "devices.control",
            "devices.screen",
            "devices.security_ops",
            "notifications.view",
            "notifications.send",
            "notifications.revoke",
            "users.view",
            "users.manage",
        ],
    },
    {
        "code": "staff",
        "name_zh": "普通職員",
        "name_en": "Staff",
        "description": "可檢視儀表板、瀏覽與下載企業商城 App，並唯讀查看本人綁定之裝置。",
        "rank": 10,
        "data_scope": "self",
        "is_system": True,
        "permissions": [
            "dashboard.view",
            "store.view",
            "store.download",
            "devices.view",
        ],
    },
]

DEFAULT_IT_ADMIN_ALLOW_PERMISSIONS: List[str] = [
    "store.manage",
    "wifi.manage",
    "departments.manage",
    "settings.view",
    "settings.manage",
    "devices.security_ops",
    "database.view",
]

_RBAC_CACHE_TTL = 15.0
_rbac_lock = threading.Lock()
_rbac_loaded_at: float = 0.0
_rbac_roles_by_id: Dict[int, Dict[str, Any]] = {}
_rbac_roles_by_code: Dict[str, Dict[str, Any]] = {}
_rbac_role_perms: Dict[int, FrozenSet[str]] = {}
_rbac_dept_policies: Dict[Tuple[int, int], Tuple[FrozenSet[str], FrozenSet[str]]] = {}


def invalidate_rbac_cache() -> None:
    global _rbac_loaded_at
    with _rbac_lock:
        _rbac_loaded_at = 0.0
        _rbac_roles_by_id.clear()
        _rbac_roles_by_code.clear()
        _rbac_role_perms.clear()
        _rbac_dept_policies.clear()


def _load_rbac_cache(
    db: Session,
) -> Tuple[
    Dict[int, Dict[str, Any]],
    Dict[str, Dict[str, Any]],
    Dict[int, FrozenSet[str]],
    Dict[Tuple[int, int], Tuple[FrozenSet[str], FrozenSet[str]]],
]:
    global _rbac_loaded_at, _rbac_roles_by_id, _rbac_roles_by_code, _rbac_role_perms, _rbac_dept_policies
    now_mono = _time.monotonic()
    with _rbac_lock:
        if _rbac_roles_by_id and (now_mono - _rbac_loaded_at) < _RBAC_CACHE_TTL:
            return (
                dict(_rbac_roles_by_id),
                dict(_rbac_roles_by_code),
                dict(_rbac_role_perms),
                dict(_rbac_dept_policies),
            )

    roles = db.query(Role).all()
    role_perms_rows = db.query(RolePermission).all()
    policy_rows = db.query(DepartmentRolePolicy).all()

    by_id: Dict[int, Dict[str, Any]] = {}
    by_code: Dict[str, Dict[str, Any]] = {}
    for r in roles:
        info = {
            "id": r.id,
            "code": r.code,
            "name_zh": r.name_zh,
            "name_en": r.name_en,
            "rank": int(r.rank or 0),
            "data_scope": r.data_scope or "self",
            "is_system": bool(r.is_system),
            "is_active": bool(r.is_active),
        }
        by_id[r.id] = info
        by_code[str(r.code).lower()] = info

    perms_map: Dict[int, set] = {r.id: set() for r in roles}
    for rp in role_perms_rows:
        if rp.permission_key in ALL_PERMISSION_KEYS:
            perms_map.setdefault(rp.role_id, set()).add(rp.permission_key)
    frozen_perms = {rid: frozenset(keys) for rid, keys in perms_map.items()}

    pol_temp: Dict[Tuple[int, int], List[set]] = {}
    for p in policy_rows:
        if p.permission_key not in ALL_PERMISSION_KEYS:
            continue
        bucket = pol_temp.setdefault((p.dept_id, p.role_id), [set(), set()])
        eff = (p.effect or "").lower()
        if eff == "allow":
            bucket[0].add(p.permission_key)
        elif eff == "deny":
            bucket[1].add(p.permission_key)
    frozen_policies = {
        k: (frozenset(v[0]), frozenset(v[1])) for k, v in pol_temp.items()
    }

    with _rbac_lock:
        _rbac_roles_by_id = by_id
        _rbac_roles_by_code = by_code
        _rbac_role_perms = frozen_perms
        _rbac_dept_policies = frozen_policies
        _rbac_loaded_at = _time.monotonic()
        return dict(by_id), dict(by_code), dict(frozen_perms), dict(frozen_policies)


def sync_legacy_role_fields(user: AdminUser, role: Role) -> None:
    """Keep `is_superuser` and `permission_level` aligned for backward compatibility."""
    user.role_id = role.id
    user.is_superuser = (role.code == "superadmin")
    rank = int(role.rank or 0)
    if rank >= 70:
        user.permission_level = 3
    elif rank >= 40:
        user.permission_level = 2
    else:
        user.permission_level = 1


def seed_rbac_defaults(db: Session) -> None:
    """Idempotently seed built-in roles, IT admin policies, and backfill existing users."""
    role_by_code: Dict[str, Role] = {}
    for spec in DEFAULT_ROLES:
        role = db.query(Role).filter(Role.code == spec["code"]).first()
        is_new = False
        if not role:
            role = Role(
                code=spec["code"],
                name_zh=spec["name_zh"],
                name_en=spec["name_en"],
                description=spec["description"],
                rank=spec["rank"],
                data_scope=spec["data_scope"],
                is_system=spec["is_system"],
                is_active=True,
            )
            db.add(role)
            db.flush()
            is_new = True
        role_by_code[spec["code"]] = role

        if is_new:
            for perm_key in spec["permissions"]:
                db.add(RolePermission(role_id=role.id, permission_key=perm_key))
            db.flush()

    super_role = role_by_code.get("superadmin")
    if super_role:
        existing_super_perms = {
            rp.permission_key
            for rp in db.query(RolePermission).filter(RolePermission.role_id == super_role.id).all()
        }
        for perm_key in ALL_PERMISSION_KEYS - existing_super_perms:
            db.add(RolePermission(role_id=super_role.id, permission_key=perm_key))

    admin_role = role_by_code.get("admin")
    it_dept = db.query(Department).filter(
        collate(Department.dept_code, "utf8mb4_unicode_ci") == "IT"
    ).first()
    if it_dept and admin_role:
        existing_it_policies = db.query(DepartmentRolePolicy).filter(
            DepartmentRolePolicy.dept_id == it_dept.dept_id,
            DepartmentRolePolicy.role_id == admin_role.id,
        ).count()
        if existing_it_policies == 0:
            for perm_key in DEFAULT_IT_ADMIN_ALLOW_PERMISSIONS:
                db.add(
                    DepartmentRolePolicy(
                        dept_id=it_dept.dept_id,
                        role_id=admin_role.id,
                        permission_key=perm_key,
                        effect="allow",
                    )
                )

    dept_by_code = {str(d.dept_code).strip().upper(): d for d in db.query(Department).all() if d.dept_code}
    dept_by_id = {d.dept_id: d for d in dept_by_code.values()}

    for u in db.query(AdminUser).all():
        if u.dept_id is None and u.department_code:
            matched_dept = dept_by_code.get(str(u.department_code).strip().upper())
            if matched_dept:
                u.dept_id = matched_dept.dept_id
                u.department_code = matched_dept.dept_code
        elif u.dept_id is not None and not u.department_code:
            matched_dept = dept_by_id.get(u.dept_id)
            if matched_dept:
                u.department_code = matched_dept.dept_code

        if u.role_id is None:
            if bool(getattr(u, "is_superuser", False)):
                target_code = "superadmin"
            else:
                try:
                    lvl = int(getattr(u, "permission_level", 1) or 1)
                except (TypeError, ValueError):
                    lvl = 1
                if lvl >= 3:
                    target_code = "admin"
                elif lvl == 2:
                    target_code = "dept_manager"
                else:
                    target_code = "staff"
            matched_role = role_by_code.get(target_code)
            if matched_role:
                sync_legacy_role_fields(u, matched_role)

    db.commit()
    invalidate_rbac_cache()


@dataclass
class UserAccess:
    user_id: Optional[int]
    username: str
    display_name: str
    is_superuser: bool
    is_api_key: bool
    role_id: Optional[int]
    role_code: str
    role_name_zh: str
    rank: int
    data_scope: str
    dept_id: Optional[int]
    department_code: Optional[str]
    department_name_zh: Optional[str]
    permissions: FrozenSet[str]

    def has_permission(self, key: str) -> bool:
        if self.is_superuser or self.is_api_key or self.role_code == "superadmin":
            return True
        return key in self.permissions

    def has_any_permission(self, keys: Iterable[str]) -> bool:
        if self.is_superuser or self.is_api_key or self.role_code == "superadmin":
            return True
        return any(k in self.permissions for k in keys)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "user_id": self.user_id,
            "username": self.username,
            "display_name": self.display_name,
            "is_superuser": self.is_superuser,
            "is_api_key": self.is_api_key,
            "role_id": self.role_id,
            "role_code": self.role_code,
            "role_name_zh": self.role_name_zh,
            "role_rank": self.rank,
            "data_scope": self.data_scope,
            "dept_id": self.dept_id,
            "department_code": self.department_code,
            "department_name_zh": self.department_name_zh,
            "permissions": sorted(self.permissions),
        }


def resolve_user_access(db: Session, token_payload: dict) -> UserAccess:
    """Resolve effective role, department, data_scope, and permissions for a token."""
    if token_payload.get("api_key") and not token_payload.get("user_id") and not token_payload.get("sub"):
        return UserAccess(
            user_id=None,
            username="api_key",
            display_name="API Key",
            is_superuser=True,
            is_api_key=True,
            role_id=None,
            role_code="superadmin",
            role_name_zh="API Key",
            rank=100,
            data_scope="all",
            dept_id=None,
            department_code=None,
            department_name_zh=None,
            permissions=ALL_PERMISSION_KEYS,
        )

    uid = token_payload.get("user_id")
    username = token_payload.get("sub")
    user = None
    if uid is not None:
        user = db.query(AdminUser).filter(AdminUser.id == uid).first()
    if user is None and username:
        user = db.query(AdminUser).filter(AdminUser.username == str(username)).first()

    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="找不到對應的使用者帳號，請重新登入",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="此帳號已被停用",
        )

    roles_by_id, roles_by_code, role_perms_map, policies_map = _load_rbac_cache(db)
    if not roles_by_id:
        seed_rbac_defaults(db)
        roles_by_id, roles_by_code, role_perms_map, policies_map = _load_rbac_cache(db)

    role_info = roles_by_id.get(user.role_id) if user.role_id is not None else None
    if not role_info:
        if bool(getattr(user, "is_superuser", False)):
            fallback_code = "superadmin"
        else:
            lvl = int(getattr(user, "permission_level", 1) or 1)
            fallback_code = "admin" if lvl >= 3 else ("dept_manager" if lvl == 2 else "staff")
        role_info = roles_by_code.get(fallback_code)

    is_super = bool(getattr(user, "is_superuser", False)) or bool(
        role_info and role_info.get("code") == "superadmin"
    )

    dept = None
    if getattr(user, "dept_id", None) is not None:
        dept = db.query(Department).filter(Department.dept_id == user.dept_id).first()
    if dept is None and getattr(user, "department_code", None):
        dept = db.query(Department).filter(
            collate(Department.dept_code, "utf8mb4_unicode_ci")
            == collate(user.department_code, "utf8mb4_unicode_ci")
        ).first()

    resolved_dept_id = dept.dept_id if dept else getattr(user, "dept_id", None)
    resolved_dept_code = dept.dept_code if dept else getattr(user, "department_code", None)
    resolved_dept_name_zh = dept.dept_name_zh if dept else None

    if is_super:
        effective_perms = ALL_PERMISSION_KEYS
    elif role_info:
        base_perms = set(role_perms_map.get(role_info["id"], frozenset()))
        if resolved_dept_id is not None:
            allows, denies = policies_map.get(
                (resolved_dept_id, role_info["id"]), (frozenset(), frozenset())
            )
            base_perms = (base_perms | set(allows)) - set(denies)
        effective_perms = frozenset(base_perms)
    else:
        effective_perms = frozenset({"dashboard.view"})

    display_name = (getattr(user, "display_name", None) or "").strip() or str(user.username)
    return UserAccess(
        user_id=user.id,
        username=str(user.username),
        display_name=display_name,
        is_superuser=is_super,
        is_api_key=False,
        role_id=role_info["id"] if role_info else None,
        role_code=role_info["code"] if role_info else ("superadmin" if is_super else "staff"),
        role_name_zh=role_info["name_zh"] if role_info else ("超級管理員" if is_super else "普通職員"),
        rank=100 if is_super else int(role_info["rank"] if role_info else 10),
        data_scope="all" if is_super else str(role_info["data_scope"] if role_info else "self"),
        dept_id=resolved_dept_id,
        department_code=resolved_dept_code,
        department_name_zh=resolved_dept_name_zh,
        permissions=effective_perms,
    )


def require_permission(*required_keys: str, require_all: bool = False):
    """FastAPI dependency enforcing one or all of `required_keys` and returning `UserAccess`."""

    def _dependency(
        db: Session = Depends(get_db),
        token_payload: dict = Depends(verify_token),
    ) -> UserAccess:
        access = resolve_user_access(db, token_payload)
        if access.is_superuser or access.is_api_key or access.role_code == "superadmin":
            return access
        if not required_keys:
            return access
        if require_all:
            ok = all(k in access.permissions for k in required_keys)
        else:
            ok = any(k in access.permissions for k in required_keys)
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="權限不足，您無法執行此操作或存取此功能",
            )
        return access

    return _dependency


def can_access_device(access: UserAccess, device: Device) -> bool:
    if access.is_superuser or access.is_api_key or access.data_scope == "all":
        return True
    if access.data_scope == "department":
        if not access.department_code or not device.department_code:
            return False
        return access.department_code.strip().lower() == device.department_code.strip().lower()
    return access.user_id is not None and device.assigned_user_id == access.user_id


def filter_devices_query(query, access: UserAccess):
    if access.is_superuser or access.is_api_key or access.data_scope == "all":
        return query
    if access.data_scope == "department":
        if not access.department_code:
            return query.filter(Device.id == -1)
        return query.filter(
            collate(Device.department_code, "utf8mb4_unicode_ci") == access.department_code
        )
    if access.user_id is None:
        return query.filter(Device.id == -1)
    return query.filter(Device.assigned_user_id == access.user_id)


def require_device_access(access: UserAccess, device: Device) -> None:
    if not can_access_device(access, device):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="權限不足，您無權存取此部門或他人的裝置",
        )
