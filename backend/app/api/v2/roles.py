from collections import Counter
import re
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ...core.rbac import (
    ALL_PERMISSION_KEYS,
    PERMISSION_CATALOG,
    UserAccess,
    invalidate_rbac_cache,
    require_permission,
    resolve_user_access,
    sync_legacy_role_fields,
)
from ...core.security import verify_token
from ...core.utils import get_hkt_now
from ...database import get_db
from ...models.admin_user import AdminUser
from ...models.department import Department
from ...models.rbac import DepartmentRolePolicy, Role, RolePermission

router = APIRouter(tags=["RBAC V2"])

_ROLE_CODE_RE = re.compile(r"^[a-z0-9_]{2,40}$")
_VALID_DATA_SCOPES = {"all", "department", "self"}


class RoleCreateRequest(BaseModel):
    code: str
    name_zh: str
    name_en: Optional[str] = None
    description: Optional[str] = None
    rank: int = 20
    data_scope: str = "department"
    permissions: List[str] = []


class RoleUpdateRequest(BaseModel):
    name_zh: Optional[str] = None
    name_en: Optional[str] = None
    description: Optional[str] = None
    rank: Optional[int] = None
    data_scope: Optional[str] = None
    is_active: Optional[bool] = None
    permissions: Optional[List[str]] = None


class DepartmentPolicyUpdateRequest(BaseModel):
    dept_id: int
    role_id: int
    allow_permissions: List[str] = []
    deny_permissions: List[str] = []


def _validate_permission_keys(keys: List[str]) -> List[str]:
    clean: List[str] = []
    seen = set()
    invalid = []
    for k in keys or []:
        key = str(k).strip()
        if not key:
            continue
        if key not in ALL_PERMISSION_KEYS:
            invalid.append(key)
        elif key not in seen:
            seen.add(key)
            clean.append(key)
    if invalid:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"包含無效的權限鍵: {', '.join(invalid)}",
        )
    return clean


def _serialize_role(role: Role, perms: List[str], user_count: int) -> dict:
    return {
        "id": role.id,
        "code": role.code,
        "name_zh": role.name_zh,
        "name_en": role.name_en,
        "description": role.description,
        "rank": int(role.rank or 0),
        "data_scope": role.data_scope,
        "is_system": bool(role.is_system),
        "is_active": bool(role.is_active),
        "permissions": sorted(perms),
        "user_count": user_count,
        "created_at": role.created_at.isoformat() if role.created_at else None,
        "updated_at": role.updated_at.isoformat() if role.updated_at else None,
    }


@router.get("/auth/me/permissions")
async def get_my_permissions(
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token),
):
    """取得目前登入帳號解析後的角色、部門與有效權限清單"""
    access = resolve_user_access(db, token_payload)
    return access.to_dict()


@router.get("/admin/permissions/catalog")
async def get_permissions_catalog(
    access: UserAccess = Depends(require_permission("users.view", "roles.manage")),
):
    """回傳系統支援的所有權限鍵與模組分類"""
    modules: List[Dict[str, str]] = []
    seen = set()
    for p in PERMISSION_CATALOG:
        mod = p["module"]
        if mod not in seen:
            seen.add(mod)
            modules.append({"module": mod, "module_zh": p["module_zh"]})
    return {
        "modules": modules,
        "permissions": PERMISSION_CATALOG,
    }


@router.get("/admin/roles")
async def list_roles(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("users.view", "roles.manage")),
):
    """列出所有階級角色及其預設權限與指派帳號數"""
    roles = db.query(Role).order_by(Role.rank.desc(), Role.id.asc()).all()
    rp_rows = db.query(RolePermission).all()
    perms_by_role: Dict[int, List[str]] = {}
    for rp in rp_rows:
        perms_by_role.setdefault(rp.role_id, []).append(rp.permission_key)

    user_counts = Counter(
        rid for (rid,) in db.query(AdminUser.role_id).filter(AdminUser.role_id.isnot(None)).all()
    )
    return [
        _serialize_role(r, perms_by_role.get(r.id, []), user_counts.get(r.id, 0))
        for r in roles
    ]


