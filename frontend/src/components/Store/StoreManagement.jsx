import React, { useState, useEffect } from 'react';
import { Package, Plus, ChevronRight, Download, Edit, Trash2, UploadCloud, GitBranch } from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';
import { API_BASE } from '../../utils/constants';
import { parseApkInBrowser } from '../../utils/apkParser';

const StoreManagement = () => {
  const authUser = AuthUser.fromStorage();
  const canManageStore = authUser.hasPermission('store.manage');
  const canDownloadStore = authUser.hasPermission('store.download') || canManageStore;

  const [apps, setApps] = useState([]);
  const [selectedApp, setSelectedApp] = useState(null);
  const [appDetails, setAppDetails] = useState(null);
  
  // 為了相容 V1 端點，需要暫存包含數字 ID 的原始資料
  const [rawApp, setRawApp] = useState(null);
  const [rawBranches, setRawBranches] = useState([]);

  // 表單與 Modal 狀態
  const [showAppModal, setShowAppModal] = useState(false);
  const [showBranchModal, setShowBranchModal] = useState(false);
  const [showVersionModal, setShowVersionModal] = useState(false);

  const [expandedHistory, setExpandedHistory] = useState({});
  
  const [isEditingApp, setIsEditingApp] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 硬刪除確認對話框狀態
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteApkFiles, setDeleteApkFiles] = useState(true);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  // 強制更新切換確認對話框狀態
  const [forceUpdateTarget, setForceUpdateTarget] = useState(null);
  const [pushForceNow, setPushForceNow] = useState(true);
  const [isUpdatingForce, setIsUpdatingForce] = useState(false);

  // 表單資料狀態
  const [appFormData, setAppFormData] = useState({ app_id: '', name: '', description: '', default_config: '{}'});
  const [branchFormData, setBranchFormData] = useState({ branch_name: '', description: '' });
  const [versionFormData, setVersionFormData] = useState({
    branch_id: '',
    version_code: '',
    version_name: '',
    min_supported_version: '0',
    force_update: false,
    release_mode: 'immediate',
    scheduled_at: '',
    release_notes: '',
    file: null
  });
  const [apkParsing, setApkParsing] = useState(false);
  const [apkMeta, setApkMeta] = useState(null);
  const [apkParseError, setApkParseError] = useState('');

  // DO QR Code 狀態控管
  const [showQrConfigModal, setShowQrConfigModal] = useState(false);
  const [showQrResultModal, setShowQrResultModal] = useState(false);
  const [qrVersionData, setQrVersionData] = useState(null);
  const [wifiSsid, setWifiSsid] = useState('KDL-IT');
  const [wifiPassword, setWifiPassword] = useState('k#c1719:3B');
  // const [adminComponent, setAdminComponent] = useState('com.kowloondairy.mdmapp/.admin.MdmDeviceAdminReceiver');

  useEffect(() => {
    console.log("🔍 [狀態追蹤] Config Modal 開關狀態:", showQrConfigModal);
    console.log("🔍 [狀態追蹤] Result Modal 開關狀態:", showQrResultModal);
    console.log("🔍 [狀態追蹤] 當前選中的 QR 版本資料:", qrVersionData);
  }, [showQrConfigModal, showQrResultModal, qrVersionData]);

  useEffect(() => {
    fetchApps();
  }, []);

