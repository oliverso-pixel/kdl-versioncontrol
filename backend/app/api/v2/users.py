from fastapi import APIRouter, Depends, HTTPException, status, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import collate
from typing import List, Optional
from collections import Counter
import bcrypt
import re
from ...database import get_db
from ...core.security import verify_token, hash_password
from ...models.admin_user import AdminUser
from .auth import FAILED_LOGIN_CACHE
from ...models.department import Department
from ...models.device import Device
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


def _require_department_admin(token: dict) -> None:
    if bool(token.get("is_superuser", False)):
        return
    try:
        perm_level = int(token.get("permission_level", 0))
    except (TypeError, ValueError):
        perm_level = 0
    if perm_level < 3:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="權限不足，僅高級管理員或超級管理員可管理部門。"
        )

@router.get("/admin/users")
async def get_users(db: Session = Depends(get_db), token: dict = Depends(verify_token)):
    operator_is_super = bool(token.get("is_superuser", False))
    operator_dept_code = token.get("department_code")

    # base_query = db.query(AdminUser, Department).outerjoin(
    #     Department, AdminUser.department_code == Department.dept_code
    # )
    base_query = db.query(AdminUser, Department).outerjoin(
        Department, 
        collate(AdminUser.department_code, 'utf8mb4_unicode_ci') == collate(Department.dept_code, 'utf8mb4_unicode_ci')
        )
    if not operator_is_super:
        if not operator_dept_code:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="您的帳號未配置部門代碼，無法查詢人員清單。"
            )
        base_query = base_query.filter(AdminUser.department_code == operator_dept_code)

    query_results = base_query.all()
    
    result = []
    for u, dept in query_results:
        raw_app_id = getattr(u, "app_id", None)
        parsed_app_ids = []
        if raw_app_id:
            try:
                parsed_app_ids = json.loads(raw_app_id) if isinstance(raw_app_id, str) and raw_app_id.startswith('[') else raw_app_id
                if not isinstance(parsed_app_ids, list):
                    parsed_app_ids = [parsed_app_ids] if parsed_app_ids else []
            except Exception:
                parsed_app_ids = [raw_app_id] if raw_app_id else []

        is_super = bool(getattr(u, "is_superuser", False))
        perm_level = getattr(u, "permission_level", 1)

        result.append({
            "id": u.id, 
            "username": u.username, 
            "display_name": _user_display_name(u),
            "email": u.email, 
            "is_active": u.is_active, 
            "is_superuser": is_super,
            "last_login": u.last_login,
            "app_id": parsed_app_ids,  # 回傳陣列
            "permission_level": perm_level,
            "is_normal_user": (perm_level == 0) and not is_super,
            "department_code": u.department_code,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "department_name_en": dept.dept_name_en if dept else None
        })
        
    return result

@router.get("/admin/assignable-users")
async def get_assignable_users(
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token)
):
    """取得可綁定至裝置的系統帳號清單及名下啟用裝置數（供設備指派與通知推送使用）。"""
    users = db.query(AdminUser).filter(AdminUser.is_active == True).order_by(AdminUser.username.asc()).all()
    dept_map = {dept.dept_code: dept for dept in db.query(Department).all()}
    device_counts = Counter(
        uid for (uid,) in db.query(Device.assigned_user_id).filter(
            Device.is_active == True,
            Device.assigned_user_id.isnot(None)
        ).all() if uid is not None
    )
    return [
        {
            "id": u.id,
            "username": u.username,
            "display_name": _user_display_name(u),
            "email": u.email,
            "department_code": u.department_code,
            "department_name_zh": dept_map[u.department_code].dept_name_zh if u.department_code in dept_map else None,
            "is_active": bool(u.is_active),
            "device_count": device_counts.get(u.id, 0),
        }
        for u in users
    ]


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
    token: dict = Depends(verify_token)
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
    user_counts = Counter(
        code for (code,) in db.query(AdminUser.department_code).filter(
            AdminUser.department_code.isnot(None)
        ).all() if code
    )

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
    token: dict = Depends(verify_token)
):
    _require_department_admin(token)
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
    token: dict = Depends(verify_token)
):
    _require_department_admin(token)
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
        db.query(AdminUser).filter(AdminUser.department_code == old_code).update(
            {AdminUser.department_code: new_code}, synchronize_session=False
        )
        dept.dept_code = new_code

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


@router.delete("/admin/departments/{dept_id}")
async def delete_department(
    dept_id: int,
    force: bool = Query(False, description="強制刪除並解除關聯設備與管理員的部門設定"),
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token)
):
    _require_department_admin(token)
    dept = db.query(Department).filter(Department.dept_id == dept_id).first()
    if not dept:
        raise HTTPException(status_code=404, detail="找不到指定部門")

    dev_cnt = db.query(Device).filter(Device.department_code == dept.dept_code).count()
    user_cnt = db.query(AdminUser).filter(AdminUser.department_code == dept.dept_code).count()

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
        db.query(AdminUser).filter(AdminUser.department_code == dept.dept_code).update(
            {AdminUser.department_code: None}, synchronize_session=False
        )

    db.delete(dept)
    db.commit()
    return {
        "status": "success",
        "cleared_devices": dev_cnt,
        "cleared_users": user_cnt,
    }

