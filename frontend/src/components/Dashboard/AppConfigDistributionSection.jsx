import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Sliders, ChevronLeft, ChevronRight, X, Search, Zap, ExternalLink,
  Copy, Check, Send, Users, Building2, Layers, Smartphone, ShieldCheck
} from 'lucide-react';
import api from '../../services/api';

const PAGE_SIZE = 2;

const CONFIG_CHART_COLORS = [
  '#4f46e5',
  '#10b981',
  '#0ea5e9',
  '#f59e0b',
  '#f43f5e',
  '#8b5cf6',
  '#64748b',
];

const UNSET_COLOR = '#94a3b8';

const MDM_APP_ID = 'com.kowloondairy.mdmapp';
const MDM_DOMAIN_PRESETS = {
  pro: { api_domain: 'http://10.10.205.205:5072', ws_domain: 'ws://10.10.205.205:5072' },
  dev: { api_domain: 'http://192.9.204.144:5072', ws_domain: 'ws://192.9.204.144:5072' },
};

const polarToCartesian = (cx, cy, r, angleDeg) => {
  const rad = ((angleDeg - 90) * Math.PI) / 180.0;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
};

const describeDonutSlice = (cx, cy, rOuter, rInner, startAngle, endAngle) => {
  const outerStart = polarToCartesian(cx, cy, rOuter, startAngle);
  const outerEnd = polarToCartesian(cx, cy, rOuter, endAngle);
  const innerEnd = polarToCartesian(cx, cy, rInner, endAngle);
  const innerStart = polarToCartesian(cx, cy, rInner, startAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
};

const sliceColorFor = (cfg, idx) => (cfg?.is_unset ? UNSET_COLOR : CONFIG_CHART_COLORS[idx % CONFIG_CHART_COLORS.length]);

const ConfigPieChart = ({ appItem, onSelectConfig }) => {
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const configs = appItem.configs || [];
  const total = appItem.total_installed || configs.reduce((s, c) => s + (c.count || 0), 0);

  let angleCursor = 0;
  const slices = configs.map((cfg, idx) => {
    const ratio = total > 0 ? (cfg.count || 0) / total : 0;
    const sweep = ratio * 360;
    const startAngle = angleCursor;
    const endAngle = angleCursor + sweep;
    angleCursor = endAngle;
    return {
      cfg,
      idx,
      color: sliceColorFor(cfg, idx),
      startAngle,
      endAngle,
      sweep,
    };
  });

  const activeSlice = hoveredIdx !== null ? slices[hoveredIdx] : null;

  return (
    <div className="relative w-44 h-44 shrink-0 flex items-center justify-center">
      <svg viewBox="0 0 180 180" className="w-full h-full">
        {slices.length === 1 || slices.some((s) => s.sweep >= 359.99) ? (
          (() => {
            const single = slices.find((s) => s.sweep >= 359.99) || slices[0];
            if (!single) return null;
            const isHovered = hoveredIdx === single.idx;
            return (
              <circle
                cx="90"
                cy="90"
                r="60.5"
                fill="none"
                stroke={single.color}
                strokeWidth={isHovered ? 35 : 31}
                className="cursor-pointer transition-all"
                onMouseEnter={() => setHoveredIdx(single.idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => onSelectConfig(appItem, single.cfg)}
              >
                <title>{`${single.cfg.label}: ${single.cfg.count} 台 (${single.cfg.percentage}%)`}</title>
              </circle>
            );
          })()
        ) : (
          slices.map((s) => {
            if (s.sweep <= 0) return null;
            const isHovered = hoveredIdx === s.idx;
            const d = describeDonutSlice(90, 90, isHovered ? 79 : 76, 45, s.startAngle, s.endAngle);
            return (
              <path
                key={s.cfg.config_key}
                d={d}
                fill={s.color}
                stroke="#ffffff"
                strokeWidth="2"
                className="cursor-pointer transition-all"
                onMouseEnter={() => setHoveredIdx(s.idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => onSelectConfig(appItem, s.cfg)}
              >
                <title>{`${s.cfg.label}: ${s.cfg.count} 台 (${s.cfg.percentage}%)`}</title>
              </path>
            );
          })
        )}
      </svg>

      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-6">
        {activeSlice ? (
          <>
            <span className="text-[11px] font-bold text-slate-800 truncate max-w-[82px]">
              {activeSlice.cfg.label}
            </span>
            <span className="text-sm font-extrabold text-indigo-600">
              {activeSlice.cfg.percentage}%
            </span>
            <span className="text-[10px] text-slate-500">
              {activeSlice.cfg.count} 台
            </span>
          </>
        ) : (
          <>
            <span className="text-[10px] font-semibold text-slate-400">設定組數</span>
            <span className="text-lg font-extrabold text-slate-900 leading-tight">{configs.length}</span>
            <span className="text-[10px] text-slate-500">共 {total} 台</span>
          </>
        )}
      </div>
    </div>
  );
};

const SCOPE_OPTIONS = [
  { key: 'all', label: '統一更新（全部裝置）' },
  { key: 'single', label: '單一裝置' },
  { key: 'selected', label: '指定某些裝置' },
  { key: 'department', label: '指定部門群組' },
  { key: 'config_group', label: '指定設定群組' },
];

const AppConfigDistributionSection = ({ appConfigDist = [], departments = [], onNavigate, onRefresh }) => {
  const [page, setPage] = useState(0);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartXRef = useRef(null);
  const dragMovedRef = useRef(false);
  const carouselRef = useRef(null);

  // Drilldown modal state: { app, configGroup }
  const [drillModal, setDrillModal] = useState(null);
  const [drillSearch, setDrillSearch] = useState('');
  const [drillOnlineFilter, setDrillOnlineFilter] = useState('all');
  const [drillSelectedIds, setDrillSelectedIds] = useState([]);
  const [copiedJson, setCopiedJson] = useState(false);

  // Bulk / targeted update modal state
  const [updateModal, setUpdateModal] = useState(null);
  // updateModal shape: { appItem, scope, singleAndroidId, selectedAndroidIds, deptCodes, sourceConfigKey, mode, configText, alsoDefault }
  const [modalDeviceSearch, setModalDeviceSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const pages = useMemo(() => {
    const out = [];
    for (let i = 0; i < appConfigDist.length; i += PAGE_SIZE) {
      out.push(appConfigDist.slice(i, i + PAGE_SIZE));
    }
    return out;
  }, [appConfigDist]);

  useEffect(() => {
    if (pages.length === 0) {
      setPage(0);
    } else if (page >= pages.length) {
      setPage(pages.length - 1);
    }
  }, [pages.length, page]);

  const handlePointerDown = (e) => {
    if (pages.length <= 1) return;
    if (e.target.closest('button, path, circle, a, input, select')) return;
    dragStartXRef.current = e.clientX;
    dragMovedRef.current = false;
    setIsDragging(true);
  };

  const handlePointerMove = (e) => {
    if (!isDragging || dragStartXRef.current === null) return;
    const dx = e.clientX - dragStartXRef.current;
    if (Math.abs(dx) > 6) dragMovedRef.current = true;
    const maxOffset = (carouselRef.current?.offsetWidth || 600) * 0.45;
    setDragOffsetX(Math.max(-maxOffset, Math.min(maxOffset, dx)));
  };

  const finishDrag = () => {
    if (!isDragging) return;
    const width = carouselRef.current?.offsetWidth || 600;
    const threshold = Math.min(90, width * 0.16);
    if (dragOffsetX < -threshold && page < pages.length - 1) {
      setPage((p) => p + 1);
    } else if (dragOffsetX > threshold && page > 0) {
      setPage((p) => p - 1);
    }
    dragStartXRef.current = null;
    setIsDragging(false);
    setDragOffsetX(0);
  };

  const openDrillDown = (appItem, configGroup) => {
    if (dragMovedRef.current) return;
    setDrillModal({ app: appItem, configGroup });
    setDrillSearch('');
    setDrillOnlineFilter('all');
    setDrillSelectedIds([]);
    setCopiedJson(false);
  };

  const allInstalledDevicesForApp = (appItem) => {
    const map = new Map();
    (appItem?.configs || []).forEach((grp) => {
      (grp.devices || []).forEach((d) => {
        if (!map.has(d.android_id)) {
          map.set(d.android_id, {
            ...d,
            current_config_key: grp.config_key,
            current_config_label: grp.label,
          });
        }
      });
    });
    return Array.from(map.values());
  };

  const openUpdateModal = (appItem, {
    scope = 'all',
    singleAndroidId = '',
    selectedAndroidIds = [],
    deptCodes = [],
    sourceConfigKey = '',
    initialConfig = null,
  } = {}) => {
    const allDevs = allInstalledDevicesForApp(appItem);
    const defaultCfg = initialConfig && typeof initialConfig === 'object'
      ? initialConfig
      : (appItem.default_config && Object.keys(appItem.default_config).length > 0
          ? appItem.default_config
          : (appItem.configs?.[0]?.config_data || {}));

    setModalDeviceSearch('');
    setUpdateModal({
      appItem,
      scope,
      singleAndroidId: singleAndroidId || (allDevs[0]?.android_id || ''),
      selectedAndroidIds: Array.isArray(selectedAndroidIds) ? selectedAndroidIds : [],
      deptCodes: Array.isArray(deptCodes) ? deptCodes : [],
      sourceConfigKey: sourceConfigKey || (appItem.configs?.[0]?.config_key || ''),
      mode: 'replace',
      configText: JSON.stringify(defaultCfg || {}, null, 2),
      alsoDefault: false,
    });
  };

  const filteredDrillDevices = useMemo(() => {
    if (!drillModal?.configGroup?.devices) return [];
    const q = drillSearch.trim().toLowerCase();
    return drillModal.configGroup.devices.filter((d) => {
      if (drillOnlineFilter === 'online' && !d.is_online) return false;
      if (drillOnlineFilter === 'offline' && d.is_online) return false;
      if (!q) return true;
      return (
        (d.notes || '').toLowerCase().includes(q) ||
        (d.device_model || '').toLowerCase().includes(q) ||
        (d.android_id || '').toLowerCase().includes(q) ||
        (d.department_name_zh || '').toLowerCase().includes(q) ||
        (d.department_code || '').toLowerCase().includes(q) ||
        (d.current_wifi || '').toLowerCase().includes(q)
      );
    });
  }, [drillModal, drillSearch, drillOnlineFilter]);

  const toggleDrillSelectAllVisible = () => {
    const visibleIds = filteredDrillDevices.map((d) => d.android_id);
    const allChecked = visibleIds.length > 0 && visibleIds.every((id) => drillSelectedIds.includes(id));
    if (allChecked) {
      setDrillSelectedIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setDrillSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const toggleDrillDevice = (androidId) => {
    setDrillSelectedIds((prev) => (
      prev.includes(androidId) ? prev.filter((x) => x !== androidId) : [...prev, androidId]
    ));
  };

  const handleCopyJson = async (obj) => {
    const text = JSON.stringify(obj || {}, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch (_) {
      /* ignore */
    }
  };

  const modalAllDevices = useMemo(
    () => (updateModal ? allInstalledDevicesForApp(updateModal.appItem) : []),
    [updateModal]
  );

  const modalDepartmentStats = useMemo(() => {
    if (!updateModal) return [];
    const counts = new Map();
    modalAllDevices.forEach((d) => {
      const code = (d.department_code || '').trim() || '__unassigned__';
      counts.set(code, (counts.get(code) || 0) + 1);
    });
    const list = [];
    const knownCodes = new Set();
    departments.forEach((dept) => {
      knownCodes.add(dept.dept_code);
      const cnt = counts.get(dept.dept_code) || 0;
      if (cnt > 0) {
        list.push({
          code: dept.dept_code,
          label: dept.dept_name_zh || dept.dept_name_en || dept.dept_code,
          count: cnt,
        });
      }
    });
    counts.forEach((cnt, code) => {
      if (code === '__unassigned__') {
        list.push({ code: '__unassigned__', label: '未分配部門', count: cnt });
      } else if (!knownCodes.has(code)) {
        list.push({ code, label: code, count: cnt });
      }
    });
    return list;
  }, [updateModal, modalAllDevices, departments]);

  const modalTargetCount = useMemo(() => {
    if (!updateModal) return 0;
    switch (updateModal.scope) {
      case 'all':
        return modalAllDevices.length;
      case 'single':
        return updateModal.singleAndroidId ? 1 : 0;
      case 'selected':
        return updateModal.selectedAndroidIds.length;
      case 'department': {
        const set = new Set(updateModal.deptCodes);
        return modalAllDevices.filter((d) => {
          const code = (d.department_code || '').trim() || '__unassigned__';
          return set.has(code);
        }).length;
      }
      case 'config_group': {
        const grp = (updateModal.appItem.configs || []).find((c) => c.config_key === updateModal.sourceConfigKey);
        return grp ? grp.count : 0;
      }
      default:
        return 0;
    }
  }, [updateModal, modalAllDevices]);

  const parsedModalJson = useMemo(() => {
    if (!updateModal) return { valid: false, value: null, error: '' };
    try {
      const val = JSON.parse(updateModal.configText);
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        return { valid: false, value: null, error: 'Config 必須為 JSON 物件（{ ... }）' };
      }
      return { valid: true, value: val, error: '' };
    } catch (e) {
      return { valid: false, value: null, error: e.message || 'JSON 格式錯誤' };
    }
  }, [updateModal]);

  const applyPresetToModal = (presetObj) => {
    if (!updateModal) return;
    let base = {};
    if (parsedModalJson.valid && parsedModalJson.value) base = parsedModalJson.value;
    setUpdateModal((prev) => ({
      ...prev,
      configText: JSON.stringify({ ...base, ...presetObj }, null, 2),
    }));
  };

  const handleSubmitBulkUpdate = async () => {
    if (!updateModal) return;
    if (!parsedModalJson.valid) {
      alert(`❌ JSON 格式錯誤：${parsedModalJson.error}`);
      return;
    }
    if (modalTargetCount === 0) {
      alert('❌ 尚未選取任何符合條件的目標裝置');
      return;
    }
    const scopeLabel = SCOPE_OPTIONS.find((s) => s.key === updateModal.scope)?.label || updateModal.scope;
    const modeLabel = updateModal.mode === 'merge' ? '局部合併（保留其他欄位）' : '完整覆蓋';
    if (!window.confirm(
      `確定要對「${updateModal.appItem.name}」執行 Config 更新嗎？\n\n` +
      `• 對象範圍：${scopeLabel}（共 ${modalTargetCount} 台裝置）\n` +
      `• 更新方式：${modeLabel}\n` +
      (updateModal.alsoDefault ? '• 同時更新此 App 的後台預設設定 (Default Config)\n' : '') +
      `\n線上裝置將即時推播套用，離線裝置將在下次上線時自動同步。`
    )) return;

    setSubmitting(true);
    try {
      const payload = {
        app_id: updateModal.appItem.app_id,
        scope: updateModal.scope,
        mode: updateModal.mode,
        config_data: parsedModalJson.value,
        also_update_default_config: Boolean(updateModal.alsoDefault),
      };
      if (updateModal.scope === 'single') {
        payload.android_ids = [updateModal.singleAndroidId];
      } else if (updateModal.scope === 'selected') {
        payload.android_ids = updateModal.selectedAndroidIds;
      } else if (updateModal.scope === 'department') {
        payload.department_codes = updateModal.deptCodes;
      } else if (updateModal.scope === 'config_group') {
        payload.source_config_key = updateModal.sourceConfigKey;
      }

      const res = await api.bulkUpdateAppConfigs(payload);
      alert(
        `✅ Config 更新完成！\n` +
        `共處理 ${res.total_targets} 台裝置（線上即時推送 ${res.pushed_online} 台，離線佇列待送 ${res.queued_offline} 台）` +
        (res.default_config_updated ? '\n已同步更新 App 預設設定 (Default Config)。' : '')
      );
      setUpdateModal(null);
      setDrillModal(null);
      if (onRefresh) onRefresh();
    } catch (err) {
      alert(`❌ 更新失敗：${err.message || '伺服器錯誤'}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="w-5 h-5 text-indigo-600" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">現有裝置已安裝 App Config 設置比例分佈</h2>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                  <ShieldCheck className="w-3 h-3" /> 超級管理員專屬
                </span>
              </div>
              <p className="text-xs text-slate-500">
                統計啟用中裝置各 App 的 Config 一致性與群組比例；可檢視裝置清單並統一、單一、多選或依部門／群組批量更新設定。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {pages.length > 1 && (
              <div className="flex items-center gap-1.5 mr-1">
                <span className="hidden sm:inline text-[11px] text-slate-400">可左右拖動切換 · </span>
                <span className="text-xs font-semibold text-slate-600 font-mono">
                  第 {page + 1} / {pages.length} 頁
                </span>
                <button
                  type="button"
                  disabled={page <= 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-35 disabled:cursor-not-allowed transition"
                  title="上一頁"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={page >= pages.length - 1}
                  onClick={() => setPage((p) => Math.min(pages.length - 1, p + 1))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-35 disabled:cursor-not-allowed transition"
                  title="下一頁"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        {appConfigDist.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            尚無裝置回報已安裝應用程式 Config 資料
          </div>
        ) : (
          <div className="space-y-3">
            <div
              ref={carouselRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishDrag}
              onPointerCancel={finishDrag}
              onPointerLeave={finishDrag}
              className={`overflow-hidden select-none touch-pan-y ${
                pages.length > 1 ? 'cursor-grab active:cursor-grabbing' : ''
              }`}
            >
              <div
                className={`flex ${isDragging ? '' : 'transition-transform duration-300 ease-out'}`}
                style={{
                  transform: `translate3d(calc(-${page * 100}% + ${dragOffsetX}px), 0, 0)`,
                }}
              >
                {pages.map((pageItems, pageIdx) => (
                  <div
                    key={pageIdx}
                    className="w-full shrink-0 grid grid-cols-1 lg:grid-cols-2 gap-4"
                  >
                    {pageItems.map((appItem) => {
                      const configs = appItem.configs || [];
                      const isUnified = configs.length === 1 && !configs[0].is_unset;
                      return (
                        <div key={appItem.app_id} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-bold text-slate-900 truncate">{appItem.name}</h3>
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                  isUnified
                                    ? 'bg-emerald-100 text-emerald-700'
                                    : 'bg-amber-100 text-amber-800'
                                }`}>
                                  {isUnified ? '設定已統一' : `${configs.length} 種設定分佈`}
                                </span>
                              </div>
                              <p className="text-[11px] font-mono text-slate-500 truncate">{appItem.app_id}</p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-700">
                                共 {appItem.total_installed} 台
                              </span>
                              <button
                                type="button"
                                onClick={() => openUpdateModal(appItem, { scope: 'all' })}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition"
                                title="統一或選擇群組更新此 App 的 Config"
                              >
                                <Send className="w-3 h-3" /> 批量更新
                              </button>
                            </div>
                          </div>

                          <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
                            <ConfigPieChart appItem={appItem} onSelectConfig={openDrillDown} />

                            <div className="flex-1 w-full space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                              {configs.map((cfg, idx) => {
                                const sliceColor = sliceColorFor(cfg, idx);
                                return (
                                  <button
                                    key={cfg.config_key}
                                    type="button"
                                    onClick={() => openDrillDown(appItem, cfg)}
                                    className="w-full text-left flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-slate-200/90 hover:border-indigo-300 hover:bg-indigo-50/40 transition group"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span
                                          className="w-2.5 h-2.5 rounded-full shrink-0"
                                          style={{ backgroundColor: sliceColor }}
                                        />
                                        <span className="text-xs font-bold text-slate-900 truncate">
                                          {cfg.label}
                                        </span>
                                        {cfg.is_default && (
                                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-700 shrink-0">
                                            預設
                                          </span>
                                        )}
                                        {cfg.is_unset && (
                                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700 shrink-0">
                                            未設定
                                          </span>
                                        )}
                                      </div>
                                      <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5 pl-4">
                                        {cfg.summary}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0 text-xs">
                                      <span className="font-semibold text-slate-800">{cfg.count} 台</span>
                                      <span className="font-mono text-slate-500 w-11 text-right">{cfg.percentage}%</span>
                                      <span className="text-indigo-600 font-semibold text-[11px] opacity-80 group-hover:opacity-100">
                                        查看 →
                                      </span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {pages.length > 1 && (
              <div className="flex items-center justify-center gap-1.5 pt-1">
                {pages.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setPage(idx)}
                    className={`h-2 rounded-full transition-all ${
                      idx === page
                        ? 'w-6 bg-indigo-600'
                        : 'w-2 bg-slate-300 hover:bg-slate-400'
                    }`}
                    title={`切換至第 ${idx + 1} 頁`}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Config Group Drill-down Modal */}
      {drillModal && (
        <div className="modal-overlay">
          <div className="modal-container max-w-5xl flex flex-col max-h-[90vh] p-0 overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold truncate">{drillModal.app.name}</h3>
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/30 border border-indigo-400/40 text-xs font-semibold">
                    {drillModal.configGroup.label}
                  </span>
                  <span className="text-xs text-slate-300">
                    共 {drillModal.configGroup.count} 台（{drillModal.configGroup.percentage}%）
                  </span>
                </div>
                <p className="text-xs font-mono text-slate-400 truncate mt-0.5">{drillModal.app.app_id}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!drillModal.configGroup.is_unset && (
                  <button
                    type="button"
                    onClick={() => openUpdateModal(drillModal.app, {
                      scope: 'all',
                      initialConfig: drillModal.configGroup.config_data,
                    })}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition"
                  >
                    統一套用此設定至全部
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openUpdateModal(drillModal.app, {
                    scope: 'config_group',
                    sourceConfigKey: drillModal.configGroup.config_key,
                    initialConfig: drillModal.configGroup.is_unset
                      ? drillModal.app.default_config
                      : drillModal.configGroup.config_data,
                  })}
                  className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
                >
                  更新此設定群組 ({drillModal.configGroup.count} 台)
                </button>
                <button
                  type="button"
                  onClick={() => setDrillModal(null)}
                  className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Config JSON Snapshot */}
            <div className="px-6 py-3 bg-slate-950 text-emerald-300 border-b border-slate-800">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold text-slate-400">
                  此群組目前的 Config 內容（Hash: {drillModal.configGroup.config_key}）
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyJson(drillModal.configGroup.config_data)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px]"
                >
                  {copiedJson ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedJson ? '已複製' : '複製 JSON'}
                </button>
              </div>
              <pre className="text-xs font-mono max-h-36 overflow-y-auto whitespace-pre-wrap break-all">
                {drillModal.configGroup.is_unset
                  ? '// 此群組裝置尚未建立 config_data 或目前為空物件 {}'
                  : JSON.stringify(drillModal.configGroup.config_data || {}, null, 2)}
              </pre>
            </div>

            {/* Filter + Multi-Select Action Bar */}
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                <div className="relative flex-1 min-w-[200px] max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={drillSearch}
                    onChange={(e) => setDrillSearch(e.target.value)}
                    placeholder="搜尋設備名稱、Android ID、部門、Wi-Fi..."
                    className="block w-full pl-9 pr-3 py-1.5 border border-slate-300 rounded-xl bg-white text-xs focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                {[
                  { key: 'all', label: '全部' },
                  { key: 'online', label: '線上' },
                  { key: 'offline', label: '離線' },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setDrillOnlineFilter(opt.key)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                      drillOnlineFilter === opt.key
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {drillSelectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => openUpdateModal(drillModal.app, {
                    scope: 'selected',
                    selectedAndroidIds: drillSelectedIds,
                    initialConfig: drillModal.configGroup.is_unset
                      ? drillModal.app.default_config
                      : drillModal.configGroup.config_data,
                  })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition"
                >
                  <Send className="w-3.5 h-3.5" /> 更新已選取 {drillSelectedIds.length} 台裝置 Config
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto">
              {filteredDrillDevices.length === 0 ? (
                <div className="py-14 text-center text-sm text-slate-400">沒有符合條件的裝置</div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 sticky top-0">
                    <tr>
                      <th className="px-3 py-2.5 text-center w-10">
                        <input
                          type="checkbox"
                          checked={
                            filteredDrillDevices.length > 0 &&
                            filteredDrillDevices.every((d) => drillSelectedIds.includes(d.android_id))
                          }
                          onChange={toggleDrillSelectAllVisible}
                          className="h-3.5 w-3.5 accent-indigo-600 rounded"
                          title="全選 / 取消全選目前顯示裝置"
                        />
                      </th>
                      <th className="px-3 py-2.5 text-left font-semibold text-slate-600">裝置名稱 / ID</th>
                      <th className="px-3 py-2.5 text-left font-semibold text-slate-600">所屬部門</th>
                      <th className="px-3 py-2.5 text-left font-semibold text-slate-600">狀態 / 電量</th>
                      <th className="px-3 py-2.5 text-left font-semibold text-slate-600">Wi-Fi</th>
                      <th className="px-3 py-2.5 text-left font-semibold text-slate-600">Config 同步時間</th>
                      <th className="px-3 py-2.5 text-right font-semibold text-slate-600">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {filteredDrillDevices.map((d) => {
                      const checked = drillSelectedIds.includes(d.android_id);
                      return (
                        <tr key={d.id} className={`hover:bg-slate-50 ${checked ? 'bg-indigo-50/40' : ''}`}>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleDrillDevice(d.android_id)}
                              className="h-3.5 w-3.5 accent-indigo-600 rounded"
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-slate-900">{d.notes || d.device_model || '未命名'}</div>
                            <div className="font-mono text-[11px] text-slate-500">{d.android_id}</div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-slate-700">
                            {d.department_name_zh || d.department_code || '未分配部門'}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                d.is_online ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'
                              }`}>
                                {d.is_online ? '線上' : '離線'}
                              </span>
                              <span className={`inline-flex items-center gap-1 font-semibold ${
                                d.is_charging
                                  ? 'text-amber-700'
                                  : d.battery_level !== null && d.battery_level !== undefined && d.battery_level <= 20
                                    ? 'text-rose-600'
                                    : 'text-slate-700'
                              }`}>
                                {d.is_charging && <Zap className="w-3 h-3 text-amber-500 fill-amber-400" />}
                                {d.battery_level !== null && d.battery_level !== undefined ? `${d.battery_level}%` : '—'}
                              </span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap font-mono text-slate-600">
                            {d.current_wifi || '—'}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-slate-500">
                            {d.config_updated_at ? new Date(d.config_updated_at).toLocaleString('zh-TW', { hour12: false }) : '尚未同步'}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openUpdateModal(drillModal.app, {
                                  scope: 'single',
                                  singleAndroidId: d.android_id,
                                  initialConfig: drillModal.configGroup.is_unset
                                    ? drillModal.app.default_config
                                    : drillModal.configGroup.config_data,
                                })}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 font-semibold transition"
                              >
                                <Sliders className="w-3 h-3" /> 更新 Config
                              </button>
                              {onNavigate && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDrillModal(null);
                                    onNavigate('devices', { search: d.android_id });
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 font-semibold transition"
                                >
                                  監控 <ExternalLink className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk / Targeted Config Update Modal */}
      {updateModal && (
        <div className="modal-overlay" style={{ zIndex: 60 }}>
          <div className="modal-container max-w-4xl flex flex-col max-h-[92vh] p-0 overflow-hidden">
            <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Sliders className="w-5 h-5 text-indigo-300" />
                  <h3 className="text-base font-bold truncate">
                    更新 App Config — {updateModal.appItem.name}
                  </h3>
                </div>
                <p className="text-xs font-mono text-slate-300 truncate mt-0.5">{updateModal.appItem.app_id}</p>
              </div>
              <button
                type="button"
                onClick={() => setUpdateModal(null)}
                className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* 1. Target Scope Selector */}
              <div className="space-y-2.5">
                <label className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-indigo-600" />
                  1. 選擇更新對象範圍
                </label>
                <div className="flex flex-wrap gap-2">
                  {SCOPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setUpdateModal((prev) => ({ ...prev, scope: opt.key }))}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                        updateModal.scope === opt.key
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Scope-specific picker */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                  {updateModal.scope === 'all' && (
                    <p className="text-xs text-slate-700">
                      將統一更新所有已安裝「<strong>{updateModal.appItem.name}</strong>」的啟用中裝置，共{' '}
                      <span className="font-bold text-indigo-700">{modalAllDevices.length}</span> 台。
                    </p>
                  )}

                  {updateModal.scope === 'single' && (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-700 flex items-center gap-1">
                        <Smartphone className="w-3.5 h-3.5 text-indigo-600" /> 選擇單一目標裝置
                      </label>
                      <select
                        value={updateModal.singleAndroidId}
                        onChange={(e) => setUpdateModal((prev) => ({ ...prev, singleAndroidId: e.target.value }))}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        {modalAllDevices.map((d) => (
                          <option key={d.android_id} value={d.android_id}>
                            {(d.notes || d.device_model || '未命名')} ({d.android_id}) · {d.department_name_zh || d.department_code || '未分配部門'} · {d.current_config_label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {updateModal.scope === 'selected' && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <input
                          type="text"
                          value={modalDeviceSearch}
                          onChange={(e) => setModalDeviceSearch(e.target.value)}
                          placeholder="搜尋裝置名稱、Android ID、部門..."
                          className="flex-1 min-w-[200px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-slate-600 font-semibold">已選 {updateModal.selectedAndroidIds.length} 台</span>
                          <button
                            type="button"
                            onClick={() => setUpdateModal((prev) => ({
                              ...prev,
                              selectedAndroidIds: modalAllDevices.map((d) => d.android_id),
                            }))}
                            className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100"
                          >
                            全選
                          </button>
                          <button
                            type="button"
                            onClick={() => setUpdateModal((prev) => ({ ...prev, selectedAndroidIds: [] }))}
                            className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100"
                          >
                            清除
                          </button>
                        </div>
                      </div>
                      <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 bg-white rounded-lg border border-slate-200">
                        {modalAllDevices
                          .filter((d) => {
                            const q = modalDeviceSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              (d.notes || '').toLowerCase().includes(q) ||
                              (d.device_model || '').toLowerCase().includes(q) ||
                              (d.android_id || '').toLowerCase().includes(q) ||
                              (d.department_name_zh || '').toLowerCase().includes(q)
                            );
                          })
                          .map((d) => {
                            const checked = updateModal.selectedAndroidIds.includes(d.android_id);
                            return (
                              <label
                                key={d.android_id}
                                className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50 cursor-pointer text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => setUpdateModal((prev) => ({
                                      ...prev,
                                      selectedAndroidIds: checked
                                        ? prev.selectedAndroidIds.filter((x) => x !== d.android_id)
                                        : [...prev.selectedAndroidIds, d.android_id],
                                    }))}
                                    className="h-3.5 w-3.5 accent-indigo-600 rounded"
                                  />
                                  <span className="font-semibold text-slate-900 truncate">
                                    {d.notes || d.device_model || '未命名'}
                                  </span>
                                  <span className="font-mono text-[11px] text-slate-500">{d.android_id}</span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                                  <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                                    {d.department_name_zh || d.department_code || '未分配'}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">
                                    {d.current_config_label}
                                  </span>
                                </div>
                              </label>
                            );
                          })}
                      </div>
                    </div>
                  )}

                  {updateModal.scope === 'department' && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                        <Building2 className="w-3.5 h-3.5 text-indigo-600" /> 選擇部門群組（可複選）
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {modalDepartmentStats.map((dept) => {
                          const selected = updateModal.deptCodes.includes(dept.code);
                          return (
                            <button
                              key={dept.code}
                              type="button"
                              onClick={() => setUpdateModal((prev) => ({
                                ...prev,
                                deptCodes: selected
                                  ? prev.deptCodes.filter((c) => c !== dept.code)
                                  : [...prev.deptCodes, dept.code],
                              }))}
                              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                                selected
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              {dept.label} ({dept.count} 台)
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {updateModal.scope === 'config_group' && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                        <Layers className="w-3.5 h-3.5 text-indigo-600" /> 選擇目前的設定群組
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {(updateModal.appItem.configs || []).map((cfg) => {
                          const selected = updateModal.sourceConfigKey === cfg.config_key;
                          return (
                            <button
                              key={cfg.config_key}
                              type="button"
                              onClick={() => setUpdateModal((prev) => ({ ...prev, sourceConfigKey: cfg.config_key }))}
                              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                                selected
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              {cfg.label} ({cfg.count} 台)
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* 2. Apply Mode */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  2. 更新方式
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    {
                      key: 'replace',
                      title: '完整覆蓋 (Replace)',
                      desc: '目標裝置的該 App Config 將完全替換為下方 JSON 內容。',
                    },
                    {
                      key: 'merge',
                      title: '局部合併 (Merge)',
                      desc: '僅新增或覆寫下方指定的欄位，保留各裝置原有的其他欄位（例如各自的伺服器或自訂項目）。',
                    },
                  ].map((m) => (
                    <label
                      key={m.key}
                      className={`p-3 rounded-xl border cursor-pointer transition ${
                        updateModal.mode === m.key
                          ? 'border-indigo-500 bg-indigo-50/50'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="bulk_cfg_mode"
                          checked={updateModal.mode === m.key}
                          onChange={() => setUpdateModal((prev) => ({ ...prev, mode: m.key }))}
                          className="accent-indigo-600"
                        />
                        <span className="text-xs font-bold text-slate-900">{m.title}</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 pl-5">{m.desc}</p>
                    </label>
                  ))}
                </div>
              </div>

              {/* 3. Config JSON Editor & Quick Templates */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    3. Config JSON 內容
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500">範本帶入：</span>
                    {updateModal.appItem.default_config && Object.keys(updateModal.appItem.default_config).length > 0 && (
                      <button
                        type="button"
                        onClick={() => setUpdateModal((prev) => ({
                          ...prev,
                          configText: JSON.stringify(updateModal.appItem.default_config, null, 2),
                        }))}
                        className="px-2 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-medium"
                      >
                        App 預設設定
                      </button>
                    )}
                    {(updateModal.appItem.configs || [])
                      .filter((c) => !c.is_unset)
                      .map((c) => (
                        <button
                          key={c.config_key}
                          type="button"
                          onClick={() => setUpdateModal((prev) => ({
                            ...prev,
                            configText: JSON.stringify(c.config_data || {}, null, 2),
                          }))}
                          className="px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                        >
                          {c.label}
                        </button>
                      ))}
                    {updateModal.appItem.app_id === MDM_APP_ID && (
                      <>
                        <button
                          type="button"
                          onClick={() => applyPresetToModal(MDM_DOMAIN_PRESETS.pro)}
                          className="px-2 py-1 rounded-md border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                        >
                          + Pro Domain
                        </button>
                        <button
                          type="button"
                          onClick={() => applyPresetToModal(MDM_DOMAIN_PRESETS.dev)}
                          className="px-2 py-1 rounded-md border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                        >
                          + Dev Domain
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <textarea
                  value={updateModal.configText}
                  onChange={(e) => setUpdateModal((prev) => ({ ...prev, configText: e.target.value }))}
                  className="w-full h-56 bg-slate-900 text-emerald-400 font-mono text-xs p-3.5 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  spellCheck={false}
                />
                {!parsedModalJson.valid && (
                  <p className="text-xs text-rose-600 font-semibold">JSON 語法錯誤：{parsedModalJson.error}</p>
                )}

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={updateModal.alsoDefault}
                    onChange={(e) => setUpdateModal((prev) => ({ ...prev, alsoDefault: e.target.checked }))}
                    className="h-4 w-4 accent-indigo-600 rounded"
                  />
                  <span>同時儲存為「{updateModal.appItem.name}」的企業商城預設設定 (Default Config)</span>
                </label>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600">
                預計更新對象：<strong className="text-indigo-700 text-sm">{modalTargetCount}</strong> 台裝置
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setUpdateModal(null)}
                  className="modal-secondary-button"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submitting || !parsedModalJson.valid || modalTargetCount === 0}
                  onClick={handleSubmitBulkUpdate}
                  className="modal-primary-button flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  {submitting ? '派送中...' : `確認儲存並推播 (${modalTargetCount} 台)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default AppConfigDistributionSection;
