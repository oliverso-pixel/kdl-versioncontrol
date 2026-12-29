from fastapi import APIRouter, Depends, HTTPException, status, Query, Body
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import collate
from typing import List, Optional
from collections import Counter
import bcrypt
import re
from ...database import get_db
from ...core.rbac import (
    UserAccess,
    invalidate_rbac_cache,
    require_permission,
    resolve_user_access,
    sync_legacy_role_fields,
)
from ...core.security import verify_token, hash_password
from ...models.admin_user import AdminUser
from .auth import FAILED_LOGIN_CACHE
from ...models.department import Department
from ...models.device import Device
from ...models.rbac import DepartmentRolePolicy, Role
import json

_EMAIL_FORMAT_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _user_display_name(u: AdminUser) -> str:
    return (getattr(u, "display_name", None) or "").strip() or str(u.username)


def _resolve_current_user(db: Session, token: dict) -> AdminUser:
    uid = token.get("user_id")
    username = token.get("sub")
    user = None
    if uid is not None:
        user = db.query(AdminUser).filter(AdminUser.id == uid).first()
    if user is None and username:
        user = db.query(AdminUser).filter(AdminUser.username == str(username)).first()
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="找不到目前登入帳號")
    return user


class SelfProfileUpdate(BaseModel):
    display_name: Optional[str] = None
    email: Optional[str] = None


class SelfPasswordChange(BaseModel):
    current_password: str
    new_password: str


class UserRoleDeptUpdate(BaseModel):
    role_id: Optional[int] = None
    dept_id: Optional[int] = None
    display_name: Optional[str] = None

router = APIRouter(tags=["Users V2"])

class DepartmentResponse(BaseModel):
    dept_id: int
    dept_code: str
    dept_name_zh: str
    dept_name_en: str

    class Config:
        from_attributes = True


class DepartmentCreate(BaseModel):
    dept_code: str
    dept_name_zh: str
    dept_name_en: str


class DepartmentUpdate(BaseModel):
    dept_code: Optional[str] = None
    dept_name_zh: Optional[str] = None
    dept_name_en: Optional[str] = None


def _get_user_rank(u: AdminUser, roles_by_id: dict) -> int:
    if bool(getattr(u, "is_superuser", False)):
        return 100
    r = roles_by_id.get(getattr(u, "role_id", None))
    if r:
        return int(r.rank or 0)
    lvl = int(getattr(u, "permission_level", 1) or 1)
    return 70 if lvl >= 3 else (50 if lvl == 2 else 10)


def _check_manage_target_user(access: UserAccess, target_user: AdminUser, roles_by_id: dict) -> None:
    if access.is_superuser or access.role_code == "superadmin":
        return
    if access.data_scope == "department":
        target_dept_id = getattr(target_user, "dept_id", None)
        target_dept_code = (getattr(target_user, "department_code", None) or "").strip().lower()
        my_dept_code = (access.department_code or "").strip().lower()
        same_dept = (
            (access.dept_id is not None and target_dept_id == access.dept_id)
            or (my_dept_code and target_dept_code == my_dept_code)
        )
        if not same_dept:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="權限不足，您僅能管理所屬部門的帳號",
            )
    elif access.data_scope == "self" and target_user.id != access.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="權限不足")

    target_rank = _get_user_rank(target_user, roles_by_id)
    if target_rank >= access.rank:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="權限不足，您無法變更同等或更高階級使用者的狀態與權限",
        )


