import React, { useState, useEffect, useMemo } from 'react';
import { Building2, Plus, Edit, Trash2, Search, RefreshCw, Smartphone, Users, AlertTriangle } from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';

const DepartmentManagement = () => {
  const authUser = AuthUser.fromStorage();
  const canManageDepartments = authUser.hasPermission('departments.manage');
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');

  // Create / Edit Modal
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingDept, setEditingDept] = useState(null);
  const [formData, setFormData] = useState({ dept_code: '', dept_name_zh: '', dept_name_en: '' });
  const [submitting, setSubmitting] = useState(false);

  // Delete Modal
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [forceUnlink, setForceUnlink] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const fetchDepartments = async () => {
    setLoading(true);
    try {
      const res = await api.getAdminDepartments();
      setDepartments(Array.isArray(res) ? res : []);
    } catch (err) {
      console.error('載入部門列表失敗:', err);
      alert('無法載入部門列表：' + (err.message || '伺服器錯誤'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDepartments();
  }, []);

  const filteredDepartments = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return departments;
    return departments.filter((d) =>
      (d.dept_code || '').toLowerCase().includes(q) ||
      (d.dept_name_zh || '').toLowerCase().includes(q) ||
      (d.dept_name_en || '').toLowerCase().includes(q)
    );
  }, [departments, searchTerm]);

  const totals = useMemo(() => {
    return departments.reduce(
      (acc, d) => {
        acc.activeDevices += Number(d.device_count || 0);
        acc.totalDevices += Number(d.total_device_count || 0);
        acc.users += Number(d.user_count || 0);
        return acc;
      },
      { activeDevices: 0, totalDevices: 0, users: 0 }
    );
  }, [departments]);

  const openCreateModal = () => {
    setEditingDept(null);
    setFormData({ dept_code: '', dept_name_zh: '', dept_name_en: '' });
    setShowFormModal(true);
  };

  const openEditModal = (dept) => {
    setEditingDept(dept);
    setFormData({
      dept_code: dept.dept_code || '',
      dept_name_zh: dept.dept_name_zh || '',
      dept_name_en: dept.dept_name_en || '',
    });
    setShowFormModal(true);
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    const payload = {
      dept_code: formData.dept_code.trim(),
      dept_name_zh: formData.dept_name_zh.trim(),
      dept_name_en: formData.dept_name_en.trim(),
    };
    if (!payload.dept_code || !payload.dept_name_zh || !payload.dept_name_en) {
      alert('請填寫完整的部門代碼、中文名稱與英文名稱。');
      return;
    }

    setSubmitting(true);
    try {
      if (editingDept) {
        await api.updateDepartment(editingDept.dept_id, payload);
        alert('部門已成功更新');
      } else {
        await api.createDepartment(payload);
        alert('部門已成功建立');
      }
      setShowFormModal(false);
      await fetchDepartments();
    } catch (err) {
      const msg = err.response?.data?.detail || err.message || '操作失敗';
      alert('儲存失敗：' + msg);
    } finally {
      setSubmitting(false);
    }
  };

  const openDeleteModal = (dept) => {
    setDeleteTarget(dept);
    setForceUnlink(false);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const hasRefs = (deleteTarget.total_device_count || 0) > 0 || (deleteTarget.user_count || 0) > 0;
    if (hasRefs && !forceUnlink) return;

    setDeleting(true);
    try {
      const res = await api.deleteDepartment(deleteTarget.dept_id, hasRefs ? forceUnlink : false);
      const extra = (res?.cleared_devices || res?.cleared_users)
        ? `（已解除 ${res.cleared_devices || 0} 台設備、${res.cleared_users || 0} 位管理員關聯）`
        : '';
      alert(`已刪除部門 [${deleteTarget.dept_code}]${extra}`);
      setDeleteTarget(null);
      await fetchDepartments();
    } catch (err) {
      const msg = err.response?.data?.detail || err.message || '刪除失敗';
      alert('刪除失敗：' + msg);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">部門總數</p>
            <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600">
              <Building2 className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold text-slate-900">{departments.length}</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">已指派部門裝置</p>
            <div className="p-2 rounded-xl bg-sky-50 text-sky-600">
              <Smartphone className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold text-slate-900">
            {totals.activeDevices}
            {totals.totalDevices > totals.activeDevices && (
              <span className="ml-2 text-xs font-medium text-slate-400">（含停用共 {totals.totalDevices}）</span>
            )}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">所屬管理員帳號</p>
            <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
              <Users className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold text-slate-900">{totals.users}</p>
        </div>
      </div>

      {/* Toolbar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="搜尋部門代碼、中文名稱、英文名稱..."
            className="block w-full pl-9 pr-3 py-2 border border-slate-300 rounded-xl bg-slate-50 text-sm focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchDepartments}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            重新整理
          </button>
          {canManageDepartments ? (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition"
            >
              <Plus className="w-4 h-4" />
              新增部門
            </button>
          ) : (
            <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold">
              唯讀檢視模式
            </span>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading && departments.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-400">載入部門資料中...</div>
        ) : filteredDepartments.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-400">
            {departments.length === 0 ? '尚未建立任何部門，請點擊右上方「新增部門」。' : '找不到符合條件的部門。'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-5 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">部門代碼</th>
                  <th className="px-5 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">中文名稱</th>
                  <th className="px-5 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">英文名稱</th>
                  <th className="px-5 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">關聯裝置數</th>
                  <th className="px-5 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">關聯帳號數</th>
                  <th className="px-5 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">最後更新</th>
                  <th className="px-5 py-3 text-right text-xs font-semibold text-slate-500 uppercase tracking-wider">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredDepartments.map((dept) => (
                  <tr key={dept.dept_id} className="hover:bg-slate-50/80 transition">
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono text-xs font-semibold">
                        {dept.dept_code}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap font-semibold text-slate-900">
                      {dept.dept_name_zh}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-slate-600">
                      {dept.dept_name_en}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-slate-700">
                      <span className="font-semibold text-slate-900">{dept.device_count}</span> 台啟用
                      {dept.total_device_count > dept.device_count && (
                        <span className="text-xs text-slate-400 ml-1">/ {dept.total_device_count} 總計</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-slate-700">
                      <span className="font-semibold text-slate-900">{dept.user_count}</span> 位
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-xs text-slate-500">
                      {dept.updated_at ? new Date(dept.updated_at).toLocaleString('zh-TW', { hour12: false }) : '—'}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-right">
                      {canManageDepartments ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(dept)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 text-xs font-semibold text-slate-700 transition"
                          >
                            <Edit className="w-3.5 h-3.5" />
                            編輯
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeleteModal(dept)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-600 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            刪除
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">僅檢視</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Modal */}
      {showFormModal && (
        <div className="modal-overlay">
          <div className="modal-container max-w-md">
            <h3 className="text-lg font-bold text-slate-900 mb-4 flex items-center gap-2">
              <Building2 className="w-5 h-5 text-indigo-600" />
              {editingDept ? '編輯部門資訊' : '新增部門'}
            </h3>
            <form onSubmit={handleFormSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">部門代碼 (dept_code)</label>
                <input
                  type="text"
                  required
                  className="form-input font-mono"
                  placeholder="例如: IT, LOG, QA, PROD"
                  value={formData.dept_code}
                  onChange={(e) => setFormData({ ...formData, dept_code: e.target.value })}
                />
                {editingDept && formData.dept_code.trim() !== editingDept.dept_code && (
                  <p className="text-[11px] text-amber-700 mt-1">
                    修改部門代碼後，原本歸屬於 {editingDept.dept_code} 的裝置與管理員帳號會自動同步更新為新代碼。
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">中文名稱</label>
                <input
                  type="text"
                  required
                  className="form-input"
                  placeholder="例如: 資訊科技部"
                  value={formData.dept_name_zh}
                  onChange={(e) => setFormData({ ...formData, dept_name_zh: e.target.value })}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">英文名稱</label>
                <input
                  type="text"
                  required
                  className="form-input"
                  placeholder="例如: Information Technology"
                  value={formData.dept_name_en}
                  onChange={(e) => setFormData({ ...formData, dept_name_en: e.target.value })}
                />
              </div>
              <div className="flex justify-end gap-2 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setShowFormModal(false)}
                  className="modal-secondary-button"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="modal-primary-button"
                >
                  {submitting ? '儲存中...' : '儲存'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="modal-overlay">
          <div className="modal-container max-w-md border-t-4 border-t-red-600">
            <h3 className="text-lg font-bold text-red-700 mb-3 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5" />
              刪除部門確認
            </h3>

            <div className="space-y-3 text-sm text-slate-700">
              <div className="bg-red-50 border border-red-200 rounded-xl p-3 space-y-1">
                <div>
                  <span className="font-semibold">部門代碼：</span>
                  <span className="font-mono">{deleteTarget.dept_code}</span>
                </div>
                <div>
                  <span className="font-semibold">部門名稱：</span>
                  {deleteTarget.dept_name_zh} ({deleteTarget.dept_name_en})
                </div>
                <div>
                  <span className="font-semibold">目前關聯：</span>
                  {deleteTarget.total_device_count || 0} 台設備、{deleteTarget.user_count || 0} 位管理員
                </div>
              </div>

              {((deleteTarget.total_device_count || 0) > 0 || (deleteTarget.user_count || 0) > 0) ? (
                <div className="space-y-2">
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                    此部門仍有設備或帳號使用中，刪除後這些項目的部門欄位將變為「未分配部門」。
                  </p>
                  <label className="flex items-start gap-2 cursor-pointer select-none text-xs font-semibold text-red-700">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 text-red-600 focus:ring-red-500 border-gray-300 rounded"
                      checked={forceUnlink}
                      onChange={(e) => setForceUnlink(e.target.checked)}
                    />
                    <span>確認解除關聯設備與管理員的部門設定並刪除此部門</span>
                  </label>
                </div>
              ) : (
                <p className="text-xs text-slate-500">此部門目前沒有任何設備與帳號使用，可直接安全刪除。</p>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-6 pt-4 border-t border-slate-100">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="modal-secondary-button"
              >
                取消
              </button>
              <button
                type="button"
                disabled={
                  deleting ||
                  (((deleteTarget.total_device_count || 0) > 0 || (deleteTarget.user_count || 0) > 0) && !forceUnlink)
                }
                onClick={handleConfirmDelete}
                className="bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2 rounded-xl font-semibold text-sm transition"
              >
                {deleting ? '刪除中...' : '確認刪除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DepartmentManagement;