@router.post("/admin/roles", status_code=status.HTTP_201_CREATED)
async def create_role(
    payload: RoleCreateRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("roles.manage")),
):
    """Superadmin 新增自訂階級角色"""
    code = (payload.code or "").strip().lower()
    if not _ROLE_CODE_RE.match(code):
        raise HTTPException(status_code=422, detail="階級代碼須為 2~40 碼小寫英數字或底線")
    if db.query(Role).filter(Role.code == code).first():
        raise HTTPException(status_code=400, detail=f"階級代碼 {code} 已存在")

    name_zh = (payload.name_zh or "").strip()
    if not name_zh:
        raise HTTPException(status_code=422, detail="階級中文名稱不可為空")

    if payload.rank < 1 or payload.rank > 99:
        raise HTTPException(status_code=422, detail="自訂階級權重 (rank) 須介於 1 至 99")

    data_scope = (payload.data_scope or "self").strip().lower()
    if data_scope not in _VALID_DATA_SCOPES:
        raise HTTPException(status_code=422, detail="data_scope 必須為 all、department 或 self")

    clean_perms = _validate_permission_keys(payload.permissions)

    now = get_hkt_now()
    role = Role(
        code=code,
        name_zh=name_zh,
        name_en=(payload.name_en or "").strip() or None,
        description=(payload.description or "").strip() or None,
        rank=payload.rank,
        data_scope=data_scope,
        is_system=False,
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    db.add(role)
    db.flush()

    for pk in clean_perms:
        db.add(RolePermission(role_id=role.id, permission_key=pk))

    db.commit()
    db.refresh(role)
    invalidate_rbac_cache()
    return _serialize_role(role, clean_perms, 0)


@router.put("/admin/roles/{role_id}")
async def update_role(
    role_id: int,
    payload: RoleUpdateRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("roles.manage")),
):
    """修改階級角色名稱、階級權重、資料範圍與權限鍵"""
    role = db.query(Role).filter(Role.id == role_id).first()
    if not role:
        raise HTTPException(status_code=404, detail="找不到指定階級角色")

    is_super_role = role.code == "superadmin"

    if payload.name_zh is not None:
        clean_zh = payload.name_zh.strip()
        if not clean_zh:
            raise HTTPException(status_code=422, detail="階級中文名稱不可為空")
        role.name_zh = clean_zh

    if payload.name_en is not None:
        role.name_en = payload.name_en.strip() or None

    if payload.description is not None:
        role.description = payload.description.strip() or None

    rank_changed = False
    if payload.rank is not None:
        if is_super_role and payload.rank != 100:
            raise HTTPException(status_code=400, detail="不可修改超級管理員的階級權重")
        if not is_super_role and (payload.rank < 1 or payload.rank > 99):
            raise HTTPException(status_code=422, detail="階級權重須介於 1 至 99")
        if payload.rank != role.rank:
            role.rank = payload.rank
            rank_changed = True

    if payload.data_scope is not None:
        scope = payload.data_scope.strip().lower()
        if scope not in _VALID_DATA_SCOPES:
            raise HTTPException(status_code=422, detail="data_scope 必須為 all、department 或 self")
        if is_super_role and scope != "all":
            raise HTTPException(status_code=400, detail="不可限制超級管理員的資料範圍")
        role.data_scope = scope

    if payload.is_active is not None:
        if is_super_role and not payload.is_active:
            raise HTTPException(status_code=400, detail="不可停用超級管理員階級")
        role.is_active = bool(payload.is_active)

    if payload.permissions is not None:
        if is_super_role:
            raise HTTPException(status_code=400, detail="超級管理員預設擁有所有權限，無需個別調整")
        clean_perms = _validate_permission_keys(payload.permissions)
        db.query(RolePermission).filter(RolePermission.role_id == role.id).delete(
            synchronize_session=False
        )
        for pk in clean_perms:
            db.add(RolePermission(role_id=role.id, permission_key=pk))
    else:
        clean_perms = [
            rp.permission_key
            for rp in db.query(RolePermission).filter(RolePermission.role_id == role.id).all()
        ]

    if rank_changed:
        for u in db.query(AdminUser).filter(AdminUser.role_id == role.id).all():
            sync_legacy_role_fields(u, role)

    role.updated_at = get_hkt_now()
    db.commit()
    db.refresh(role)
    invalidate_rbac_cache()

    user_cnt = db.query(AdminUser).filter(AdminUser.role_id == role.id).count()
    return _serialize_role(role, clean_perms, user_cnt)


