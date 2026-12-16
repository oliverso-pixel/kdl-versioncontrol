import React, { useState, useEffect, useMemo } from 'react';
import { Battery, Wifi, WifiOff, RefreshCw, MapPin, Calendar, Clock, Zap } from 'lucide-react';

const CHARGING_TYPE_LABELS = {
  ac: 'AC 充電',
  usb: 'USB 充電',
  wireless: '無線充電',
};
import api from '../../services/api';

const RANGE_OPTIONS = [
  { key: '24h', label: '近 24 小時', hours: 24 },
  { key: '48h', label: '近 48 小時', hours: 48 },
  { key: '7d', label: '近 7 天', hours: 168 },
];

const formatTimeShort = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

const formatAxisTime = (iso, showDate = false) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (showDate) {
    return d.toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
};

const BatteryTrendChart = ({ androidId, liveDevice }) => {
  const [rangeMode, setRangeMode] = useState('24h');
  const [selectedDate, setSelectedDate] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [activeIndex, setActiveIndex] = useState(null);
  const [showAllOfflineRows, setShowAllOfflineRows] = useState(false);

  const fetchHistory = async () => {
    if (!androidId) return;
    setLoading(true);
    setError(null);
    try {
      const rangeCfg = RANGE_OPTIONS.find((r) => r.key === rangeMode) || RANGE_OPTIONS[0];
      const res = await api.getDeviceBatteryHistory(androidId, {
        date: rangeMode === 'date' && selectedDate ? selectedDate : null,
        hours: rangeCfg.hours,
        limit: 600,
      });
      setData(res);
      const pts = res?.points || [];
      setActiveIndex(pts.length > 0 ? pts.length - 1 : null);
    } catch (err) {
      setError(err.message || '無法讀取電量歷史');
      setData(null);
      setActiveIndex(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (rangeMode === 'date' && !selectedDate) return;
    fetchHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [androidId, rangeMode, selectedDate]);

  const points = useMemo(() => data?.points || [], [data]);
  const offlinePoints = useMemo(
    () => points.filter((p) => (p.connection_status || '').toLowerCase() === 'offline'),
    [points]
  );

  const stats = useMemo(() => {
    if (points.length === 0) {
      return {
        latestBattery: liveDevice?.battery_level ?? data?.battery_level ?? null,
        minBattery: null,
        maxBattery: null,
        offlineWifis: [],
      };
    }
    const levels = points.map((p) => p.battery);
    const wifiSet = new Set(
      offlinePoints
        .map((p) => p.wifi_ssid)
        .filter((w) => typeof w === 'string' && w.trim().length > 0)
    );
    return {
      latestBattery: points[points.length - 1].battery,
      latestIsCharging: liveDevice?.is_charging ?? data?.is_charging ?? points[points.length - 1].is_charging ?? null,
      latestChargingType: liveDevice?.charging_type ?? data?.charging_type ?? points[points.length - 1].charging_type ?? null,
      minBattery: Math.min(...levels),
      maxBattery: Math.max(...levels),
      offlineWifis: Array.from(wifiSet),
    };
  }, [points, offlinePoints, liveDevice, data]);

  // SVG Chart Geometry
  const W = 760;
  const H = 260;
  const PAD = { top: 22, right: 24, bottom: 38, left: 42 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const chartNodes = useMemo(() => {
    if (points.length === 0) return [];
    const times = points.map((p) => new Date(p.time).getTime());
    const validTimes = times.every((t) => !Number.isNaN(t));
    const minT = validTimes ? Math.min(...times) : 0;
    const maxT = validTimes ? Math.max(...times) : 1;
    const spanT = maxT - minT;

    return points.map((p, idx) => {
      let xRatio;
      if (points.length === 1) {
        xRatio = 0.5;
      } else if (validTimes && spanT > 0) {
        xRatio = (times[idx] - minT) / spanT;
      } else {
        xRatio = idx / (points.length - 1);
      }
      const x = PAD.left + xRatio * plotW;
      const clampedBat = Math.max(0, Math.min(100, Number(p.battery) || 0));
      const y = PAD.top + ((100 - clampedBat) / 100) * plotH;
      const isOffline = (p.connection_status || '').toLowerCase() === 'offline';
      return { ...p, idx, x, y, isOffline };
    });
  }, [points, plotW, plotH]);

  const polylinePoints = useMemo(
    () => chartNodes.map((n) => `${n.x.toFixed(1)},${n.y.toFixed(1)}`).join(' '),
    [chartNodes]
  );

  const areaPath = useMemo(() => {
    if (chartNodes.length < 2) return '';
    const baseY = PAD.top + plotH;
    const first = chartNodes[0];
    const last = chartNodes[chartNodes.length - 1];
    return `M ${first.x.toFixed(1)} ${baseY} L ${chartNodes
      .map((n) => `${n.x.toFixed(1)} ${n.y.toFixed(1)}`)
      .join(' L ')} L ${last.x.toFixed(1)} ${baseY} Z`;
  }, [chartNodes, plotH]);

  // X-axis labels (up to 5 ticks)
  const xTicks = useMemo(() => {
    if (chartNodes.length === 0) return [];
    if (chartNodes.length === 1) return [chartNodes[0]];
    const tickCount = Math.min(5, chartNodes.length);
    const res = [];
    for (let i = 0; i < tickCount; i += 1) {
      const idx = Math.round((i * (chartNodes.length - 1)) / (tickCount - 1));
      res.push(chartNodes[idx]);
    }
    return res;
  }, [chartNodes]);

  const activeNode = activeIndex !== null && chartNodes[activeIndex] ? chartNodes[activeIndex] : null;
  const showDateInTicks = rangeMode === '48h' || rangeMode === '7d';

  const offlineDesc = useMemo(() => [...offlinePoints].reverse(), [offlinePoints]);
  const visibleOfflineRows = showAllOfflineRows ? offlineDesc : offlineDesc.slice(0, 15);

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setRangeMode(opt.key)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition border ${
                rangeMode === opt.key
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <div className="flex items-center gap-1.5 pl-1">
            <Calendar className="w-4 h-4 text-slate-400" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                if (e.target.value) setRangeMode('date');
              }}
              className={`border rounded-xl px-2.5 py-1 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-100 ${
                rangeMode === 'date' ? 'border-indigo-500 text-indigo-700 font-semibold' : 'border-slate-200 text-slate-600'
              }`}
            />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" /> 線上回報
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rotate-45 bg-amber-500 border border-amber-700 inline-block" /> 離線點（補送 + Wi-Fi）
            </span>
          </div>
          <button
            type="button"
            onClick={fetchHistory}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            重新整理
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">目前 / 最新電量</p>
          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className={`text-2xl font-bold ${(stats.latestBattery ?? 100) <= 20 ? 'text-rose-600' : 'text-slate-900'}`}>
                {stats.latestBattery !== null ? `${stats.latestBattery}%` : '—'}
              </span>
              {stats.latestIsCharging === true && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                  <Zap className="w-3 h-3 text-amber-500 fill-amber-400" />
                  {CHARGING_TYPE_LABELS[stats.latestChargingType] || '充電中'}
                </span>
              )}
            </div>
            <Battery className={`w-5 h-5 ${stats.latestIsCharging ? 'text-amber-500' : (stats.latestBattery ?? 100) <= 20 ? 'text-rose-500' : 'text-emerald-500'}`} />
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">區間最低 / 最高</p>
          <p className="mt-2 text-xl font-bold text-slate-900">
            {stats.minBattery !== null ? `${stats.minBattery}%` : '—'}
            <span className="text-slate-400 font-normal mx-1.5">/</span>
            {stats.maxBattery !== null ? `${stats.maxBattery}%` : '—'}
          </p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">採樣點數（離線點）</p>
          <p className="mt-2 text-xl font-bold text-slate-900">
            {points.length}
            <span className={`ml-2 text-xs font-semibold px-2 py-0.5 rounded-full ${
              offlinePoints.length > 0 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'
            }`}>
              離線 {offlinePoints.length} 點
            </span>
          </p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">離線點記錄 Wi-Fi</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {offlinePoints.length === 0 ? (
              <span className="text-xs text-slate-400">區間內無離線點</span>
            ) : stats.offlineWifis.length === 0 ? (
              <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                未連線 / 未取得 SSID
              </span>
            ) : (
              stats.offlineWifis.slice(0, 3).map((ssid) => (
                <span key={ssid} className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200">
                  <Wifi className="w-3 h-3" /> {ssid}
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Chart Area */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        {error ? (
          <div className="py-12 text-center text-sm text-rose-600 bg-rose-50 rounded-xl border border-rose-200">
            {error}
          </div>
        ) : loading && points.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-400">正在載入電量走勢...</div>
        ) : points.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            此時間範圍內尚無電量回報紀錄
          </div>
        ) : (
          <>
            {/* Selected point inspector */}
            {activeNode && (
              <div className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl border text-xs ${
                activeNode.isOffline
                  ? 'bg-amber-50/80 border-amber-200 text-amber-950'
                  : 'bg-slate-50 border-slate-200 text-slate-800'
              }`}>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1 font-mono font-semibold">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    {formatTimeShort(activeNode.time)}
                  </span>
                  <span className={`font-bold px-2 py-0.5 rounded-full ${
                    activeNode.battery <= 20 ? 'bg-rose-100 text-rose-700' : 'bg-indigo-100 text-indigo-700'
                  }`}>
                    電量 {activeNode.battery}%
                  </span>
                  {activeNode.is_charging === true && (
                    <span className="inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                      <Zap className="w-3 h-3 text-amber-600 fill-amber-400" />
                      {CHARGING_TYPE_LABELS[activeNode.charging_type] || '充電中'}
                    </span>
                  )}
                  <span className={`inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded-full ${
                    activeNode.isOffline ? 'bg-amber-200/70 text-amber-900' : 'bg-emerald-100 text-emerald-700'
                  }`}>
                    {activeNode.isOffline ? <WifiOff className="w-3 h-3" /> : <Wifi className="w-3 h-3" />}
                    {activeNode.isOffline ? '離線點（重連補送）' : '線上即時'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Wifi className={`w-3.5 h-3.5 ${activeNode.wifi_ssid ? 'text-sky-600' : 'text-slate-400'}`} />
                    Wi-Fi: <strong className="font-mono">{activeNode.wifi_ssid || '未連線 / 無 SSID'}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1 text-slate-500">
                    <MapPin className="w-3.5 h-3.5" />
                    {activeNode.has_location ? '含 GPS 座標' : '僅電量／Wi-Fi（無 GPS）'}
                  </span>
                </div>
              </div>
            )}

            <div className="w-full overflow-x-auto">
              <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto min-w-[560px] select-none">
                <defs>
                  <linearGradient id="batteryAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#4f46e5" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#4f46e5" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                {/* Horizontal gridlines */}
                {[0, 25, 50, 75, 100].map((pct) => {
                  const y = PAD.top + ((100 - pct) / 100) * plotH;
                  return (
                    <g key={pct}>
                      <line
                        x1={PAD.left}
                        y1={y}
                        x2={W - PAD.right}
                        y2={y}
                        stroke="#e2e8f0"
                        strokeDasharray={pct === 0 ? undefined : '3 3'}
                      />
                      <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="fill-slate-400 text-[10px] font-mono">
                        {pct}%
                      </text>
                    </g>
                  );
                })}

                {/* 20% low battery warning line */}
                {(() => {
                  const y20 = PAD.top + (0.8 * plotH);
                  return (
                    <line
                      x1={PAD.left}
                      y1={y20}
                      x2={W - PAD.right}
                      y2={y20}
                      stroke="#fb7185"
                      strokeWidth="1"
                      strokeDasharray="5 4"
                    />
                  );
                })()}

                {/* Offline point highlight bands */}
                {chartNodes.map((n) => {
                  if (!n.isOffline) return null;
                  const bandW = chartNodes.length > 1 ? Math.max(10, Math.min(24, plotW / chartNodes.length)) : 28;
                  return (
                    <rect
                      key={`band-${n.idx}`}
                      x={n.x - bandW / 2}
                      y={PAD.top}
                      width={bandW}
                      height={plotH}
                      fill="#f59e0b"
                      fillOpacity="0.14"
                      rx="3"
                    />
                  );
                })}

                {/* Area fill */}
                {areaPath && <path d={areaPath} fill="url(#batteryAreaGrad)" />}

                {/* Connecting line */}
                {chartNodes.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#4f46e5"
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={polylinePoints}
                  />
                )}

                {/* Offline segment overlay */}
                {chartNodes.map((n, i) => {
                  if (i === 0) return null;
                  const prev = chartNodes[i - 1];
                  if (!n.isOffline && !prev.isOffline) return null;
                  return (
                    <line
                      key={`seg-${i}`}
                      x1={prev.x}
                      y1={prev.y}
                      x2={n.x}
                      y2={n.y}
                      stroke="#d97706"
                      strokeWidth="2.4"
                      strokeDasharray="5 3"
                    />
                  );
                })}

                {/* Data points */}
                {chartNodes.map((n) => {
                  const isSelected = activeIndex === n.idx;
                  if (n.isOffline) {
                    return (
                      <g
                        key={`pt-${n.idx}`}
                        className="cursor-pointer"
                        onMouseEnter={() => setActiveIndex(n.idx)}
                        onClick={() => setActiveIndex(n.idx)}
                      >
                        <rect
                          x={n.x - (isSelected ? 6 : 4.5)}
                          y={n.y - (isSelected ? 6 : 4.5)}
                          width={isSelected ? 12 : 9}
                          height={isSelected ? 12 : 9}
                          transform={`rotate(45 ${n.x} ${n.y})`}
                          fill={isSelected ? '#d97706' : '#f59e0b'}
                          stroke="#ffffff"
                          strokeWidth="1.5"
                        />
                        <title>
                          {`${formatTimeShort(n.time)} | ${n.battery}%${n.is_charging ? ` (${CHARGING_TYPE_LABELS[n.charging_type] || '充電中'})` : ''} | 離線點 | Wi-Fi: ${n.wifi_ssid || '無'}`}
                        </title>
                      </g>
                    );
                  }
                  return (
                    <circle
                      key={`pt-${n.idx}`}
                      cx={n.x}
                      cy={n.y}
                      r={isSelected ? 5.5 : (chartNodes.length > 120 ? 2.2 : 3.5)}
                      fill={isSelected ? '#312e81' : '#4f46e5'}
                      stroke="#ffffff"
                      strokeWidth={isSelected ? 2 : 1.2}
                      className="cursor-pointer"
                      onMouseEnter={() => setActiveIndex(n.idx)}
                      onClick={() => setActiveIndex(n.idx)}
                    >
                      <title>
                        {`${formatTimeShort(n.time)} | ${n.battery}%${n.is_charging ? ` (${CHARGING_TYPE_LABELS[n.charging_type] || '充電中'})` : ''} | 線上 | Wi-Fi: ${n.wifi_ssid || '無'}`}
                      </title>
                    </circle>
                  );
                })}

                {/* X-axis ticks */}
                {xTicks.map((t, i) => (
                  <text
                    key={`xt-${i}`}
                    x={t.x}
                    y={H - 10}
                    textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
                    className="fill-slate-400 text-[10px] font-mono"
                  >
                    {formatAxisTime(t.time, showDateInTicks)}
                  </text>
                ))}
              </svg>
            </div>
          </>
        )}
      </div>

      {/* Offline points Wi-Fi breakdown */}
      {offlinePoints.length > 0 && (
        <div className="bg-white rounded-2xl border border-amber-200/80 shadow-sm overflow-hidden">
          <div className="px-4 py-3 bg-amber-50/70 border-b border-amber-200/70 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <WifiOff className="w-4 h-4 text-amber-700" />
              <h5 className="text-xs font-bold text-amber-950">離線期間記錄明細（含 Wi-Fi 資訊）</h5>
            </div>
            <span className="text-[11px] font-mono text-amber-800">{offlinePoints.length} 筆</span>
          </div>
          <div className="overflow-x-auto max-h-60 overflow-y-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 sticky top-0">
                <tr>
                  <th className="px-4 py-2 text-left font-semibold text-slate-600">時間</th>
                  <th className="px-4 py-2 text-left font-semibold text-slate-600">電量</th>
                  <th className="px-4 py-2 text-left font-semibold text-slate-600">當時 Wi-Fi (SSID)</th>
                  <th className="px-4 py-2 text-left font-semibold text-slate-600">定位狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {visibleOfflineRows.map((p, i) => (
                  <tr key={`${p.time}-${i}`} className="hover:bg-amber-50/40">
                    <td className="px-4 py-2 font-mono text-slate-700 whitespace-nowrap">{formatTimeShort(p.time)}</td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      <span className={`font-bold ${p.battery <= 20 ? 'text-rose-600' : 'text-slate-900'}`}>
                        {p.battery}%
                      </span>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {p.wifi_ssid ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 font-mono">
                          <Wifi className="w-3 h-3" /> {p.wifi_ssid}
                        </span>
                      ) : (
                        <span className="text-slate-400">未連線 / 無 SSID</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-slate-500 whitespace-nowrap">
                      {p.has_location ? '含 GPS 座標' : '僅電量／Wi-Fi'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {offlineDesc.length > 15 && (
            <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 text-right">
              <button
                type="button"
                onClick={() => setShowAllOfflineRows((prev) => !prev)}
                className="text-xs font-semibold text-indigo-600 hover:underline"
              >
                {showAllOfflineRows ? '僅顯示最近 15 筆' : `展開全部 ${offlineDesc.length} 筆離線點`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default BatteryTrendChart;
