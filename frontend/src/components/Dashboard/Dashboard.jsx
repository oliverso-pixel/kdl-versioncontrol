import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Package, Smartphone, Activity, BatteryWarning, Building2,
  RefreshCw, Wifi, ArrowRight, CheckCircle2, WifiOff, Layers, Search, X, ExternalLink,
  ChevronLeft, ChevronRight, Zap
} from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';
import AppConfigDistributionSection from './AppConfigDistributionSection';

const VERSION_PAGE_SIZE = 2;

const VERSION_CHART_COLORS = [
  '#4f46e5',
  '#0ea5e9',
  '#f59e0b',
  '#f43f5e',
  '#8b5cf6',
  '#10b981',
  '#64748b',
];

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

const VersionPieChart = ({ appItem, onSelectVersion }) => {
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const versions = appItem.versions || [];
  const total = appItem.total_installed || versions.reduce((s, v) => s + (v.count || 0), 0);

  let angleCursor = 0;
  const slices = versions.map((ver, idx) => {
    const ratio = total > 0 ? (ver.count || 0) / total : 0;
    const sweep = ratio * 360;
    const startAngle = angleCursor;
    const endAngle = angleCursor + sweep;
    angleCursor = endAngle;
    return {
      ver,
      idx,
      color: VERSION_CHART_COLORS[idx % VERSION_CHART_COLORS.length],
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
                onClick={() => onSelectVersion(appItem, single.ver)}
              >
                <title>{`${single.ver.version_name} (code ${single.ver.version_code}): ${single.ver.count} 台 (${single.ver.percentage}%)`}</title>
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
                key={`${s.ver.version_code}-${s.ver.version_name}`}
                d={d}
                fill={s.color}
                stroke="#ffffff"
                strokeWidth="2"
                className="cursor-pointer transition-all"
                onMouseEnter={() => setHoveredIdx(s.idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => onSelectVersion(appItem, s.ver)}
              >
                <title>{`${s.ver.version_name} (code ${s.ver.version_code}): ${s.ver.count} 台 (${s.ver.percentage}%)`}</title>
              </path>
            );
          })
        )}
      </svg>

      {/* Donut Center Label */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-6">
        {activeSlice ? (
          <>
            <span className="text-[11px] font-mono font-bold text-slate-800 truncate max-w-[78px]">
              {activeSlice.ver.version_name}
            </span>
            <span className="text-sm font-extrabold text-indigo-600">
              {activeSlice.ver.percentage}%
            </span>
            <span className="text-[10px] text-slate-500">
              {activeSlice.ver.count} 台
            </span>
          </>
        ) : (
          <>
            <span className="text-[10px] font-semibold text-slate-400">共安裝</span>
            <span className="text-lg font-extrabold text-slate-900 leading-tight">{total}</span>
            <span className="text-[10px] text-slate-500">台裝置</span>
          </>
        )}
      </div>
    </div>
  );
};