@router.delete("/admin/roles/{role_id}")
async def delete_role(
    role_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("roles.manage")),
):
    """刪除自訂階級角色（系統內建角色或仍有帳號使用時禁止刪除）"""
    role = db.query(Role).filter(Role.id == role_id).first()
    if not role:
        raise HTTPException(status_code=404, detail="找不到指定階級角色")
    if role.is_system:
        raise HTTPException(status_code=400, detail="系統內建階級角色不可刪除")

    user_cnt = db.query(AdminUser).filter(AdminUser.role_id == role.id).count()
    if user_cnt > 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"此階級目前仍有 {user_cnt} 位使用者帳號，請先將這些帳號調整至其他階級後再刪除。",
        )

    db.query(RolePermission).filter(RolePermission.role_id == role.id).delete(
        synchronize_session=False
    )
    db.query(DepartmentRolePolicy).filter(DepartmentRolePolicy.role_id == role.id).delete(
        synchronize_session=False
    )
    db.delete(role)
    db.commit()
    invalidate_rbac_cache()
    return {"status": "success", "detail": f"已刪除階級「{role.name_zh}」"}


def _serialize_policies(db: Session, rows: List[DepartmentRolePolicy]) -> List[dict]:
    dept_map = {d.dept_id: d for d in db.query(Department).all()}
    role_map = {r.id: r for r in db.query(Role).all()}
    result = []
    for p in rows:
        dept = dept_map.get(p.dept_id)
        role = role_map.get(p.role_id)
        result.append({
            "id": p.id,
            "dept_id": p.dept_id,
            "dept_code": dept.dept_code if dept else None,
            "dept_name_zh": dept.dept_name_zh if dept else None,
            "role_id": p.role_id,
            "role_code": role.code if role else None,
            "role_name_zh": role.name_zh if role else None,
            "permission_key": p.permission_key,
            "effect": p.effect,
        })
    return result


@router.get("/admin/department-policies")
async def list_department_policies(
    dept_id: Optional[int] = Query(None),
    role_id: Optional[int] = Query(None),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("roles.manage")),
):
    """查詢各部門針對特定階級的權限覆寫策略"""
    q = db.query(DepartmentRolePolicy)
    if dept_id is not None:
        q = q.filter(DepartmentRolePolicy.dept_id == dept_id)
    if role_id is not None:
        q = q.filter(DepartmentRolePolicy.role_id == role_id)
    rows = q.order_by(
        DepartmentRolePolicy.dept_id.asc(),
        DepartmentRolePolicy.role_id.asc(),
        DepartmentRolePolicy.permission_key.asc(),
    ).all()
    return _serialize_policies(db, rows)


@router.put("/admin/department-policies")
async def update_department_policies(
    payload: DepartmentPolicyUpdateRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("roles.manage")),
):
    """整批設定特定部門與階級的額外允許 (allow)／明確拒絕 (deny) 權限覆寫"""
    dept = db.query(Department).filter(Department.dept_id == payload.dept_id).first()
    if not dept:
        raise HTTPException(status_code=404, detail="找不到指定部門")

    role = db.query(Role).filter(Role.id == payload.role_id).first()
    if not role:
        raise HTTPException(status_code=404, detail="找不到指定階級角色")
    if role.code == "superadmin":
        raise HTTPException(status_code=400, detail="超級管理員不受部門覆寫策略限制")

    allow_clean = _validate_permission_keys(payload.allow_permissions)
    deny_clean = _validate_permission_keys(payload.deny_permissions)

    overlap = set(allow_clean) & set(deny_clean)
    if overlap:
        raise HTTPException(
            status_code=422,
            detail=f"同一權限不可同時設為允許與拒絕: {', '.join(sorted(overlap))}",
        )

    db.query(DepartmentRolePolicy).filter(
        DepartmentRolePolicy.dept_id == dept.dept_id,
        DepartmentRolePolicy.role_id == role.id,
    ).delete(synchronize_session=False)

    now = get_hkt_now()
    for pk in allow_clean:
        db.add(
            DepartmentRolePolicy(
                dept_id=dept.dept_id,
                role_id=role.id,
                permission_key=pk,
                effect="allow",
                created_at=now,
                updated_at=now,
            )
        )
    for pk in deny_clean:
        db.add(
            DepartmentRolePolicy(
                dept_id=dept.dept_id,
                role_id=role.id,
                permission_key=pk,
                effect="deny",
                created_at=now,
                updated_at=now,
            )
        )

    db.commit()
    invalidate_rbac_cache()

    updated_rows = db.query(DepartmentRolePolicy).filter(
        DepartmentRolePolicy.dept_id == dept.dept_id,
        DepartmentRolePolicy.role_id == role.id,
    ).all()
    return {
        "status": "success",
        "detail": f"已更新「{dept.dept_name_zh} × {role.name_zh}」權限策略",
        "policies": _serialize_policies(db, updated_rows),
    }
