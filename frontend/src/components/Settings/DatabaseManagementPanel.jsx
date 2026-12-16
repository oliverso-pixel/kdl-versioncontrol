import React, { useEffect, useRef, useState } from 'react';
import {
  Database, RefreshCw, Download, Trash2, Eye, Search, HardDrive,
  Server, Wrench, AlertTriangle, CheckCircle2, FileArchive, X, Sparkles,
} from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';

const CLEANUP_TARGET_OPTIONS = [
  { key: 'device_location_history', label: '設備定位與電量歷史 (device_location_history)' },
  { key: 'device_command_results', label: '遠端指令執行結果 (device_command_results)' },
  { key: 'device_pending_commands', label: '已送達之待派送指令佇列 (device_pending_commands)' },
  { key: 'update_logs', label: '版本檢查與下載日誌 (update_logs)' },
  { key: 'screen_control_logs', label: '遠端螢幕操控日誌 (screen_control_logs)' },
  { key: 'orphan_apks', label: '已無版本關聯之過期 APK 檔案' },
];

const formatHkt = (isoStr) => {
  if (!isoStr) return '—';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr;
  return dt.toLocaleString('zh-HK', { hour12: false });
};

const formatUptime = (secs) => {
  if (!secs && secs !== 0) return '—';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小時`;
  if (h > 0) return `${h} 小時 ${m} 分`;
  return `${m} 分鐘`;
};

const DatabaseManagementPanel = () => {
  const authUser = AuthUser.fromStorage();
  const isSuperuser = authUser.hasPermission('database.manage');

  const [stats, setStats] = useState(null);
  const [backups, setBackups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Table search & category filter
  const [tableSearch, setTableSearch] = useState('');
  const [tableCategory, setTableCategory] = useState('all');

  // Backup polling
  const [backupPolling, setBackupPolling] = useState(false);
  const backupPollRef = useRef(null);

  // Table preview modal
  const [previewTable, setPreviewTable] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [previewOffset, setPreviewOffset] = useState(0);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Cleanup state
  const [cleanupDays, setCleanupDays] = useState(90);
  const [cleanupTargets, setCleanupTargets] = useState([
    'device_location_history',
    'device_command_results',
    'device_pending_commands',
    'update_logs',
    'screen_control_logs',
  ]);
  const [cleanupPreview, setCleanupPreview] = useState(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);

  // Optimize state
  const [optimizing, setOptimizing] = useState(false);

  useEffect(() => () => {
    if (backupPollRef.current) clearTimeout(backupPollRef.current);
  }, []);

  const fetchAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [statsRes, backupsRes] = await Promise.allSettled([
        api.getDatabaseStats(),
        isSuperuser ? api.getDatabaseBackups() : Promise.resolve({ backups: [] }),
      ]);
      if (statsRes.status === 'fulfilled') {
        setStats(statsRes.value);
      } else {
        throw statsRes.reason;
      }
      if (backupsRes.status === 'fulfilled') {
        setBackups(Array.isArray(backupsRes.value?.backups) ? backupsRes.value.backups : []);
      }
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '載入資料庫資訊失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleStartBackup = async () => {
    if (!window.confirm('確定要立即建立完整資料庫備份 (.zip) 嗎？')) return;
    setError('');
    setBanner('');
    try {
      await api.backupDatabase();
      setBackupPolling(true);
      setBanner('備份任務已在背景啟動，完成後將自動刷新備份清單...');

      const poll = async () => {
        try {
          const res = await api.getDatabaseBackups();
          const info = res?.backup_info;
          setBackups(Array.isArray(res?.backups) ? res.backups : []);
          if (info?.status === 'completed') {
            setBackupPolling(false);
            setBanner(`備份完成：${info.last_backup_file}`);
            await fetchAll();
            return;
          }
          if (info?.status === 'failed') {
            setBackupPolling(false);
            setBanner('');
            setError(`備份失敗：${info.last_backup_error || '未知錯誤'}`);
            return;
          }
        } catch (_) {}
        backupPollRef.current = setTimeout(poll, 2000);
      };
      backupPollRef.current = setTimeout(poll, 1500);
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '啟動備份失敗');
    }
  };

  const handleDownloadBackup = async (filename) => {
    try {
      await api.downloadDatabaseBackup(filename);
    } catch (err) {
      alert(err?.message || '下載備份失敗');
    }
  };

  const handleDeleteBackup = async (filename) => {
    if (!window.confirm(`確定要刪除備份檔 ${filename} 嗎？`)) return;
    try {
      await api.deleteDatabaseBackup(filename);
      await fetchAll();
    } catch (err) {
      alert(err?.response?.data?.detail || err?.message || '刪除備份失敗');
    }
  };

  const openTablePreview = async (tableName, offset = 0) => {
    setPreviewTable(tableName);
    setPreviewOffset(offset);
    setPreviewLoading(true);
    try {
      const res = await api.previewDatabaseTable(tableName, { limit: 50, offset });
      setPreviewData(res);
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '載入資料表預覽失敗');
      setPreviewTable(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleExportTable = async (tableName, format) => {
    try {
      await api.exportDatabaseTable(tableName, format);
    } catch (err) {
      alert(err?.message || '匯出失敗');
    }
  };

  const handleOptimize = async (tables = null) => {
    const label = tables ? `資料表 ${tables.join(', ')}` : '所有含碎片空間的資料表';
    if (!window.confirm(`確定要最佳化 ${label} (OPTIMIZE TABLE) 嗎？`)) return;
    setOptimizing(true);
    setError('');
    try {
      const res = await api.optimizeDatabaseTables(tables);
      setBanner(`已完成 ${res.optimized_count || 0} 張資料表的空間最佳化`);
      await fetchAll();
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '最佳化失敗');
    } finally {
      setOptimizing(false);
    }
  };

  const toggleCleanupTarget = (key) => {
    setCleanupPreview(null);
    setCleanupTargets((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handlePreviewCleanup = async () => {
    if (cleanupTargets.length === 0) {
      setError('請至少勾選一項要清理的資料類型');
      return;
    }
    setCleanupBusy(true);
    setError('');
    try {
      const res = await api.previewDatabaseCleanup({
        days: Number(cleanupDays) || 90,
        targets: cleanupTargets,
      });
      setCleanupPreview(res);
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '預覽清理筆數失敗');
    } finally {
      setCleanupBusy(false);
    }
  };

  const handleExecuteCleanup = async () => {
    if (cleanupTargets.length === 0) {
      setError('請至少勾選一項要清理的資料類型');
      return;
    }
    if (!window.confirm(`確定要刪除 ${cleanupDays} 天以前所勾選的過期資料嗎？此操作不可還原（不會刪除設備主檔）。`)) {
      return;
    }
    setCleanupBusy(true);
    setError('');
    try {
      const res = await api.cleanupDatabase({
        days: Number(cleanupDays) || 90,
        targets: cleanupTargets,
      });
      setBanner(res?.message || `清理完成，共刪除 ${res?.total_deleted || 0} 筆`);
      setCleanupPreview(null);
      await fetchAll();
    } catch (err) {
      setError(err?.response?.data?.detail || err?.message || '清理失敗');
    } finally {
      setCleanupBusy(false);
    }
  };

  const allTables = stats?.table_stats || [];
  const filteredTables = allTables.filter((t) => {
    const q = tableSearch.trim().toLowerCase();
    const matchQ = !q || t.name.toLowerCase().includes(q);
    const matchCat = tableCategory === 'all' || t.category === tableCategory;
    return matchQ && matchCat;
  });

  return (
    <>
      <div className="space-y-6">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Database className="w-5 h-5 text-indigo-600" />
              全資料庫監控、備份、預覽與精準清理
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              即時檢視全部資料表容量、執行 MariaDB 備份／碎片最佳化、預覽／匯出資料與精準清理歷史紀錄。
            </p>
          </div>
          <button
            type="button"
            onClick={fetchAll}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            重新整理
          </button>
        </div>

        {!isSuperuser && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            僅超級管理員可執行備份、預覽匯出、最佳化與資料清理；目前僅供檢視統計。
          </div>
        )}

        {banner && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{banner}</span>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>資料庫總大小</span>
              <Database className="w-4 h-4 text-indigo-500" />
            </div>
            <p className="text-2xl font-bold text-slate-900 mt-1.5">{stats?.total_size || '—'}</p>
            <p className="text-[11px] text-slate-500 mt-1">
              資料 {stats?.total_data_mb ?? 0} MB · 索引 {stats?.total_index_mb ?? 0} MB · 碎片 {stats?.total_free_mb ?? 0} MB
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>資料表與總筆數</span>
              <Sparkles className="w-4 h-4 text-sky-500" />
            </div>
            <p className="text-2xl font-bold text-slate-900 mt-1.5">
              {stats?.table_count ?? 0} <span className="text-sm font-medium text-slate-500">張表</span>
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              累計 {(stats?.total_rows ?? 0).toLocaleString()} 筆紀錄
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>資料庫伺服器</span>
              <Server className="w-4 h-4 text-emerald-500" />
            </div>
            <p className="text-sm font-bold font-mono text-slate-900 mt-2 truncate">
              {stats?.server_info?.version || 'MariaDB / MySQL'}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              連線數：{stats?.server_info?.threads_connected ?? '—'} · 運行：{formatUptime(stats?.server_info?.uptime_seconds)}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>儲存與磁碟空間</span>
              <HardDrive className="w-4 h-4 text-amber-500" />
            </div>
            <p className="text-xl font-bold text-slate-900 mt-1.5">
              可用 {stats?.storage_info?.disk_free_gb ?? '—'} GB
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              備份：{stats?.storage_info?.backup_count ?? 0} 檔 ({stats?.storage_info?.backup_size_mb ?? 0} MB) · APK：{stats?.storage_info?.apk_size_mb ?? 0} MB
            </p>
          </div>
        </div>

        {/* 備份管理區 */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <FileArchive className="w-4 h-4 text-blue-600" />
                資料庫備份管理
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                產生完整 SQL 匯出並壓縮為 `.zip`，支援下載與刪除歷史備份檔。
              </p>
            </div>
            {isSuperuser && (
              <button
                type="button"
                disabled={backupPolling}
                onClick={handleStartBackup}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {backupPolling ? '備份進行中...' : '立即建立備份'}
              </button>
            )}
          </div>

          {isSuperuser && (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="text-left px-3 py-2 font-semibold">備份檔名</th>
                    <th className="text-left px-3 py-2 font-semibold">大小</th>
                    <th className="text-left px-3 py-2 font-semibold">建立時間</th>
                    <th className="text-right px-3 py-2 font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {backups.length === 0 ? (
                    <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-400">尚無歷史備份檔</td></tr>
                  ) : (
                    backups.map((b) => (
                      <tr key={b.filename} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono font-medium text-slate-800">{b.filename}</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{b.size_mb} MB</td>
                        <td className="px-3 py-2 font-mono text-slate-500">{formatHkt(b.created_at)}</td>
                        <td className="px-3 py-2 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => handleDownloadBackup(b.filename)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100"
                          >
                            <Download className="w-3 h-3" /> 下載
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBackup(b.filename)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100"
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
          )}
        </div>

        {/* 全資料表監控、預覽、匯出與最佳化 */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 className="text-sm font-bold text-slate-900">
              所有資料表統計與操作 ({filteredTables.length} / {allTables.length})
            </h4>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder="搜尋資料表名稱..."
                  className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 text-xs bg-slate-50"
                />
              </div>
              <select
                value={tableCategory}
                onChange={(e) => setTableCategory(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs bg-slate-50"
              >
                <option value="all">全部分類</option>
                <option value="核心業務">核心業務</option>
                <option value="遙測與日誌">遙測與日誌</option>
                <option value="通知與設定">通知與設定</option>
                <option value="其他">其他</option>
              </select>
              {isSuperuser && (
                <button
                  type="button"
                  disabled={optimizing}
                  onClick={() => handleOptimize(null)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold disabled:opacity-50"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  {optimizing ? '最佳化中...' : '最佳化碎片表'}
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-96 overflow-y-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-600 sticky top-0">
                <tr>
                  <th className="text-left px-3 py-2.5 font-semibold">資料表</th>
                  <th className="text-left px-3 py-2.5 font-semibold">分類</th>
                  <th className="text-right px-3 py-2.5 font-semibold">記錄數</th>
                  <th className="text-right px-3 py-2.5 font-semibold">資料 (MB)</th>
                  <th className="text-right px-3 py-2.5 font-semibold">索引 (MB)</th>
                  <th className="text-right px-3 py-2.5 font-semibold">碎片 (MB)</th>
                  <th className="text-right px-3 py-2.5 font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTables.map((t) => (
                  <tr key={t.name} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-mono font-semibold text-slate-800">{t.name}</td>
                    <td className="px-3 py-2">
                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-100 text-slate-700">
                        {t.category}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-slate-700">
                      {(t.row_count ?? 0).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-slate-600">{t.data_mb}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-600">{t.index_mb}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-600">
                      <span className={t.data_free_mb > 1 ? 'text-amber-700 font-semibold' : ''}>
                        {t.data_free_mb}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right space-x-1 whitespace-nowrap">
                      {isSuperuser && (
                        <>
                          <button
                            type="button"
                            onClick={() => openTablePreview(t.name, 0)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                          >
                            <Eye className="w-3 h-3" /> 預覽
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportTable(t.name, 'csv')}
                            className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
                          >
                            CSV
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportTable(t.name, 'json')}
                            className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"
                          >
                            JSON
                          </button>
                          <button
                            type="button"
                            disabled={optimizing}
                            onClick={() => handleOptimize([t.name])}
                            className="px-2 py-1 rounded-lg bg-amber-50 text-amber-800 hover:bg-amber-100"
                          >
                            最佳化
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* 精準資料清理區 */}
        {isSuperuser && (
          <div className="rounded-2xl border border-rose-200/80 bg-rose-50/40 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-rose-900 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-600" />
                  手動精準資料清理（可先預覽影響筆數）
                </h4>
                <p className="text-xs text-rose-700 mt-0.5">
                  僅清理所勾選的過期歷史紀錄或無關聯 APK 檔案，絕不會自動刪除 `devices` 主檔。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-slate-700">清理早於</label>
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={cleanupDays}
                  onChange={(e) => { setCleanupDays(e.target.value); setCleanupPreview(null); }}
                  className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-center"
                />
                <span className="text-xs text-slate-700">天的資料</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {CLEANUP_TARGET_OPTIONS.map((opt) => (
                <label
                  key={opt.key}
                  className="flex items-center justify-between gap-2 rounded-xl bg-white border border-slate-200 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50"
                >
                  <span className="flex items-center gap-2 text-slate-800">
                    <input
                      type="checkbox"
                      checked={cleanupTargets.includes(opt.key)}
                      onChange={() => toggleCleanupTarget(opt.key)}
                      className="rounded border-slate-300"
                    />
                    {opt.label}
                  </span>
                  {cleanupPreview?.counts && opt.key in cleanupPreview.counts && (
                    <span className="font-mono font-semibold text-rose-700">
                      {cleanupPreview.counts[opt.key].toLocaleString()} 筆
                    </span>
                  )}
                </label>
              ))}
            </div>

            {cleanupPreview && (
              <div className="rounded-xl bg-white border border-amber-200 px-4 py-2.5 text-xs text-amber-900">
                截止時間（HKT）：<span className="font-mono">{formatHkt(cleanupPreview.cutoff_date)}</span> · 預計清理總計：
                <strong className="ml-1 text-rose-700">{(cleanupPreview.total_count ?? 0).toLocaleString()} 筆／檔案</strong>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={cleanupBusy}
                onClick={handlePreviewCleanup}
                className="px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50"
              >
                {cleanupBusy ? '計算中...' : '預覽影響筆數'}
              </button>
              <button
                type="button"
                disabled={cleanupBusy}
                onClick={handleExecuteCleanup}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {cleanupBusy ? '清理中...' : '確認執行清理'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 資料表預覽 Modal */}
      {previewTable && (
        <div className="fixed inset-0 z-50 !mt-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-6xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
              <div>
                <h4 className="text-base font-bold text-slate-900 font-mono">
                  資料表預覽：{previewTable}
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  總筆數：{previewData?.total_count?.toLocaleString() ?? '—'}（密碼與金鑰欄位已自動遮蔽為 ***）
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setPreviewTable(null); setPreviewData(null); }}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-auto flex-1">
              {previewLoading ? (
                <div className="py-12 text-center text-xs text-slate-500">載入資料中...</div>
              ) : !previewData || previewData.rows.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">此資料表目前沒有資料</div>
              ) : (
                <table className="min-w-full text-xs border border-slate-200">
                  <thead className="bg-slate-50 text-slate-600 sticky top-0">
                    <tr>
                      {previewData.columns.map((col) => (
                        <th key={col} className="text-left px-2.5 py-2 font-mono font-semibold border-b border-slate-200 whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {previewData.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-2.5 py-1.5 text-slate-700 max-w-xs truncate" title={cell === null ? 'NULL' : String(cell)}>
                            {cell === null ? <span className="text-slate-400 italic">NULL</span> : String(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {previewData && (
              <div className="px-6 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600 shrink-0">
                <span>
                  顯示第 {previewData.total_count === 0 ? 0 : previewOffset + 1} - {Math.min(previewOffset + previewData.rows.length, previewData.total_count)} 筆
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={previewOffset === 0 || previewLoading}
                    onClick={() => openTablePreview(previewTable, Math.max(0, previewOffset - 50))}
                    className="px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
                  >
                    上一頁
                  </button>
                  <button
                    type="button"
                    disabled={previewOffset + 50 >= previewData.total_count || previewLoading}
                    onClick={() => openTablePreview(previewTable, previewOffset + 50)}
                    className="px-3 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
                  >
                    下一頁
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default DatabaseManagementPanel;