const Dashboard = ({ onNavigate }) => {
  const authUser = AuthUser.fromStorage();
  const isSuperuser = authUser.isSuperuser || authUser.roleCode === 'superadmin';

  const [devices, setDevices] = useState([]);
  const [apps, setApps] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [statsSummary, setStatsSummary] = useState(null);
  const [appVersionDist, setAppVersionDist] = useState([]);
  const [appConfigDist, setAppConfigDist] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);

  // 版本裝置明細 Modal 狀態
  const [versionDrillModal, setVersionDrillModal] = useState(null); // { app, version }
  const [drillSearch, setDrillSearch] = useState('');
  const [drillOnlineFilter, setDrillOnlineFilter] = useState('all'); // 'all', 'online', 'offline'

  // 版本分佈 2 組分頁＋左右拖動狀態
  const [versionPage, setVersionPage] = useState(0);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartXRef = useRef(null);
  const dragMovedRef = useRef(false);
  const carouselRef = useRef(null);

  const fetchDashboardData = async () => {
    setLoading(true);
    try {
      const [devicesRes, appsRes, deptRes, statsRes, distRes, cfgDistRes] = await Promise.all([
        api.getAllDevicesV2().catch(() => []),
        api.getStoreApps().catch(() => ({ data: [] })),
        api.getDepartments().catch(() => []),
        api.getStatistics('week').catch(() => null),
        api.getAppVersionDistribution(false).catch(() => ({ data: [] })),
        isSuperuser
          ? api.getAppConfigDistribution(false).catch(() => ({ data: [] }))
          : Promise.resolve({ data: [] }),
      ]);

      setDevices(Array.isArray(devicesRes) ? devicesRes : []);

      const allApps = Array.isArray(appsRes?.data) ? appsRes.data : [];
      const allDist = Array.isArray(distRes?.data) ? distRes.data : [];
      const allCfgDist = Array.isArray(cfgDistRes?.data) ? cfgDistRes.data : [];
      const storedAppIdList = localStorage.getItem('appId');
      if (storedAppIdList) {
        try {
          const allowed = JSON.parse(storedAppIdList);
          setApps(Array.isArray(allowed) ? allApps.filter((a) => allowed.includes(a.app_id)) : allApps);
          setAppVersionDist(Array.isArray(allowed) ? allDist.filter((a) => allowed.includes(a.app_id)) : allDist);
          setAppConfigDist(Array.isArray(allowed) ? allCfgDist.filter((a) => allowed.includes(a.app_id)) : allCfgDist);
        } catch {
          setApps(allApps);
          setAppVersionDist(allDist);
          setAppConfigDist(allCfgDist);
        }
      } else {
        setApps(allApps);
        setAppVersionDist(allDist);
        setAppConfigDist(allCfgDist);
      }

      if (Array.isArray(deptRes)) setDepartments(deptRes);
      else if (Array.isArray(deptRes?.data)) setDepartments(deptRes.data);
      else setDepartments([]);

      setStatsSummary(statsRes);
      setLastUpdated(new Date());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
  }, []);

  const activeDevices = useMemo(() => devices.filter((d) => d.is_active), [devices]);

  const kpis = useMemo(() => {
    const onlineCount = activeDevices.filter((d) => d.is_online).length;
    const offlineCount = activeDevices.filter((d) => !d.is_online).length;
    const deactivatedCount = devices.length - activeDevices.length;
    const lowBatteryDevices = activeDevices.filter(
      (d) => d.battery_level !== null && d.battery_level !== undefined && d.battery_level <= 20
    );
    const totalBranches = apps.reduce((sum, app) => sum + (app.branches_summary?.length || 0), 0);

    return {
      totalDevices: devices.length,
      activeCount: activeDevices.length,
      deactivatedCount,
      onlineCount,
      offlineCount,
      lowBatteryCount: lowBatteryDevices.length,
      totalApps: apps.length,
      totalBranches,
      weeklyChecks: statsSummary?.update_checks ?? null,
    };
  }, [devices, activeDevices, apps, statsSummary]);

  // 各部門設備分佈：僅統計啟用中裝置，避免已停用裝置混淆線上/離線統計
  const deptDistribution = useMemo(() => {
    const map = new Map();
    departments.forEach((dept) => {
      map.set(dept.dept_code, {
        code: dept.dept_code,
        name: dept.dept_name_zh || dept.dept_code,
        total: 0,
        online: 0,
      });
    });

    const unassigned = { code: '__unassigned__', name: '未分配部門', total: 0, online: 0 };

    activeDevices.forEach((d) => {
      const code = d.department_code;
      if (!code) {
        unassigned.total += 1;
        if (d.is_online) unassigned.online += 1;
        return;
      }
      if (!map.has(code)) {
        map.set(code, {
          code,
          name: d.department_name_zh || code,
          total: 0,
          online: 0,
        });
      }
      const entry = map.get(code);
      entry.total += 1;
      if (d.is_online) entry.online += 1;
    });

    const list = Array.from(map.values()).sort((a, b) => b.total - a.total);
    if (unassigned.total > 0 || list.length === 0) {
      list.push(unassigned);
    }
    return list;
  }, [activeDevices, departments]);

  const attentionDevices = useMemo(() => {
    return activeDevices
      .filter((d) => !d.is_online || (d.battery_level !== null && d.battery_level !== undefined && d.battery_level <= 20))
      .sort((a, b) => {
        const aBat = a.battery_level ?? 999;
        const bBat = b.battery_level ?? 999;
        if ((aBat <= 20) !== (bBat <= 20)) return aBat <= 20 ? -1 : 1;
        return aBat - bBat;
      })
      .slice(0, 8);
  }, [activeDevices]);

  const filteredDrillDevices = useMemo(() => {
    if (!versionDrillModal?.version?.devices) return [];
    const q = drillSearch.trim().toLowerCase();
    return versionDrillModal.version.devices.filter((d) => {
      const matchOnline =
        drillOnlineFilter === 'all' ? true :
        drillOnlineFilter === 'online' ? d.is_online : !d.is_online;
      if (!matchOnline) return false;
      if (!q) return true;
      return (
        (d.notes || '').toLowerCase().includes(q) ||
        (d.android_id || '').toLowerCase().includes(q) ||
        (d.device_model || '').toLowerCase().includes(q) ||
        (d.department_code || '').toLowerCase().includes(q) ||
        (d.department_name_zh || '').toLowerCase().includes(q) ||
        (d.current_wifi || '').toLowerCase().includes(q)
      );
    });
  }, [versionDrillModal, drillSearch, drillOnlineFilter]);

  const onlineRate = kpis.activeCount > 0 ? Math.round((kpis.onlineCount / kpis.activeCount) * 100) : 0;

  const versionPages = useMemo(() => {
    const pages = [];
    for (let i = 0; i < appVersionDist.length; i += VERSION_PAGE_SIZE) {
      pages.push(appVersionDist.slice(i, i + VERSION_PAGE_SIZE));
    }
    return pages;
  }, [appVersionDist]);

  useEffect(() => {
    if (versionPage >= versionPages.length && versionPages.length > 0) {
      setVersionPage(versionPages.length - 1);
    } else if (versionPages.length === 0 && versionPage !== 0) {
      setVersionPage(0);
    }
  }, [versionPages.length, versionPage]);

  const handleVersionPointerDown = (e) => {
    if (versionPages.length <= 1) return;
    if (e.button !== undefined && e.button !== 0) return;
    dragStartXRef.current = e.clientX;
    dragMovedRef.current = false;
    setIsDragging(false);
  };

  const handleVersionPointerMove = (e) => {
    if (dragStartXRef.current === null || versionPages.length <= 1) return;
    const dx = e.clientX - dragStartXRef.current;
    if (!dragMovedRef.current && Math.abs(dx) < 8) return;
    dragMovedRef.current = true;
    setIsDragging(true);
    const atStart = versionPage === 0 && dx > 0;
    const atEnd = versionPage === versionPages.length - 1 && dx < 0;
    setDragOffsetX(atStart || atEnd ? dx * 0.28 : dx);
  };

  const finishVersionDrag = () => {
    if (dragStartXRef.current === null) return;
    const dx = dragOffsetX;
    if (dx <= -60 && versionPage < versionPages.length - 1) {
      setVersionPage((p) => p + 1);
    } else if (dx >= 60 && versionPage > 0) {
      setVersionPage((p) => p - 1);
    }
    dragStartXRef.current = null;
    setDragOffsetX(0);
    setIsDragging(false);
    setTimeout(() => {
      dragMovedRef.current = false;
    }, 50);
  };

  const openVersionDrillDown = (appItem, verItem) => {
    if (dragMovedRef.current) return;
    setDrillSearch('');
    setDrillOnlineFilter('all');
    setVersionDrillModal({ app: appItem, version: verItem });
  };

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-slate-200 font-medium text-slate-700">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            啟用中在線率 {onlineRate}%
          </span>
          {lastUpdated && (
            <span>更新於 {lastUpdated.toLocaleTimeString('zh-TW', { hour12: false })}</span>
          )}
        </div>
        <button
          type="button"
          onClick={fetchDashboardData}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100 shadow-sm transition disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          重新整理數據
        </button>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">啟用裝置與在線數</p>
            <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600">
              <Smartphone className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900">{kpis.onlineCount}</span>
            <span className="text-sm text-slate-500">/ {kpis.activeCount} 啟用（已停用 {kpis.deactivatedCount}）</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">啟用中離線：{kpis.offlineCount} 台</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">企業商城程式</p>
            <div className="p-2 rounded-xl bg-sky-50 text-sky-600">
              <Package className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900">{kpis.totalApps}</span>
            <span className="text-sm text-slate-500">個內部 App</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">共管理 {kpis.totalBranches} 個發布頻道</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">低電量警示 (≤ 20%)</p>
            <div className={`p-2 rounded-xl ${kpis.lowBatteryCount > 0 ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600'}`}>
              <BatteryWarning className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className={`text-3xl font-bold ${kpis.lowBatteryCount > 0 ? 'text-rose-600' : 'text-slate-900'}`}>
              {kpis.lowBatteryCount}
            </span>
            <span className="text-sm text-slate-500">台需要充電</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">含目前最新回報電量</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">近 7 日檢查更新</p>
            <div className="p-2 rounded-xl bg-violet-50 text-violet-600">
              <Activity className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900">
              {kpis.weeklyChecks !== null ? kpis.weeklyChecks : '—'}
            </span>
            <span className="text-sm text-slate-500">次版本檢查</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            下載次數：{statsSummary?.downloads ?? '—'} 次
          </p>
        </div>
      </div>

      {/* App Version Distribution Section */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-5 h-5 text-indigo-600" />
            <div>
              <h2 className="text-base font-bold text-slate-900">現有裝置已安裝 App 版本分佈</h2>
              <p className="text-xs text-slate-500">統計啟用中裝置目前回報的各 App 版本比例；點擊任一版本列即可查詢對應裝置。</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {versionPages.length > 1 && (
              <div className="flex items-center gap-1.5 mr-1">
                <span className="hidden sm:inline text-[11px] text-slate-400">可左右拖動切換 · </span>
                <span className="text-xs font-semibold text-slate-600 font-mono">
                  第 {versionPage + 1} / {versionPages.length} 頁
                </span>
                <button
                  type="button"
                  disabled={versionPage <= 0}
                  onClick={() => setVersionPage((p) => Math.max(0, p - 1))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-35 disabled:cursor-not-allowed transition"
                  title="上一頁"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={versionPage >= versionPages.length - 1}
                  onClick={() => setVersionPage((p) => Math.min(versionPages.length - 1, p + 1))}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-35 disabled:cursor-not-allowed transition"
                  title="下一頁"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('store')}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1"
              >
                管理版本發布 <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {appVersionDist.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            尚無裝置回報已安裝應用程式紀錄
          </div>
        ) : (
          <div className="space-y-3">
            <div
              ref={carouselRef}
              onPointerDown={handleVersionPointerDown}
              onPointerMove={handleVersionPointerMove}
              onPointerUp={finishVersionDrag}
              onPointerCancel={finishVersionDrag}
              onPointerLeave={finishVersionDrag}
              className={`overflow-hidden select-none touch-pan-y ${
                versionPages.length > 1 ? 'cursor-grab active:cursor-grabbing' : ''
              }`}
            >
              <div
                className={`flex ${isDragging ? '' : 'transition-transform duration-300 ease-out'}`}
                style={{
                  transform: `translate3d(calc(-${versionPage * 100}% + ${dragOffsetX}px), 0, 0)`,
                }}
              >
                {versionPages.map((pageItems, pageIdx) => (
                  <div
                    key={pageIdx}
                    className="w-full shrink-0 grid grid-cols-1 lg:grid-cols-2 gap-4"
                  >
                    {pageItems.map((appItem) => (
              <div key={appItem.app_id} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 truncate">{appItem.name}</h3>
                    <p className="text-[11px] font-mono text-slate-500 truncate">{appItem.app_id}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-700">
                      共 {appItem.total_installed} 台裝置
                    </span>
                    {appItem.latest_version_name && (
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        最新版：<span className="font-mono font-semibold text-slate-700">{appItem.latest_version_name}</span>
                      </p>
                    )}
                  </div>
                </div>

                {/* Pie Chart + Version Breakdown List */}
                <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
                  <VersionPieChart appItem={appItem} onSelectVersion={openVersionDrillDown} />

                  <div className="flex-1 w-full space-y-1.5">
                    {appItem.versions.map((ver, idx) => {
                      const sliceColor = VERSION_CHART_COLORS[idx % VERSION_CHART_COLORS.length];
                      return (
                        <button
                          key={`${ver.version_code}-${ver.version_name}`}
                          type="button"
                          onClick={() => openVersionDrillDown(appItem, ver)}
                          className="w-full text-left flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-slate-200/90 hover:border-indigo-300 hover:bg-indigo-50/40 transition group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: sliceColor }}
                            />
                            <span className="font-mono text-xs font-bold text-slate-900 truncate">
                              {ver.version_name}
                            </span>
                            <span className="text-[11px] text-slate-400 font-mono">
                              (code {ver.version_code})
                            </span>
                            {ver.is_latest ? (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-700">
                                最新
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">
                                舊版
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-xs">
                            <span className="font-semibold text-slate-800">{ver.count} 台</span>
                            <span className="font-mono text-slate-500 w-12 text-right">{ver.percentage}%</span>
                            <span className="text-indigo-600 font-semibold text-[11px] opacity-80 group-hover:opacity-100">
                              查看裝置 →
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>

            {versionPages.length > 1 && (
              <div className="flex items-center justify-center gap-1.5 pt-1">
                {versionPages.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setVersionPage(idx)}
                    className={`h-2 rounded-full transition-all ${
                      idx === versionPage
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

      {/* App Config Distribution Section (Superuser Only) */}
      {isSuperuser && (
        <AppConfigDistributionSection
          appConfigDist={appConfigDist}
          departments={departments}
          onNavigate={onNavigate}
          onRefresh={fetchDashboardData}
        />
      )}

      {/* Two-Column Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Department Distribution */}
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-bold text-slate-900">各部門設備分佈（啟用中）</h2>
            </div>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('devices')}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1"
              >
                管理部門設備 <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="space-y-3.5">
            {deptDistribution.map((dept) => {
              const pct = activeDevices.length > 0 ? Math.round((dept.total / activeDevices.length) * 100) : 0;
              return (
                <div key={dept.code} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-slate-800 truncate">{dept.name}</span>
                      {dept.code !== '__unassigned__' && (
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {dept.code}
                        </span>
                      )}
                    </div>
                    <span className="text-slate-600 font-medium shrink-0">
                      <strong className="text-emerald-600">{dept.online}</strong> 線上 / {dept.total} 台
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-indigo-500 transition-all"
                      style={{ width: `${Math.max(dept.total > 0 ? 4 : 0, pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Attention Devices */}
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <BatteryWarning className="w-5 h-5 text-amber-500" />
              <h2 className="text-base font-bold text-slate-900">需關注設備（低電量 / 離線）</h2>
            </div>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('devices')}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1"
              >
                前往設備監控 <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {attentionDevices.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
              目前所有啟用裝置皆在線且電量充足
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {attentionDevices.map((d) => {
                const isLow = d.battery_level !== null && d.battery_level !== undefined && d.battery_level <= 20;
                return (
                  <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-800 truncate">
                        {d.notes || d.device_model || d.android_id}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                        <span>{d.department_name_zh || d.department_code || '未分配部門'}</span>
                        <span className="inline-flex items-center gap-1">
                          <Wifi className="w-3 h-3 text-sky-500" />
                          {d.current_wifi || '—'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold ${
                        d.is_charging
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : isLow
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-slate-100 text-slate-700'
                      }`} title={d.is_charging ? '充電中' : undefined}>
                        {d.is_charging && <Zap className="w-3 h-3 text-amber-500 fill-amber-400" />}
                        {d.battery_level !== null && d.battery_level !== undefined ? `${d.battery_level}%` : '-'}
                      </span>
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        d.is_online ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'
                      }`}>
                        {!d.is_online && <WifiOff className="w-3 h-3" />}
                        {d.is_online ? '線上' : '離線'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Enterprise Store Summary */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Package className="w-5 h-5 text-sky-600" />
            <h2 className="text-base font-bold text-slate-900">企業商城應用程式總覽</h2>
          </div>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('store')}
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1"
            >
              管理商城版本 <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {apps.length === 0 ? (
          <p className="text-sm text-slate-400 py-6 text-center">尚無可顯示的應用程式</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {apps.map((app) => (
              <div key={app.app_id} className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-2">
                <div>
                  <p className="font-bold text-sm text-slate-900 truncate">{app.name}</p>
                  <p className="text-[11px] font-mono text-slate-500 truncate mt-0.5">{app.app_id}</p>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-200/70">
                  {(app.branches_summary || []).length === 0 ? (
                    <span className="text-[11px] text-slate-400">尚未上傳版本</span>
                  ) : (
                    app.branches_summary.map((b) => (
                      <span key={b.branch_name} className="text-[11px] px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700 font-medium">
                        {b.branch_name}: {b.latest_version_name || '—'}
                      </span>
                    ))
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Version Devices Drill-down Modal */}
      {versionDrillModal && (
        <div className="modal-overlay">
          <div className="modal-container max-w-4xl flex flex-col max-h-[88vh] p-0 overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold truncate">{versionDrillModal.app.name}</h3>
                  <span className="px-2 py-0.5 rounded-full bg-indigo-500/30 border border-indigo-400/40 font-mono text-xs font-semibold">
                    {versionDrillModal.version.version_name} (code {versionDrillModal.version.version_code})
                  </span>
                  <span className="text-xs text-slate-300">
                    共 {versionDrillModal.version.count} 台（{versionDrillModal.version.percentage}%）
                  </span>
                </div>
                <p className="text-xs font-mono text-slate-400 truncate mt-0.5">{versionDrillModal.app.app_id}</p>
              </div>
              <button
                type="button"
                onClick={() => setVersionDrillModal(null)}
                className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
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

              <div className="flex items-center gap-1.5">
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
            </div>

            <div className="flex-1 overflow-y-auto">
              {filteredDrillDevices.length === 0 ? (
                <div className="py-14 text-center text-sm text-slate-400">沒有符合條件的裝置</div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-semibold text-slate-600">裝置名稱 / ID</th>
                      <th className="px-4 py-2.5 text-left font-semibold text-slate-600">所屬部門</th>
                      <th className="px-4 py-2.5 text-left font-semibold text-slate-600">頻道</th>
                      <th className="px-4 py-2.5 text-left font-semibold text-slate-600">狀態 / 電量</th>
                      <th className="px-4 py-2.5 text-left font-semibold text-slate-600">Wi-Fi</th>
                      <th className="px-4 py-2.5 text-left font-semibold text-slate-600">最後連線</th>
                      <th className="px-4 py-2.5 text-right font-semibold text-slate-600">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {filteredDrillDevices.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{d.notes || d.device_model || '未命名'}</div>
                          <div className="font-mono text-[11px] text-slate-500">{d.android_id}</div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-slate-700">
                          {d.department_name_zh || d.department_code || '未分配部門'}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap font-mono text-slate-600">
                          {d.branch_name || '—'}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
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
                            }`} title={d.is_charging ? '充電中' : undefined}>
                              {d.is_charging && <Zap className="w-3 h-3 text-amber-500 fill-amber-400" />}
                              {d.battery_level !== null && d.battery_level !== undefined ? `${d.battery_level}%` : '—'}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap font-mono text-slate-600">
                          {d.current_wifi || '—'}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">
                          {d.last_check_time ? new Date(d.last_check_time).toLocaleString('zh-TW', { hour12: false }) : '—'}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-right">
                          {onNavigate && (
                            <button
                              type="button"
                              onClick={() => {
                                setVersionDrillModal(null);
                                onNavigate('devices', { search: d.android_id });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-semibold transition"
                            >
                              前往監控 <ExternalLink className="w-3 h-3" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Dashboard;