@router.get("/admin/users")
async def get_users(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.view")),
):
    query = db.query(AdminUser)
    if not access.is_superuser and access.data_scope == "department":
        if access.dept_id is not None and access.department_code:
            query = query.filter(
                (AdminUser.dept_id == access.dept_id)
                | (collate(AdminUser.department_code, "utf8mb4_unicode_ci") == access.department_code)
            )
        elif access.dept_id is not None:
            query = query.filter(AdminUser.dept_id == access.dept_id)
        elif access.department_code:
            query = query.filter(
                collate(AdminUser.department_code, "utf8mb4_unicode_ci") == access.department_code
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="您的帳號未配置部門，無法查詢人員清單。",
            )
    elif not access.is_superuser and access.data_scope == "self":
        query = query.filter(AdminUser.id == access.user_id)

    users_list = query.order_by(AdminUser.id.asc()).all()
    all_depts = db.query(Department).all()
    dept_by_id = {d.dept_id: d for d in all_depts}
    dept_by_code = {str(d.dept_code).strip().upper(): d for d in all_depts if d.dept_code}
    roles_by_id = {r.id: r for r in db.query(Role).all()}
    roles_by_code = {r.code: r for r in roles_by_id.values()}

    result = []
    for u in users_list:
        raw_app_id = getattr(u, "app_id", None)
        parsed_app_ids = []
        if raw_app_id:
            try:
                parsed_app_ids = json.loads(raw_app_id) if isinstance(raw_app_id, str) and raw_app_id.startswith("[") else raw_app_id
                if not isinstance(parsed_app_ids, list):
                    parsed_app_ids = [parsed_app_ids] if parsed_app_ids else []
            except Exception:
                parsed_app_ids = [raw_app_id] if raw_app_id else []

        dept = dept_by_id.get(getattr(u, "dept_id", None))
        if not dept and u.department_code:
            dept = dept_by_code.get(str(u.department_code).strip().upper())

        role = roles_by_id.get(getattr(u, "role_id", None))
        is_super = bool(getattr(u, "is_superuser", False)) or bool(role and role.code == "superadmin")
        perm_level = getattr(u, "permission_level", 1)
        if not role:
            fallback_code = "superadmin" if is_super else ("admin" if int(perm_level or 1) >= 3 else ("dept_manager" if int(perm_level or 1) == 2 else "staff"))
            role = roles_by_code.get(fallback_code)

        result.append({
            "id": u.id,
            "username": u.username,
            "display_name": _user_display_name(u),
            "email": u.email,
            "is_active": u.is_active,
            "is_superuser": is_super,
            "last_login": u.last_login,
            "app_id": parsed_app_ids,
            "app_id_is_null": (raw_app_id is None),
            "permission_level": perm_level,
            "is_normal_user": (perm_level == 0) and not is_super,
            "dept_id": dept.dept_id if dept else getattr(u, "dept_id", None),
            "department_code": dept.dept_code if dept else u.department_code,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "department_name_en": dept.dept_name_en if dept else None,
            "role_id": role.id if role else None,
            "role_code": role.code if role else ("superadmin" if is_super else "staff"),
            "role_name_zh": role.name_zh if role else ("超級管理員" if is_super else "普通職員"),
            "role_rank": int(role.rank) if role else (100 if is_super else 10),
            "data_scope": role.data_scope if role else ("all" if is_super else "self"),
        })

    return result

@router.get("/admin/assignable-users")
async def get_assignable_users(
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token)
):
    """取得可綁定至裝置的系統帳號清單及名下啟用裝置數（供設備指派與通知推送使用）。"""
    access = resolve_user_access(db, token)
    q = db.query(AdminUser).filter(AdminUser.is_active == True)
    if not access.is_superuser and access.data_scope == "department":
        if access.dept_id is not None:
            q = q.filter(AdminUser.dept_id == access.dept_id)
        elif access.department_code:
            q = q.filter(AdminUser.department_code == access.department_code)
    elif not access.is_superuser and access.data_scope == "self":
        q = q.filter(AdminUser.id == access.user_id)

    users = q.order_by(AdminUser.username.asc()).all()
    all_depts = db.query(Department).all()
    dept_by_id = {d.dept_id: d for d in all_depts}
    dept_by_code = {d.dept_code: d for d in all_depts}
    device_counts = Counter(
        uid for (uid,) in db.query(Device.assigned_user_id).filter(
            Device.is_active == True,
            Device.assigned_user_id.isnot(None)
        ).all() if uid is not None
    )
    out = []
    for u in users:
        dept = dept_by_id.get(getattr(u, "dept_id", None)) or dept_by_code.get(u.department_code)
        out.append({
            "id": u.id,
            "username": u.username,
            "display_name": _user_display_name(u),
            "email": u.email,
            "dept_id": dept.dept_id if dept else getattr(u, "dept_id", None),
            "department_code": dept.dept_code if dept else u.department_code,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "is_active": bool(u.is_active),
            "device_count": device_counts.get(u.id, 0),
        })
    return out


