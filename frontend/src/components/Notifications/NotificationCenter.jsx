import React, { useState, useEffect, useMemo } from 'react';
import {
  Bell, Send, Users, Building2, Smartphone, Globe,
  RefreshCw, Search, CheckCircle2, Clock, AlertTriangle,
  X, Eye, UserCheck, Inbox, Ban, CalendarClock, MonitorSmartphone
} from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';

const PRIORITY_META = {
  normal: {
    label: '一般通知',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    btnClass: 'border-indigo-500 bg-indigo-50 text-indigo-700',
  },
  high: {
    label: '重要 (跑馬燈)',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    btnClass: 'border-amber-500 bg-amber-50 text-amber-800',
  },
  urgent: {
    label: '緊急廣播',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    btnClass: 'border-rose-500 bg-rose-50 text-rose-800',
  },
};

const CHANNEL_OPTIONS = [
  { key: 'both', label: 'App + Web 同步' },
  { key: 'app', label: '僅平板 MDMApp' },
  { key: 'web', label: '僅 Web 控制台' },
];

const CHANNEL_LABELS = {
  both: 'App + Web',
  app: '僅 App',
  web: '僅 Web',
};

const TARGET_TYPE_OPTIONS = [
  { key: 'all', label: '全部裝置 / 全體', desc: '推送至所有啟用中裝置或全體 Web 用戶', icon: Globe },
  { key: 'devices', label: '指定裝置', desc: '勾選一台或多台目標平板裝置', icon: Smartphone },
  { key: 'department', label: '指定部門', desc: '依部門批次推送至所屬裝置／帳號', icon: Building2 },
  { key: 'user', label: '指定用戶', desc: '發送至指定帳號及其名下綁定裝置', icon: UserCheck },
];

