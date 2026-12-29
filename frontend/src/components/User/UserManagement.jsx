import React, { useState, useEffect, useMemo } from 'react';
import { Plus, Trash2, Shield, Mail, Clock, Unlock, Lock, ChevronDown, Settings, Edit3, Users, Layers } from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';
import { formatDateTime } from '../../utils/date';
import RolePermissionManager from './RolePermissionManager';

const SCOPE_SHORT_LABELS = {
  all: '全公司',
  department: '本部門',
  self: '僅本人',
};

const UserManagement = () => {
  const authUser = AuthUser.fromStorage();
  const currentUserId = authUser.userId;
  const isSuperuser = authUser.isSuperuser || authUser.roleCode === 'superadmin';
  const myDeptId = authUser.deptId;
  const departmentCode = authUser.departmentCode;
  const myRank = authUser.roleRank;
  const myDataScope = authUser.dataScope;

  const canViewUsers = authUser.hasPermission('users.view');
  const hasManagePermission = authUser.hasPermission('users.manage');
  const hasDeletePermission = authUser.hasPermission('users.delete');
  const canManageRoles = authUser.hasPermission('roles.manage');

  const isCurrentUser = (id) => String(currentUserId) === String(id);
  const getDisplayName = (u) => (u?.display_name || '').trim() || u?.username || '';

  const [activeSubTab, setActiveSubTab] = useState(canViewUsers ? 'users' : 'roles');
  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newUser, setNewUser] = useState({
    username: '',
    display_name: '',
    password: '',
    email: '',
    role_id: '',
    app_id: [],
    dept_id: myDeptId ? String(myDeptId) : '',
  });
  const [apps, setApps] = useState([]);
  const [isAppMenuOpen, setIsAppMenuOpen] = useState(false);
  const [isDeptSelectOpen, setIsDeptSelectOpen] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [isPermissionModalOpen, setIsPermissionModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [selectedAppIds, setSelectedAppIds] = useState([]);

  // Edit Role/Dept Modal
  const [editingProfileUser, setEditingProfileUser] = useState(null);
  const [editRoleDeptForm, setEditRoleDeptForm] = useState({
    display_name: '',
    role_id: '',
    dept_id: '',
  });
  const [savingRoleDept, setSavingRoleDept] = useState(false);

  useEffect(() => {
    if (canViewUsers) {
      fetchUsers();
    } else {
      setLoading(false);
    }
    fetchStoreApps();
    fetchDepartments();
    fetchRoles();
  }, []);

  const fetchUsers = async () => {
    try {
      const data = await api.getUsers();
      setUsers(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Failed to fetch users:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchRoles = async () => {
    try {
      const data = await api.getRoles();
      const list = Array.isArray(data) ? data : [];
      setRoles(list);
      const assignable = list.filter((r) => r.is_active && (isSuperuser ? true : r.rank < myRank));
      const defaultRole = assignable.find((r) => r.code === 'staff') || assignable[0];
      if (defaultRole) {
        setNewUser((prev) => (prev.role_id ? prev : { ...prev, role_id: String(defaultRole.id) }));
      }
    } catch (err) {
      console.error('Failed to fetch roles:', err);
      setRoles([]);
    }
  };

  const fetchStoreApps = async () => {
    try {
      const res = await api.getStoreApps();

      setApps(res.data || []);
    } catch (err) {
      console.error('Failed to fetch store apps:', err);
    }
  };

  const fetchDepartments = async () => {
    try {
      const res = await api.getDepartments();
      if (Array.isArray(res)) setDepartments(res);
      else if (res && Array.isArray(res.data)) setDepartments(res.data);
      else setDepartments([]);
    } catch (err) {
      console.error('Failed to fetch departments:', err);
      setDepartments([]);
    }
  };

  const assignableRoles = useMemo(
    () => roles.filter((r) => r.is_active && (isSuperuser ? true : r.rank < myRank)),
    [roles, isSuperuser, myRank]
  );

  const selectedCreateRole = useMemo(
    () => roles.find((r) => String(r.id) === String(newUser.role_id)) || null,
    [roles, newUser.role_id]
  );

  const handleCreateUser = async (e) => {
    e.preventDefault();

    if (!hasManagePermission) {
      alert('您沒有權限建立新使用者，請聯絡管理員！');
      return;
    }

    if (!newUser.username || !newUser.password || !newUser.email) {
      alert('請填寫完整的帳號、密碼與電子郵件！');
      return;
    }

    if (!newUser.role_id) {
      alert('請選擇階級角色！');
      return;
    }

    const targetIsSuper = selectedCreateRole?.code === 'superadmin';
    if (!targetIsSuper && myDataScope !== 'department' && !newUser.dept_id && !departmentCode) {
      alert('請選擇所屬部門！');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(newUser.email)) {
      alert('請輸入有效的電子郵件格式！ (例如: example@domain.com)');
      return;
    }

    try {
      const payload = {
        username: newUser.username.trim(),
        display_name: (newUser.display_name || '').trim() || newUser.username.trim(),
        password: newUser.password,
        email: newUser.email.trim(),
        role_id: Number(newUser.role_id),
        dept_id: targetIsSuper
          ? null
          : (newUser.dept_id ? Number(newUser.dept_id) : (myDeptId ? Number(myDeptId) : null)),
        dept_code: targetIsSuper ? null : departmentCode,
        app_id: newUser.app_id === null ? null : (newUser.app_id || []),
      };
      await api.createUser(payload);
      setShowCreateModal(false);
      const defaultRole = assignableRoles.find((r) => r.code === 'staff') || assignableRoles[0];
      setNewUser({
        username: '',
        display_name: '',
        password: '',
        email: '',
        role_id: defaultRole ? String(defaultRole.id) : '',
        dept_id: myDeptId ? String(myDeptId) : '',
        app_id: [],
      });
      fetchUsers();
      alert('使用者建立成功');
    } catch (err) {
      console.error('Failed to create user:', err);

      let errorMsg = '建立失敗，請稍後再試';
      if (err.response && err.response.data && err.response.data.detail) {
        const detail = err.response.data.detail;

        if (detail === "accountExists") {
          errorMsg = '建立失敗：此帳號已被註冊！';
        } else if (detail === "emailExists") {
          errorMsg = '建立失敗：此電子郵件已被註冊！';
        } else {
          errorMsg = `建立失敗：${detail}`;
        }
      }

      alert(errorMsg);
    }
  };

  const handleDeleteUser = async (user) => {

    if (String(user.id) === String(currentUserId)) {
      alert('無法刪除當前登入的帳號！');
      return;
    }

    if (user.is_superuser) {
      alert('無法刪除超級管理員 (Superuser) 帳號！');
      return;
    }

    if (window.confirm(`確定要刪除使用者「${getDisplayName(user)}」嗎？`)) {
      try {
        await api.deleteUser(user.id);

        alert('使用者刪除成功！');

        if (typeof fetchUsers === 'function') {
          fetchUsers();
        }
      } catch (err) {
        console.error('Failed to delete user:', err);
        const errorMsg = err.response?.data?.detail || '刪除失敗，請確認您的權限或稍後再試。';
        alert(errorMsg);
      }
    }
  };

  const handleToggleUserActive = async (user) => {
    const actionText = user.is_active ? '停用' : '啟用';

    const confirmToggle = window.confirm(`確定要將使用者「${getDisplayName(user)}」${actionText} 嗎？`);
    if (!confirmToggle || currentUserId === user.id || (user.is_superuser && user.is_active)) return;

    try {
      await api.toggleUserActiveStatus(user.id);

      alert(`帳號${actionText}成功！`);

      if (typeof fetchUsers === 'function') {
        fetchUsers();
      }
    } catch (err) {
      console.error(`${actionText}失敗:`, err);
      const errorMsg = err.response?.data?.detail || `${actionText}失敗，請確認權限或稍後再試。`;
      alert(errorMsg);
    }
  };

  const handlePromotionORDemotion = async (user) => {
    const isCurrentlyPromoted = user.permission_level === 3;

    let action = "promote";
    let confirmMessage = `確定要將使用者「${getDisplayName(user)}」提升為高級管理員嗎？`;

    if (isCurrentlyPromoted) {
      if (!isSuperuser) {
        alert("權限不足，只有超級管理員可以將他人降職！");
        return;
      }
      action = "demote";
      confirmMessage = `確定要將管理員「${getDisplayName(user)}」降職嗎？`;
    }

    const proceed = window.confirm(confirmMessage);
    if (!proceed) return;

    try {
      await api.updateUserPermission(user.id, action);

      alert(action === "promote" ? `已成功提升「${getDisplayName(user)}」！` : `已成功降職「${getDisplayName(user)}」！`);
      if (typeof fetchUsers === 'function') fetchUsers();
    } catch (err) {
      console.error('權限變更失敗:', err);
      alert(err.response?.data?.detail || '操作失敗，請檢查權限。');
    }
  };

  const handleEditAppPermissions = (user) => {
    setEditingUser(user);
    setSelectedAppIds(user.app_id || []);
    setIsPermissionModalOpen(true);
  };

  const handleCheckboxChange = (appId) => {
    setSelectedAppIds((prev) =>
      prev.includes(appId)
        ? prev.filter((id) => id !== appId)
        : [...prev, appId]
    );
  };

  const getUserRank = (user) => Number(user.role_rank ?? (user.is_superuser ? 100 : (user.permission_level >= 3 ? 70 : (user.permission_level === 2 ? 50 : 10))));

  const canManageTargetUser = (user) => {
    if (!hasManagePermission || isCurrentUser(user.id)) return false;
    if (isSuperuser) return !user.is_superuser;
    if (user.is_superuser) return false;
    return myRank > getUserRank(user);
  };

  const canEditUserAppPermissions = (user) => canManageTargetUser(user);

  const canToggleUserActive = (user) => canManageTargetUser(user);

  const openEditRoleDeptModal = (user) => {
    setEditingProfileUser(user);
    setEditRoleDeptForm({
      display_name: getDisplayName(user),
      role_id: user.role_id ? String(user.role_id) : '',
      dept_id: user.dept_id ? String(user.dept_id) : '',
    });
  };

  const handleSaveRoleDept = async (e) => {
    e.preventDefault();
    if (!editingProfileUser) return;
    setSavingRoleDept(true);
    try {
      const selectedRole = roles.find((r) => String(r.id) === String(editRoleDeptForm.role_id));
      const targetIsSuper = selectedRole?.code === 'superadmin';
      await api.updateUserRoleDept(editingProfileUser.id, {
        display_name: (editRoleDeptForm.display_name || '').trim() || getDisplayName(editingProfileUser),
        role_id: editRoleDeptForm.role_id ? Number(editRoleDeptForm.role_id) : undefined,
        dept_id: targetIsSuper ? null : (editRoleDeptForm.dept_id ? Number(editRoleDeptForm.dept_id) : null),
      });
      setEditingProfileUser(null);
      await fetchUsers();
      alert('已成功更新帳號階級與部門設定');
    } catch (err) {
      alert(`更新失敗：${err?.response?.data?.detail || err?.message || '請稍後再試'}`);
    } finally {
      setSavingRoleDept(false);
    }
  };

  const handleSavePermissions = async () => {
    if (!editingUser) return;

    try {
      await api.updateUserAppPermissions(editingUser.id, selectedAppIds);
      setIsPermissionModalOpen(false);
      setEditingUser(null);

      if (typeof fetchUsers === 'function') {
        await fetchUsers();
      }

      alert("用戶 App 權限已成功更新！");
    } catch (err) {
      console.error("更新 App 權限失敗:", err);
      const errorDetail = err.response?.data?.detail || err.message || '請稍後再試。';
      alert(`更新失敗：${errorDetail}`);
    }
  };

  const handleSetAppPermissionsNull = async () => {
    if (!editingUser) return;
    if (!window.confirm(
      `確定要將「${getDisplayName(editingUser)}」的授權應用程式清單設為 NULL（不限制，可存取全部 App）嗎？\n修改後需請該帳號重新登入才會生效。`
    )) return;

    try {
      await api.updateUserAppPermissions(editingUser.id, null);
      setIsPermissionModalOpen(false);
      setEditingUser(null);

      if (typeof fetchUsers === 'function') {
        await fetchUsers();
      }

      alert('已將授權應用程式清單設為 NULL（不限制，可存取全部 App）。請提醒該帳號重新登入生效。');
    } catch (err) {
      console.error("設為 NULL 失敗:", err);
      const errorDetail = err.response?.data?.detail || err.message || '請稍後再試。';
      alert(`設定失敗：${errorDetail}`);
    }
  };

  const filteredUsers = (users || []).filter((user) => {
    const q = (searchTerm || '').trim().toLowerCase();
    if (!q) return true;
    return (
      getDisplayName(user).toLowerCase().includes(q) ||
      (user.email || '').toLowerCase().includes(q) ||
      String(user.department_code || '').toLowerCase().includes(q)
    );
  });

  // #region 新增使用者 Modal
  const createUserModal = showCreateModal ? (
    <div className="fixed z-10 inset-0 overflow-y-auto">
      <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
        <div className="fixed inset-0 transition-opacity" aria-hidden="true">
          <div className="absolute inset-0 bg-gray-500 opacity-75"></div>
        </div>

        <div className="inline-block align-bottom bg-white rounded-3xl text-left overflow-visible shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-lg w-full max-h-[calc(100vh-4rem)] overflow-y-auto">
          <form onSubmit={handleCreateUser}>
            <div className="bg-white px-4 pt-5 pb-4 sm:p-6 sm:pb-4">
              <h3 className="text-lg leading-6 font-medium text-gray-900 mb-4">
                新增管理員帳號
              </h3>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700">
                    帳號 (Username) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    className="form-input"
                    value={newUser.username}
                    onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                    placeholder="登入用帳號名稱"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700">
                    顯示名稱 (Display Name)
                  </label>
                  <input
                    type="text"
                    maxLength={100}
                    className="form-input"
                    value={newUser.display_name}
                    onChange={(e) => setNewUser({ ...newUser, display_name: e.target.value })}
                    placeholder="顯示於系統介面，留空則預設同帳號"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700">
                    密碼 (Password) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="password"
                    required
                    className="form-input"
                    value={newUser.password}
                    onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                    placeholder="設定一組安全的密碼"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700">
                    電子郵件 (Email) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="email"
                    className="form-input"
                    value={newUser.email}
                    onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                    placeholder="manager@example.com"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700">
                    階級角色 (Role) <span className="text-red-500">*</span>
                  </label>
                  <select
                    required
                    className="form-select mt-1"
                    value={newUser.role_id}
                    onChange={(e) => setNewUser({ ...newUser, role_id: e.target.value })}
                  >
                    <option value="">-- 請選擇階級角色 --</option>
                    {assignableRoles.map((r) => (
                      <option key={r.id} value={String(r.id)}>
                        {r.name_zh} ({r.code}) — Rank {r.rank} · {SCOPE_SHORT_LABELS[r.data_scope] || r.data_scope}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedCreateRole?.code !== 'superadmin' && (
                  <div className="mt-4 space-y-4">

                    <div className="relative mb-4">
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-sm font-medium text-gray-700">
                          所屬 App 專案 (選填，可多選)
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setNewUser({ ...newUser, app_id: null });
                            setIsAppMenuOpen(false);
                          }}
                          className={`text-xs px-2 py-0.5 rounded border transition ${
                            newUser.app_id === null
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-300 font-semibold'
                              : 'bg-gray-50 text-gray-600 border-gray-300 hover:bg-gray-100'
                          }`}
                        >
                          設為 NULL（不限制）
                        </button>
                      </div>

                      <div
                        className="mt-1 p-2 border border-gray-300 rounded-md bg-white text-sm cursor-pointer min-h-[38px] flex flex-wrap gap-1 items-center justify-between shadow-sm"
                        onClick={() => setIsAppMenuOpen(!isAppMenuOpen)}
                      >
                        <div className="flex flex-wrap gap-1 items-center flex-1">
                          {newUser.app_id === null && (
                            <span className="block text-xs font-semibold text-emerald-700">NULL（不限制，可存取全部 App）</span>
                          )}
                          {Array.isArray(newUser.app_id) && newUser.app_id.length === 0 && (
                            <span className="block text-sm font-medium text-gray-700">-- 請選擇已存在的應用程式 --</span>
                          )}
                          {(newUser.app_id || []).map(id => {
                            const foundApp = Array.isArray(apps) ? apps.find(a => a.app_id === id) : null;
                            const displayName = foundApp && foundApp.name ? `${foundApp.name} (${id})` : id;
                            return (
                              <span key={id} className="bg-indigo-100 text-indigo-800 text-xs px-2 py-0.5 rounded-md flex items-center gap-1 font-medium">
                                {displayName}
                                <button
                                  type="button"
                                  className="text-indigo-400 hover:text-indigo-600 font-bold ml-0.5 text-sm"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setNewUser({ ...newUser, app_id: (newUser.app_id || []).filter(item => item !== id) });
                                  }}
                                >
                                  ×
                                </button>
                              </span>
                            );
                          })}
                        </div>
                        <div className="text-gray-400 ml-2 px-1">
                          <ChevronDown className={`h-4 w-4 transform transition-transform duration-200 ${isAppMenuOpen ? 'rotate-180' : ''}`} />
                        </div>
                      </div>

                      {isAppMenuOpen && (
                        <div className="absolute left-0 right-0 z-50 mt-1 max-h-40 overflow-y-auto rounded-md bg-white shadow-lg border border-gray-200 py-1">
                          {Array.isArray(apps) && apps.map((app) => {
                            const isSelected = (newUser.app_id || []).includes(app.app_id);
                            return (
                              <div
                                key={app.app_id}
                                className={`cursor-pointer select-none p-2.5 text-sm hover:bg-indigo-600 hover:text-white flex justify-between items-center ${isSelected ? 'bg-indigo-50 text-indigo-600 font-semibold' : 'text-gray-900'
                                  }`}
                                onClick={() => {
                                  let updatedIds = [...(newUser.app_id || [])];
                                  if (isSelected) {
                                    updatedIds = updatedIds.filter(id => id !== app.app_id);
                                  } else {
                                    updatedIds.push(app.app_id);
                                  }
                                  setNewUser({ ...newUser, app_id: updatedIds });
                                  setIsAppMenuOpen(false);
                                }}
                              >
                                <span>{app.name ? `${app.name} (${app.app_id})` : app.app_id}</span>
                                {isSelected && <span className="text-indigo-600 font-bold">✓</span>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="w-full">
                      <label className="block text-sm font-medium text-gray-700">
                        分配所屬部門 (Department)
                      </label>
                      <div className="relative w-full mt-1">
                        <select
                          className="form-select disabled:bg-slate-100"
                          disabled={myDataScope === 'department' && Boolean(myDeptId)}
                          value={newUser.dept_id || (myDeptId ? String(myDeptId) : '')}
                          onFocus={() => {
                            setIsAppMenuOpen(false);
                            setIsDeptSelectOpen(true);
                          }}
                          onBlur={() => setIsDeptSelectOpen(false)}
                          onChange={(e) => {
                            setNewUser({ ...newUser, dept_id: e.target.value });
                            setIsDeptSelectOpen(false);
                            e.target.blur();
                          }}
                          required={selectedCreateRole?.code !== 'superadmin'}
                        >
                          <option value="">-- 請選擇部門 --</option>
                          {Array.isArray(departments) && departments.map((dept) => {
                            const displayLabel = `${dept.dept_name_zh} / ${dept.dept_name_en}`;
                            return (
                              <option key={dept.dept_id} value={String(dept.dept_id)}>
                                {displayLabel} ({dept.dept_code})
                              </option>
                            );
                          })}
                        </select>
                        <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400">
                          <ChevronDown
                            className={`h-4 w-4 transform transition-transform duration-200 ${isDeptSelectOpen ? 'rotate-180' : 'rotate-0'}`}
                          />
                        </div>
                      </div>
                      {myDataScope === 'department' && (
                        <p className="text-[11px] text-slate-500 mt-1">部門主管僅能在所屬部門 ({departmentCode}) 內建立人員。</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="bg-gray-50 px-4 py-3 sm:px-6 sm:flex sm:flex-row-reverse">
              <button
                type="submit"
                className="modal-primary-button"
              >
                建立
              </button>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="modal-secondary-button"
              >
                取消
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  ) : null;
  // #endregion

  if (loading) {
    return <div className="text-center py-12 text-gray-500">載入中...</div>;
  }

  return (
    <div className="space-y-5">
      {canManageRoles && (
        <div className="bg-white rounded-2xl border border-slate-200 p-2 shadow-sm flex flex-wrap gap-2">
          {[
            ...(canViewUsers ? [{ id: 'users', label: '帳號與部門人員清單', icon: Users }] : []),
            { id: 'roles', label: '階級與權限管理', icon: Shield },
            { id: 'policies', label: '部門權限覆寫策略', icon: Layers },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSubTab(tab.id)}
                className={`inline-flex items-center px-4 py-2 rounded-xl text-xs font-semibold transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 mr-1.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      {activeSubTab === 'roles' && canManageRoles && (
        <RolePermissionManager mode="roles" />
      )}

      {activeSubTab === 'policies' && canManageRoles && (
        <RolePermissionManager mode="policies" />
      )}

      {activeSubTab === 'users' && (
      <>
      <div className="flex flex-wrap justify-between items-center gap-3 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
        <div>
          <h2 className="text-xl font-bold text-slate-900">帳號與部門權限清單</h2>
          <p className="text-xs text-slate-500 mt-0.5">共 {filteredUsers.length} 位系統帳號</p>
        </div>
        {hasManagePermission && (
          <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-semibold rounded-xl shadow-sm text-white bg-indigo-600 hover:bg-indigo-700 transition"
          >
            <Plus className="h-4 w-4 mr-2" />
            新增使用者
          </button>
        )}
      </div>

      {/* 搜尋欄 */}
      <div className="flex items-center gap-2 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="搜尋使用者、Email、部門代碼..."
          className="form-input mt-0 w-full max-w-md"
        />
        {searchTerm && (
          <button onClick={() => setSearchTerm('')} className="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700">清除</button>
        )}
      </div>

      <div className="bg-white shadow-sm border border-slate-200 overflow-hidden rounded-2xl overflow-x-auto max-w-full">
        <table className="min-w-full divide-y divide-gray-200">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                使用者
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                Email
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                狀態
              </th>
              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                最後登入
              </th>
              <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                操作
              </th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-gray-200">
            {filteredUsers.map((user) => (
              <tr key={user.id} className="hover:bg-gray-50">
                <td className="px-6 py-4 whitespace-nowrap">
                  <div className="flex items-center">
                    <div className="flex-shrink-0 h-10 w-10 bg-indigo-100 rounded-full flex items-center justify-center">
                      <Shield className="h-5 w-5 text-indigo-600" />
                    </div>
                    <div className="ml-4">
                      <div className="text-sm font-medium text-gray-900">
                        {getDisplayName(user)}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${
                          user.role_code === 'superadmin' || user.is_superuser
                            ? 'bg-red-100 text-red-800'
                            : user.role_code === 'admin' || (user.role_rank ?? 0) >= 70
                              ? 'bg-purple-100 text-purple-800'
                              : user.role_code === 'dept_manager' || (user.role_rank ?? 0) >= 40
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-gray-100 text-gray-700'
                        }`}>
                          {user.role_name_zh || (user.is_superuser ? '超級管理員' : '普通職員')}
                        </span>
                        {user.data_scope && (
                          <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-slate-100 text-slate-500">
                            {SCOPE_SHORT_LABELS[user.data_scope] || user.data_scope}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-gray-500 mt-1">
                        {user.department_code ? (
                          <span className="font-semibold text-gray-700">
                            部門：{user.department_code} ({user.department_name_zh} / {user.department_name_en})
                          </span>
                        ) : (
                          null
                        )}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <div className="flex items-center text-sm text-gray-900">
                    <Mail className="h-4 w-4 mr-2 text-gray-400" />
                    {user.email || '-'}
                  </div>
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  {user.is_active ? (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                      啟用
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">
                      停用
                    </span>
                  )}
                </td>
                <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  <div className="flex items-center">
                    <Clock className="h-4 w-4 mr-1 text-gray-400" />
                    {formatDateTime(user.last_login) ?? '從未登入'}
                  </div>
                </td>
                {/* 操作欄位  */}
                {canManageTargetUser(user) && (
                  <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                    <div className="flex items-center justify-end gap-1.5">

                      {/* 編輯階級與部門 */}
                      <button
                        onClick={() => openEditRoleDeptModal(user)}
                        className="transition-colors p-1 rounded bg-gray-50 border border-gray-100 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 hover:border-indigo-100"
                        title="編輯階級與部門"
                      >
                        <Edit3 className="h-5 w-5" />
                      </button>

                      {/* 變更 App 權限按鈕 */}
                      {canEditUserAppPermissions(user) && (
                        <button
                          onClick={() => handleEditAppPermissions(user)}
                          className="transition-colors p-1 rounded bg-gray-50 border border-gray-100 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 hover:border-indigo-100"
                          title="變更 App 權限"
                        >
                          <Settings className="h-5 w-5" />
                        </button>
                      )}

                      {/* 啟用/停用按鈕 */}
                      {canToggleUserActive(user) && (
                        <button
                          onClick={() => handleToggleUserActive(user)}
                          className={`transition-colors p-1 rounded bg-gray-50 border border-gray-100 ${user.is_active
                            ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                            : 'text-indigo-600 hover:text-indigo-900 hover:bg-indigo-50'
                            }`}
                          title={user.is_active ? "停用帳號" : "啟用帳號"}
                        >
                          {user.is_active ? <Unlock className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
                        </button>
                      )}

                      {/* 刪除使用者按鈕 */}
                      {hasDeletePermission && (
                        <button
                          onClick={() => handleDeleteUser(user)}
                          className="text-red-500 hover:text-red-900 hover:bg-red-50 bg-gray-50 border border-gray-100 p-1 rounded transition-colors"
                          title="刪除使用者"
                        >
                          <Trash2 className="h-5 w-5" />
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 變更App權限區域 */}
      {isPermissionModalOpen && editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40 backdrop-blur-sm">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-6 animate-fade-in">

            {/* 彈窗標題 */}
            <div className="mb-4">
              <h3 className="text-lg font-medium text-gray-900">修改 App 存取權限</h3>
              <p className="text-sm text-gray-500 mt-1">
                正在編輯使用者：<span className="font-semibold text-gray-700">{getDisplayName(editingUser)}</span>
              </p>
              <div className="mt-2">
                {editingUser.app_id_is_null ? (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    目前設定：NULL（不限制，可存取全部 App）
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                    目前設定：已限定 {(editingUser.app_id || []).length} 個 App
                  </span>
                )}
              </div>
            </div>

            {/* App 列表複選框區域 */}
            <div className="max-h-60 overflow-y-auto border border-gray-200 rounded-md p-3 space-y-2 mb-6 bg-gray-50">
              {Array.isArray(apps) && apps.length > 0 ? (
                apps.map((app) => (
                  <label
                    key={app.app_id}
                    className="app-option"
                  >
                    <input
                      type="checkbox"
                      className="app-checkbox"
                      checked={selectedAppIds.includes(app.app_id)}
                      onChange={() => handleCheckboxChange(app.app_id)}
                    />
                    <div className="text-sm">
                      <p className="app-name">{app.name || app.app_name}</p>
                      <p className="app-id">{app.app_id}</p>
                    </div>
                  </label>
                ))
              ) : (
                <p className="app-empty">無可用的 App 列表</p>
              )}
            </div>

            {/* 按鈕操作區域 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleSetAppPermissionsNull}
                className="px-3 py-2 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-300 hover:bg-emerald-100 transition"
                title="清空為 NULL，使此帳號不限制可檢視與管理的 App"
              >
                設為 NULL（不限制全部 App）
              </button>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsPermissionModalOpen(false);
                    setEditingUser(null);
                  }}
                  className="permission-modal-secondary-button"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSavePermissions}
                  className="permission-modal-primary-button"
                >
                  確認儲存
                </button>
              </div>
            </div>

          </div>
        </div>
      )}
      {createUserModal}

      {/* 編輯階級與部門 Modal */}
      {editingProfileUser && (
        <div className="fixed inset-0 z-50 !mt-0 flex items-center justify-center bg-slate-950/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <form onSubmit={handleSaveRoleDept}>
              <div className="px-6 py-4 bg-slate-900 text-white">
                <h3 className="text-base font-bold">編輯帳號階級與部門</h3>
                <p className="text-xs text-slate-300 mt-0.5">
                  對象：{getDisplayName(editingProfileUser)}
                </p>
              </div>
              <div className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">顯示名稱</label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={editRoleDeptForm.display_name}
                    onChange={(e) => setEditRoleDeptForm({ ...editRoleDeptForm, display_name: e.target.value })}
                    className="form-input mt-0"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">階級角色</label>
                  <select
                    required
                    value={editRoleDeptForm.role_id}
                    onChange={(e) => setEditRoleDeptForm({ ...editRoleDeptForm, role_id: e.target.value })}
                    className="form-select mt-0"
                  >
                    {assignableRoles.map((r) => (
                      <option key={r.id} value={String(r.id)}>
                        {r.name_zh} ({r.code}) — Rank {r.rank}
                      </option>
                    ))}
                  </select>
                </div>
                {roles.find((r) => String(r.id) === String(editRoleDeptForm.role_id))?.code !== 'superadmin' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">所屬部門</label>
                    <select
                      disabled={myDataScope === 'department' && Boolean(myDeptId)}
                      value={editRoleDeptForm.dept_id}
                      onChange={(e) => setEditRoleDeptForm({ ...editRoleDeptForm, dept_id: e.target.value })}
                      className="form-select mt-0 disabled:bg-slate-100"
                    >
                      <option value="">未指定部門</option>
                      {departments.map((dept) => (
                        <option key={dept.dept_id} value={String(dept.dept_id)}>
                          {dept.dept_name_zh} ({dept.dept_code})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingProfileUser(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingRoleDept}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {savingRoleDept ? '儲存中...' : '確認儲存'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
};

export default UserManagement;