@router.get("/departments", response_model=List[DepartmentResponse])
async def get_departments(
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token)
):
    departments = db.query(Department).order_by(Department.dept_id.asc()).all()
    return departments


@router.get("/admin/departments")
async def get_admin_departments(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("departments.view", "departments.manage", "users.view", "devices.view", "notifications.view", "wifi.view"))
):
    """取得所有部門及關聯設備數／帳號數統計。"""
    departments = db.query(Department).order_by(Department.dept_id.asc()).all()
    active_dev_counts = Counter(
        code for (code,) in db.query(Device.department_code).filter(
            Device.is_active == True,
            Device.department_code.isnot(None)
        ).all() if code
    )
    total_dev_counts = Counter(
        code for (code,) in db.query(Device.department_code).filter(
            Device.department_code.isnot(None)
        ).all() if code
    )
    code_by_id = {d.dept_id: d.dept_code for d in departments}
    user_counts: Counter = Counter()
    for uid_dept, ucode in db.query(AdminUser.dept_id, AdminUser.department_code).all():
        resolved_code = code_by_id.get(uid_dept) if uid_dept in code_by_id else ucode
        if resolved_code:
            user_counts[resolved_code] += 1

    return [
        {
            "dept_id": dept.dept_id,
            "dept_code": dept.dept_code,
            "dept_name_zh": dept.dept_name_zh,
            "dept_name_en": dept.dept_name_en,
            "device_count": active_dev_counts.get(dept.dept_code, 0),
            "total_device_count": total_dev_counts.get(dept.dept_code, 0),
            "user_count": user_counts.get(dept.dept_code, 0),
            "created_at": dept.created_at.isoformat() if dept.created_at else None,
            "updated_at": dept.updated_at.isoformat() if dept.updated_at else None,
        }
        for dept in departments
    ]


@router.post("/admin/departments", status_code=status.HTTP_201_CREATED)
async def create_department(
    payload: DepartmentCreate,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("departments.manage"))
):
    dept_code = (payload.dept_code or "").strip()
    dept_name_zh = (payload.dept_name_zh or "").strip()
    dept_name_en = (payload.dept_name_en or "").strip()

    if not dept_code or not dept_name_zh or not dept_name_en:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="部門代碼、中文名稱與英文名稱皆為必填。"
        )

    existing = db.query(Department).filter(
        collate(Department.dept_code, "utf8mb4_unicode_ci") == dept_code
    ).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="部門代碼已存在"
        )

    dept = Department(
        dept_code=dept_code,
        dept_name_zh=dept_name_zh,
        dept_name_en=dept_name_en,
    )
    db.add(dept)
    db.commit()
    db.refresh(dept)
    return {
        "dept_id": dept.dept_id,
        "dept_code": dept.dept_code,
        "dept_name_zh": dept.dept_name_zh,
        "dept_name_en": dept.dept_name_en,
        "created_at": dept.created_at.isoformat() if dept.created_at else None,
        "updated_at": dept.updated_at.isoformat() if dept.updated_at else None,
    }


@router.put("/admin/departments/{dept_id}")
async def update_department(
    dept_id: int,
    payload: DepartmentUpdate,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("departments.manage"))
):
    dept = db.query(Department).filter(Department.dept_id == dept_id).first()
    if not dept:
        raise HTTPException(status_code=404, detail="找不到指定部門")

    old_code = dept.dept_code
    new_code = old_code
    if payload.dept_code is not None:
        new_code = payload.dept_code.strip()
        if not new_code:
            raise HTTPException(status_code=400, detail="部門代碼不可為空")
        if new_code != old_code:
            dup = db.query(Department).filter(
                collate(Department.dept_code, "utf8mb4_unicode_ci") == new_code,
                Department.dept_id != dept_id,
            ).first()
            if dup:
                raise HTTPException(status_code=400, detail="新的部門代碼已被使用")

    if payload.dept_name_zh is not None:
        zh = payload.dept_name_zh.strip()
        if not zh:
            raise HTTPException(status_code=400, detail="中文名稱不可為空")
        dept.dept_name_zh = zh

    if payload.dept_name_en is not None:
        en = payload.dept_name_en.strip()
        if not en:
            raise HTTPException(status_code=400, detail="英文名稱不可為空")
        dept.dept_name_en = en

    if new_code != old_code:
        db.query(Device).filter(Device.department_code == old_code).update(
            {Device.department_code: new_code}, synchronize_session=False
        )
        db.query(AdminUser).filter(
            (AdminUser.dept_id == dept_id) | (AdminUser.department_code == old_code)
        ).update(
            {AdminUser.department_code: new_code, AdminUser.dept_id: dept_id},
            synchronize_session=False,
        )
        dept.dept_code = new_code

    db.commit()
    db.refresh(dept)
    invalidate_rbac_cache()
    return {
        "dept_id": dept.dept_id,
        "dept_code": dept.dept_code,
        "dept_name_zh": dept.dept_name_zh,
        "dept_name_en": dept.dept_name_en,
        "created_at": dept.created_at.isoformat() if dept.created_at else None,
        "updated_at": dept.updated_at.isoformat() if dept.updated_at else None,
    }