@router.post("/admin/users")
async def create_user(data: dict, db: Session = Depends(get_db), token: dict = Depends(verify_token)):
    # 只有超級管理員或高級管理員 (level 3) 才能建立帳號
    current_operator_is_super = bool(token.get("is_superuser", False))
    if not current_operator_is_super and int(token.get("permission_level", 0)) < 3:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="權限不足")

    # 只有超級管理員才能建立另一個超級管理員
    target_is_superuser = bool(data.get("is_superuser", False))
    if target_is_superuser:
        if not current_operator_is_super:
            raise HTTPException(
                status_code=403, 
                detail="權限不足。只有超級管理員才可以建立超級管理員帳號。"
            )

    # 檢查帳號重複
    if db.query(AdminUser).filter(AdminUser.username == data["username"]).first():
        raise HTTPException(status_code=400, detail="accountExists")
    
    # 檢查 Email 重複
    user_email = data.get("email", "").strip()
    if user_email:
        if db.query(AdminUser).filter(AdminUser.email == user_email).first():
            raise HTTPException(status_code=400, detail="emailExists")

    # app_id 陣列
    front_app_ids = data.get("app_id", [])
    db_app_id_value = json.dumps(front_app_ids) if isinstance(front_app_ids, list) else front_app_ids

    # 區分超級管理員與一般專案管理員的寫入規則
    final_dept_code = None if target_is_superuser else data.get("dept_code")
    if target_is_superuser:
        final_perm_level = 3
    else:
        try:
            final_perm_level = int(data.get("permission_level", 2))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="invalidPermissionLevel")
        if final_perm_level not in (1, 2, 3):
            raise HTTPException(status_code=400, detail="invalidPermissionLevel")

    raw_display = (data.get("display_name") or "").strip()

    # 新增至資料庫
    new_user = AdminUser(
        username=data["username"],
        display_name=raw_display or data["username"],
        email=user_email,
        hashed_password=hash_password(data["password"]),
        is_superuser=target_is_superuser,
        app_id=db_app_id_value,
        department_code=final_dept_code,
        permission_level=final_perm_level
    )
    db.add(new_user)
    db.commit()
    return {"status": "success"}

@router.delete("/admin/users/{user_id}")
async def delete_user(user_id: int, db: Session = Depends(get_db), token: dict = Depends(verify_token)):
    if not token.get("is_superuser") and int(token.get("permission_level", 0)) < 3:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="權限不足")

    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if user:
        db.query(Device).filter(Device.assigned_user_id == user_id).update(
            {Device.assigned_user_id: None}, synchronize_session=False
        )
        db.delete(user)
        db.commit()
    return {"status": "success"}

@router.patch("/admin/users/{user_id}/toggle-active")
async def toggle_user_active(user_id: int, db: Session = Depends(get_db), token: dict = Depends(verify_token)):
    """直接手動停用或啟用某個管理員帳號"""
    
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")
        
    current_permission = int(token.get("permission_level", 0))
    is_superuser = token.get("is_superuser", False)
    
    if not is_superuser:
        if current_permission < 3 or current_permission <= user.permission_level:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, 
                detail="權限不足，您無法變更同等或更高階級使用者的狀態"
            )

    user.is_active = not user.is_active
    
    # 除了清空資料庫計數，也必須清空記憶體快取
    if user.is_active:
        user.login_attempts = 0
        current_username = str(user.username)
        # 引入並清理你的登入錯誤快取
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
    token: dict = Depends(verify_token)
):
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")
    
    current_permission = int(token.get("permission_level", 0))
    is_superuser = token.get("is_superuser", False)

    # 無論升降，操作者絕對不能動階級高於或等於自己的人（防同階互整、自我提權、或弄長官）
    # if current_permission <= user.permission_level:
    #     raise HTTPException(status_code=403, detail="權限不足，您無法變更同等或更高階級使用者的權限")

    # 提權
    if action == "promote":
        if not is_superuser and current_permission < 3:
            raise HTTPException(status_code=403, detail="權限不足，必須是高級管理員或超級管理員才能提權")
        
        user.permission_level = 3
        detail_msg = f"已將 {_user_display_name(user)} 提升為高級管理員"

    # 降職
    elif action == "demote":
        if not is_superuser:
            raise HTTPException(status_code=403, detail="權限不足，只有超級管理員可以執行降職操作")
        
        user.permission_level = 2
        detail_msg = f"已將 {_user_display_name(user)} 降職"

    db.commit()
    db.refresh(user)
               
    return {
        "status": "success", 
        "detail": detail_msg,
        "permission_level": user.permission_level
    }

@router.patch("/admin/users/{user_id}/AppPermissions")
async def update_user_app_permissions(
    user_id: int,
    app_ids: list[str],
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token)
):
    user = db.query(AdminUser).filter(AdminUser.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="找不到該使用者")
    
    current_permission = int(token.get("permission_level", 0))
    is_superuser = token.get("is_superuser", False)

    if not is_superuser and current_permission <= user.permission_level:
        raise HTTPException(status_code=403, detail="權限不足，無法修改此用戶的權限")

    user.app_id = json.dumps(app_ids) if isinstance(app_ids, list) else app_ids
    
    db.commit()
    db.refresh(user)

    return {
        "status": "success", 
        "detail": "用戶 App 權限更新成功",
        "permission_level": user.permission_level
    }


@router.get("/users/me")
async def get_my_profile(
    db: Session = Depends(get_db),
    token: dict = Depends(verify_token),
):
    """取得目前登入帳號的個人基本資料"""
    user = _resolve_current_user(db, token)
    dept = None
    if user.department_code:
        dept = db.query(Department).filter(
            collate(Department.dept_code, "utf8mb4_unicode_ci") == collate(user.department_code, "utf8mb4_unicode_ci")
        ).first()
    return {
        "id": user.id,
        "username": user.username,
        "display_name": _user_display_name(user),
        "email": user.email,
        "department_code": user.department_code,
        "department_name_zh": dept.dept_name_zh if dept else None,
        "department_name_en": dept.dept_name_en if dept else None,
        "is_superuser": bool(getattr(user, "is_superuser", False)),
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
