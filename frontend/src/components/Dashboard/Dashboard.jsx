import React, { useState, useEffect, useMemo } from 'react';
import {
  Package, Smartphone, Activity, BatteryWarning, Building2,
  RefreshCw, Wifi, ArrowRight, CheckCircle2, WifiOff
} from 'lucide-react';
import api from '../../services/api';

const Dashboard = ({ onNavigate }) => {
  const [devices, setDevices] = useState([]);
  const [apps, setApps] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [statsSummary, setStatsSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);

  const fetchDashboardData = async () => {
    setLoading(true);
    try {
      const [devicesRes, appsRes, deptRes, statsRes] = await Promise.all([
        api.getAllDevicesV2().catch(() => []),
        api.getStoreApps().catch(() => ({ data: [] })),
        api.getDepartments().catch(() => []),
        api.getStatistics('week').catch(() => null),
      ]);

      setDevices(Array.isArray(devicesRes) ? devicesRes : []);

      const allApps = Array.isArray(appsRes?.data) ? appsRes.data : [];
      const storedAppIdList = localStorage.getItem('appId');
      if (storedAppIdList) {
        try {
          const allowed = JSON.parse(storedAppIdList);
          setApps(Array.isArray(allowed) ? allApps.filter((a) => allowed.includes(a.app_id)) : allApps);
        } catch {
          setApps(allApps);
        }
      } else {
        setApps(allApps);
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

  const kpis = useMemo(() => {
    const activeDevices = devices.filter((d) => d.is_active);
    const onlineCount = activeDevices.filter((d) => d.is_online).length;
    const offlineCount = activeDevices.filter((d) => !d.is_online).length;
    const lowBatteryDevices = activeDevices.filter(
      (d) => d.battery_level !== null && d.battery_level !== undefined && d.battery_level <= 20
    );
    const totalBranches = apps.reduce((sum, app) => sum + (app.branches_summary?.length || 0), 0);

    return {
      totalDevices: devices.length,
      activeCount: activeDevices.length,
      onlineCount,
      offlineCount,
      lowBatteryCount: lowBatteryDevices.length,
      totalApps: apps.length,
      totalBranches,
      weeklyChecks: statsSummary?.update_checks ?? null,
    };
  }, [devices, apps, statsSummary]);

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

    devices.forEach((d) => {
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
  }, [devices, departments]);

  const attentionDevices = useMemo(() => {
    return devices
      .filter((d) => d.is_active)
      .filter((d) => !d.is_online || (d.battery_level !== null && d.battery_level !== undefined && d.battery_level <= 20))
      .sort((a, b) => {
        const aBat = a.battery_level ?? 999;
        const bBat = b.battery_level ?? 999;
        if ((aBat <= 20) !== (bBat <= 20)) return aBat <= 20 ? -1 : 1;
        return aBat - bBat;
      })
      .slice(0, 8);
  }, [devices]);

  const onlineRate = kpis.activeCount > 0 ? Math.round((kpis.onlineCount / kpis.activeCount) * 100) : 0;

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
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">活躍裝置與在線數</p>
            <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600">
              <Smartphone className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-bold text-slate-900">{kpis.onlineCount}</span>
            <span className="text-sm text-slate-500">/ {kpis.activeCount} 啟用（總計 {kpis.totalDevices}）</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">離線裝置：{kpis.offlineCount} 台</p>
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

      {/* Two-Column Analytics Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Department Distribution */}
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-bold text-slate-900">各部門設備分佈</h2>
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
              const pct = devices.length > 0 ? Math.round((dept.total / devices.length) * 100) : 0;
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
                      <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                        isLow ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-700'
                      }`}>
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
    </div>
  );
};

export default Dashboard;