@router.delete("/admin/departments/{dept_id}")
async def delete_department(
    dept_id: int,
    force: bool = Query(False, description="強制刪除並解除關聯設備與管理員的部門設定"),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("departments.manage"))
):
    dept = db.query(Department).filter(Department.dept_id == dept_id).first()
    if not dept:
        raise HTTPException(status_code=404, detail="找不到指定部門")

    dev_cnt = db.query(Device).filter(Device.department_code == dept.dept_code).count()
    user_cnt = db.query(AdminUser).filter(
        (AdminUser.dept_id == dept.dept_id) | (AdminUser.department_code == dept.dept_code)
    ).count()

    if (dev_cnt > 0 or user_cnt > 0) and not force:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"此部門目前仍有 {dev_cnt} 台設備與 {user_cnt} 位帳號使用中，請勾選「強制刪除並解除關聯」後再操作。"
        )

    if dev_cnt > 0:
        db.query(Device).filter(Device.department_code == dept.dept_code).update(
            {Device.department_code: None}, synchronize_session=False
        )
    if user_cnt > 0:
        db.query(AdminUser).filter(
            (AdminUser.dept_id == dept.dept_id) | (AdminUser.department_code == dept.dept_code)
        ).update(
            {AdminUser.department_code: None, AdminUser.dept_id: None},
            synchronize_session=False,
        )

    db.query(DepartmentRolePolicy).filter(DepartmentRolePolicy.dept_id == dept.dept_id).delete(
        synchronize_session=False
    )
    db.delete(dept)
    db.commit()
    invalidate_rbac_cache()
    return {
        "status": "success",
        "cleared_devices": dev_cnt,
        "cleared_users": user_cnt,
    }