const DELIVERY_STATUS_META = {
  delivered: { label: '已送達', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  sent: { label: '已派送 (待確認)', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  queued: { label: '離線排隊中', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  failed: { label: '派送失敗', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

const formatLocalTime = (isoStr) => {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return isoStr;
  return d.toLocaleString('zh-HK', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const toHktIso = (localDtValue) => {
  if (!localDtValue) return null;
  return localDtValue.length === 16 ? `${localDtValue}:00+08:00` : `${localDtValue}+08:00`;
};

const getLifecycleBadge = (item) => {
  if (item.is_revoked) {
    return { label: '已撤回', cls: 'bg-slate-200 text-slate-700 border-slate-300', canRevoke: false };
  }
  const now = Date.now();
  const startMs = item.effective_start_at ? new Date(item.effective_start_at).getTime() : 0;
  const endMs = item.effective_end_at ? new Date(item.effective_end_at).getTime() : null;
  if (endMs && now >= endMs) {
    return { label: '已過期', cls: 'bg-slate-100 text-slate-500 border-slate-200', canRevoke: false };
  }
  if (startMs && now < startMs) {
    return { label: '預約中', cls: 'bg-violet-50 text-violet-700 border-violet-200', canRevoke: true };
  }
  return { label: '生效中', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', canRevoke: true };
};

export default function NotificationCenter() {
  const authUser = AuthUser.fromStorage();
  const canSendNotifications = authUser.hasPermission('notifications.send');
  const canRevokeNotifications = authUser.hasPermission('notifications.revoke');
  const isDeptScoped = !authUser.isSuperuser && authUser.dataScope === 'department';
  const myDeptCode = authUser.departmentCode || '';

  const [devices, setDevices] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [users, setUsers] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Form state
  const [channels, setChannels] = useState('both');
  const [targetType, setTargetType] = useState(isDeptScoped ? 'department' : 'all');
  const [selectedDeviceIds, setSelectedDeviceIds] = useState([]);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [selectedDeptCode, setSelectedDeptCode] = useState(isDeptScoped ? myDeptCode : '');
  const [selectedUserId, setSelectedUserId] = useState('');

  const [priority, setPriority] = useState('normal');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  // Effective window state
  const [startMode, setStartMode] = useState('now'); // 'now' | 'scheduled'
  const [effectiveStartInput, setEffectiveStartInput] = useState('');
  const [endMode, setEndMode] = useState('duration'); // 'duration' | 'datetime'
  const [expiresInHours, setExpiresInHours] = useState(24);
  const [effectiveEndInput, setEffectiveEndInput] = useState('');

  const [sending, setSending] = useState(false);
  const [revokingId, setRevokingId] = useState(null);
  const [feedback, setFeedback] = useState(null);

  // History & Detail modal state
  const [historyFilter, setHistoryFilter] = useState('');
  const [detailModal, setDetailModal] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const activeDevices = useMemo(
    () => devices.filter((d) => d.is_active),
    [devices]
  );

  const loadReferenceData = async () => {
    const [devResult, deptResult, userResult] = await Promise.allSettled([
      api.getAllDevicesV2(),
      api.getDepartments(),
      api.getAssignableUsers(),
    ]);

    if (devResult.status === 'fulfilled') {
      const devRes = devResult.value;
      setDevices(Array.isArray(devRes) ? devRes : []);
    } else {
      console.error('載入裝置清單失敗:', devResult.reason);
    }

    if (deptResult.status === 'fulfilled') {
      const deptRes = deptResult.value;
      setDepartments(Array.isArray(deptRes) ? deptRes : (Array.isArray(deptRes?.data) ? deptRes.data : []));
    } else {
      console.error('載入部門清單失敗:', deptResult.reason);
    }

    if (userResult.status === 'fulfilled') {
      const userRes = userResult.value;
      setUsers(Array.isArray(userRes) ? userRes : []);
    } else {
      console.error('載入可指派用戶失敗:', userResult.reason);
    }
  };

  const loadNotifications = async (filterType = historyFilter) => {
    setLoadingHistory(true);
    try {
      const res = await api.getNotifications({ limit: 50, targetType: filterType });
      setNotifications(Array.isArray(res?.items) ? res.items : []);
    } catch (err) {
      console.error('載入通知紀錄失敗:', err);
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    (async () => {
      setLoadingInit(true);
      await Promise.all([loadReferenceData(), loadNotifications('')]);
      setLoadingInit(false);
    })();
  }, []);

  useEffect(() => {
    loadNotifications(historyFilter);
  }, [historyFilter]);

  const handleChannelChange = (nextChannel) => {
    setChannels(nextChannel);
    if (nextChannel === 'web' && targetType === 'devices') {
      setTargetType('all');
    }
  };

  const deptDeviceCounts = useMemo(() => {
    const counts = {};
    activeDevices.forEach((d) => {
      if (d.department_code) {
        counts[d.department_code] = (counts[d.department_code] || 0) + 1;
      }
    });
    return counts;
  }, [activeDevices]);

  const userDeviceCounts = useMemo(() => {
    const counts = {};
    activeDevices.forEach((d) => {
      if (d.assigned_user_id) {
        counts[d.assigned_user_id] = (counts[d.assigned_user_id] || 0) + 1;
      }
    });
    return counts;
  }, [activeDevices]);

  const filteredDeviceCandidates = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    return activeDevices
      .filter((d) => {
        if (!q) return true;
        return (
          (d.android_id && d.android_id.toLowerCase().includes(q)) ||
          (d.notes && d.notes.toLowerCase().includes(q)) ||
          (d.device_model && d.device_model.toLowerCase().includes(q)) ||
          (d.department_code && d.department_code.toLowerCase().includes(q)) ||
          ((d.assigned_display_name || d.assigned_username) &&
            (d.assigned_display_name || d.assigned_username).toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.is_online) - Number(a.is_online));
  }, [activeDevices, deviceSearch]);

  const resolvedPreviewTargets = useMemo(() => {
    if (targetType === 'all') return activeDevices;
    if (targetType === 'devices') {
      const idSet = new Set(selectedDeviceIds);
      return activeDevices.filter((d) => idSet.has(d.android_id));
    }
    if (targetType === 'department') {
      if (!selectedDeptCode) return [];
      return activeDevices.filter((d) => d.department_code === selectedDeptCode);
    }
    if (targetType === 'user') {
      if (!selectedUserId) return [];
      const uid = Number(selectedUserId);
      return activeDevices.filter((d) => Number(d.assigned_user_id) === uid);
    }
    return [];
  }, [targetType, activeDevices, selectedDeviceIds, selectedDeptCode, selectedUserId]);

  const previewOnlineCount = resolvedPreviewTargets.filter((d) => d.is_online).length;
  const previewOfflineCount = resolvedPreviewTargets.length - previewOnlineCount;

  const toggleDeviceSelection = (androidId) => {
    setSelectedDeviceIds((prev) =>
      prev.includes(androidId) ? prev.filter((id) => id !== androidId) : [...prev, androidId]
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback(null);

    if (!title.trim()) {
      setFeedback({ type: 'error', text: '請輸入通知標題' });
      return;
    }
    if (!body.trim()) {
      setFeedback({ type: 'error', text: '請輸入通知內容' });
      return;
    }
    if (targetType === 'devices' && selectedDeviceIds.length === 0) {
      setFeedback({ type: 'error', text: '請至少選擇一台目標裝置' });
      return;
    }
    if (targetType === 'department' && !selectedDeptCode) {
      setFeedback({ type: 'error', text: '請選擇目標部門' });
      return;
    }
    if (targetType === 'user' && !selectedUserId) {
      setFeedback({ type: 'error', text: '請選擇目標用戶' });
      return;
    }
    if (channels !== 'web' && resolvedPreviewTargets.length === 0) {
      setFeedback({ type: 'error', text: '此目標範圍內目前沒有可接收推送的啟用裝置' });
      return;
    }
    if (startMode === 'scheduled' && !effectiveStartInput) {
      setFeedback({ type: 'error', text: '請選擇預約開始生效日期時間' });
      return;
    }
    if (endMode === 'datetime' && !effectiveEndInput) {
      setFeedback({ type: 'error', text: '請選擇結束失效日期時間' });
      return;
    }

    setSending(true);
    try {
      const payload = {
        title: title.trim(),
        body: body.trim(),
        priority,
        channels,
        target_type: targetType,
        device_ids: targetType === 'devices' ? selectedDeviceIds : undefined,
        department_code: targetType === 'department' ? selectedDeptCode : undefined,
        user_id: targetType === 'user' ? Number(selectedUserId) : undefined,
        expires_in_hours: Number(expiresInHours),
        effective_start_at: startMode === 'scheduled' ? toHktIso(effectiveStartInput) : undefined,
        effective_end_at: endMode === 'datetime' ? toHktIso(effectiveEndInput) : undefined,
      };
      const res = await api.sendNotification(payload);
      const appSummary = channels === 'web'
        ? '僅於 Web 顯示'
        : `共 ${res.total_targets} 台（即時發送 ${res.sent_online} 台，離線排隊 ${res.queued_offline} 台）`;
      setFeedback({
        type: 'success',
        text: `已建立通知「${res.target_label}」[${CHANNEL_LABELS[channels]}]：${appSummary}`,
      });
      setTitle('');
      setBody('');
      await loadNotifications(historyFilter);
      window.dispatchEvent(new Event('mdm-notifications-updated'));
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || '推送失敗，請稍後再試' });
    } finally {
      setSending(false);
    }
  };

  const handleRevoke = async (notiId) => {
    if (!window.confirm('確定要立即撤回／下架這則通知嗎？Web 端與平板端將即時停止顯示該通知。')) return;
    setRevokingId(notiId);
    try {
      await api.revokeNotification(notiId);
      await loadNotifications(historyFilter);
      window.dispatchEvent(new Event('mdm-notifications-updated'));
    } catch (err) {
      alert('撤回失敗：' + (err.message || '伺服器錯誤'));
    } finally {
      setRevokingId(null);
    }
  };

  const openDeliveryDetails = async (notiId) => {
    setLoadingDetail(true);
    setDetailModal({ notification: null, deliveries: [] });
    try {
      const res = await api.getNotificationDeliveries(notiId);
      setDetailModal({ notification: res.notification, deliveries: res.deliveries || [] });
    } catch (err) {
      setDetailModal(null);
      alert('無法取得送達明細：' + (err.message || '伺服器錯誤'));
    } finally {
      setLoadingDetail(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Compose Notification */}
        {canSendNotifications && (
        <div className="xl:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="flex items-center justify-between mb-5">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center border border-indigo-100">
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">發送推播通知</h2>
                <p className="text-xs text-slate-500">重要顯示跑馬燈、緊急觸發確認廣播，支援預約與撤回</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => { loadReferenceData(); loadNotifications(historyFilter); }}
              className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-indigo-600 hover:bg-slate-50 transition"
              title="重新整理裝置與帳號資料"
            >
              <RefreshCw className={`w-4 h-4 ${loadingInit ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {feedback && (
            <div
              className={`mb-4 rounded-xl px-4 py-3 text-xs font-medium border flex items-start justify-between gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-rose-50 text-rose-800 border-rose-200'
              }`}
            >
              <div className="flex items-start gap-2">
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                )}
                <span>{feedback.text}</span>
              </div>
              <button type="button" onClick={() => setFeedback(null)} className="opacity-60 hover:opacity-100">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Display Channels */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <MonitorSmartphone className="w-3.5 h-3.5 text-indigo-600" />
                顯示渠道
              </label>
              <div className="grid grid-cols-3 gap-2">
                {CHANNEL_OPTIONS.map((ch) => (
                  <button
                    key={ch.key}
                    type="button"
                    onClick={() => handleChannelChange(ch.key)}
                    className={`py-2 px-2.5 rounded-xl text-xs font-semibold border transition ${
                      channels === ch.key
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700 ring-1 ring-indigo-500/20'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Target Type Cards */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">推送目標範圍</label>
              <div className="grid grid-cols-2 gap-2.5">
                {TARGET_TYPE_OPTIONS.filter((opt) => !(isDeptScoped && opt.key === 'all')).map((opt) => {
                  const Icon = opt.icon;
                  const disabled = channels === 'web' && opt.key === 'devices';
                  const active = targetType === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={disabled}
                      onClick={() => setTargetType(opt.key)}
                      className={`text-left p-3 rounded-xl border transition ${
                        disabled
                          ? 'opacity-45 cursor-not-allowed bg-slate-50 border-slate-200'
                          : active
                          ? 'border-indigo-500 bg-indigo-50/70 ring-1 ring-indigo-500/30'
                          : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <Icon className={`w-4 h-4 ${active ? 'text-indigo-600' : 'text-slate-500'}`} />
                        <span className={`text-xs font-bold ${active ? 'text-indigo-900' : 'text-slate-800'}`}>
                          {opt.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-tight">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Dynamic Target Picker */}
            {targetType === 'devices' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={deviceSearch}
                      onChange={(e) => setDeviceSearch(e.target.value)}
                      placeholder="搜尋裝置備註、型號、Android ID、用戶..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedDeviceIds(filteredDeviceCandidates.map((d) => d.android_id))}
                    className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 whitespace-nowrap"
                  >
                    全選
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedDeviceIds([])}
                    className="text-[11px] font-semibold text-slate-500 hover:text-slate-700 whitespace-nowrap"
                  >
                    清除
                  </button>
                </div>
                <div className="max-h-48 overflow-y-auto space-y-1 pr-1">
                  {filteredDeviceCandidates.map((d) => {
                    const checked = selectedDeviceIds.includes(d.android_id);
                    return (
                      <label
                        key={d.android_id}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer text-xs border transition ${
                          checked
                            ? 'bg-indigo-50 border-indigo-200 text-indigo-950'
                            : 'bg-white border-slate-200/80 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDeviceSelection(d.android_id)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              d.is_online ? 'bg-emerald-500' : 'bg-slate-300'
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="font-semibold truncate">
                              {d.notes || d.device_model || d.android_id}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate font-mono">
                              {d.android_id}
                              {d.department_code ? ` · ${d.department_code}` : ''}
                              {(d.assigned_display_name || d.assigned_username) ? ` · ${d.assigned_display_name || d.assigned_username}` : ''}
                            </div>
                          </div>
                        </div>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0 ${
                          d.is_online ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'
                        }`}>
                          {d.is_online ? '在線' : '離線'}
                        </span>
                      </label>
                    );
                  })}
                  {filteredDeviceCandidates.length === 0 && (
                    <div className="text-center text-xs text-slate-400 py-4">找不到符合條件的啟用設備</div>
                  )}
                </div>
              </div>
            )}

            {targetType === 'department' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">選擇部門</label>
                <select
                  className="form-select disabled:bg-slate-100"
                  disabled={isDeptScoped && Boolean(myDeptCode)}
                  value={isDeptScoped && myDeptCode ? myDeptCode : selectedDeptCode}
                  onChange={(e) => setSelectedDeptCode(e.target.value)}
                >
                  <option value="">-- 請選擇部門 --</option>
                  {departments.map((dept) => (
                    <option key={dept.dept_code} value={dept.dept_code}>
                      {dept.dept_name_zh} ({dept.dept_code}) — {deptDeviceCounts[dept.dept_code] || 0} 台啟用裝置
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === 'user' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">選擇用戶帳號</label>
                <select
                  className="form-select"
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                >
                  <option value="">-- 請選擇用戶 --</option>
                  {users.map((u) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.display_name || u.username}{u.department_code ? ` (${u.department_code})` : ''} — {userDeviceCounts[u.id] || 0} 台綁定裝置
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  提示：可在「設備監控 → 編輯設備資訊」為平板指派所屬用戶帳號。
                </p>
              </div>
            )}

            {/* Preview Reach */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900 text-slate-100 text-xs">
              <span className="flex items-center gap-1.5 font-medium">
                <Users className="w-3.5 h-3.5 text-indigo-400" />
                {channels === 'web'
                  ? 'Web 端生效中用戶可見（不推送裝置）'
                  : `預計推送裝置：${resolvedPreviewTargets.length} 台`}
              </span>
              {channels !== 'web' && (
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-emerald-300">即時在線 {previewOnlineCount} 台</span>
                  <span className="text-slate-500">|</span>
                  <span className="text-amber-300">離線排隊 {previewOfflineCount} 台</span>
                </div>
              )}
            </div>

            {/* Priority */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">優先級與顯示方式</label>
              <div className="grid grid-cols-3 gap-1.5">
                {Object.entries(PRIORITY_META).map(([k, meta]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setPriority(k)}
                    className={`py-2 px-2 rounded-xl text-xs font-semibold border transition ${
                      priority === k
                        ? meta.btnClass
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {meta.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                {priority === 'high'
                  ? '「重要」將於 Web 頁頂及 MDMApp 頂部以跑馬燈持續輪播顯示。'
                  : priority === 'urgent'
                  ? '「緊急」將彈出不可略過的緊急廣播確認視窗，並記錄人員確認時間。'
                  : '「一般」於系統通知列及訊息中心提示。'}
              </p>
            </div>

            {/* Effective Start & End Time Window */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <CalendarClock className="w-4 h-4 text-indigo-600" />
                生效時間設定（香港時間 HKT）
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">開始時間</label>
                  <div className="flex gap-1.5 mb-1.5">
                    <button
                      type="button"
                      onClick={() => setStartMode('now')}
                      className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold border ${
                        startMode === 'now'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      立即生效
                    </button>
                    <button
                      type="button"
                      onClick={() => setStartMode('scheduled')}
                      className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold border ${
                        startMode === 'scheduled'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      預約開始
                    </button>
                  </div>
                  {startMode === 'scheduled' && (
                    <input
                      type="datetime-local"
                      value={effectiveStartInput}
                      onChange={(e) => setEffectiveStartInput(e.target.value)}
                      className="form-input text-xs"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">結束／失效時間</label>
                  <div className="flex gap-1.5 mb-1.5">
                    <button
                      type="button"
                      onClick={() => setEndMode('duration')}
                      className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold border ${
                        endMode === 'duration'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      持續時長
                    </button>
                    <button
                      type="button"
                      onClick={() => setEndMode('datetime')}
                      className={`flex-1 py-1.5 rounded-lg text-[11px] font-semibold border ${
                        endMode === 'datetime'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      指定時間
                    </button>
                  </div>
                  {endMode === 'duration' ? (
                    <select
                      className="form-select text-xs"
                      value={expiresInHours}
                      onChange={(e) => setExpiresInHours(Number(e.target.value))}
                    >
                      <option value={1}>1 小時</option>
                      <option value={6}>6 小時</option>
                      <option value={24}>24 小時（預設）</option>
                      <option value={72}>3 天 (72 小時)</option>
                      <option value={168}>7 天 (168 小時)</option>
                    </select>
                  ) : (
                    <input
                      type="datetime-local"
                      value={effectiveEndInput}
                      onChange={(e) => setEffectiveEndInput(e.target.value)}
                      className="form-input text-xs"
                    />
                  )}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">通知標題</label>
              <input
                type="text"
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：系統維護通知 / 今日配送提醒"
                className="form-input"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">通知內容</label>
              <textarea
                rows={4}
                maxLength={2000}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="輸入要顯示在平板、跑馬燈或緊急廣播的完整訊息..."
                className="form-input"
              />
              <div className="text-right text-[11px] text-slate-400 mt-1">{body.length} / 2000</div>
            </div>

            <button
              type="submit"
              disabled={sending}
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-sm font-semibold flex items-center justify-center gap-2 shadow-sm transition"
            >
              <Send className="w-4 h-4" />
              {sending ? '正在建立推播...' : (startMode === 'scheduled' ? '排程發送通知' : '立即發送通知')}
            </button>
          </form>
        </div>
        )}

        {/* Right: History & Delivery Tracking */}
        <div className={`${canSendNotifications ? 'xl:col-span-7' : 'xl:col-span-12'} bg-white rounded-2xl border border-slate-200 shadow-sm p-6`}>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center border border-slate-200">
                <Inbox className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">推播歷史與送達追蹤</h2>
                <p className="text-xs text-slate-500">管理生效時間、查看送達確認或手動撤回下架</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => loadNotifications(historyFilter)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
              更新狀態
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 mb-4">
            {[
              { key: '', label: '全部類型' },
              { key: 'all', label: '全部裝置' },
              { key: 'devices', label: '指定裝置' },
              { key: 'department', label: '部門' },
              { key: 'user', label: '用戶' },
            ].map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() => setHistoryFilter(pill.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                  historyFilter === pill.key
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {notifications.map((item) => {
              const pMeta = PRIORITY_META[item.priority] || PRIORITY_META.normal;
              const lifecycle = getLifecycleBadge(item);
              const chLabel = CHANNEL_LABELS[item.channels] || 'App + Web';
              return (
                <div
                  key={item.id}
                  className="p-4 rounded-2xl border border-slate-200 hover:border-slate-300 bg-slate-50/40 transition space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${pMeta.badgeClass}`}>
                          {pMeta.label}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${lifecycle.cls}`}>
                          {lifecycle.label}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {chLabel}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          {item.target_label || item.target_type}
                        </span>
                      </div>
                      <h3 className="text-sm font-bold text-slate-900">{item.title}</h3>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {canRevokeNotifications && lifecycle.canRevoke && (
                        <button
                          type="button"
                          disabled={revokingId === item.id}
                          onClick={() => handleRevoke(item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 transition"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          {revokingId === item.id ? '撤回中...' : '撤回下架'}
                        </button>
                      )}
                      {item.channels !== 'web' && (
                        <button
                          type="button"
                          onClick={() => openDeliveryDetails(item.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:text-indigo-600 hover:border-indigo-300 transition"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          查看明細
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 whitespace-pre-wrap break-words bg-white rounded-xl p-3 border border-slate-200/70">
                    {item.body}
                  </p>

                  <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      生效視窗：{formatLocalTime(item.effective_start_at || item.created_at)} ~ {formatLocalTime(item.effective_end_at)}
                    </span>
                    {item.is_revoked && item.revoked_at && (
                      <span className="text-rose-600 font-medium">
                        於 {formatLocalTime(item.revoked_at)} 由 {item.revoked_by || 'admin'} 撤回
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.channels !== 'web' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                          <CheckCircle2 className="w-3 h-3" />
                          App 已送達 {item.delivered_count} / {item.total_targets}
                        </span>
                      )}
                      {item.acknowledged_count > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-200 font-semibold">
                          平板已閱 {item.acknowledged_count}
                        </span>
                      )}
                      {item.channels !== 'app' && (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                          Web 已閱 {item.web_ack_count || 0}
                        </span>
                      )}
                      {item.sent_count > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 font-semibold">
                          待確認 {item.sent_count}
                        </span>
                      )}
                      {item.queued_count > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-semibold">
                          <Clock className="w-3 h-3" />
                          離線排隊 {item.queued_count}
                        </span>
                      )}
                      {item.failed_count > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-semibold">
                          失敗 {item.failed_count}
                        </span>
                      )}
                    </div>
                    <span>
                      發送者：{item.sender_display_name || item.sender_username || '系統管理員'} · {formatLocalTime(item.created_at)}
                    </span>
                  </div>
                </div>
              );
            })}

            {notifications.length === 0 && !loadingHistory && (
              <div className="text-center py-12 text-sm text-slate-400 border border-dashed border-slate-200 rounded-2xl">
                尚無符合條件的推播通知紀錄
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Delivery Details Modal */}
      {detailModal && (
        <div className="fixed z-30 inset-0 overflow-y-auto bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="text-base font-bold truncate">
                  {detailModal.notification ? `送達明細 — ${detailModal.notification.title}` : '載入明細中...'}
                </h3>
                {detailModal.notification && (
                  <p className="text-xs text-slate-300 mt-0.5 truncate">
                    {detailModal.notification.target_label} · 共 {detailModal.notification.total_targets} 台裝置
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDetailModal(null)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 max-h-[70vh] overflow-y-auto">
              {loadingDetail ? (
                <div className="py-12 text-center text-sm text-slate-500">載入設備送達狀態中...</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3 font-semibold">設備</th>
                        <th className="py-2.5 px-3 font-semibold">部門 / 用戶</th>
                        <th className="py-2.5 px-3 font-semibold">送達狀態</th>
                        <th className="py-2.5 px-3 font-semibold">派送 / 送達 / 已閱時間</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailModal.deliveries.map((row) => {
                        const sMeta = DELIVERY_STATUS_META[row.status] || DELIVERY_STATUS_META.queued;
                        return (
                          <tr key={row.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-900">
                                {row.notes || row.device_model || row.android_id}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">{row.android_id}</div>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600">
                              <div>{row.department_name_zh || row.department_code || '未分配部門'}</div>
                              {(row.assigned_display_name || row.assigned_username) && (
                                <div className="text-[11px] text-violet-700">用戶：{row.assigned_display_name || row.assigned_username}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold border ${sMeta.cls}`}>
                                {sMeta.label}
                              </span>
                              {row.error_message && (
                                <div className="text-[10px] text-rose-600 mt-1">{row.error_message}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-[11px] text-slate-500 space-y-0.5">
                              <div>派送：{formatLocalTime(row.sent_at)}</div>
                              <div>送達：{formatLocalTime(row.delivered_at)}</div>
                              {row.acknowledged_at && (
                                <div className="text-violet-700 font-semibold">
                                  已閱：{formatLocalTime(row.acknowledged_at)}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
