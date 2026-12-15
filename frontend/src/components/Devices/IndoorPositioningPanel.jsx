import React, { useEffect, useState } from 'react';
import {
  Layers, MapPin, Radio, RefreshCw, Plus, Edit, Trash2, Wifi, X, CheckCircle2,
} from 'lucide-react';
import api from '../../services/api';

const formatFreqBand = (freq) => {
  if (!freq) return '—';
  if (freq >= 5925) return `6 GHz (${freq} MHz)`;
  if (freq >= 4900) return `5 GHz (${freq} MHz)`;
  if (freq >= 2400) return `2.4 GHz (${freq} MHz)`;
  return `${freq} MHz`;
};

const rssiBadgeClass = (rssi) => {
  if (rssi === null || rssi === undefined) return 'bg-slate-100 text-slate-600 border-slate-200';
  if (rssi >= -60) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (rssi >= -75) return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-rose-50 text-rose-700 border-rose-200';
};

const formatDateTimeHkt = (isoStr) => {
  if (!isoStr) return '—';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toLocaleString('zh-HK', { hour12: false });
};

export const DeviceIndoorTab = ({ androidId, liveDevice, onQuickTagAp }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filterDate, setFilterDate] = useState('');

  const loadData = async () => {
    if (!androidId) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.getDeviceIndoorHistory(androidId, {
        date: filterDate || null,
        limit: 100,
      });
      setData(res);
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '載入室內定位資料失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [androidId, filterDate]);

  const current = data?.current || {
    wifi_ssid: liveDevice?.current_wifi,
    wifi_bssid: liveDevice?.wifi_bssid,
    wifi_rssi: liveDevice?.wifi_rssi,
    wifi_frequency: liveDevice?.wifi_frequency,
    indoor_building: liveDevice?.indoor_building,
    indoor_floor: liveDevice?.indoor_floor,
    indoor_zone: liveDevice?.indoor_zone,
    indoor_elevation_m: liveDevice?.indoor_elevation_m,
    indoor_x: liveDevice?.indoor_x,
    indoor_y: liveDevice?.indoor_y,
    indoor_updated_at: liveDevice?.indoor_updated_at,
  };
  const scanAps = data?.latest_scan?.scan_aps || [];
  const historyRows = data?.history || [];

  return (
    <div className="space-y-4">
      {/* 標題與篩選 */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="font-bold text-slate-800 flex items-center gap-2">
            <Layers className="w-5 h-5 text-indigo-600" />
            工場 Wi-Fi 室內定位（樓層 / 高度 / 平面預留）
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            依裝置回報之企業級 Wi-Fi BSSID 與掃描訊號強度判定所屬樓層與高度；若尚未對應樓層，可點選下方「標記位置」設定 AP 錨點。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="date"
            value={filterDate}
            onChange={(e) => setFilterDate(e.target.value)}
            className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-700"
          />
          {filterDate && (
            <button
              type="button"
              onClick={() => setFilterDate('')}
              className="text-xs px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600"
            >
              全部日期
            </button>
          )}
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            重新整理
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* 目前室內狀態摘要卡片 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500">棟別 / 樓層</p>
          <p className="text-base font-bold text-slate-900 mt-1">
            {current.indoor_floor
              ? `${current.indoor_building ? `${current.indoor_building} · ` : ''}${current.indoor_floor}`
              : '尚未對應樓層'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            {current.indoor_updated_at ? `更新：${formatDateTimeHkt(current.indoor_updated_at)}` : '尚未推算'}
          </p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500">所在區域</p>
          <p className="text-base font-bold text-indigo-700 mt-1">
            {current.indoor_zone || '—'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">依主導 AP 錨點判定</p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500">基準高度</p>
          <p className="text-base font-bold text-emerald-700 mt-1">
            {current.indoor_elevation_m !== null && current.indoor_elevation_m !== undefined
              ? `${current.indoor_elevation_m} m`
              : '—'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">樓層／工作層高程</p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500">平面座標 (預留平面圖)</p>
          <p className="text-sm font-bold font-mono text-slate-800 mt-1">
            {current.indoor_x !== null && current.indoor_x !== undefined && current.indoor_y !== null && current.indoor_y !== undefined
              ? `X:${current.indoor_x}, Y:${current.indoor_y}`
              : '尚未設定 X/Y'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">設定 AP X/Y 後自動質心計算</p>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500">目前連線 AP</p>
          <p className="text-sm font-bold text-slate-900 mt-1 truncate">
            {current.wifi_ssid || '—'}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
            {current.wifi_bssid || '無 BSSID'}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {current.wifi_rssi !== null && current.wifi_rssi !== undefined && (
              <span className={`text-[10px] px-1.5 py-0.5 rounded border font-mono ${rssiBadgeClass(current.wifi_rssi)}`}>
                {current.wifi_rssi} dBm
              </span>
            )}
            {current.wifi_frequency && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono">
                {formatFreqBand(current.wifi_frequency)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 周邊掃描 AP 清單 */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h5 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Radio className="w-4 h-4 text-sky-600" />
            最近掃描到的周邊 Wi-Fi AP（Top {scanAps.length}）
          </h5>
          {data?.latest_scan?.updated_at && (
            <span className="text-[11px] text-slate-400 font-mono">
              掃描時間：{formatDateTimeHkt(data.latest_scan.updated_at)}
            </span>
          )}
        </div>

        {scanAps.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center bg-slate-50 rounded-xl border border-dashed border-slate-200">
            尚無周邊 AP 掃描快照（請確認平板已安裝新版 MDMApp 並開啟定位／Wi-Fi）。
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold">BSSID</th>
                  <th className="text-left px-3 py-2 font-semibold">SSID</th>
                  <th className="text-left px-3 py-2 font-semibold">訊號 RSSI</th>
                  <th className="text-left px-3 py-2 font-semibold">頻段</th>
                  <th className="text-left px-3 py-2 font-semibold">對應樓層 / 區域 / 高度</th>
                  <th className="text-right px-3 py-2 font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scanAps.map((ap) => (
                  <tr key={ap.bssid} className={ap.is_connected ? 'bg-sky-50/50' : ''}>
                    <td className="px-3 py-2 font-mono text-slate-800">
                      <div className="flex items-center gap-1.5">
                        <span>{ap.bssid}</span>
                        {ap.is_connected && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 font-sans font-semibold">
                            連線中
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-slate-700">{ap.ssid || '—'}</td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded-full border font-mono ${rssiBadgeClass(ap.rssi)}`}>
                        {ap.rssi} dBm
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">{formatFreqBand(ap.freq)}</td>
                    <td className="px-3 py-2">
                      {ap.anchor ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {[ap.anchor.building, ap.anchor.floor_code, ap.anchor.zone_name].filter(Boolean).join(' · ') || '已標記'}
                          {ap.anchor.elevation_m !== null && ap.anchor.elevation_m !== undefined ? ` (${ap.anchor.elevation_m}m)` : ''}
                        </span>
                      ) : (
                        <span className="text-slate-400">未標記</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => onQuickTagAp && onQuickTagAp(ap, ap.anchor)}
                        className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
                      >
                        {ap.anchor ? '編輯錨點' : '標記位置'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 室內定位歷史紀錄 */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
        <h5 className="text-sm font-bold text-slate-800 flex items-center gap-2 mb-3">
          <MapPin className="w-4 h-4 text-indigo-500" />
          室內位置與 Wi-Fi 歷史紀錄 ({historyRows.length})
        </h5>

        {historyRows.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center bg-slate-50 rounded-xl border border-dashed border-slate-200">
            暫無室內定位歷史紀錄
          </p>
        ) : (
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-600 sticky top-0">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold">時間</th>
                  <th className="text-left px-3 py-2 font-semibold">棟別 / 樓層</th>
                  <th className="text-left px-3 py-2 font-semibold">區域</th>
                  <th className="text-left px-3 py-2 font-semibold">高度 (m)</th>
                  <th className="text-left px-3 py-2 font-semibold">平面 X/Y</th>
                  <th className="text-left px-3 py-2 font-semibold">SSID / BSSID</th>
                  <th className="text-left px-3 py-2 font-semibold">RSSI / 頻段</th>
                  <th className="text-left px-3 py-2 font-semibold">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {historyRows.map((row, idx) => (
                  <tr key={`${row.time}_${idx}`} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-mono text-slate-600 whitespace-nowrap">{formatDateTimeHkt(row.time)}</td>
                    <td className="px-3 py-2 font-medium text-slate-800">
                      {row.indoor_floor ? [row.indoor_building, row.indoor_floor].filter(Boolean).join(' · ') : '—'}
                    </td>
                    <td className="px-3 py-2 text-indigo-700">{row.indoor_zone || '—'}</td>
                    <td className="px-3 py-2 font-mono text-slate-700">
                      {row.indoor_elevation_m !== null && row.indoor_elevation_m !== undefined ? `${row.indoor_elevation_m}` : '—'}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">
                      {row.indoor_x !== null && row.indoor_x !== undefined && row.indoor_y !== null && row.indoor_y !== undefined
                        ? `${row.indoor_x}, ${row.indoor_y}`
                        : '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-slate-800">{row.wifi_ssid || '—'}</div>
                      {row.wifi_bssid && <div className="font-mono text-[11px] text-slate-500">{row.wifi_bssid}</div>}
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-600">
                      {row.wifi_rssi !== null && row.wifi_rssi !== undefined ? `${row.wifi_rssi} dBm` : '—'}
                      {row.wifi_frequency ? ` · ${row.wifi_frequency >= 4900 ? '5G' : '2.4G'}` : ''}
                      {row.scan_count > 0 ? ` (${row.scan_count} AP)` : ''}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        row.connection_status === 'online' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'
                      }`}>
                        {row.connection_status || '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

const EMPTY_ANCHOR_FORM = {
  id: null,
  bssid: '',
  ssid: '',
  ap_name: '',
  building: '',
  floor_code: '',
  zone_name: '',
  elevation_m: '',
  pos_x: '',
  pos_y: '',
  notes: '',
  is_active: true,
};

export const WifiApAnchorModal = ({ open, onClose, initialDraft, onSaved }) => {
  const [tab, setTab] = useState('anchors'); // 'anchors' | 'discovered'
  const [anchors, setAnchors] = useState([]);
  const [discovered, setDiscovered] = useState([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(EMPTY_ANCHOR_FORM);

  const loadAnchors = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getIndoorApAnchors();
      setAnchors(res?.anchors || []);
      setDiscovered(res?.discovered_aps || []);
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '載入 AP 錨點失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    loadAnchors();
    if (initialDraft) {
      setTab('anchors');
      setForm({
        ...EMPTY_ANCHOR_FORM,
        id: initialDraft.id || null,
        bssid: initialDraft.bssid || '',
        ssid: initialDraft.ssid || '',
        ap_name: initialDraft.ap_name || '',
        building: initialDraft.building || '',
        floor_code: initialDraft.floor_code || '',
        zone_name: initialDraft.zone_name || '',
        elevation_m: initialDraft.elevation_m ?? '',
        pos_x: initialDraft.pos_x ?? '',
        pos_y: initialDraft.pos_y ?? '',
        notes: initialDraft.notes || '',
        is_active: initialDraft.is_active !== undefined ? initialDraft.is_active : true,
      });
    } else {
      setForm(EMPTY_ANCHOR_FORM);
    }
  }, [open, initialDraft]);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    const payload = {
      bssid: form.bssid.trim(),
      ssid: form.ssid.trim() || null,
      ap_name: form.ap_name.trim() || null,
      building: form.building.trim() || null,
      floor_code: form.floor_code.trim() || null,
      zone_name: form.zone_name.trim() || null,
      elevation_m: form.elevation_m !== '' ? Number(form.elevation_m) : null,
      pos_x: form.pos_x !== '' ? Number(form.pos_x) : null,
      pos_y: form.pos_y !== '' ? Number(form.pos_y) : null,
      notes: form.notes.trim() || null,
      is_active: Boolean(form.is_active),
    };
    try {
      if (form.id) {
        await api.updateIndoorApAnchor(form.id, payload);
      } else {
        await api.saveIndoorApAnchor(payload);
      }
      setForm(EMPTY_ANCHOR_FORM);
      await loadAnchors();
      if (onSaved) onSaved();
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (anchor) => {
    if (!window.confirm(`確定要刪除 AP 錨點 ${anchor.bssid} 嗎？`)) return;
    try {
      await api.deleteIndoorApAnchor(anchor.id);
      if (form.id === anchor.id) setForm(EMPTY_ANCHOR_FORM);
      await loadAnchors();
      if (onSaved) onSaved();
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '刪除失敗');
    }
  };

  const fillFromDiscovered = (ap) => {
    setForm({
      ...EMPTY_ANCHOR_FORM,
      bssid: ap.bssid || '',
      ssid: ap.ssid || '',
    });
    setTab('anchors');
  };

  const editExisting = (a) => {
    setForm({
      id: a.id,
      bssid: a.bssid || '',
      ssid: a.ssid || '',
      ap_name: a.ap_name || '',
      building: a.building || '',
      floor_code: a.floor_code || '',
      zone_name: a.zone_name || '',
      elevation_m: a.elevation_m ?? '',
      pos_x: a.pos_x ?? '',
      pos_y: a.pos_y ?? '',
      notes: a.notes || '',
      is_active: a.is_active,
    });
    setTab('anchors');
  };

  return (
    <div className="fixed inset-0 z-[80] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-5xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        <div className="bg-gradient-to-r from-indigo-900 via-slate-900 to-indigo-950 px-6 py-4 flex items-center justify-between text-white">
          <div>
            <h3 className="text-lg font-bold flex items-center gap-2">
              <Wifi className="w-5 h-5 text-sky-300" />
              企業 Wi-Fi AP 樓層 / 高度錨點設定
            </h3>
            <p className="text-xs text-indigo-200 mt-0.5">
              對應現有 AP 的 BSSID 至工場棟別、樓層、區域與高度；X/Y 座標可留空，待日後載入樓層平面圖時補填。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex border-b border-slate-200 bg-slate-50 px-6 gap-2">
          <button
            type="button"
            onClick={() => setTab('anchors')}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition ${
              tab === 'anchors' ? 'border-indigo-600 text-indigo-700 bg-white' : 'border-transparent text-slate-600'
            }`}
          >
            已設定 AP 錨點 ({anchors.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('discovered')}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition ${
              tab === 'discovered' ? 'border-indigo-600 text-indigo-700 bg-white' : 'border-transparent text-slate-600'
            }`}
          >
            裝置偵測到的未標記 AP ({discovered.length})
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 flex-1 bg-slate-50/60">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
              {error}
            </div>
          )}

          {tab === 'anchors' ? (
            <>
              <form onSubmit={handleSubmit} className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                    <Plus className="w-4 h-4 text-indigo-600" />
                    {form.id ? '編輯 AP 錨點' : '新增 / 更新 AP 錨點'}
                  </h4>
                  {form.id && (
                    <button
                      type="button"
                      onClick={() => setForm(EMPTY_ANCHOR_FORM)}
                      className="text-xs text-slate-500 hover:text-slate-800 underline"
                    >
                      取消編輯，改為新增
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">AP BSSID (MAC) *</label>
                    <input
                      type="text"
                      required
                      placeholder="AA:BB:CC:DD:EE:FF"
                      value={form.bssid}
                      onChange={(e) => setForm({ ...form, bssid: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">SSID</label>
                    <input
                      type="text"
                      placeholder="例如 KDL-Factory"
                      value={form.ssid}
                      onChange={(e) => setForm({ ...form, ssid: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">AP 名稱 / 編號</label>
                    <input
                      type="text"
                      placeholder="例如 AP-2F-03"
                      value={form.ap_name}
                      onChange={(e) => setForm({ ...form, ap_name: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">棟別</label>
                    <input
                      type="text"
                      placeholder="例如 主廠房 / A座"
                      value={form.building}
                      onChange={(e) => setForm({ ...form, building: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">樓層代碼 *</label>
                    <input
                      type="text"
                      required
                      placeholder="例如 G/F, 1/F, 2/F"
                      value={form.floor_code}
                      onChange={(e) => setForm({ ...form, floor_code: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">區域名稱</label>
                    <input
                      type="text"
                      placeholder="例如 包裝車間 / 冷庫"
                      value={form.zone_name}
                      onChange={(e) => setForm({ ...form, zone_name: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">高度 Elevation (公尺)</label>
                    <input
                      type="number"
                      step="0.1"
                      placeholder="例如 8.5"
                      value={form.elevation_m}
                      onChange={(e) => setForm({ ...form, elevation_m: e.target.value })}
                      className="w-full rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">平面 X (選填)</label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0~100"
                        value={form.pos_x}
                        onChange={(e) => setForm({ ...form, pos_x: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">平面 Y (選填)</label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0~100"
                        value={form.pos_y}
                        onChange={(e) => setForm({ ...form, pos_y: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <input
                    type="text"
                    placeholder="備註（選填，例如：安裝於 2 號產線柱頂）"
                    value={form.notes}
                    onChange={(e) => setForm({ ...form, notes: e.target.value })}
                    className="flex-1 min-w-[220px] rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {saving ? '儲存中...' : form.id ? '更新錨點' : '儲存錨點'}
                  </button>
                </div>
              </form>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="text-left px-3 py-2.5 font-semibold">BSSID / AP 名稱</th>
                        <th className="text-left px-3 py-2.5 font-semibold">SSID</th>
                        <th className="text-left px-3 py-2.5 font-semibold">棟別 / 樓層</th>
                        <th className="text-left px-3 py-2.5 font-semibold">區域</th>
                        <th className="text-left px-3 py-2.5 font-semibold">高度 (m)</th>
                        <th className="text-left px-3 py-2.5 font-semibold">平面 X/Y</th>
                        <th className="text-right px-3 py-2.5 font-semibold">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loading && anchors.length === 0 ? (
                        <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">載入中...</td></tr>
                      ) : anchors.length === 0 ? (
                        <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">尚未建立任何 AP 錨點，可從上方表單新增或於「未標記 AP」分頁匯入。</td></tr>
                      ) : (
                        anchors.map((a) => (
                          <tr key={a.id} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2">
                              <div className="font-mono font-semibold text-slate-800">{a.bssid}</div>
                              {a.ap_name && <div className="text-[11px] text-slate-500">{a.ap_name}</div>}
                            </td>
                            <td className="px-3 py-2 text-slate-700">{a.ssid || '—'}</td>
                            <td className="px-3 py-2 font-medium text-slate-800">
                              {[a.building, a.floor_code].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="px-3 py-2 text-indigo-700">{a.zone_name || '—'}</td>
                            <td className="px-3 py-2 font-mono">{a.elevation_m ?? '—'}</td>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {a.pos_x !== null && a.pos_y !== null ? `${a.pos_x}, ${a.pos_y}` : '—'}
                            </td>
                            <td className="px-3 py-2 text-right space-x-1.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => editExisting(a)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                              >
                                <Edit className="w-3 h-3" /> 編輯
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDelete(a)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700"
                              >
                                <Trash2 className="w-3 h-3" /> 刪除
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                <span className="text-xs text-slate-600">
                  以下列出近期從平板回報且尚未設定樓層／區域的企業 Wi-Fi AP：
                </span>
                <button
                  type="button"
                  onClick={loadAnchors}
                  className="text-xs font-semibold text-indigo-600 hover:underline"
                >
                  重新掃描整理
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="text-left px-3 py-2.5 font-semibold">BSSID</th>
                      <th className="text-left px-3 py-2.5 font-semibold">SSID</th>
                      <th className="text-left px-3 py-2.5 font-semibold">最強訊號</th>
                      <th className="text-left px-3 py-2.5 font-semibold">頻段</th>
                      <th className="text-left px-3 py-2.5 font-semibold">偵測裝置數</th>
                      <th className="text-left px-3 py-2.5 font-semibold">最近出現</th>
                      <th className="text-right px-3 py-2.5 font-semibold">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {discovered.length === 0 ? (
                      <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">目前沒有未標記的 AP。</td></tr>
                    ) : (
                      discovered.map((ap) => (
                        <tr key={ap.bssid} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-800">{ap.bssid}</td>
                          <td className="px-3 py-2 text-slate-700">{ap.ssid || '—'}</td>
                          <td className="px-3 py-2">
                            <span className={`px-2 py-0.5 rounded-full border font-mono ${rssiBadgeClass(ap.max_rssi)}`}>
                              {ap.max_rssi !== null && ap.max_rssi !== undefined ? `${ap.max_rssi} dBm` : '—'}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600">{formatFreqBand(ap.freq)}</td>
                          <td className="px-3 py-2 font-mono text-slate-700">{ap.device_count} 台</td>
                          <td className="px-3 py-2 font-mono text-slate-500">{formatDateTimeHkt(ap.last_seen_at)}</td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => fillFromDiscovered(ap)}
                              className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold"
                            >
                              帶入設定樓層
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