@router.post("/admin/users")
async def create_user(
    data: dict,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.manage")),
):
    current_operator_is_super = access.is_superuser or access.role_code == "superadmin"

    # 解析目標角色 (支援 role_id / role_code / 舊版 is_superuser + permission_level)
    target_role = None
    if data.get("role_id") not in (None, ""):
        try:
            rid = int(data["role_id"])
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="invalidRoleId")
        target_role = db.query(Role).filter(Role.id == rid, Role.is_active == True).first()
    elif data.get("role_code"):
        target_role = db.query(Role).filter(
            Role.code == str(data["role_code"]).strip().lower(),
            Role.is_active == True,
        ).first()
    else:
        target_is_super_legacy = bool(data.get("is_superuser", False))
        if target_is_super_legacy:
            target_role = db.query(Role).filter(Role.code == "superadmin").first()
        else:
            try:
                lvl = int(data.get("permission_level", 2))
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="invalidPermissionLevel")
            code_map = {3: "admin", 2: "dept_manager", 1: "staff"}
            target_code = code_map.get(lvl)
            if not target_code:
                raise HTTPException(status_code=400, detail="invalidPermissionLevel")
            target_role = db.query(Role).filter(Role.code == target_code).first()

    if not target_role:
        raise HTTPException(status_code=400, detail="找不到指定的階級角色")

    target_is_superuser = target_role.code == "superadmin"
    if target_is_superuser and not current_operator_is_super:
        raise HTTPException(
            status_code=403,
            detail="權限不足。只有超級管理員才可以建立超級管理員帳號。",
        )
    if not current_operator_is_super and int(target_role.rank or 0) >= access.rank:
        raise HTTPException(
            status_code=403,
            detail="權限不足。僅能建立階級低於自己的帳號。",
        )

    # 檢查帳號重複
    if db.query(AdminUser).filter(AdminUser.username == data["username"]).first():
        raise HTTPException(status_code=400, detail="accountExists")

    # 檢查 Email 重複
    user_email = data.get("email", "").strip()
    if user_email:
        if db.query(AdminUser).filter(AdminUser.email == user_email).first():
            raise HTTPException(status_code=400, detail="emailExists")

    # app_id 陣列（None 表示不限制 / NULL）
    front_app_ids = data.get("app_id", None)
    if front_app_ids is None:
        db_app_id_value = None
    elif isinstance(front_app_ids, list):
        db_app_id_value = json.dumps(front_app_ids)
    else:
        db_app_id_value = front_app_ids

    # 解析部門 (優先 dept_id，相容 dept_code)
    resolved_dept = None
    if not target_is_superuser:
        if access.data_scope == "department":
            req_dept_id = data.get("dept_id")
            req_dept_code = (data.get("dept_code") or "").strip()
            if req_dept_id not in (None, "") and access.dept_id is not None and int(req_dept_id) != access.dept_id:
                raise HTTPException(status_code=403, detail="權限不足，僅能在所屬部門內建立帳號")
            if req_dept_code and access.department_code and req_dept_code.lower() != access.department_code.lower():
                raise HTTPException(status_code=403, detail="權限不足，僅能在所屬部門內建立帳號")
            if access.dept_id is not None:
                resolved_dept = db.query(Department).filter(Department.dept_id == access.dept_id).first()
            elif access.department_code:
                resolved_dept = db.query(Department).filter(Department.dept_code == access.department_code).first()
        else:
            raw_did = data.get("dept_id")
            raw_dcode = (data.get("dept_code") or "").strip()
            if raw_did not in (None, ""):
                resolved_dept = db.query(Department).filter(Department.dept_id == int(raw_did)).first()
            elif raw_dcode:
                resolved_dept = db.query(Department).filter(
                    collate(Department.dept_code, "utf8mb4_unicode_ci") == raw_dcode
                ).first()

    raw_display = (data.get("display_name") or "").strip()
    new_user = AdminUser(
        username=data["username"],
        display_name=raw_display or data["username"],
        email=user_email,
        hashed_password=hash_password(data["password"]),
        app_id=db_app_id_value,
        dept_id=resolved_dept.dept_id if resolved_dept else None,
        department_code=resolved_dept.dept_code if resolved_dept else None,
    )
    sync_legacy_role_fields(new_user, target_role)
    db.add(new_user)
    db.commit()
    return {"status": "success"}


@router.put("/admin/users/{user_id}/role-dept")
async def update_user_role_and_dept(
    user_id: int,
    payload: UserRoleDeptUpdate,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.manage")),
):
    """調整使用者階級角色、所屬部門 (dept_id) 與顯示名稱"""
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")

    roles_by_id = {r.id: r for r in db.query(Role).all()}
    _check_manage_target_user(access, user, roles_by_id)

    is_super_op = access.is_superuser or access.role_code == "superadmin"

    if payload.role_id is not None:
        new_role = roles_by_id.get(payload.role_id)
        if not new_role or not new_role.is_active:
            raise HTTPException(status_code=404, detail="找不到指定的階級角色")
        if user.id == access.user_id:
            raise HTTPException(status_code=400, detail="無法透過此介面調整自己的階級")
        if not is_super_op and (new_role.code == "superadmin" or int(new_role.rank or 0) >= access.rank):
            raise HTTPException(status_code=403, detail="權限不足，僅能指派低於自身階級的角色")
        sync_legacy_role_fields(user, new_role)
        if new_role.code == "superadmin":
            user.dept_id = None
            user.department_code = None

    effective_role = roles_by_id.get(user.role_id)
    if effective_role and effective_role.code != "superadmin" and "dept_id" in payload.model_fields_set:
        if access.data_scope == "department":
            if payload.dept_id is not None and access.dept_id is not None and payload.dept_id != access.dept_id:
                raise HTTPException(status_code=403, detail="權限不足，不可將帳號移出所屬部門")
        if payload.dept_id is None:
            user.dept_id = None
            user.department_code = None
        else:
            dept = db.query(Department).filter(Department.dept_id == payload.dept_id).first()
            if not dept:
                raise HTTPException(status_code=404, detail="找不到指定部門")
            user.dept_id = dept.dept_id
            user.department_code = dept.dept_code

    if payload.display_name is not None:
        clean_name = payload.display_name.strip()
        if clean_name:
            user.display_name = clean_name[:100]

    db.commit()
    db.refresh(user)
    return {"status": "success", "detail": f"已更新「{_user_display_name(user)}」的帳號設定"}


