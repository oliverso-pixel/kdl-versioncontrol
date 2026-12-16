import React, { useEffect, useRef, useState } from 'react';
import {
  Wifi, Plus, Edit, Trash2, Play, Send, RefreshCw, ShieldCheck,
  AlertTriangle, CheckCircle2, XCircle, Clock, Eye, EyeOff, Lock, X, Info,
} from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';

const TEST_STATUS_META = {
  passed: {
    label: '測試通過',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    icon: CheckCircle2,
  },
  testing: {
    label: '測試中',
    cls: 'bg-sky-50 text-sky-700 border-sky-200',
    icon: Clock,
  },
  failed: {
    label: '測試失敗',
    cls: 'bg-rose-50 text-rose-700 border-rose-200',
    icon: XCircle,
  },
  untested: {
    label: '未測試',
    cls: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: AlertTriangle,
  },
};

const formatHkt = (isoStr) => {
  if (!isoStr) return '—';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toLocaleString('zh-HK', { hour12: false });
};

const EMPTY_FORM = {
  id: null,
  name: '',
  ssid: '',
  security_type: 'WPA2',
  password: '',
  description: '',
  is_active: true,
};

const WifiManagement = () => {
  const authUser = AuthUser.fromStorage();
  const canManageWifi = authUser.hasPermission('wifi.manage');
  const isSuperuser = canManageWifi;

  const [profiles, setProfiles] = useState([]);
  const [devices, setDevices] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // 新增 / 編輯 Modal
  const [showFormModal, setShowFormModal] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showPassword, setShowPassword] = useState(false);
  const [savingForm, setSavingForm] = useState(false);
  const [formError, setFormError] = useState('');

  // Canary 單機測試 Modal
  const [testingProfile, setTestingProfile] = useState(null);
  const [testDeviceId, setTestDeviceId] = useState('');
  const [testAllowSameSsid, setTestAllowSameSsid] = useState(false);
  const [testRunning, setTestRunning] = useState(false);
  const [testProgress, setTestProgress] = useState(null);
  const pollTimerRef = useRef(null);

  // 批次發佈 Modal
  const [deployingProfile, setDeployingProfile] = useState(null);
  const [deployTargetType, setDeployTargetType] = useState('devices'); // 'devices' | 'department' | 'all_online'
  const [deployDeviceIds, setDeployDeviceIds] = useState([]);
  const [deployDeptCode, setDeployDeptCode] = useState('');
  const [deployAllowSameSsid, setDeployAllowSameSsid] = useState(false);
  const [deployForceUntested, setDeployForceUntested] = useState(false);
  const [deployBusy, setDeployBusy] = useState(false);
  const [deployResult, setDeployResult] = useState(null);
  const [deployError, setDeployError] = useState('');

  const stopPolling = () => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => () => stopPolling(), []);

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [profRes, devRes, deptRes] = await Promise.allSettled([
        api.getWifiProfiles(),
        api.getAllDevicesV2(),
        api.getDepartments(),
      ]);
      if (profRes.status === 'fulfilled') {
        setProfiles(Array.isArray(profRes.value?.profiles) ? profRes.value.profiles : []);
      } else {
        throw profRes.reason;
      }
      if (devRes.status === 'fulfilled') {
        setDevices(Array.isArray(devRes.value) ? devRes.value : []);
      }
      if (deptRes.status === 'fulfilled') {
        const list = Array.isArray(deptRes.value)
          ? deptRes.value
          : (Array.isArray(deptRes.value?.data) ? deptRes.value.data : []);
        setDepartments(list);
      }
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '載入 Wi-Fi 設定檔失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const openCreateModal = () => {
    setForm(EMPTY_FORM);
    setShowPassword(false);
    setFormError('');
    setShowFormModal(true);
  };

  const openEditModal = (p) => {
    setForm({
      id: p.id,
      name: p.name || '',
      ssid: p.ssid || '',
      security_type: p.security_type || 'WPA2',
      password: '',
      description: p.description || '',
      is_active: p.is_active !== false,
    });
    setShowPassword(false);
    setFormError('');
    setShowFormModal(true);
  };

  const handleSaveForm = async (e) => {
    e.preventDefault();
    setFormError('');

    const ssidBytes = new TextEncoder().encode(form.ssid.trim()).length;
    if (ssidBytes < 1 || ssidBytes > 32) {
      setFormError('SSID 名稱必須為 1 至 32 bytes（中文字每個算 3 bytes）');
      return;
    }
    if (form.security_type === 'WPA2') {
      const needPw = !form.id || form.password !== '';
      if (needPw && !/^[ -~]{8,63}$/.test(form.password)) {
        setFormError('WPA2 密碼必須為 8 至 63 個半形可列印字元');
        return;
      }
    }

    setSavingForm(true);
    try {
      const payload = {
        name: form.name.trim(),
        ssid: form.ssid.trim(),
        security_type: form.security_type,
        description: form.description.trim() || null,
        is_active: Boolean(form.is_active),
      };
      if (form.security_type === 'OPEN') {
        payload.password = '';
      } else if (!form.id || form.password !== '') {
        payload.password = form.password;
      }

      if (form.id) {
        await api.updateWifiProfile(form.id, payload);
      } else {
        await api.createWifiProfile(payload);
      }
      setShowFormModal(false);
      await loadAll();
    } catch (err) {
      setFormError(err?.response?.data?.detail || err?.message || '儲存失敗');
    } finally {
      setSavingForm(false);
    }
  };

  const handleDelete = async (p) => {
    if (!window.confirm(`確定要刪除 Wi-Fi 設定檔「${p.name}」(${p.ssid}) 嗎？`)) return;
    try {
      await api.deleteWifiProfile(p.id);
      await loadAll();
    } catch (err) {
      alert(err?.response?.data?.detail || err?.message || '刪除失敗');
    }
  };

  // --- Canary Test ---
  const onlineReadyDevices = devices.filter((d) => d.is_active && d.is_online && d.can_seal);

  const openTestModal = (p) => {
    stopPolling();
    setTestingProfile(p);
    setTestAllowSameSsid(false);
    setTestRunning(false);
    setTestProgress(null);
    const preferred = onlineReadyDevices.find((d) => d.current_wifi !== p.ssid) || onlineReadyDevices[0];
    setTestDeviceId(preferred ? preferred.android_id : '');
  };

  const closeTestModal = () => {
    stopPolling();
    setTestingProfile(null);
    setTestRunning(false);
  };

  const startCanaryTest = async () => {
    if (!testingProfile || !testDeviceId) return;
    setTestRunning(true);
    setTestProgress({ phase: 'dispatching', message: '正在下發加密測試指令給裝置...' });

    try {
      const resp = await api.testWifiProfile(testingProfile.id, {
        android_id: testDeviceId,
        allow_same_ssid: testAllowSameSsid,
      });
      const taskId = resp.task_id;
      const startedAt = Date.now();
      const TIMEOUT_MS = 105_000;

      setTestProgress({
        phase: 'testing',
        message: '指令已送達，測試裝置正在切換並驗證是否能連回後台（最長約 90 秒）...',
        taskId,
      });

      const pollResult = async () => {
        try {
          const res = await api.getDeviceCommandResult(testDeviceId, taskId);
          const rows = res?.results || [];
          const finalRow = rows.find((r) => {
            const st = r.result_data?.status;
            return st === 'completed' || st === 'failed';
          });
          if (finalRow) {
            const st = finalRow.result_data?.status;
            const msg = finalRow.result_data?.message || finalRow.result_data?.msg || '';
            setTestRunning(false);
            setTestProgress({
              phase: st === 'completed' ? 'passed' : 'failed',
              message: st === 'completed'
                ? `測試通過！裝置已連上新 Wi-Fi 並成功連回後台。(${msg})`
                : `測試失敗，裝置已自動退回原 Wi-Fi：${msg}`,
              taskId,
            });
            await loadAll();
            return;
          }
        } catch (_) {}

        if (Date.now() - startedAt >= TIMEOUT_MS) {
          setTestRunning(false);
          setTestProgress({
            phase: 'timeout',
            message: '超過 105 秒尚未收到測試結果，請在裝置列表確認測試機目前的 Wi-Fi 與線上狀態。',
            taskId,
          });
          await loadAll();
          return;
        }
        pollTimerRef.current = setTimeout(pollResult, 3000);
      };

      pollTimerRef.current = setTimeout(pollResult, 3000);
    } catch (err) {
      setTestRunning(false);
      setTestProgress({
        phase: 'failed',
        message: err?.response?.data?.detail || err?.message || '發送測試失敗',
      });
    }
  };

  // --- Batch Deploy ---
  const openDeployModal = (p) => {
    setDeployingProfile(p);
    setDeployTargetType('devices');
    setDeployDeviceIds([]);
    setDeployDeptCode(departments[0]?.dept_code || '');
    setDeployAllowSameSsid(false);
    setDeployForceUntested(false);
    setDeployBusy(false);
    setDeployResult(null);
    setDeployError('');
  };

  const toggleDeployDevice = (aid) => {
    setDeployDeviceIds((prev) =>
      prev.includes(aid) ? prev.filter((id) => id !== aid) : [...prev, aid]
    );
  };

  const handleBatchDeploy = async () => {
    if (!deployingProfile) return;
    if (deployTargetType === 'devices' && deployDeviceIds.length === 0) {
      setDeployError('請至少勾選一台設備');
      return;
    }
    if (deployTargetType === 'department' && !deployDeptCode) {
      setDeployError('請選擇目標部門');
      return;
    }
    if (deployingProfile.test_status !== 'passed' && !deployForceUntested) {
      setDeployError('此設定檔尚未通過單機測試驗證，請先勾選「仍強制發佈」或先完成單機測試。');
      return;
    }

    setDeployBusy(true);
    setDeployError('');
    setDeployResult(null);
    try {
      const res = await api.deployWifiProfile(deployingProfile.id, {
        target_type: deployTargetType,
        device_ids: deployDeviceIds,
        department_code: deployDeptCode || null,
        allow_same_ssid: deployAllowSameSsid,
        force_untested: deployForceUntested,
      });
      setDeployResult(res);
      await loadAll();
    } catch (err) {
      setDeployError(err?.response?.data?.detail || err?.message || '批次發佈失敗');
    } finally {
      setDeployBusy(false);
    }
  };

  return (
    <>
      <div className="space-y-6">
        {/* 標題與操作列 */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Wifi className="w-5 h-5 text-sky-600" />
                企業 Wi-Fi 設定檔與安全切換流程
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                集中管理工場／門市 Wi-Fi 憑證（密碼於後端對稱加密保存，派送時再以裝置 RSA 公鑰密封）。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadAll}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                重新整理
              </button>
              {isSuperuser && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm"
                >
                  <Plus className="w-4 h-4" />
                  新增 Wi-Fi 設定檔
                </button>
              )}
            </div>
          </div>

          {/* 變更密碼測試與發佈標準作業提示 */}
          <div className="mt-4 rounded-2xl bg-sky-50/70 border border-sky-200/80 p-4 text-xs text-sky-950 space-y-1.5 leading-relaxed">
            <p className="font-bold flex items-center gap-1.5 text-sky-900">
              <Info className="w-4 h-4 text-sky-600 shrink-0" />
              更改 Wi-Fi 密碼／新增網路時的建議測試與發佈流程：
            </p>
            <p>
              1. <strong>先更新或新增設定檔</strong>（狀態會重設為「未測試」），切勿未驗證就直接全體推播。
            </p>
            <p>
              2. <strong>單機試連（Canary Test）</strong>：挑選 <strong>1 台在線測試機</strong> 點擊「測試連線」。若新密碼錯誤或無法連上後台，MDMApp 會於約 90 秒內自動還原回原本成功的 Wi-Fi（同 SSID 換密碼亦會從裝置本地加密保險箱還原舊密碼）。
            </p>
            <p>
              3. <strong>原地換現用 SSID 密碼建議</strong>：若該 SSID 目前正承載所有平板，建議先準備「過渡／備用 Wi-Fi」切走裝置，待 AP 換上新密碼後，先以 1 台平板測試切回通過（狀態顯示「測試通過」），再執行「批次發佈」。
            </p>
          </div>
        </div>

        {!isSuperuser && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800 flex items-center gap-2">
            <Lock className="w-4 h-4 shrink-0" />
            您目前僅具備 Wi-Fi 檢視權限；新增、修改密碼、測試與發佈需具備「管理與發佈 Wi-Fi (wifi.manage)」權限。
          </div>
        )}

        {error && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* Wi-Fi 設定檔清單 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {profiles.map((p) => {
            const meta = TEST_STATUS_META[p.test_status] || TEST_STATUS_META.untested;
            const StatusIcon = meta.icon;
            return (
              <div
                key={p.id}
                className={`bg-white rounded-2xl border shadow-sm p-5 flex flex-col justify-between gap-4 ${
                  p.is_active ? 'border-slate-200' : 'border-slate-200 opacity-75'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">{p.name}</h3>
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.cls}`}>
                          <StatusIcon className="w-3 h-3" />
                          {meta.label}
                        </span>
                        {!p.is_active && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500">
                            已停用
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-slate-600">
                        <span className="font-mono font-semibold text-sky-700 bg-sky-50 px-2 py-0.5 rounded-md border border-sky-100">
                          SSID: {p.ssid}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono">
                          {p.security_type === 'OPEN' ? '開放網路 (無密碼)' : 'WPA2 / WPA3'}
                        </span>
                        <span className="text-slate-500">
                          目前在線連線：{p.connected_device_count || 0} 台
                        </span>
                      </div>
                    </div>
                  </div>

                  {p.description && (
                    <p className="text-xs text-slate-600">{p.description}</p>
                  )}

                  {p.last_test_message && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 text-[11px] text-slate-600 space-y-0.5">
                      <div className="font-medium text-slate-700">{p.last_test_message}</div>
                      <div className="text-slate-400 font-mono">
                        {p.last_test_device_id ? `測試機：${p.last_test_device_id} · ` : ''}
                        {formatHkt(p.last_test_at)}
                      </div>
                    </div>
                  )}
                </div>

                {isSuperuser && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!p.is_active}
                        onClick={() => openTestModal(p)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 text-xs font-semibold disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        單機測試
                      </button>
                      <button
                        type="button"
                        disabled={!p.is_active}
                        onClick={() => openDeployModal(p)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        批次發佈
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(p)}
                        className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                        title="編輯設定檔 / 更改密碼"
                      >
                        <Edit className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(p)}
                        className="p-1.5 rounded-lg border border-slate-200 text-rose-500 hover:bg-rose-50"
                        title="刪除設定檔"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {!loading && profiles.length === 0 && (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-500">
            尚未建立任何企業 Wi-Fi 設定檔，請點擊右上角「新增 Wi-Fi 設定檔」。
          </div>
        )}
      </div>

      {/* ===================== 新增 / 編輯 Wi-Fi Modal ===================== */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 !mt-0 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {form.id ? '編輯 Wi-Fi 設定檔' : '新增 Wi-Fi 設定檔'}
              </h3>
              <button type="button" onClick={() => setShowFormModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveForm} className="p-6 space-y-4">
              {formError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                  {formError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">設定檔顯示名稱 *</label>
                <input
                  type="text"
                  required
                  placeholder="例如：廠房主網 2F、過渡備用 Wi-Fi"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Wi-Fi 名稱 (SSID) *</label>
                <input
                  type="text"
                  required
                  placeholder="區分大小寫，需與基地台完全一致"
                  value={form.ssid}
                  onChange={(e) => setForm({ ...form, ssid: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">加密類型</label>
                <select
                  value={form.security_type}
                  onChange={(e) => setForm({ ...form, security_type: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="WPA2">WPA2 / WPA3 個人密碼</option>
                  <option value="OPEN">OPEN（無密碼開放網路）</option>
                </select>
              </div>
              {form.security_type === 'WPA2' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Wi-Fi 密碼 {form.id ? '（留空表示不修改原密碼）' : '*'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      maxLength={63}
                      required={!form.id}
                      placeholder={form.id ? '欲更改密碼請在此輸入新密碼' : '8 到 63 個半形字元'}
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 pr-10 text-sm font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute inset-y-0 right-2.5 flex items-center text-slate-400 hover:text-slate-700"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">說明 / 用途備註</label>
                <input
                  type="text"
                  placeholder="選填，例如：1/F 與 2/F 產線平板專用"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={form.is_active}
                  onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                  className="rounded border-slate-300"
                />
                啟用此設定檔（可在設備監控中心選取）
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={savingForm}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {savingForm ? '儲存中...' : '儲存設定檔'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================== 單機測試 (Canary Test) Modal ===================== */}
      {testingProfile && (
        <div className="fixed inset-0 z-50 !mt-0 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">單機連線測試（Canary Test）</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  設定檔：{testingProfile.name} · SSID: <span className="font-mono">{testingProfile.ssid}</span>
                </p>
              </div>
              <button type="button" onClick={closeTestModal} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  選擇 1 台在線且已就緒的測試平板 ({onlineReadyDevices.length} 台可用)
                </label>
                <select
                  value={testDeviceId}
                  disabled={testRunning}
                  onChange={(e) => setTestDeviceId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">請選擇測試裝置...</option>
                  {onlineReadyDevices.map((d) => (
                    <option key={d.android_id} value={d.android_id}>
                      {(d.notes || d.device_model || d.android_id)} · 目前 Wi-Fi：{d.current_wifi || '未知'}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
                <input
                  type="checkbox"
                  disabled={testRunning}
                  checked={testAllowSameSsid}
                  onChange={(e) => setTestAllowSameSsid(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  <strong>允許對相同 SSID 原地套用新密碼</strong>（當該測試機目前已連著此 SSID，且基地台剛更改密碼時勾選；若失敗將自動從本地加密保險箱回復舊密碼）。
                </span>
              </label>

              {testProgress && (
                <div
                  className={`rounded-xl border px-3.5 py-3 text-xs leading-relaxed ${
                    testProgress.phase === 'passed'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : testProgress.phase === 'failed'
                        ? 'bg-rose-50 border-rose-200 text-rose-800'
                        : 'bg-sky-50 border-sky-200 text-sky-800'
                  }`}
                >
                  {testProgress.message}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={closeTestModal}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  關閉
                </button>
                <button
                  type="button"
                  disabled={!testDeviceId || testRunning}
                  onClick={startCanaryTest}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {testRunning ? '測試進行中...' : '開始單機測試'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== 批次發佈 Modal ===================== */}
      {deployingProfile && (
        <div className="fixed inset-0 z-50 !mt-0 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-base font-bold text-slate-900">批次發佈 Wi-Fi 至裝置</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  設定檔：{deployingProfile.name} · SSID: <span className="font-mono">{deployingProfile.ssid}</span>
                </p>
              </div>
              <button type="button" onClick={() => setDeployingProfile(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              {deployingProfile.test_status !== 'passed' && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-2">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    此設定檔尚未通過單機測試驗證（目前：{TEST_STATUS_META[deployingProfile.test_status]?.label || '未測試'}）
                  </div>
                  <label className="inline-flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      checked={deployForceUntested}
                      onChange={(e) => setDeployForceUntested(e.target.checked)}
                      className="rounded border-amber-400"
                    />
                    我了解風險，仍強制批次發佈
                  </label>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">發佈目標範圍</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { key: 'devices', label: '指定設備' },
                    { key: 'department', label: '依部門' },
                    { key: 'all_online', label: '全部線上設備' },
                  ].map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setDeployTargetType(opt.key)}
                      className={`py-2 px-3 rounded-xl text-xs font-semibold border transition ${
                        deployTargetType === opt.key
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {deployTargetType === 'devices' && (
                <div className="border border-slate-200 rounded-xl max-h-56 overflow-y-auto divide-y divide-slate-100">
                  {devices.filter((d) => d.is_active).map((d) => {
                    const checked = deployDeviceIds.includes(d.android_id);
                    const ready = d.is_online && d.can_seal;
                    return (
                      <label
                        key={d.android_id}
                        className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDeployDevice(d.android_id)}
                            className="rounded border-slate-300"
                          />
                          <span className="font-semibold text-slate-800 truncate">
                            {d.notes || d.device_model || d.android_id}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400 truncate">{d.current_wifi || '未知 Wi-Fi'}</span>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
                          ready ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                        }`}>
                          {ready ? '線上就緒' : d.is_online ? '等待金鑰' : '離線'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              {deployTargetType === 'department' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">選擇目標部門</label>
                  <select
                    value={deployDeptCode}
                    onChange={(e) => setDeployDeptCode(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                  >
                    <option value="">請選擇部門...</option>
                    {departments.map((dept) => (
                      <option key={dept.dept_code} value={dept.dept_code}>
                        {dept.dept_name_zh || dept.dept_code} ({dept.dept_code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <label className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
                <input
                  type="checkbox"
                  checked={deployAllowSameSsid}
                  onChange={(e) => setDeployAllowSameSsid(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>允許原地更新（若裝置目前已連著相同 SSID 也強制重新寫入新密碼並驗證連線）</span>
              </label>

              {deployError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                  {deployError}
                </div>
              )}

              {deployResult && (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs space-y-2">
                  <div className="font-bold text-slate-800">
                    發佈完成：成功派送 {deployResult.sent_count} 台，略過 {deployResult.skipped_count} 台
                  </div>
                  {deployResult.skipped?.length > 0 && (
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {deployResult.skipped.map((s) => (
                        <div key={s.android_id} className="text-rose-700">
                          • {s.name} ({s.android_id})：{s.reason}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-100 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDeployingProfile(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                關閉
              </button>
              <button
                type="button"
                disabled={deployBusy}
                onClick={handleBatchDeploy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {deployBusy ? '發佈中...' : '確認發佈指令'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default WifiManagement;