const fetchApps = async () => {
  try {
    const res = await api.getStoreApps(); // V2 商城列表
    const storedAppIdList = localStorage.getItem('appId'); 
    
    if (storedAppIdList && Array.isArray(res.data)) {
      const appIdArray = JSON.parse(storedAppIdList);
      const filteredApps = res.data.filter(app => appIdArray.includes(app.app_id));
      setApps(filteredApps);
    } 
    else {
      setApps(res.data || []);
    }
    
  } catch (err) {
    console.error("Failed to fetch store apps:", err);
  }
};

  const openAppDetails = async (appId) => {
    try {
      setSelectedApp(appId);
      
      const res = await api.getStoreAppDetails(appId); 
      setAppDetails(res.data);

      const v1Apps = await api.getApplications();
      const targetApp = v1Apps.find(a => a.app_id === appId);
      setRawApp(targetApp);
      
      if (targetApp) {
        const v1Branches = await api.getBranches(targetApp.id);
        setRawBranches(v1Branches);
      }
    } catch (err) {
      console.error("Failed to fetch app details:", err);
      alert("無法讀取程式詳情");
    }
  };

  // ===================== 應用程式 (Application) 邏輯 =====================
  const handleAppSubmit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);

    let parsedConfig = null;
    try {
      if (appFormData.default_config && appFormData.default_config.trim() !== '') {
        parsedConfig = JSON.parse(appFormData.default_config);
      }
    } catch (error) {
      alert('「預設 App 配置」必須是合法的 JSON 格式！例如: {"api_url": "http://...", "sync_interval": 300}');
      return;
    }

    try {
      const payload = {
        ...appFormData,
        default_config: parsedConfig
      };

      if (isEditingApp) {
        await api.updateApplication(rawApp.id, payload);
        alert('應用程式已成功更新');
        await openAppDetails(rawApp.app_id);
      } else {
        await api.createApplication(payload);
        alert('應用程式已成功建立');
      }
      setShowAppModal(false);
      fetchApps();
    } catch (err) {
      alert('儲存失敗，請檢查輸入資料是否重複');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteApp = async () => {
    if (!window.confirm(`確定要刪除 [${appDetails.name}] 嗎？此操作將一併刪除所有分支與版本，無法還原！`)) return;
    try {
      await api.deleteApplication(rawApp.id);
      alert('應用程式已刪除');
      setSelectedApp(null);
      fetchApps();
    } catch (err) {
      alert('刪除失敗');
    }
  };

  // ===================== 分支 (Branch) 邏輯 =====================
  const handleBranchSubmit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      await api.createBranch({
        application_id: rawApp.id,
        branch_name: branchFormData.branch_name,
        description: branchFormData.description
      });
      alert('分支已成功建立');
      setShowBranchModal(false);
      setBranchFormData({ branch_name: '', description: '' });
      openAppDetails(rawApp.app_id); // 刷新詳情
    } catch (err) {
      alert('分支建立失敗');
    } finally {
      setIsSubmitting(false);
    }
  };

  // ===================== 版本 (Version / APK) 邏輯 =====================
  const resetVersionModalState = () => {
    setVersionFormData({
      branch_id: '', version_code: '', version_name: '', min_supported_version: '0',
      force_update: false, release_mode: 'immediate', scheduled_at: '', release_notes: '', file: null
    });
    setApkParsing(false);
    setApkMeta(null);
    setApkParseError('');
  };

  const handleApkFileChange = async (file) => {
    setApkMeta(null);
    setApkParseError('');
    setVersionFormData(prev => ({ ...prev, file: file || null }));
    if (!file) return;

    setApkParsing(true);
    try {
      let parsed = null;
      let source = 'browser';
      try {
        parsed = await parseApkInBrowser(file);
      } catch (_) {
        const res = await api.parseAPK(file);
        parsed = {
          packageName: res.package_name || null,
          versionCode: res.version_code ?? null,
          versionName: res.version_name || null,
        };
        source = 'server';
      }

      setApkMeta({ ...parsed, source });
      setVersionFormData(prev => ({
        ...prev,
        file,
        version_code: (parsed.versionCode !== null && parsed.versionCode !== undefined)
          ? String(parsed.versionCode)
          : prev.version_code,
        version_name: parsed.versionName ? String(parsed.versionName) : prev.version_name,
      }));
    } catch (err) {
      setApkParseError(err.message || '無法自動解析 APK，請手動填寫 Version Code 與 Version Name');
    } finally {
      setApkParsing(false);
    }
  };

  const handleVersionSubmit = async (e) => {
    e.preventDefault();
    if (!versionFormData.file) {
      alert('請選擇 APK 檔案');
      return;
    }
    if (apkMeta?.packageName && rawApp?.app_id && apkMeta.packageName !== rawApp.app_id) {
      alert(`APK Package ID (${apkMeta.packageName}) 與目前應用程式 (${rawApp.app_id}) 不符，請重新選擇正確的 APK`);
      return;
    }
    setIsSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('application_id', rawApp.id);
      formData.append('branch_id', versionFormData.branch_id);
      formData.append('version_code', versionFormData.version_code);
      formData.append('version_name', versionFormData.version_name);
      formData.append('min_supported_version', versionFormData.min_supported_version || '0');
      
      if (versionFormData.force_update && versionFormData.release_mode === 'scheduled') {
        if (!versionFormData.scheduled_at) {
          alert('請選擇定時發布的日期與時間');
          setIsSubmitting(false);
          return;
        }
        const scheduledMs = new Date(versionFormData.scheduled_at).getTime();
        if (Number.isNaN(scheduledMs) || scheduledMs <= Date.now()) {
          alert('定時發布時間必須晚於目前時間');
          setIsSubmitting(false);
          return;
        }
        formData.append('scheduled_at', new Date(versionFormData.scheduled_at).toISOString());
      }

      formData.append('force_update', versionFormData.force_update === true ? 'true' : 'false');
      
      if (versionFormData.release_notes && versionFormData.release_notes.trim() !== '') {
        formData.append('release_notes', versionFormData.release_notes);
      }
      
      formData.append('file', versionFormData.file);

      const uploadRes = await api.uploadAPK(formData);
      const pushed = uploadRes?.force_update_pushed || 0;
      const queued = uploadRes?.force_update_queued || 0;
      const pushSummary = (pushed + queued) > 0
        ? `\n已派送更新：即時推送 ${pushed} 台、離線排程 ${queued} 台`
        : '';
      alert(
        (versionFormData.force_update && versionFormData.release_mode === 'scheduled'
          ? 'APK 已上傳並已向裝置排程定時更新（到達預定時間前不會在商城顯示）'
          : 'APK 已成功上傳並發布') + pushSummary
      );
      setShowVersionModal(false);
      resetVersionModalState();
      openAppDetails(rawApp.app_id);
    } catch (err) {
      alert('APK 上傳失敗：' + (err.message || '伺服器錯誤'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const toggleHistory = (branchName) => {
    setExpandedHistory(prev => ({
      ...prev,
      [branchName]: !prev[branchName]
    }));
  };

  // ===================== 硬刪除 (頻道 / 版本) 邏輯 =====================
  const openDeleteBranchModal = (branch) => {
    const branchId = branch.id ?? rawBranches.find(rb => rb.branch_name === branch.branch_name)?.id;
    if (!branchId) {
      alert('找不到頻道 ID，請重新整理頁面後再試');
      return;
    }
    setDeleteApkFiles(true);
    setDeleteConfirmText('');
    setDeleteTarget({
      type: 'branch',
      branchId,
      branchName: branch.branch_name,
      versionCount: (branch.version_history || []).length,
    });
  };

  const openDeleteVersionModal = (version, branchName) => {
    if (!version?.id) {
      alert('找不到版本 ID，請重新整理頁面後再試');
      return;
    }
    setDeleteApkFiles(true);
    setDeleteConfirmText('');
    setDeleteTarget({
      type: 'version',
      versionId: version.id,
      versionName: version.version_name,
      versionCode: version.version_code,
      branchName,
      isScheduledPending: !!version.is_scheduled_pending,
    });
  };

  const handleConfirmHardDelete = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.type === 'branch' && deleteConfirmText.trim() !== deleteTarget.branchName) {
      return;
    }

    setIsDeleting(true);
    try {
      if (deleteTarget.type === 'branch') {
        const res = await api.deleteBranch(deleteTarget.branchId, true, deleteApkFiles);
        const removedVersions = res.deleted_versions ?? deleteTarget.versionCount;
        const removedFilesText = deleteApkFiles ? `、${res.deleted_files ?? 0} 個 APK 檔案` : '';
        const invalidatedText = res?.invalidated_pending_commands > 0 ? `、作廢 ${res.invalidated_pending_commands} 筆未送達安裝指令` : '';
        alert(`已永久刪除頻道 [${deleteTarget.branchName}]（移除 ${removedVersions} 個版本${removedFilesText}${invalidatedText}）`);
      } else {
        const res = await api.deleteVersion(deleteTarget.versionId, true, deleteApkFiles);
        const invalidatedText = res?.invalidated_pending_commands > 0 ? `，並作廢 ${res.invalidated_pending_commands} 筆未送達安裝指令` : '';
        alert(`已永久刪除版本 ${deleteTarget.versionName} (code ${deleteTarget.versionCode})${invalidatedText}`);
      }
      setDeleteTarget(null);
      await openAppDetails(rawApp.app_id);
      fetchApps();
    } catch (err) {
      alert('永久刪除失敗：' + (err.message || '伺服器錯誤'));
    } finally {
      setIsDeleting(false);
    }
  };

  // ===================== 強制更新標記切換邏輯 =====================
  const openForceUpdateModal = (version, branchName, isLatest) => {
    if (!version?.id) {
      alert('找不到版本 ID，請重新整理頁面後再試');
      return;
    }
    setPushForceNow(Boolean(isLatest));
    setForceUpdateTarget({
      versionId: version.id,
      versionName: version.version_name,
      versionCode: version.version_code,
      branchName,
      currentForceUpdate: !!version.force_update,
      isLatest: Boolean(isLatest),
    });
  };

  const handleConfirmForceUpdateToggle = async () => {
    if (!forceUpdateTarget) return;
    const nextForce = !forceUpdateTarget.currentForceUpdate;
    const shouldPush = nextForce && forceUpdateTarget.isLatest && pushForceNow;

    setIsUpdatingForce(true);
    try {
      const res = await api.updateVersion(forceUpdateTarget.versionId, {
        force_update: nextForce,
        push_to_devices: shouldPush,
      });
      if (nextForce) {
        if (shouldPush) {
          alert(`已開啟強制更新（線上推送 ${res.force_update_pushed ?? 0} 台，離線佇列 ${res.force_update_queued ?? 0} 台）`);
        } else {
          alert(`已將 ${forceUpdateTarget.versionName} 標記為強制更新版本`);
        }
      } else {
        const invalidatedText = res?.invalidated_pending_commands > 0
          ? `（已作廢 ${res.invalidated_pending_commands} 筆未送達安裝指令）`
          : '';
        alert(`已關閉 ${forceUpdateTarget.versionName} 的強制更新標記${invalidatedText}`);
      }
      setForceUpdateTarget(null);
      await openAppDetails(rawApp.app_id);
      fetchApps();
    } catch (err) {
      alert('更新強制更新狀態失敗：' + (err.message || '伺服器錯誤'));
    } finally {
      setIsUpdatingForce(false);
    }
  };

  // ===================== 渲染詳細頁面 =====================
  if (selectedApp && appDetails && rawApp) {
    return (
      <div className="pb-10">
        <button onClick={() => setSelectedApp(null)} className="mb-4 text-indigo-600 hover:underline flex items-center">
          ← 返回商城首頁
        </button>
        
        {/* App 標頭區 */}
        <div className="bg-white p-6 rounded-2xl shadow-sm mb-6 border border-slate-200 border-t-4 border-t-indigo-600 flex flex-col sm:flex-row justify-between items-start gap-4">
          <div>
            <h2 className="text-3xl font-bold text-gray-900">{appDetails.name}</h2>
            <p className="text-gray-500 font-mono mt-1">{appDetails.app_id}</p>
            <p className="text-gray-700 mt-4 max-w-2xl">{appDetails.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!canManageStore && (
              <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold">
                唯讀檢視與下載模式
              </span>
            )}
            {canManageStore && (
              <>
                <button 
                  onClick={() => {
                    setIsEditingApp(true);
                    setAppFormData({ 
                      app_id: appDetails.app_id, 
                      name: appDetails.name, 
                      description: appDetails.description, 
                      default_config: appDetails.default_config ? JSON.stringify(appDetails.default_config, null, 2) : '{}' 
                    });
                    setShowAppModal(true);
                  }}
                  className="bg-gray-100 text-gray-700 hover:bg-gray-200 px-4 py-2 rounded flex items-center transition"
                >
                  <Edit className="w-4 h-4 mr-2"/> 修改資訊
                </button>
                {appDetails.app_id !== 'com.kowloondairy.mdmapp' && (
                  <button 
                    onClick={handleDeleteApp}
                    className="bg-red-50 text-red-600 hover:bg-red-100 px-4 py-2 rounded flex items-center transition"
                  >
                    <Trash2 className="w-4 h-4 mr-2"/> 刪除程式
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* 版本與分支管理區 */}
        <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
          <h3 className="text-xl font-bold text-slate-900">發布頻道與版本</h3>
          {canManageStore && (
            <div className="flex gap-2">
              <button onClick={() => setShowBranchModal(true)} className="bg-white border border-indigo-600 text-indigo-600 hover:bg-indigo-50 px-4 py-2 rounded-xl flex items-center text-sm font-semibold transition">
                <GitBranch className="w-4 h-4 mr-2"/> 新增頻道 (Branch)
              </button>
              <button onClick={() => { resetVersionModalState(); setShowVersionModal(true); }} className="bg-indigo-600 text-white hover:bg-indigo-700 px-4 py-2 rounded-xl flex items-center text-sm font-semibold shadow-sm transition">
                <UploadCloud className="w-4 h-4 mr-2"/> 發布新版本 (APK)
              </button>
            </div>
          )}
        </div>
        
        {(!appDetails.branches || appDetails.branches.length === 0) ? (
          <div className="bg-white p-8 rounded-2xl shadow-sm text-center text-slate-500 border border-dashed border-slate-300 mb-6">
            目前尚未建立任何發布頻道，請點擊右上方「新增頻道 (Branch)」建立。
          </div>
        ) : (
        appDetails.branches.map(b => (
          <div key={b.id || b.branch_name} className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 mb-6 relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1.5 h-full bg-indigo-500"></div>
            
            <div className="flex justify-between items-center mb-4 ml-2">
              <div>
                <h4 className="font-bold text-xl text-gray-900 flex items-center">
                  <GitBranch className="w-5 h-5 mr-2 text-blue-500"/> {b.branch_name}
                </h4>
                <p className="text-sm text-gray-500 mt-1">{b.description}</p>
              </div>
              {canManageStore && (
                <button
                  onClick={() => openDeleteBranchModal(b)}
                  className="bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 px-3 py-1.5 rounded flex items-center text-sm transition"
                >
                  <Trash2 className="w-4 h-4 mr-1.5" /> 永久刪除頻道
                </button>
              )}
            </div>
            
            {b.latest_version ? (
              <div className="border border-gray-200 rounded-lg p-5 bg-gray-50 ml-2">
                <div className="flex justify-between items-start mb-4">
                  <div>
                    <span className="inline-block px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-semibold mb-2">
                      最新版本 {b.latest_version.version_name}
                    </span>
                    <p className="text-sm text-gray-600">
                      Version Code: {b.latest_version.version_code} | 更新日期: {new Date(b.latest_version.created_at).toLocaleDateString()}
                      {Number(b.latest_version.min_supported_version) > 0 && (
                        <span className="ml-2 inline-block px-2 py-0.5 text-xs font-semibold bg-amber-100 text-amber-800 rounded">
                          最低支援 v{b.latest_version.min_supported_version}
                        </span>
                      )}
                    </p>
                    {b.latest_version.force_update && <span className="text-xs text-red-600 font-bold mt-1 block">⚠️ 此為強制更新版本</span>}
                    {b.latest_version.scheduled_at && (
                      <span className={`text-xs font-semibold mt-1 inline-block px-2 py-0.5 rounded border ${
                        b.latest_version.is_scheduled_pending
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-slate-100 text-slate-700 border-slate-200'
                      }`}>
                        ⏰ {b.latest_version.is_scheduled_pending ? '定時發布中（尚未對商城公開）：' : '定時發布時間：'}
                        {new Date(b.latest_version.scheduled_at).toLocaleString('zh-HK', { hour12: false })}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2 flex-wrap justify-end">
                    {canManageStore && b.latest_version.is_scheduled_pending && b.latest_version.id && (
                      <button
                        onClick={async () => {
                          if (!window.confirm(`確定要取消 ${b.latest_version.version_name} (code ${b.latest_version.version_code}) 的定時發布嗎？
裝置端已預載的排程將會同步取消。`)) return;
                          try {
                            await api.deleteVersion(b.latest_version.id, false, false);
                            alert('已取消定時發布');
                            openAppDetails(rawApp.app_id);
                          } catch (err) {
                            alert('取消失敗：' + (err.message || '伺服器錯誤'));
                          }
                        }}
                        className="bg-amber-600 text-white hover:bg-amber-700 px-3 py-2 rounded flex items-center shadow-sm transition text-sm"
                      >
                        取消定時發布
                      </button>
                    )}
                    {canDownloadStore && (
                      <button 
                        onClick={() => window.open(`${API_BASE}${b.latest_version.download_url}`, '_blank')} 
                        className="bg-blue-600 text-white hover:bg-blue-700 px-3 py-2 rounded flex items-center shadow-sm transition text-sm"
                      >
                        <Download className="w-4 h-4 mr-1"/> 下載 APK 檔案
                      </button>
                    )}

                    {canManageStore && appDetails.app_id === 'com.kowloondairy.mdmapp' && (
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          setQrVersionData({
                            ...b.latest_version, 
                            branch_name: b.branch_name
                          });
                          setShowQrConfigModal(true);
                        }}
                        className="bg-purple-600 text-white hover:bg-purple-700 px-3 py-2 rounded flex items-center shadow-sm transition text-sm"
                      >
                        📱 生成 DO 條碼
                      </button>
                    )}

                    <button onClick={() => toggleHistory(b.branch_name)} className="bg-gray-200 text-gray-700 hover:bg-gray-300 px-3 py-2 rounded transition text-sm">
                      {expandedHistory[b.branch_name] ? '隱藏歷史紀錄' : '歷史版本紀錄'}
                    </button>

                    {canManageStore && (
                      <button
                        onClick={() => openForceUpdateModal(b.latest_version, b.branch_name, true)}
                        className={`px-3 py-2 rounded border transition text-sm ${
                          b.latest_version.force_update
                            ? 'bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100'
                            : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100'
                        }`}
                      >
                        {b.latest_version.force_update ? '關閉強制更新' : '設為強制更新'}
                      </button>
                    )}

                    {canManageStore && (
                      <button
                        onClick={() => openDeleteVersionModal(b.latest_version, b.branch_name)}
                        className="bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 px-3 py-2 rounded flex items-center transition text-sm"
                      >
                        <Trash2 className="w-4 h-4 mr-1"/> 永久刪除版本
                      </button>
                    )}
                  </div>
                </div>
                <div className="bg-white p-3 rounded border text-sm text-gray-700 whitespace-pre-wrap font-mono">
                  {b.latest_version.release_notes || "無更新說明"}
                </div>

                {/* 歷史版本區塊 (展開後顯示) */}
                {expandedHistory[b.branch_name] && b.version_history && b.version_history.length > 1 && (
                  <div className="mt-6 border-t pt-4">
                    <h5 className="font-bold text-gray-700 mb-3 text-sm">歷史更新紀錄</h5>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-sm border border-gray-200">
                        <thead className="bg-gray-100">
                          <tr>
                            <th className="px-4 py-2 text-left font-medium text-gray-600">版本名稱 (Name)</th>
                            <th className="px-4 py-2 text-left font-medium text-gray-600">版本號 (Code)</th>
                            <th className="px-4 py-2 text-left font-medium text-gray-600">發布時間</th>
                            <th className="px-4 py-2 text-left font-medium text-gray-600">更新內容</th>
                            <th className="px-4 py-2 text-right font-medium text-gray-600">操作</th>
                          </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-gray-200">
                          {b.version_history.slice(1).map((vh, idx) => (
                            <tr key={vh.id || idx} className="hover:bg-gray-50">
                              <td className="px-4 py-2 whitespace-nowrap">
                                {vh.version_name}
                                {vh.force_update && (
                                  <span className="ml-2 px-1.5 py-0.5 text-[11px] font-semibold bg-red-100 text-red-700 rounded">
                                    強制
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap">
                                {vh.version_code}
                                {Number(vh.min_supported_version) > 0 && (
                                  <span className="ml-2 px-1.5 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-800 rounded">
                                    最低支援 v{vh.min_supported_version}
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2 whitespace-nowrap">
                                {new Date(vh.created_at).toLocaleString()}
                                {vh.scheduled_at && (
                                  <div className="text-xs text-amber-700">
                                    ⏰ {vh.is_scheduled_pending ? '排程中: ' : '定時: '}
                                    {new Date(vh.scheduled_at).toLocaleString('zh-HK', { hour12: false })}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-2 min-w-[200px] whitespace-pre-wrap">{vh.release_notes || '-'}</td>
                              <td className="px-4 py-2 whitespace-nowrap text-right">
                                <div className="inline-flex items-center gap-2">
                                  {canDownloadStore && vh.download_url && (
                                    <button
                                      onClick={() => window.open(`${API_BASE}${vh.download_url}`, '_blank')}
                                      className="text-blue-600 hover:text-blue-800 px-2 py-1 rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs inline-flex items-center transition"
                                      title="下載此歷史版本 APK"
                                    >
                                      <Download className="w-3.5 h-3.5 mr-1"/> 下載
                                    </button>
                                  )}
                                  {canManageStore && (
                                    <button
                                      onClick={() => openForceUpdateModal(vh, b.branch_name, false)}
                                      className={`px-2 py-1 rounded border text-xs inline-flex items-center transition ${
                                        vh.force_update
                                          ? 'text-amber-700 border-amber-300 bg-amber-50 hover:bg-amber-100'
                                          : 'text-gray-700 border-gray-300 bg-white hover:bg-gray-100'
                                      }`}
                                      title={vh.force_update ? '關閉強制更新標記' : '標記為強制更新版本'}
                                    >
                                      {vh.force_update ? '關閉強制' : '設為強制'}
                                    </button>
                                  )}
                                  {canManageStore && (
                                    <button
                                      onClick={() => openDeleteVersionModal(vh, b.branch_name)}
                                      className="text-red-600 hover:text-red-800 px-2 py-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-xs inline-flex items-center transition"
                                      title="永久刪除此版本"
                                    >
                                      <Trash2 className="w-3.5 h-3.5 mr-1"/> 永久刪除
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                
                {expandedHistory[b.branch_name] && b.version_history && b.version_history.length <= 1 && (
                  <div className="mt-4 border-t pt-4 text-sm text-gray-500 italic">
                    此頻道目前沒有其他歷史版本。
                  </div>
                )}
                
              </div>
            ) : (
              <div className="text-gray-400 text-sm italic ml-2 border border-dashed border-gray-300 p-4 rounded text-center">
                此頻道目前還沒有上傳任何版本。
              </div>
            )}
          </div>
        ))
        )}
        
        {/* ===================== Modals 區塊 ===================== */}

        {/* 1. App Modal */}
        {showAppModal && (
          <div className="modal-overlay">
            <div className="modal-container max-w-md">
              <h3 className="text-lg font-bold mb-4">{isEditingApp ? '修改應用程式' : '新增應用程式'}</h3>
              <form onSubmit={handleAppSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700">App ID (Package Name)</label>
                  <input required disabled={isEditingApp} type="text" className="form-input" value={appFormData.app_id} onChange={e => setAppFormData({...appFormData, app_id: e.target.value})} placeholder="com.company.app"/>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">應用程式名稱</label>
                  <input required type="text" className="form-input" value={appFormData.name} onChange={e => setAppFormData({...appFormData, name: e.target.value})} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">描述</label>
                  <textarea className="form-input" rows="3" value={appFormData.description} onChange={e => setAppFormData({...appFormData, description: e.target.value})}></textarea>
                </div>
                <div className="mt-4">
                  <label className="block text-sm font-medium text-gray-700">預設 App 配置 (Default Config - JSON 格式)</label>
                  <textarea
                    rows={5}
                    className="mt-1 block w-full border border-gray-300 rounded-md shadow-sm p-2 font-mono text-sm focus:ring-indigo-500 focus:border-indigo-500"
                    placeholder='例如:&#10;{&#10;  "sync_data_interval": 300,&#10;  "enable_debug_log": false&#10;}'
                    value={appFormData.default_config}
                    onChange={(e) => setAppFormData({ ...appFormData, default_config: e.target.value })}
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    當新裝置首次安裝或同步此 App 時，系統會自動分配這份基礎設定檔給該裝置。
                  </p>
                </div>
                <div className="flex justify-end gap-2 mt-6">
<button type="button" onClick={() => setShowAppModal(false)} className="modal-secondary-button">取消</button>
                  <button type="submit" disabled={isSubmitting} className="modal-primary-button">{isSubmitting ? '儲存中...' : '儲存'}</button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* 2. Branch Modal */}
        {showBranchModal && (
          <div className="modal-overlay">
            <div className="modal-container max-w-md">
              <h3 className="text-lg font-bold mb-4">新增頻道 (Branch)</h3>
              <form onSubmit={handleBranchSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700">頻道名稱</label>
                  <input required type="text" className="form-input" value={branchFormData.branch_name} onChange={e => setBranchFormData({...branchFormData, branch_name: e.target.value})} placeholder="例如: stable, beta, dev"/>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">描述</label>
                  <input type="text" className="form-input" value={branchFormData.description} onChange={e => setBranchFormData({...branchFormData, description: e.target.value})} />
                </div>
                <div className="flex justify-end gap-2 mt-6">
                  <button type="button" onClick={() => setShowBranchModal(false)} className="modal-secondary-button">取消</button>
                  <button type="submit" disabled={isSubmitting} className="modal-primary-button">{isSubmitting ? '建立中...' : '建立'}</button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* 3. Version (Upload APK) Modal */}
        {showVersionModal && (
<div className="modal-overlay">
            <div className="modal-container max-w-lg" style={{maxHeight: '90vh', overflowY: 'auto'}}>
              <h3 className="text-lg font-bold mb-4">上傳新版本 APK</h3>
              <form onSubmit={handleVersionSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700">選擇發布頻道</label>
                  <select required className="form-select" value={versionFormData.branch_id} onChange={e => setVersionFormData({...versionFormData, branch_id: e.target.value})}>
                    <option value="">請選擇...</option>
                    {rawBranches.filter(b => b.is_active !== false).map(b => (
                      <option key={b.id} value={b.id}>{b.branch_name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">APK 檔案（選檔後自動讀取版本資訊）</label>
                  <input
                    required
                    type="file"
                    accept=".apk"
                    className="form-input"
                    onChange={e => handleApkFileChange(e.target.files[0])}
                  />
                  {apkParsing && (
                    <p className="text-xs text-indigo-600 mt-1">正在解析 APK AndroidManifest.xml…</p>
                  )}
                  {apkMeta && !apkParsing && (
                    <div className={`mt-2 p-2.5 rounded-md border text-xs ${
                      apkMeta.packageName && rawApp?.app_id && apkMeta.packageName !== rawApp.app_id
                        ? 'bg-red-50 border-red-300 text-red-800'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}>
                      <div className="font-semibold">
                        {apkMeta.packageName && rawApp?.app_id && apkMeta.packageName !== rawApp.app_id
                          ? `⚠️ Package ID 不符：APK 為 ${apkMeta.packageName}，但目前為 ${rawApp.app_id}`
                          : `✓ 已自動取得 APK 資訊（${apkMeta.source === 'browser' ? '本機即時解析' : '伺服器解析'}）`}
                      </div>
                      <div className="mt-0.5 font-mono">
                        Package: {apkMeta.packageName || '—'} · Code: {apkMeta.versionCode ?? '—'} · Name: {apkMeta.versionName || '—'}
                      </div>
                    </div>
                  )}
                  {apkParseError && !apkParsing && (
                    <p className="text-xs text-amber-700 mt-1">{apkParseError}</p>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700">版本代碼 (Version Code)</label>
                    <input required type="number" className="form-input" value={versionFormData.version_code} onChange={e => setVersionFormData({...versionFormData, version_code: e.target.value})} placeholder="選取 APK 自動填入"/>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700">版本名稱 (Version Name)</label>
                    <input required type="text" className="form-input" value={versionFormData.version_name} onChange={e => setVersionFormData({...versionFormData, version_name: e.target.value})} placeholder="選取 APK 自動填入"/>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">最低支援版本 (Code)</label>
                  <input required min="0" type="number" className="form-input" value={versionFormData.min_supported_version} onChange={e => setVersionFormData({...versionFormData, min_supported_version: e.target.value})}/>
                  <p className="text-xs text-gray-500 mt-1">
                    填 <span className="font-mono">0</span> 表示不設門檻；若未勾選「強制全部更新」，凡裝置目前版本低於此代碼將自動強制更新至此版本。
                  </p>
                </div>
                <div className="flex items-center mt-4">
                  <input
                    type="checkbox"
                    id="force_update"
                    className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                    checked={versionFormData.force_update}
                    onChange={e => setVersionFormData({
                      ...versionFormData,
                      force_update: e.target.checked,
                      release_mode: e.target.checked ? versionFormData.release_mode : 'immediate',
                      scheduled_at: e.target.checked ? versionFormData.scheduled_at : '',
                    })}
                  />
                  <label htmlFor="force_update" className="ml-2 block text-sm text-red-600 font-bold">強制所有舊版本更新此版本</label>
                </div>

                {versionFormData.force_update && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-md space-y-3">
                    <div className="flex items-center gap-4 text-sm">
                      <span className="font-medium text-gray-700">發布時間：</span>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="release_mode"
                          value="immediate"
                          checked={versionFormData.release_mode === 'immediate'}
                          onChange={() => setVersionFormData({ ...versionFormData, release_mode: 'immediate', scheduled_at: '' })}
                        />
                        <span>立即發布</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="release_mode"
                          value="scheduled"
                          checked={versionFormData.release_mode === 'scheduled'}
                          onChange={() => setVersionFormData({ ...versionFormData, release_mode: 'scheduled' })}
                        />
                        <span>定時發布</span>
                      </label>
                    </div>

                    {versionFormData.release_mode === 'scheduled' && (
                      <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">
                          預定自動安裝時間（到達時間前不會在裝置商城顯示）
                        </label>
                        <input
                          type="datetime-local"
                          required
                          className="form-input"
                          value={versionFormData.scheduled_at}
                          onChange={e => setVersionFormData({ ...versionFormData, scheduled_at: e.target.value })}
                        />
                        <p className="text-xs text-amber-800 mt-1">
                          上傳後會立即發送指令讓設備預先下載 APK 並驗證雜湊，到達預定時間後即使設備離線也會自動靜默更新。
                        </p>
                      </div>
                    )}
                  </div>
                )}
                <div>
                  <label className="block text-sm font-medium text-gray-700">更新說明 (Release Notes)</label>
                  <textarea className="form-input font-mono text-sm" rows="4" value={versionFormData.release_notes} onChange={e => setVersionFormData({...versionFormData, release_notes: e.target.value})} placeholder="- 修正了...&#10;- 新增了..."></textarea>
                </div>
                
                <div className="flex justify-end gap-2 mt-6 pt-4 border-t">
                  <button type="button" onClick={() => { setShowVersionModal(false); resetVersionModalState(); }} className="modal-secondary-button">取消</button>
                  <button
                    type="submit"
                    disabled={isSubmitting || apkParsing || Boolean(apkMeta?.packageName && rawApp?.app_id && apkMeta.packageName !== rawApp.app_id)}
                    className="modal-primary-button flex items-center disabled:opacity-50"
                  >
                    {isSubmitting ? '上傳中請稍候...' : <><UploadCloud className="w-4 h-4 mr-2"/> 確認上傳</>}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Device Owner Provisioning QR Code Modal */}
        {/* 第一步：DO 條碼參數設定對話框 */}
        {showQrConfigModal && (
          <div className="fixed z-20 inset-0 bg-gray-500 bg-opacity-75 flex items-center justify-center p-4">
            <div className="bg-white rounded-xl p-6 max-w-md w-full shadow-2xl">
              <h3 className="text-xl font-bold text-gray-900 mb-4 border-b pb-2">Step 1: 配置初始化參數</h3>
              
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-gray-600 uppercase">Wi-Fi 名稱 (SSID)</label>
                  <input type="text" className="w-full border p-2 rounded mt-1 text-sm" value={wifiSsid} onChange={e => setWifiSsid(e.target.value)} />
                </div>
                <div>
                  <label className="text-xs font-bold text-gray-600 uppercase">Wi-Fi 密碼</label>
                  <input type="text" className="w-full border p-2 rounded mt-1 text-sm" value={wifiPassword} onChange={e => setWifiPassword(e.target.value)} />
                </div>
                {/* 💡 已經移除 Admin Component Name 的輸入框 */}
              </div>

              <div className="flex justify-end gap-2 mt-6">
                <button onClick={() => setShowQrConfigModal(false)} className="px-4 py-2 text-gray-500 text-sm">取消</button>
                <button 
                  onClick={() => { setShowQrConfigModal(false); setShowQrResultModal(true); }}
                  className="px-6 py-2 bg-purple-600 text-white rounded-lg font-bold hover:bg-purple-700 transition"
                >
                  生成條碼 →
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 第二步：顯示 QR Code 結果對話框 */}
        {showQrResultModal && qrVersionData && (
          <div className="fixed z-30 inset-0 bg-black bg-opacity-80 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl p-8 max-w-lg w-full shadow-2xl text-center">
              <h3 className="text-2xl font-black text-gray-900 mb-2">Device Owner QR Code</h3>
              <p className="text-sm text-gray-500 mb-6">請在設備 Welcome 畫面連點 6 下後掃描</p>

              {(() => {
                let base64Checksum = "";
                if (qrVersionData.apk_hash) {
                  try {
                    const bytes = new Uint8Array(qrVersionData.apk_hash.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
                    let binary = "";
                    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
                    base64Checksum = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
                  } catch(e) { console.error("Hash conversion failed", e); }
                }

                const baseUrl = API_BASE.startsWith('http') ? API_BASE : `${window.location.origin}${API_BASE}`;
                const wsBaseUrl = baseUrl.replace(/^http/, 'ws');

                const qrPayload = {
                  "android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME": "com.kowloondairy.mdmapp/.admin.MdmDeviceAdminReceiver",
                  "android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM": base64Checksum,
                  "android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION": `${baseUrl}${qrVersionData.download_url}`,
                  "android.app.extra.PROVISIONING_SKIP_ENCRYPTION": false,
                  "android.app.extra.PROVISIONING_LOCALE": "zh_TW",
                  "android.app.extra.PROVISIONING_TIME_ZONE": "Asia/Hong_Kong",
                  "android.app.extra.PROVISIONING_WIFI_SSID": wifiSsid,
                  "android.app.extra.PROVISIONING_WIFI_PASSWORD": wifiPassword,
                  "android.app.extra.PROVISIONING_WIFI_SECURITY_TYPE": wifiPassword ? "WPA" : "NONE"
                  // "android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE": {
                  //   "api_domain": baseUrl,
                  //   "ws_domain": wsBaseUrl,
                  //   "branch": qrVersionData.branch_name || "stable"
                  // }
                };

                const jsonString = JSON.stringify(qrPayload);
                const qrImgUrl = `https://quickchart.io/qr?size=300&margin=1&text=${encodeURIComponent(jsonString)}`;

                return (
                  <div className="space-y-6">
                    <div className="inline-block p-4 bg-white border-4 border-purple-100 rounded-3xl">
                      <img src={qrImgUrl} alt="QR Code" className="w-[250px] h-[250px]" />
                    </div>
                    
                    <div className="text-left">
                      <details className="cursor-pointer">
                        <summary className="text-xs text-indigo-600 font-bold">查看 JSON 詳細內容</summary>
                        <pre className="mt-2 p-3 bg-gray-900 text-green-400 text-[10px] font-mono rounded-lg max-h-32 overflow-y-auto">
                          {JSON.stringify(qrPayload, null, 2)}
                        </pre>
                      </details>
                    </div>
                  </div>
                );
              })()}

              <button 
                onClick={() => setShowQrResultModal(false)} 
                className="mt-8 w-full py-3 bg-gray-900 text-white rounded-xl font-bold hover:bg-black transition"
              >
                完成並關閉
              </button>
            </div>
          </div>
        )}

        {/* 硬刪除確認 Modal (頻道 / 版本) */}
        {deleteTarget && (
          <div className="modal-overlay">
            <div className="modal-container max-w-md border-t-4 border-red-600">
              <h3 className="text-lg font-bold text-red-700 mb-3 flex items-center">
                <Trash2 className="w-5 h-5 mr-2" />
                {deleteTarget.type === 'branch' ? '永久刪除頻道' : '永久刪除版本'}
              </h3>

              <div className="space-y-3 text-sm text-gray-700">
                <div className="bg-red-50 border border-red-200 rounded p-3 space-y-1">
                  <div>
                    <span className="font-semibold">應用程式：</span>
                    {appDetails.name} (<span className="font-mono">{appDetails.app_id}</span>)
                  </div>
                  <div>
                    <span className="font-semibold">頻道：</span>
                    <span className="font-mono">{deleteTarget.branchName}</span>
                  </div>
                  {deleteTarget.type === 'branch' ? (
                    <div>
                      <span className="font-semibold">影響範圍：</span>
                      共 <span className="font-bold text-red-700">{deleteTarget.versionCount}</span> 個版本及相關更新日誌
                    </div>
                  ) : (
                    <div>
                      <span className="font-semibold">目標版本：</span>
                      <span className="font-mono">
                        {deleteTarget.versionName} (code {deleteTarget.versionCode})
                      </span>
                    </div>
                  )}
                </div>

                <p className="text-red-600 font-semibold">
                  ⚠️ 此操作會直接從資料庫移除記錄且無法復原！
                  {deleteTarget.type === 'branch' && '該頻道下的所有版本與更新紀錄也將一併永久移除。'}
                </p>

                {deleteTarget.isScheduledPending && (
                  <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-2 text-xs">
                    ⏰ 此版本仍在定時發布排程中，刪除後將自動向已同步裝置發送取消排程安裝通知。
                  </p>
                )}

                <label className="flex items-center gap-2 pt-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="h-4 w-4 text-red-600 focus:ring-red-500 border-gray-300 rounded"
                    checked={deleteApkFiles}
                    onChange={(e) => setDeleteApkFiles(e.target.checked)}
                  />
                  <span>同時刪除伺服器上的 APK 檔案（建議勾選）</span>
                </label>

                {deleteTarget.type === 'branch' && (
                  <div className="pt-2">
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      請輸入頻道名稱 <span className="font-mono text-red-600">{deleteTarget.branchName}</span> 以確認永久刪除：
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder={deleteTarget.branchName}
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 mt-6 pt-4 border-t">
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={() => setDeleteTarget(null)}
                  className="modal-secondary-button"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    isDeleting ||
                    (deleteTarget.type === 'branch' && deleteConfirmText.trim() !== deleteTarget.branchName)
                  }
                  onClick={handleConfirmHardDelete}
                  className="bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2 rounded font-medium text-sm transition"
                >
                  {isDeleting ? '刪除中...' : '確認永久刪除'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 強制更新標記切換確認 Modal */}
        {forceUpdateTarget && (
          <div className="modal-overlay">
            <div className={`modal-container max-w-md border-t-4 ${forceUpdateTarget.currentForceUpdate ? 'border-amber-500' : 'border-indigo-600'}`}>
              <h3 className="text-lg font-bold text-gray-900 mb-3">
                {forceUpdateTarget.currentForceUpdate ? '關閉強制更新標記' : '設為強制更新版本'}
              </h3>

              <div className="space-y-3 text-sm text-gray-700">
                <div className="bg-gray-50 border border-gray-200 rounded p-3 space-y-1">
                  <div>
                    <span className="font-semibold">應用程式：</span>
                    {appDetails.name} (<span className="font-mono">{appDetails.app_id}</span>)
                  </div>
                  <div>
                    <span className="font-semibold">頻道：</span>
                    <span className="font-mono">{forceUpdateTarget.branchName}</span>
                  </div>
                  <div>
                    <span className="font-semibold">目標版本：</span>
                    <span className="font-mono">
                      {forceUpdateTarget.versionName} (code {forceUpdateTarget.versionCode})
                    </span>
                  </div>
                </div>

                {forceUpdateTarget.currentForceUpdate ? (
                  <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded p-2.5 text-xs">
                    關閉後，裝置檢查更新或同步 App 清單時將不再被強制更新至此版本，並會同時作廢該版本尚未送達離線裝置的強制安裝指令。
                  </p>
                ) : forceUpdateTarget.isLatest ? (
                  <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
                      checked={pushForceNow}
                      onChange={(e) => setPushForceNow(e.target.checked)}
                    />
                    <span>同時立即向所有版本較舊的裝置推送更新（離線裝置將於重連後自動補送）</span>
                  </label>
                ) : (
                  <p className="text-gray-600 bg-gray-100 border border-gray-200 rounded p-2.5 text-xs">
                    此為歷史版本，僅修改標記不會立即推送；若未來較新版本被刪除、此版本遞補為最新版時才會生效。
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2 mt-6 pt-4 border-t">
                <button
                  type="button"
                  disabled={isUpdatingForce}
                  onClick={() => setForceUpdateTarget(null)}
                  className="modal-secondary-button"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={isUpdatingForce}
                  onClick={handleConfirmForceUpdateToggle}
                  className={`text-white px-4 py-2 rounded font-medium text-sm transition disabled:opacity-50 ${
                    forceUpdateTarget.currentForceUpdate
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-indigo-600 hover:bg-indigo-700'
                  }`}
                >
                  {isUpdatingForce ? '更新中...' : '確認修改'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ===================== 渲染首頁 (App 列表) =====================
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
        <div>
          <h2 className="text-xl font-bold text-slate-900">應用程式目錄</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {canManageStore
              ? '點擊卡片管理各應用程式的發布頻道、強制更新與預設配置'
              : '點擊卡片檢視應用程式資訊與下載 APK（僅授權管理部門可編輯／上傳）'}
          </p>
        </div>
        {canManageStore ? (
          <button 
            onClick={() => {
              setIsEditingApp(false);
              setAppFormData({ app_id: '', name: '', description: '', default_config: '{}' });
              setShowAppModal(true);
            }}
            className="bg-indigo-600 text-white px-4 py-2.5 rounded-xl flex items-center shadow-sm hover:bg-indigo-700 transition font-semibold text-sm"
          >
            <Plus className="w-4 h-4 mr-2"/> 新增應用程式
          </button>
        ) : (
          <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold">
            唯讀檢視與下載模式
          </span>
        )}
      </div>
      
      {apps.length === 0 ? (
         <div className="text-center py-20 bg-white rounded-2xl shadow-sm border border-slate-200">
           <Package className="w-16 h-16 text-slate-300 mx-auto mb-4" />
           <p className="text-slate-500 text-base">目前商城沒有任何應用程式，請點擊右上方按鈕新增。</p>
         </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {apps.map(app => (
            <div key={app.app_id} onClick={() => openAppDetails(app.app_id)} className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 cursor-pointer hover:shadow-md hover:border-indigo-300 hover:-translate-y-0.5 transition duration-200 flex flex-col items-center text-center group">
              <div className="w-16 h-16 bg-indigo-50 rounded-2xl flex items-center justify-center mb-4 group-hover:bg-indigo-100 transition">
                <Package className="w-8 h-8 text-indigo-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900">{app.name}</h3>
              <p className="text-slate-400 text-xs font-mono mt-1 mb-4">{app.app_id}</p>
              
              <div className="w-full bg-slate-50 border border-slate-200/80 rounded-xl p-3 text-xs text-slate-600 flex justify-between items-center">
                <span className="font-medium">包含 {app.branches_summary.length} 個頻道</span>
                <span className="text-indigo-600 font-semibold flex items-center group-hover:text-indigo-800">{canManageStore ? '管理' : '檢視與下載'} <ChevronRight className="w-4 h-4 ml-1"/></span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 渲染新增 App 的 Modal (在首頁也會用到) */}
      {showAppModal && !selectedApp && (
          <div className="modal-overlay">
            <div className="modal-container max-w-md">
              <h3 className="text-lg font-bold mb-4">新增應用程式</h3>
              <form onSubmit={handleAppSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700">App ID (Package Name)</label>
                  <input required type="text" className="form-input" value={appFormData.app_id} onChange={e => setAppFormData({...appFormData, app_id: e.target.value})} placeholder="例如: com.company.app"/>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">應用程式名稱</label>
                  <input required type="text" className="form-input" value={appFormData.name} onChange={e => setAppFormData({...appFormData, name: e.target.value})} placeholder="例如: 企業內部打卡系統" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700">描述</label>
                  <textarea className="form-input" rows="3" value={appFormData.description} onChange={e => setAppFormData({...appFormData, description: e.target.value})} placeholder="簡單描述此 App 的用途..."></textarea>
                </div>
                <div className="flex justify-end gap-2 mt-6">
                  <button type="button" onClick={() => setShowAppModal(false)} className="modal-secondary-button">取消</button>
                  <button type="submit" disabled={isSubmitting} className="modal-primary-button">{isSubmitting ? '儲存中...' : '儲存'}</button>
                </div>
              </form>
            </div>
          </div>
        )}
    </div>
  );
};
export default StoreManagement;