@router.delete("/admin/users/{user_id}")
async def delete_user(
    user_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.delete")),
):
    if user_id == access.user_id:
        raise HTTPException(status_code=400, detail="不可刪除目前登入中的帳號")
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if user:
        roles_by_id = {r.id: r for r in db.query(Role).all()}
        if bool(getattr(user, "is_superuser", False)):
            raise HTTPException(status_code=403, detail="不可刪除超級管理員帳號")
        _check_manage_target_user(access, user, roles_by_id)
        db.query(Device).filter(Device.assigned_user_id == user_id).update(
            {Device.assigned_user_id: None}, synchronize_session=False
        )
        db.delete(user)
        db.commit()
    return {"status": "success"}

@router.patch("/admin/users/{user_id}/toggle-active")
async def toggle_user_active(
    user_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.manage")),
):
    """手動停用或啟用受轄階級使用者帳號"""
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")
    if user.id == access.user_id:
        raise HTTPException(status_code=400, detail="無法停用目前登入中的帳號")

    roles_by_id = {r.id: r for r in db.query(Role).all()}
    _check_manage_target_user(access, user, roles_by_id)

    user.is_active = not user.is_active

    if user.is_active:
        user.login_attempts = 0
        current_username = str(user.username)
        if current_username in FAILED_LOGIN_CACHE:
            del FAILED_LOGIN_CACHE[current_username]

    db.commit()
    db.refresh(user)

    status_str = "啟用" if user.is_active else "停用"
    return {
        "status": "success",
        "detail": f"已將管理員 {_user_display_name(user)} 的狀態改為：{status_str}",
        "is_active": user.is_active
    }

@router.patch("/admin/users/{user_id}/permission")
async def update_user_permission(
    user_id: int,
    action: str = Query(..., pattern="^(promote|demote)$"),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.manage")),
):
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")
    if user.id == access.user_id:
        raise HTTPException(status_code=400, detail="無法變更自己的階級")

    roles_by_id = {r.id: r for r in db.query(Role).all()}
    _check_manage_target_user(access, user, roles_by_id)

    roles_by_code = {r.code: r for r in roles_by_id.values()}
    if action == "promote":
        target_role = roles_by_code.get("admin") if access.rank > 70 else roles_by_code.get("dept_manager")
        if not target_role or (not access.is_superuser and int(target_role.rank or 0) >= access.rank):
            raise HTTPException(status_code=403, detail="權限不足，無法提升至此階級")
        sync_legacy_role_fields(user, target_role)
        detail_msg = f"已將 {_user_display_name(user)} 提升為{target_role.name_zh}"
    else:
        target_role = roles_by_code.get("dept_manager") if _get_user_rank(user, roles_by_id) >= 70 else roles_by_code.get("staff")
        if not target_role:
            raise HTTPException(status_code=400, detail="找不到目標降職階級")
        sync_legacy_role_fields(user, target_role)
        detail_msg = f"已將 {_user_display_name(user)} 調整為{target_role.name_zh}"

    db.commit()
    db.refresh(user)

    return {
        "status": "success",
        "detail": detail_msg,
        "permission_level": user.permission_level,
        "role_id": user.role_id,
        "role_code": target_role.code,
    }

