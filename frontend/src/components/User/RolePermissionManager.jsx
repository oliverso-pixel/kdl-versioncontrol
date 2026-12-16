import React, { useEffect, useMemo, useState } from 'react';
import {
  Shield,
  Plus,
  Edit3,
  Trash2,
  Building2,
  CheckCircle2,
  AlertCircle,
  Save,
  Lock,
  Layers,
} from 'lucide-react';
import api from '../../services/api';

const SCOPE_LABELS = {
  all: { label: '全公司範圍', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  department: { label: '僅所屬部門', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  self: { label: '僅本人裝置', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
};

const RolePermissionManager = ({ mode = 'roles' }) => {
  const [loading, setLoading] = useState(true);
  const [catalog, setCatalog] = useState({ modules: [], permissions: [] });
  const [roles, setRoles] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [banner, setBanner] = useState(null);

  // Role modal state
  const [showRoleModal, setShowRoleModal] = useState(false);
  const [editingRole, setEditingRole] = useState(null);
  const [roleForm, setRoleForm] = useState({
    code: '',
    name_zh: '',
    name_en: '',
    description: '',
    rank: 30,
    data_scope: 'department',
    permissions: [],
  });
  const [savingRole, setSavingRole] = useState(false);

  // Policy matrix state
  const [selectedDeptId, setSelectedDeptId] = useState('');
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [policyDraft, setPolicyDraft] = useState({}); // { [permission_key]: 'allow' | 'deny' }
  const [savingPolicy, setSavingPolicy] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [catRes, rolesRes, deptsRes, polRes] = await Promise.all([
        api.getPermissionsCatalog(),
        api.getRoles(),
        api.getDepartments(),
        api.getDepartmentPolicies(),
      ]);
      const cat = catRes || { modules: [], permissions: [] };
      const roleList = Array.isArray(rolesRes) ? rolesRes : [];
      const deptList = Array.isArray(deptsRes) ? deptsRes : (deptsRes?.data || []);
      const polList = Array.isArray(polRes) ? polRes : [];

      setCatalog(cat);
      setRoles(roleList);
      setDepartments(deptList);
      setPolicies(polList);

      if (!selectedDeptId && deptList.length > 0) {
        const itDept = deptList.find((d) => String(d.dept_code).toUpperCase() === 'IT');
        setSelectedDeptId(String((itDept || deptList[0]).dept_id));
      }
      if (!selectedRoleId && roleList.length > 0) {
        const adminRole = roleList.find((r) => r.code === 'admin') || roleList.find((r) => r.code !== 'superadmin');
        if (adminRole) setSelectedRoleId(String(adminRole.id));
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: `載入階級與權限資料失敗：${err?.response?.data?.detail || err?.message || '未知錯誤'}`,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  // Sync draft when department, role, or saved policies change
  useEffect(() => {
    if (!selectedDeptId || !selectedRoleId) return;
    const nextDraft = {};
    policies
      .filter((p) => String(p.dept_id) === String(selectedDeptId) && String(p.role_id) === String(selectedRoleId))
      .forEach((p) => {
        nextDraft[p.permission_key] = p.effect;
      });
    setPolicyDraft(nextDraft);
  }, [selectedDeptId, selectedRoleId, policies]);

  const permissionsByModule = useMemo(() => {
    const map = {};
    (catalog.permissions || []).forEach((p) => {
      if (!map[p.module]) map[p.module] = [];
      map[p.module].push(p);
    });
    return map;
  }, [catalog]);

  const nonSuperRoles = useMemo(
    () => roles.filter((r) => r.code !== 'superadmin'),
    [roles]
  );

  const selectedRoleObj = useMemo(
    () => roles.find((r) => String(r.id) === String(selectedRoleId)) || null,
    [roles, selectedRoleId]
  );

  const selectedDeptObj = useMemo(
    () => departments.find((d) => String(d.dept_id) === String(selectedDeptId)) || null,
    [departments, selectedDeptId]
  );

  const policySummaryGroups = useMemo(() => {
    const groups = {};
    policies.forEach((p) => {
      const k = `${p.dept_id}_${p.role_id}`;
      if (!groups[k]) {
        groups[k] = {
          dept_id: p.dept_id,
          dept_code: p.dept_code,
          dept_name_zh: p.dept_name_zh,
          role_id: p.role_id,
          role_code: p.role_code,
          role_name_zh: p.role_name_zh,
          allowCount: 0,
          denyCount: 0,
        };
      }
      if (p.effect === 'allow') groups[k].allowCount += 1;
      else if (p.effect === 'deny') groups[k].denyCount += 1;
    });
    return Object.values(groups);
  }, [policies]);

  const openCreateRole = () => {
    setBanner(null);
    setEditingRole(null);
    setRoleForm({
      code: '',
      name_zh: '',
      name_en: '',
      description: '',
      rank: 30,
      data_scope: 'department',
      permissions: ['dashboard.view', 'store.view', 'store.download', 'devices.view'],
    });
    setShowRoleModal(true);
  };

  const openEditRole = (role) => {
    setBanner(null);
    setEditingRole(role);
    setRoleForm({
      code: role.code,
      name_zh: role.name_zh || '',
      name_en: role.name_en || '',
      description: role.description || '',
      rank: Number(role.rank || 10),
      data_scope: role.data_scope || 'self',
      permissions: Array.isArray(role.permissions) ? [...role.permissions] : [],
    });
    setShowRoleModal(true);
  };

  const toggleRolePerm = (permKey) => {
    if (editingRole?.code === 'superadmin') return;
    setRoleForm((prev) => {
      const exists = prev.permissions.includes(permKey);
      return {
        ...prev,
        permissions: exists
          ? prev.permissions.filter((k) => k !== permKey)
          : [...prev.permissions, permKey],
      };
    });
  };

  const toggleModuleAll = (moduleKey) => {
    if (editingRole?.code === 'superadmin') return;
    const modKeys = (permissionsByModule[moduleKey] || []).map((p) => p.key);
    const allSelected = modKeys.every((k) => roleForm.permissions.includes(k));
    setRoleForm((prev) => {
      const nextSet = new Set(prev.permissions);
      if (allSelected) {
        modKeys.forEach((k) => nextSet.delete(k));
      } else {
        modKeys.forEach((k) => nextSet.add(k));
      }
      return { ...prev, permissions: Array.from(nextSet) };
    });
  };

  const handleSaveRole = async (e) => {
    e.preventDefault();
    setSavingRole(true);
    setBanner(null);
    try {
      if (editingRole) {
        const payload = {
          name_zh: roleForm.name_zh.trim(),
          name_en: roleForm.name_en.trim() || null,
          description: roleForm.description.trim() || null,
        };
        if (editingRole.code !== 'superadmin') {
          payload.rank = Number(roleForm.rank);
          payload.data_scope = roleForm.data_scope;
          payload.permissions = roleForm.permissions;
        }
        await api.updateRole(editingRole.id, payload);
        setBanner({ type: 'success', text: `已成功更新階級「${payload.name_zh}」` });
      } else {
        await api.createRole({
          code: roleForm.code.trim().toLowerCase(),
          name_zh: roleForm.name_zh.trim(),
          name_en: roleForm.name_en.trim() || null,
          description: roleForm.description.trim() || null,
          rank: Number(roleForm.rank),
          data_scope: roleForm.data_scope,
          permissions: roleForm.permissions,
        });
        setBanner({ type: 'success', text: `已成功新增階級「${roleForm.name_zh.trim()}」` });
      }
      setShowRoleModal(false);
      await loadAll();
      window.dispatchEvent(new Event('user-access-updated'));
    } catch (err) {
      alert(`儲存階級失敗：${err?.response?.data?.detail || err?.message || '未知錯誤'}`);
    } finally {
      setSavingRole(false);
    }
  };

  const handleDeleteRole = async (role) => {
    if (!window.confirm(`確定要刪除自訂階級「${role.name_zh} (${role.code})」嗎？`)) return;
    setBanner(null);
    try {
      await api.deleteRole(role.id);
      setBanner({ type: 'success', text: `已刪除階級「${role.name_zh}」` });
      await loadAll();
      window.dispatchEvent(new Event('user-access-updated'));
    } catch (err) {
      setBanner({
        type: 'error',
        text: err?.response?.data?.detail || err?.message || '刪除階級失敗',
      });
    }
  };

  const handleSetPolicyEffect = (permKey, nextEffect) => {
    setPolicyDraft((prev) => {
      const next = { ...prev };
      if (!nextEffect || nextEffect === 'inherit') {
        delete next[permKey];
      } else {
        next[permKey] = nextEffect;
      }
      return next;
    });
  };

  const handleSavePolicy = async () => {
    if (!selectedDeptId || !selectedRoleId) return;
    setSavingPolicy(true);
    setBanner(null);
    try {
      const allowPermissions = Object.entries(policyDraft)
        .filter(([, eff]) => eff === 'allow')
        .map(([k]) => k);
      const denyPermissions = Object.entries(policyDraft)
        .filter(([, eff]) => eff === 'deny')
        .map(([k]) => k);

      const res = await api.updateDepartmentPolicies({
        dept_id: Number(selectedDeptId),
        role_id: Number(selectedRoleId),
        allow_permissions: allowPermissions,
        deny_permissions: denyPermissions,
      });
      setBanner({
        type: 'success',
        text: res?.detail || '已儲存部門權限覆寫策略',
      });
      await loadAll();
      window.dispatchEvent(new Event('user-access-updated'));
    } catch (err) {
      setBanner({
        type: 'error',
        text: err?.response?.data?.detail || err?.message || '儲存部門策略失敗',
      });
    } finally {
      setSavingPolicy(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
        載入階級角色與部門權限策略中...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {banner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-medium flex items-center gap-2 border ${
            banner.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {mode === 'roles' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Shield className="w-5 h-5 text-indigo-600" />
                階級角色與預設權限管理
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Superadmin 可新增自訂階級，或調整各階級的權重 (Rank)、資料存取範圍與功能權限。
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateRole}
              className="inline-flex items-center px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition"
            >
              <Plus className="w-4 h-4 mr-1.5" />
              新增階級角色
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {roles.map((r) => {
              const scopeMeta = SCOPE_LABELS[r.data_scope] || SCOPE_LABELS.self;
              return (
                <div
                  key={r.id}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-bold text-slate-900">{r.name_zh}</h4>
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                          {r.code}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                          Rank {r.rank}
                        </span>
                        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${scopeMeta.cls}`}>
                          {scopeMeta.label}
                        </span>
                      </div>
                    </div>

                    {r.description && (
                      <p className="text-xs text-slate-600 leading-relaxed">{r.description}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 pt-1">
                      <span>已配置 {r.permissions?.length || 0} 項權限</span>
                      <span>·</span>
                      <span>使用帳號數：{r.user_count || 0}</span>
                      {r.is_system && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1 text-slate-600 font-medium">
                            <Lock className="w-3 h-3" /> 系統內建
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => openEditRole(r)}
                      className="inline-flex items-center px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                    >
                      <Edit3 className="w-3.5 h-3.5 mr-1" />
                      {r.code === 'superadmin' ? '檢視階級' : '編輯權限'}
                    </button>
                    {!r.is_system && (
                      <button
                        type="button"
                        onClick={() => handleDeleteRole(r)}
                        className="inline-flex items-center px-3 py-1.5 rounded-xl border border-rose-200 text-xs font-semibold text-rose-600 hover:bg-rose-50 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5 mr-1" />
                        刪除
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {mode === 'policies' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Layers className="w-5 h-5 text-indigo-600" />
                  部門階級權限覆寫策略
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  針對「特定部門 × 階級」額外開啟或關閉權限（例如：僅 IT 部門的系統管理員可管理企業商城、Wi-Fi、部門與系統設定）。
                </p>
              </div>
              <button
                type="button"
                onClick={handleSavePolicy}
                disabled={savingPolicy || !selectedDeptId || !selectedRoleId}
                className="inline-flex items-center px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition"
              >
                <Save className="w-4 h-4 mr-1.5" />
                {savingPolicy ? '儲存中...' : '儲存此部門策略'}
              </button>
            </div>

            {policySummaryGroups.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-[11px] font-semibold text-slate-500">已設定覆寫的組合：</span>
                {policySummaryGroups.map((g) => {
                  const isActive =
                    String(g.dept_id) === String(selectedDeptId) &&
                    String(g.role_id) === String(selectedRoleId);
                  return (
                    <button
                      key={`${g.dept_id}_${g.role_id}`}
                      type="button"
                      onClick={() => {
                        setSelectedDeptId(String(g.dept_id));
                        setSelectedRoleId(String(g.role_id));
                      }}
                      className={`text-[11px] px-2.5 py-1 rounded-full border font-medium transition ${
                        isActive
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {g.dept_name_zh || g.dept_code} ({g.dept_code}) × {g.role_name_zh}
                      {g.allowCount > 0 ? ` +${g.allowCount}` : ''}
                      {g.denyCount > 0 ? ` -${g.denyCount}` : ''}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2 pt-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-slate-500" />
                  目標部門 (dept_id)
                </label>
                <select
                  value={selectedDeptId}
                  onChange={(e) => setSelectedDeptId(e.target.value)}
                  className="form-select"
                >
                  {departments.map((d) => (
                    <option key={d.dept_id} value={String(d.dept_id)}>
                      {d.dept_name_zh} ({d.dept_code}) [ID: {d.dept_id}]
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                  <Shield className="w-3.5 h-3.5 text-slate-500" />
                  目標階級角色
                </label>
                <select
                  value={selectedRoleId}
                  onChange={(e) => setSelectedRoleId(e.target.value)}
                  className="form-select"
                >
                  {nonSuperRoles.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name_zh} ({r.code}) — Rank {r.rank}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {selectedDeptObj && selectedRoleObj && (
            <div className="space-y-4">
              {(catalog.modules || []).map((mod) => {
                const modPerms = permissionsByModule[mod.module] || [];
                const baseSet = new Set(selectedRoleObj.permissions || []);
                return (
                  <div key={mod.module} className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                    <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                        {mod.module_zh}
                      </h4>
                      <span className="text-[11px] text-slate-500">
                        對象：{selectedDeptObj.dept_name_zh} × {selectedRoleObj.name_zh}
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {modPerms.map((p) => {
                        const baseAllowed = baseSet.has(p.key);
                        const override = policyDraft[p.key] || 'inherit';
                        const effective =
                          override === 'allow' ? true : override === 'deny' ? false : baseAllowed;

                        return (
                          <div
                            key={p.key}
                            className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 hover:bg-slate-50/70"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-slate-900">{p.name_zh}</span>
                                <span className="text-[11px] font-mono text-slate-400">{p.key}</span>
                                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                                  baseAllowed
                                    ? 'bg-slate-100 text-slate-700 border-slate-200'
                                    : 'bg-white text-slate-400 border-slate-200'
                                }`}>
                                  預設：{baseAllowed ? '允許' : '無'}
                                </span>
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">{p.description}</p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium">
                                {[
                                  { id: 'inherit', label: '繼承', activeCls: 'bg-white text-slate-800 shadow-sm' },
                                  { id: 'allow', label: '允許', activeCls: 'bg-emerald-600 text-white shadow-sm' },
                                  { id: 'deny', label: '拒絕', activeCls: 'bg-rose-600 text-white shadow-sm' },
                                ].map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => handleSetPolicyEffect(p.key, opt.id)}
                                    className={`px-2.5 py-1 rounded-lg transition ${
                                      override === opt.id ? opt.activeCls : 'text-slate-600 hover:text-slate-900'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full min-w-[64px] text-center ${
                                effective
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-400 border border-slate-200'
                              }`}>
                                {effective ? '最終允許' : '無權限'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Create / Edit Role Modal */}
      {showRoleModal && (
        <div className="fixed inset-0 z-50 !mt-0 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
            <form onSubmit={handleSaveRole} className="flex flex-col max-h-[90vh]">
              <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
                <div>
                  <h3 className="text-base font-bold">
                    {editingRole ? `編輯階級：${editingRole.name_zh}` : '新增自訂階級角色'}
                  </h3>
                  <p className="text-xs text-slate-300 mt-0.5">
                    設定階級層級 (Rank)、資料存取範圍與預設功能權限鍵
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRoleModal(false)}
                  className="text-slate-300 hover:text-white text-sm font-semibold"
                >
                  關閉
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-5 flex-1">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      階級代碼 (code) *
                    </label>
                    <input
                      type="text"
                      required
                      disabled={Boolean(editingRole)}
                      value={roleForm.code}
                      onChange={(e) => setRoleForm({ ...roleForm, code: e.target.value })}
                      placeholder="例如：qa_lead（小寫英文/數字/底線）"
                      className="form-input mt-0 font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      中文名稱 (name_zh) *
                    </label>
                    <input
                      type="text"
                      required
                      value={roleForm.name_zh}
                      onChange={(e) => setRoleForm({ ...roleForm, name_zh: e.target.value })}
                      placeholder="例如：品管組長"
                      className="form-input mt-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      英文名稱 (name_en)
                    </label>
                    <input
                      type="text"
                      value={roleForm.name_en}
                      onChange={(e) => setRoleForm({ ...roleForm, name_en: e.target.value })}
                      placeholder="QA Lead"
                      className="form-input mt-0"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        階級權重 (1-99) *
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={editingRole?.code === 'superadmin' ? 100 : 99}
                        disabled={editingRole?.code === 'superadmin'}
                        required
                        value={roleForm.rank}
                        onChange={(e) => setRoleForm({ ...roleForm, rank: parseInt(e.target.value || '10', 10) })}
                        className="form-input mt-0 font-mono disabled:bg-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        資料範圍 *
                      </label>
                      <select
                        value={roleForm.data_scope}
                        disabled={editingRole?.code === 'superadmin'}
                        onChange={(e) => setRoleForm({ ...roleForm, data_scope: e.target.value })}
                        className="form-select mt-0 disabled:bg-slate-100"
                      >
                        <option value="all">全公司 (all)</option>
                        <option value="department">僅本部門 (department)</option>
                        <option value="self">僅本人 (self)</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">說明</label>
                  <input
                    type="text"
                    value={roleForm.description}
                    onChange={(e) => setRoleForm({ ...roleForm, description: e.target.value })}
                    placeholder="說明此階級之職責範圍..."
                    className="form-input mt-0"
                  />
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                      預設權限勾選 ({roleForm.permissions.length} 項)
                    </h4>
                    {editingRole?.code === 'superadmin' && (
                      <span className="text-[11px] text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                        超級管理員預設擁有全系統權限
                      </span>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    {(catalog.modules || []).map((mod) => {
                      const modPerms = permissionsByModule[mod.module] || [];
                      const allChecked =
                        modPerms.length > 0 && modPerms.every((p) => roleForm.permissions.includes(p.key));
                      return (
                        <div key={mod.module} className="rounded-xl border border-slate-200 p-3 bg-slate-50/70 space-y-2">
                          <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                            <span className="text-xs font-bold text-slate-800">{mod.module_zh}</span>
                            {editingRole?.code !== 'superadmin' && (
                              <button
                                type="button"
                                onClick={() => toggleModuleAll(mod.module)}
                                className="text-[11px] font-semibold text-indigo-600 hover:underline"
                              >
                                {allChecked ? '取消全選' : '全選'}
                              </button>
                            )}
                          </div>
                          <div className="space-y-1.5">
                            {modPerms.map((p) => {
                              const checked =
                                editingRole?.code === 'superadmin' || roleForm.permissions.includes(p.key);
                              return (
                                <label key={p.key} className="flex items-start gap-2 text-xs cursor-pointer">
                                  <input
                                    type="checkbox"
                                    disabled={editingRole?.code === 'superadmin'}
                                    checked={checked}
                                    onChange={() => toggleRolePerm(p.key)}
                                    className="mt-0.5 h-3.5 w-3.5 rounded text-indigo-600 border-slate-300"
                                  />
                                  <span className="min-w-0">
                                    <span className="font-semibold text-slate-800 block">{p.name_zh}</span>
                                    <span className="text-[10px] text-slate-400 font-mono">{p.key}</span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowRoleModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingRole}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {savingRole ? '儲存中...' : '確認儲存'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default RolePermissionManager;