@router.patch("/admin/users/{user_id}/AppPermissions")
async def update_user_app_permissions(
    user_id: int,
    app_ids: Optional[List[str]] = Body(None),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.manage")),
):
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")

    roles_by_id = {r.id: r for r in db.query(Role).all()}
    _check_manage_target_user(access, user, roles_by_id)

    if app_ids is None:
        user.app_id = None
    else:
        user.app_id = json.dumps(app_ids) if isinstance(app_ids, list) else app_ids

    db.commit()
    db.refresh(user)

    return {
        "status": "success",
        "detail": "用戶 App 權限更新成功",
        "app_id": None if app_ids is None else app_ids,
        "app_id_is_null": (user.app_id is None),
        "permission_level": user.permission_level
    }


@router.get("/users/me")
async def get_my_profile(
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token),
):
    """取得目前登入帳號的個人基本資料與有效權限"""
    user = _resolve_current_user(db, token)
    access = resolve_user_access(db, token)
    dept = None
    if access.dept_id is not None:
        dept = db.query(Department).filter(Department.dept_id == access.dept_id).first()
    elif user.department_code:
        dept = db.query(Department).filter(
            collate(Department.dept_code, "utf8mb4_unicode_ci") == collate(user.department_code, "utf8mb4_unicode_ci")
        ).first()
    return {
        "id": user.id,
        "username": user.username,
        "display_name": _user_display_name(user),
        "email": user.email,
        "dept_id": dept.dept_id if dept else access.dept_id,
        "department_code": dept.dept_code if dept else user.department_code,
        "department_name_zh": dept.dept_name_zh if dept else None,
        "department_name_en": dept.dept_name_en if dept else None,
        "is_superuser": access.is_superuser,
        "role_id": access.role_id,
        "role_code": access.role_code,
        "role_name_zh": access.role_name_zh,
        "role_rank": access.rank,
        "data_scope": access.data_scope,
        "permissions": sorted(access.permissions),
        "permission_level": getattr(user, "permission_level", 1),
        "last_login": user.last_login.isoformat() if user.last_login else None,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


@router.put("/users/me/profile")
async def update_my_profile(
    payload: SelfProfileUpdate,
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token),
):
    """目前登入帳號自行修改顯示名稱與電子郵件"""
    user = _resolve_current_user(db, token)

    if payload.display_name is not None:
        clean_name = payload.display_name.strip()
        if not clean_name or len(clean_name) > 100:
            raise HTTPException(status_code=400, detail="顯示名稱不可為空且長度不可超過 100 字元")
        user.display_name = clean_name

    if payload.email is not None:
        clean_email = payload.email.strip()
        if not clean_email or not _EMAIL_FORMAT_RE.match(clean_email):
            raise HTTPException(status_code=400, detail="請輸入有效的電子郵件格式")
        dup = db.query(AdminUser).filter(
            AdminUser.email == clean_email,
            AdminUser.id != user.id,
        ).first()
        if dup:
            raise HTTPException(status_code=400, detail="此電子郵件已被其他帳號使用")
        user.email = clean_email

    db.commit()
    db.refresh(user)
    return {
        "status": "success",
        "detail": "個人資料已更新",
        "user": {
            "id": user.id,
            "username": user.username,
            "display_name": _user_display_name(user),
            "email": user.email,
            "department_code": user.department_code,
            "is_superuser": bool(getattr(user, "is_superuser", False)),
            "permission_level": getattr(user, "permission_level", 1),
        },
    }


@router.put("/users/me/password")
async def change_my_password(
    payload: SelfPasswordChange,
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token),
):
    """目前登入帳號驗證舊密碼後修改密碼"""
    user = _resolve_current_user(db, token)

    if not payload.current_password:
        raise HTTPException(status_code=400, detail="請輸入目前密碼")
    if not bcrypt.checkpw(payload.current_password.encode("utf-8"), user.hashed_password.encode("utf-8")):
        raise HTTPException(status_code=400, detail="目前密碼不正確")

    if len(payload.new_password or "") < 6:
        raise HTTPException(status_code=400, detail="新密碼長度至少需 6 個字元")
    if payload.new_password == payload.current_password:
        raise HTTPException(status_code=400, detail="新密碼不可與目前密碼相同")

    user.hashed_password = bcrypt.hashpw(
        payload.new_password.encode("utf-8"), bcrypt.gensalt()
    ).decode("utf-8")
    db.commit()
    return {"status": "success", "detail": "密碼已成功更新"}
