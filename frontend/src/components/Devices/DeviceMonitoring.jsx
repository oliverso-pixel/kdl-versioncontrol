// frontend/src/components/Devices/DeviceMonitoring.jsx
import React, { useState, useEffect, useRef } from 'react';
import { Search, Smartphone, Battery, MapPin, Key, Cpu, RotateCcw, RefreshCw, DownloadCloud, Settings as SettingsIcon, History, Volume2, VolumeX, Edit, ShieldOff, Shield, Trash2, Power, Navigation, Clock, Lock, Wifi, Database, Building2, TrendingUp, User, Layers, Tag, Zap, ShieldCheck, Store, Ban, Plus, X } from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import L from "leaflet";
import LocationMap from "./LocationMap";
import RemoteScreen from './RemoteScreen';
import BatteryTrendChart from './BatteryTrendChart';
import { DeviceIndoorTab, WifiApAnchorModal } from './IndoorPositioningPanel';

// 定位來源 (Android 回報 fused / gps / network / passive)
const LOCATION_SOURCE_LABELS = {
  fused: '融合',
  gps: 'GPS',
  network: '網路',
  passive: '被動',
};

const CHARGING_TYPE_LABELS = {
  ac: 'AC 充電',
  usb: 'USB 充電',
  wireless: '無線充電',
};

const COMMON_POLICY_PACKAGES = [
  { pkg: 'com.google.android.youtube', label: 'YouTube' },
  { pkg: 'com.facebook.katana', label: 'Facebook' },
  { pkg: 'com.instagram.android', label: 'Instagram' },
  { pkg: 'com.zhiliaoapp.musically', label: 'TikTok' },
  { pkg: 'com.android.chrome', label: 'Chrome' },
];

// MDMApp Domain 預設環境 (與 MDMApp/.../data/PrefsManager.kt 的 PRO_* / DEV_* 對齊)
const MDM_APP_ID = 'com.kowloondairy.mdmapp';
const DOMAIN_PRESETS = {
  pro: { api_domain: 'http://10.10.205.205:5072', ws_domain: 'ws://10.10.205.205:5072' },
  dev: { api_domain: 'http://192.9.204.144:5072', ws_domain: 'ws://192.9.204.144:5072' },
};

const MDM_SELF_QUERIES = [
  { value: 'status_logs_recent', label: 'status_logs_recent（最近 N 筆狀態）', hasArg: true, argPlaceholder: 'limit (預設 50)' },
  { value: 'status_logs_unsynced', label: 'status_logs_unsynced（未同步筆數與摘要）', hasArg: false },
  { value: 'ws_outbox_summary', label: 'ws_outbox_summary（WS 離線佇列數）', hasArg: false },
];

const CLIENT_DEFAULT_QUERIES = [
  { value: 'config_snapshot', label: 'config_snapshot（目前所有 config entries）', hasArg: false },
  { value: 'app_info', label: 'app_info（版本號與套件資訊）', hasArg: false },
  { value: 'db_schema', label: 'db_schema（資料表結構與筆數）', hasArg: false },
  { value: 'unsynced_entries', label: 'unsynced_entries（未同步工時紀錄 - PAR）', hasArg: true, argPlaceholder: 'limit (預設 50)' },
  { value: 'recent_sync_logs', label: 'recent_sync_logs（近期 SAP 同步日誌 - PAR）', hasArg: true, argPlaceholder: 'limit (預設 50)' },
  { value: 'recent_events', label: 'recent_events（mdm-client 事件日誌）', hasArg: true, argPlaceholder: 'limit (預設 50)' },
  { value: 'sql_query', label: 'sql_query（唯讀 SQL 查詢 · Superuser）', hasArg: true, isSql: true, superuserOnly: true, argPlaceholder: 'SELECT * FROM time_entries ORDER BY id DESC LIMIT 20' },
  { value: '__custom__', label: '自訂查詢名稱（Custom query）...', hasArg: true, isCustom: true, argPlaceholder: '選填 query_arg' },
];


const DeviceMonitoringV2 = ({ initialSearch = '' }) => {
  const [allDevices, setAllDevices] = useState([]);
  const [searchTerm, setSearchTerm] = useState(initialSearch || '');
  
  // 篩選條件狀態 (預設: 線上 / 啟用中)
  const [filterOnline, setFilterOnline] = useState(initialSearch ? 'all' : 'online'); // 'all', 'online', 'offline'
  const [filterActive, setFilterActive] = useState(initialSearch ? 'all' : 'active'); // 'all', 'active', 'inactive'
  const [filterDepartment, setFilterDepartment] = useState('all'); // 'all', 'unassigned', or dept_code
  const [filterBrand, setFilterBrand] = useState('all'); // 'all', 'unknown', or normalized device_brand
  const [departments, setDepartments] = useState([]);
  const [assignableUsers, setAssignableUsers] = useState([]);
  const [showApAnchorModal, setShowApAnchorModal] = useState(false);
  const [apAnchorDraft, setApAnchorDraft] = useState(null);
  
  const [storeApps, setStoreApps] = useState([]);
  const [selectedInstallApp, setSelectedInstallApp] = useState("");

  const [availableBranches, setAvailableBranches] = useState([]);
  const [selectedBranchId, setSelectedBranchId] = useState('');

  const [selectedBranchName, setSelectedBranchName] = useState('');
  const [selectedInstallVersionCode, setSelectedInstallVersionCode] = useState('');
  const [activeDeviceTab, setActiveDeviceTab] = useState('control');
  const [editingConfigAppId, setEditingConfigAppId] = useState(null);
  const [currentConfigText, setCurrentConfigText] = useState('{}');
  // Server-side updated_at we most recently loaded into the textarea (so the
  // user sees "this config dates from…"). Separate `pendingUpdatedAt` tracks
  // what the latest poll reported — if the device pushed back new values,
  // this moves ahead of `currentConfigUpdatedAt` and we offer a reload.
  const [currentConfigUpdatedAt, setCurrentConfigUpdatedAt] = useState(null);
  const [pendingUpdatedAt, setPendingUpdatedAt] = useState(null);
  const [newPkgInput, setNewPkgInput] = useState('');

  // Modal 狀態
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [installedApps, setInstalledApps] = useState([]);
  const [locationHistory, setLocationHistory] = useState([]);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const [selectedDate, setSelectedDate] = useState(null);
  const [showPopup, setShowPopup] = useState(false);
  const [startDate, setStartDate] = useState(new Date());
  
  // 修改設備 Modal 狀態
  const [showEditModal, setShowEditModal] = useState(false);
  const [editFormData, setEditFormData] = useState({
    id: null,
    device_model: '',
    notes: '',
    department_code: '',
    assigned_user_id: '',
    imei: '',
    serial_number: '',
  });

  const [showScreenControl, setShowScreenControl] = useState(false);

  const authUser = AuthUser.fromStorage();
  const canEditDevice = authUser.hasPermission('devices.edit');
  const canControlDevice = authUser.hasPermission('devices.control');
  const canScreenControl = authUser.hasPermission('devices.screen');
  const canSecurityOps = authUser.hasPermission('devices.security_ops');
  const isSelfScoped = !authUser.isSuperuser && authUser.dataScope === 'self';
  const isSuperuser = canSecurityOps;

  const [showResetPassword, setShowResetPassword] = useState(false);
  const [lockPasswordMode, setLockPasswordMode] = useState('set'); // 'set' | 'clear'
  const [newLockPassword, setNewLockPassword] = useState('');
  const [confirmLockPassword, setConfirmLockPassword] = useState('');
  const [showSwitchWifi, setShowSwitchWifi] = useState(false);
  const [wifiProfiles, setWifiProfiles] = useState([]);
  const [switchWifiMode, setSwitchWifiMode] = useState('profile'); // 'profile' | 'manual'
  const [selectedWifiProfileId, setSelectedWifiProfileId] = useState('');
  const [allowSameSsid, setAllowSameSsid] = useState(false);
  const [wifiName, setWifiName] = useState('');
  const [wifiPassword, setWifiPassword] = useState('')

  // get_app_data modal state
  const [showGetAppData, setShowGetAppData] = useState(false);
  const [getDataTarget, setGetDataTarget] = useState(MDM_APP_ID);
  const [getDataQuery, setGetDataQuery] = useState('status_logs_recent');
  const [getDataArg, setGetDataArg] = useState('');
  const [getDataBusy, setGetDataBusy] = useState(false);
  const [getDataResult, setGetDataResult] = useState(null);
  const [getDataError, setGetDataError] = useState(null);
  const [customQueryName, setCustomQueryName] = useState('');
  const [probedQueriesByApp, setProbedQueriesByApp] = useState({});
  const [probingQueries, setProbingQueries] = useState(false);
  const [showSqlRawJson, setShowSqlRawJson] = useState(false);

  // 指令執行紀錄狀態
  const [commandHistory, setCommandHistory] = useState([]);
  const [pendingCommands, setPendingCommands] = useState([]);
  const [commandActions, setCommandActions] = useState([]);
  const [commandFilterAction, setCommandFilterAction] = useState('');
  const [excludeInputCommands, setExcludeInputCommands] = useState(true);
  const [loadingCommandHistory, setLoadingCommandHistory] = useState(false);
  const [expandedCommandId, setExpandedCommandId] = useState(null);
  
  useEffect(() => {
    if (initialSearch) {
      setSearchTerm(initialSearch);
      setFilterOnline('all');
      setFilterActive('all');
      setFilterDepartment('all');
      setFilterBrand('all');
    }
  }, [initialSearch]);

  useEffect(() => {
    fetchDevices();
    fetchStoreApps();
    fetchDepartments();
    fetchAssignableUsers();
    fetchWifiProfiles();
    const interval = setInterval(fetchDevices, 5000);
    return () => clearInterval(interval);
  }, []);

  const fetchWifiProfiles = async () => {
    try {
      const res = await api.getWifiProfiles();
      setWifiProfiles(Array.isArray(res?.profiles) ? res.profiles : []);
    } catch (err) {
      console.error('載入 Wi-Fi 清單失敗:', err);
    }
  };

  const fetchAssignableUsers = async () => {
    try {
      const res = await api.getAssignableUsers();
      setAssignableUsers(Array.isArray(res) ? res : []);
    } catch (err) {
      console.error('載入可指派用戶清單失敗:', err);
    }
  };

  const fetchDepartments = async () => {
    try {
      const res = await api.getDepartments();
      if (Array.isArray(res)) setDepartments(res);
      else if (Array.isArray(res?.data)) setDepartments(res.data);
      else setDepartments([]);
    } catch (err) {
      console.error('載入部門清單失敗:', err);
    }
  };

  useEffect(() => {
    setSelectedInstallVersionCode('');
    if (selectedInstallApp) {
      const fetchInstallAppBranches = async () => {
        try {
          const res = await api.getStoreAppDetails(selectedInstallApp);
          const deployableBranches = (res.data.branches || []).filter(
            (b) => b.latest_version || (b.version_history && b.version_history.length > 0)
          );
          setAvailableBranches(deployableBranches);
          if (deployableBranches.length > 0) {
             setSelectedBranchName(deployableBranches[0].branch_name);
          } else {
             setSelectedBranchName('');
          }
        } catch (err) {
          console.error(err);
          setAvailableBranches([]);
        }
      };
      fetchInstallAppBranches();
    } else {
      setAvailableBranches([]);
      setSelectedBranchName('');
    }
  }, [selectedInstallApp]);

  const handleManageConfig = async (appId) => {
    if (editingConfigAppId === appId) {
      setEditingConfigAppId(null);
      setCurrentConfigUpdatedAt(null);
      setPendingUpdatedAt(null);
      return;
    }
    setEditingConfigAppId(appId);
    setCurrentConfigText('載入中...');
    setCurrentConfigUpdatedAt(null);
    setPendingUpdatedAt(null);
    try {
      const res = await api.getDeviceAppConfig(selectedDevice.android_id, appId);
      setCurrentConfigText(JSON.stringify(res.config || {}, null, 2));
      setCurrentConfigUpdatedAt(res.updated_at || null);
      setPendingUpdatedAt(res.updated_at || null);
    } catch (err) {
      setCurrentConfigText('{}');
    }
  };

  // Re-fetch config and overwrite the textarea; used by the "有新值" badge.
  const reloadCurrentConfig = async () => {
    if (!editingConfigAppId || !selectedDevice) return;
    try {
      const res = await api.getDeviceAppConfig(selectedDevice.android_id, editingConfigAppId);
      setCurrentConfigText(JSON.stringify(res.config || {}, null, 2));
      setCurrentConfigUpdatedAt(res.updated_at || null);
      setPendingUpdatedAt(res.updated_at || null);
    } catch (_) {}
  };

  // While the editor is open, poll the server every 5 seconds. If device
  // pushback has advanced `updated_at` past what we loaded, surface a banner
  // so the admin can choose to overwrite their edits or keep typing.
  useEffect(() => {
    if (!editingConfigAppId || !selectedDevice) return;
    const id = setInterval(async () => {
      try {
        const res = await api.getDeviceAppConfig(selectedDevice.android_id, editingConfigAppId);
        setPendingUpdatedAt(res.updated_at || null);
      } catch (_) {}
    }, 5_000);
    return () => clearInterval(id);
  }, [editingConfigAppId, selectedDevice]);

  const parseConfigJson = () => {
    try {
      const parsed = JSON.parse(currentConfigText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (_) { /* fallback */ }
    return {};
  };

  const patchConfigJson = (patchObj) => {
    const base = parseConfigJson();
    const merged = { ...base, ...patchObj };
    setCurrentConfigText(JSON.stringify(merged, null, 2));
  };

  const addPolicyPackage = (listKey, pkgName) => {
    const cleaned = (pkgName || '').trim();
    if (!cleaned) return;
    const cfg = parseConfigJson();
    const existing = Array.isArray(cfg[listKey]) ? cfg[listKey] : [];
    if (!existing.includes(cleaned)) {
      patchConfigJson({ [listKey]: [...existing, cleaned] });
    }
    setNewPkgInput('');
  };

  const removePolicyPackage = (listKey, pkgName) => {
    const cfg = parseConfigJson();
    const existing = Array.isArray(cfg[listKey]) ? cfg[listKey] : [];
    patchConfigJson({ [listKey]: existing.filter((p) => p !== pkgName) });
  };

  // 把 Domain 預設值注入目前編輯中的 JSON（只覆蓋 api_domain / ws_domain，其餘欄位保留）
  const applyDomainPreset = (presetKey) => {
    const preset = DOMAIN_PRESETS[presetKey];
    if (!preset) return;
    let base = {};
    try {
      const parsed = JSON.parse(currentConfigText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed;
    } catch (_) { /* 原本不是合法 JSON，直接以空物件起手 */ }
    const merged = { ...base, api_domain: preset.api_domain, ws_domain: preset.ws_domain };
    setCurrentConfigText(JSON.stringify(merged, null, 2));
  };

  // 判斷目前 JSON 的 domain 是否正好等於某個預設
  const currentDomainPreset = () => {
    try {
      const parsed = JSON.parse(currentConfigText);
      if (!parsed || typeof parsed !== 'object') return null;
      for (const [k, v] of Object.entries(DOMAIN_PRESETS)) {
        if (parsed.api_domain === v.api_domain && parsed.ws_domain === v.ws_domain) return k;
      }
    } catch (_) { /* ignore */ }
    return null;
  };

  const handleSaveAndPushConfig = async () => {
    let jsonObject;
    try {
      jsonObject = JSON.parse(currentConfigText);
    } catch (e) {
      alert('❌ 輸入格式非正確 JSON 物件，請檢查括號與逗號。');
      return;
    }
    
    try {
      const targetAid = selectedDevice.android_id;
      await api.updateDeviceAppConfig(targetAid, editingConfigAppId, jsonObject);
      alert('✅ 設定已成功儲存！若設備在線上，已同步發送即時更新指令。');
      setEditingConfigAppId(null);
      fetchCommandHistory(targetAid);
      setTimeout(() => fetchCommandHistory(targetAid), 1500);
    } catch (e) {
      alert('❌ API 儲存失敗：' + (e.message || '伺服器錯誤'));
      console.error('Update config error:', e);
    }
  };

  const fetchDevices = async () => {
    try {
      const data = await api.getAllDevicesV2();
      setAllDevices(data);
    } catch (err) {
      console.error("載入設備失敗", err);
    }
  };

  const fetchStoreApps = async () => {
    try {
      const res = await api.getStoreApps();
      const filteredApps = res.data.filter(app => app.app_id !== 'com.kowloondairy.mdmapp');
      setStoreApps(filteredApps);
      if(filteredApps.length > 0) setSelectedInstallApp(filteredApps[0].app_id);
    } catch (err) {}
  };

  const requestDeviceStatusRefresh = async (androidId) => {
    if (!androidId) return;
    try {
      await api.sendDeviceCommandV2(androidId, {
        action: 'DC_request_status',
        task_id: `status_${Date.now()}`,
        target_app: 'com.kowloondairy.mdmapp',
      });
      setTimeout(() => {
        fetchDevices();
      }, 1200);
    } catch {
      // 離線或舊版 App 不支援時靜默忽略
    }
  };

  const openDeviceDetails = async (device, initialTab = 'control') => {
    setActiveDeviceTab(initialTab);
    setSelectedInstallVersionCode('');
    setEditingConfigAppId(null);
    setSelectedDevice(device);
    setLoadingDetails(true);
    if (device.is_online && (!device.reset_ready || !device.can_seal)) {
      requestDeviceStatusRefresh(device.android_id);
    }
    try {
      const apps = await api.getDeviceInstalledApps(device.android_id);
      setInstalledApps(apps);
    } catch (err) {} finally {
      setLoadingDetails(false);
    }
  };

  // 軌跡：有選日期就向後端要「該日全部」，否則要最新幾筆
  // (以前只拿最新 50 筆再在前端按日期篩，舊日期永遠是空的)
  const selectedAndroidId = selectedDevice?.android_id;
  useEffect(() => {
    if (!selectedAndroidId) return;
    let cancelled = false;
    // 用本地日期組 YYYY-MM-DD；toISOString() 會轉成 UTC，香港時間會差一天
    const dateStr = selectedDate
      ? `${selectedDate.getFullYear()}-${String(selectedDate.getMonth() + 1).padStart(2, '0')}-${String(selectedDate.getDate()).padStart(2, '0')}`
      : null;
    setLocationHistory([]);
    api.getDeviceLocationHistory(selectedAndroidId, dateStr)
      .then((history) => { if (!cancelled) setLocationHistory(Array.isArray(history) ? history : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedAndroidId, selectedDate]);

  const fetchCommandHistory = async (
    androidId,
    actionFilter = commandFilterAction,
    excludeInput = excludeInputCommands
  ) => {
    if (!androidId) return;
    setLoadingCommandHistory(true);
    try {
      const res = await api.getDeviceCommandHistory(androidId, {
        action: actionFilter,
        limit: 50,
        excludeInput,
      });
      setCommandHistory(Array.isArray(res?.history) ? res.history : []);
      setPendingCommands(Array.isArray(res?.pending) ? res.pending : []);
      setCommandActions(Array.isArray(res?.actions) ? res.actions : []);
    } catch (err) {
      console.error('載入指令紀錄失敗:', err);
    } finally {
      setLoadingCommandHistory(false);
    }
  };

  useEffect(() => {
    if (!selectedAndroidId) return;
    let cancelled = false;
    setLoadingCommandHistory(true);
    api.getDeviceCommandHistory(selectedAndroidId, {
      action: commandFilterAction,
      limit: 50,
      excludeInput: excludeInputCommands,
    })
      .then((res) => {
        if (cancelled) return;
        setCommandHistory(Array.isArray(res?.history) ? res.history : []);
        setPendingCommands(Array.isArray(res?.pending) ? res.pending : []);
        setCommandActions(Array.isArray(res?.actions) ? res.actions : []);
      })
      .catch((err) => {
        if (!cancelled) console.error('載入指令紀錄失敗:', err);
      })
      .finally(() => {
        if (!cancelled) setLoadingCommandHistory(false);
      });
    return () => { cancelled = true; };
  }, [selectedAndroidId, commandFilterAction, excludeInputCommands]);

  const getCommandStatusBadgeClass = (status) => {
    switch (status) {
      case 'completed':
      case 'success':
        return 'bg-emerald-100 text-emerald-800 border-emerald-200';
      case 'failed':
      case 'offline_failed':
      case 'rejected':
        return 'bg-red-100 text-red-800 border-red-200';
      case 'offline_queued':
      case 'pending':
      case 'received':
      case 'rebooting':
        return 'bg-amber-100 text-amber-800 border-amber-200';
      case 'sent':
      case 'playing':
      case 'stopped':
        return 'bg-blue-100 text-blue-800 border-blue-200';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  // 🔥 新增：關閉控制中心 Modal 時，一併確保螢幕控制視窗關閉，避免殘留連線
  const closeDeviceDetails = () => {
    setShowScreenControl(false);
    setShowResetPassword(false);
    setNewLockPassword('');
    setShowSwitchWifi(false);
    setWifiName('');
    setWifiPassword('');
    setCommandHistory([]);
    setPendingCommands([]);
    setCommandActions([]);
    setCommandFilterAction('');
    setExpandedCommandId(null);
    setProbedQueriesByApp({});
    setProbingQueries(false);
    setCustomQueryName('');
    setShowSqlRawJson(false);
    setActiveDeviceTab('control');
    setSelectedInstallVersionCode('');
    setEditingConfigAppId(null);
    setSelectedDevice(null);
  };

  const handleRemoteCommand = async (action, extraData = {}) => {
    if (!window.confirm(`確定要對設備執行 [${action}] 指令嗎？`)) return;
    try {
      const payload = { action, task_id: `task_${Date.now()}`, ...extraData };
      if (action.startsWith('DC_')) payload.target_app = "com.kowloondairy.mdmapp";
      const targetAid = selectedDevice.android_id;
      await api.sendDeviceCommandV2(targetAid, payload);
      alert('✅ 指令已送出');
      fetchCommandHistory(targetAid);
      setTimeout(() => fetchCommandHistory(targetAid), 1500);
    } catch (err) {
      alert('❌ 發送失敗，設備可能處於離線狀態');
    }
  };

  const liveDevice = allDevices.find(d => d.android_id === selectedDevice?.android_id);
  // Current Wi-Fi 取自每 10 秒刷新的清單
  const currentWifi = liveDevice?.current_wifi || null;

  const openSwitchWifiModal = async () => {
    setAllowSameSsid(false);
    setWifiName('');
    setWifiPassword('');
    let list = wifiProfiles;
    try {
      const res = await api.getWifiProfiles();
      list = Array.isArray(res?.profiles) ? res.profiles : [];
      setWifiProfiles(list);
    } catch (_) {}
    const activeProfiles = list.filter((p) => p.is_active);
    if (activeProfiles.length > 0) {
      setSwitchWifiMode('profile');
      const preferred = activeProfiles.find((p) => p.ssid !== currentWifi) || activeProfiles[0];
      setSelectedWifiProfileId(String(preferred.id));
    } else {
      setSwitchWifiMode('manual');
      setSelectedWifiProfileId('');
    }
    setShowSwitchWifi(true);
  };

  const closeSwitchWifi = () => {
    setShowSwitchWifi(false);
    setSelectedWifiProfileId('');
    setAllowSameSsid(false);
    setWifiName('');
    setWifiPassword('');   // 密碼不留在畫面狀態裡
  };

  // 與後端 device_commands.py 的規則一致：名稱 1 到 32 bytes；密碼留空或 8 到 63 個半形字元
  const wifiNameBytes = new TextEncoder().encode(wifiName).length;
  const wifiNameOk = wifiNameBytes >= 1 && wifiNameBytes <= 32;
  const wifiPasswordOk = wifiPassword === '' || /^[ -~]{8,63}$/.test(wifiPassword);
  const selectedWifiProfile = wifiProfiles.find((p) => String(p.id) === String(selectedWifiProfileId)) || null;
  const effectiveSwitchSsid = switchWifiMode === 'profile' ? (selectedWifiProfile?.ssid || '') : wifiName;
  const isSameAsCurrentWifi = Boolean(effectiveSwitchSsid && currentWifi && effectiveSwitchSsid === currentWifi);
  const canSubmitSwitchWifi = switchWifiMode === 'profile'
    ? Boolean(
        selectedWifiProfile &&
        (!isSameAsCurrentWifi || (allowSameSsid && selectedWifiProfile.security_type !== 'OPEN'))
      )
    : Boolean(
        wifiNameOk &&
        wifiPasswordOk &&
        (!isSameAsCurrentWifi || (allowSameSsid && wifiPassword !== ''))
      );

  const handleSwitchWifi = async () => {
    if (!canSubmitSwitchWifi) return;
    const label = selectedDevice.notes || selectedDevice.device_model || selectedDevice.android_id;
    const targetName = switchWifiMode === 'profile'
      ? `${selectedWifiProfile.name} (${selectedWifiProfile.ssid})`
      : wifiName;
    if (!window.confirm(`確定要把設備「${label}」(${selectedDevice.android_id}) 轉去 Wi-Fi「${targetName}」嗎？\n設備會暫時離線。如果在新 Wi-Fi 上連不到後台，約 90 秒後會自動轉回原本的 Wi-Fi。`)) return;
    try {
      const payload = switchWifiMode === 'profile'
        ? {
            action: 'DC_switch_wifi',
            task_id: `task_${Date.now()}`,
            target_app: 'com.kowloondairy.mdmapp',
            wifi_profile_id: Number(selectedWifiProfile.id),
            allow_same_ssid: Boolean(allowSameSsid && isSameAsCurrentWifi),
          }
        : {
            action: 'DC_switch_wifi',
            task_id: `task_${Date.now()}`,
            target_app: 'com.kowloondairy.mdmapp',
            ssid: wifiName,
            wifi_password: wifiPassword,
            allow_same_ssid: Boolean(allowSameSsid && isSameAsCurrentWifi),
          };
      await api.sendDeviceCommandV2(selectedDevice.android_id, payload);
      closeSwitchWifi();
      alert('✅ 指令已送出。設備會暫時離線，約 2 分鐘內重新上線；屆時「Wi-Fi」會顯示結果（新名稱 = 成功，舊名稱 = 已轉回）。');
    } catch (err) {
      const data = err.response?.data || {};
      alert(`❌ 轉 Wi-Fi 失敗：${data.detail || data.message || '設備可能處於離線狀態'}`);
    }
  };

  const closeResetPassword = () => {
    setShowResetPassword(false);
    setLockPasswordMode('set');
    setNewLockPassword('');   // 密碼不留在畫面狀態裡
    setConfirmLockPassword('');
  };

  const handleResetLockScreenPassword = async () => {
    const label = selectedDevice.notes || selectedDevice.device_model || selectedDevice.android_id;
    if (lockPasswordMode === 'clear') {
      if (!window.confirm(`確定要取消設備「${label}」(${selectedDevice.android_id}) 的鎖定畫面密碼嗎？\n取消後平板無需密碼即可滑動解鎖。`)) return;
      try {
        await api.sendDeviceCommandV2(selectedDevice.android_id, {
          action: 'DC_clear_password',
          task_id: `task_${Date.now()}`,
          target_app: 'com.kowloondairy.mdmapp',
        });
        closeResetPassword();
        setTimeout(() => fetchDevices(), 1500);
        alert('✅ 已送出取消鎖屏密碼指令。');
      } catch (err) {
        const data = err.response?.data || {};
        alert(`❌ 取消失敗：${data.detail || data.message || '設備可能處於離線狀態'}`);
      }
      return;
    }

    if (!/^[0-9]{4,8}$/.test(newLockPassword)) {
      alert('密碼必須是 4 到 8 位數字');
      return;
    }
    if (newLockPassword !== confirmLockPassword) {
      alert('兩次輸入的密碼不一致');
      return;
    }
    if (!window.confirm(`確定要把設備「${label}」(${selectedDevice.android_id}) 的鎖定畫面密碼設為 ${newLockPassword} 嗎？\n設備會立即鎖定，之後必須用新密碼解鎖。`)) return;
    try {
      await api.sendDeviceCommandV2(selectedDevice.android_id, {
        action: 'DC_reset_password',
        task_id: `task_${Date.now()}`,
        target_app: 'com.kowloondairy.mdmapp',
        new_password: newLockPassword,
      });
      closeResetPassword();
      setTimeout(() => fetchDevices(), 1500);
      alert('✅ 指令已送出。設備會立即鎖定，請用新密碼解鎖確認。');
    } catch (err) {
      const data = err.response?.data || {};
      alert(`❌ 重設失敗：${data.detail || data.message || '設備可能處於離線狀態'}`);
    }
  };

  // get_app_data：發送指令，然後輪詢 command-result 直到裝置回報或超時
  const openGetAppData = () => {
    setGetDataTarget(MDM_APP_ID);
    setGetDataQuery('status_logs_recent');
    setGetDataArg('');
    setCustomQueryName('');
    setShowSqlRawJson(false);
    setGetDataResult(null);
    setGetDataError(null);
    setGetDataBusy(false);
    setShowGetAppData(true);
  };
  const closeGetAppData = () => {
    setShowGetAppData(false);
  };

  const probeAppQueries = async (targetAppId) => {
    if (!selectedDevice || !targetAppId || targetAppId === MDM_APP_ID) return;
    setProbingQueries(true);
    setGetDataError(null);
    const taskId = `probe_${Date.now()}`;
    try {
      await api.sendDeviceCommandV2(selectedDevice.android_id, {
        action: 'get_app_data',
        task_id: taskId,
        target_app: targetAppId,
        query: 'list_queries',
      });
    } catch (err) {
      setProbingQueries(false);
      setGetDataError(`探測失敗：${err?.response?.data?.detail || err?.message || '未知'}`);
      return;
    }
    const started = Date.now();
    const TIMEOUT_MS = 15_000;
    const pollProbe = async () => {
      try {
        const resp = await api.getDeviceCommandResult(selectedDevice.android_id, taskId);
        const results = resp?.results || [];
        const replies = results.filter((r) => {
          const s = r.result_data?.status;
          return s !== 'sent' && s !== 'offline_failed';
        });
        const dataRow = replies.find((r) => r.result_data?.status === undefined);
        const statusRow = replies.find((r) => {
          const s = r.result_data?.status;
          return s === 'completed' || s === 'failed';
        });
        if (dataRow || statusRow) {
          const list = Array.isArray(dataRow?.result_data?.queries) ? dataRow.result_data.queries : null;
          if (list) {
            setProbedQueriesByApp((prev) => ({ ...prev, [targetAppId]: list }));
          } else if (statusRow?.result_data?.status === 'failed') {
            setGetDataError(`該 App 未支援 list_queries（${statusRow.result_data?.msg || 'unknown_query'}），可使用內建選項或自訂查詢名稱。`);
          }
          setProbingQueries(false);
          return;
        }
      } catch (_) {}
      if (Date.now() - started >= TIMEOUT_MS) {
        setProbingQueries(false);
        setGetDataError('探測逾時（15 秒內未回應）。');
        return;
      }
      setTimeout(pollProbe, 1_000);
    };
    setTimeout(pollProbe, 1_000);
  };

  const handleGetAppData = async () => {
    if (!selectedDevice) return;
    const effectiveQuery = getDataQuery === '__custom__' ? customQueryName.trim() : getDataQuery;
    if (!effectiveQuery) {
      setGetDataError('請輸入自訂查詢名稱');
      return;
    }
    if (effectiveQuery === 'sql_query' && !getDataArg.trim()) {
      setGetDataError('請輸入唯讀 SQL 查詢語句（SELECT / WITH / PRAGMA）');
      return;
    }

    setGetDataBusy(true);
    setShowSqlRawJson(false);
    setGetDataResult(null);
    setGetDataError(null);
    const taskId = `getdata_${Date.now()}`;
    const payload = {
      action: 'get_app_data',
      task_id: taskId,
      target_app: getDataTarget,
      query: effectiveQuery,
    };
    if (getDataArg.trim()) payload.query_arg = getDataArg.trim();
    try {
      await api.sendDeviceCommandV2(selectedDevice.android_id, payload);
    } catch (err) {
      setGetDataBusy(false);
      setGetDataError(`指令送出失敗：${err?.response?.data?.detail || err?.message || '未知'}`);
      return;
    }
    // 輪詢 device_command_results：get_app_data 成功回報後最多會寫兩筆 row：
    //   (a) reportData(): result_data = 查詢結果本身（無 status 欄位）
    //   (b) reportCommandResult(): result_data = { status: "completed"/"failed", msg }
    // 送出時那一筆 (status="sent"/"offline_failed") 不算回報，要過濾掉。
    // 成功判定：至少出現其中一筆 (a) 或 (b) status==completed/failed。
    const started = Date.now();
    const TIMEOUT_MS = 20_000;
    const poll = async () => {
      try {
        const resp = await api.getDeviceCommandResult(selectedDevice.android_id, taskId);
        const results = resp?.results || [];
        const replies = results.filter((r) => {
          const s = r.result_data?.status;
          return s !== 'sent' && s !== 'offline_failed';
        });
        const dataRow = replies.find((r) => r.result_data?.status === undefined);
        const statusRow = replies.find((r) => {
          const s = r.result_data?.status;
          return s === 'completed' || s === 'failed';
        });
        if (dataRow || statusRow) {
          setGetDataResult({ dataRow, statusRow });
          setGetDataBusy(false);
          fetchCommandHistory(selectedDevice.android_id);
          return;
        }
      } catch (err) {
        // 單次失敗不中斷輪詢，直到 timeout
      }
      if (Date.now() - started >= TIMEOUT_MS) {
        setGetDataBusy(false);
        setGetDataError('裝置在 20 秒內沒有回報，稍後可再開一次此 Modal 重新查詢同一 task。');
        return;
      }
      setTimeout(poll, 1_000);
    };
    setTimeout(poll, 1_000);
  };

  // --- CRUD 操作邏輯 ---
  const handleToggleActive = async (device) => {
    if(!window.confirm(`確定要${device.is_active ? '停用' : '啟用'}設備 ${device.android_id} 嗎？`)) return;
    try {
      await api.updateDevice(device.id, { is_active: !device.is_active });
      fetchDevices();
    } catch(e) { alert('操作失敗'); }
  };

  const handleDeleteDevice = async (device) => {
    if(!window.confirm(`確定要刪除設備 ${device.android_id} 嗎？此操作將清除其所有資料且不可逆！`)) return;
    try {
      await api.deleteDevice(device.id);
      fetchDevices();
    } catch(e) { alert('刪除失敗'); }
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    try {
      await api.updateDevice(editFormData.id, {
        device_model: editFormData.device_model,
        notes: editFormData.notes,
        department_code: editFormData.department_code || null,
        assigned_user_id: editFormData.assigned_user_id ? Number(editFormData.assigned_user_id) : null,
        imei: (editFormData.imei || '').trim() || null,
        serial_number: (editFormData.serial_number || '').trim() || null,
      });
      setShowEditModal(false);
      fetchDevices();
      alert('✅ 設備資訊已更新');
    } catch(e) { alert('更新失敗：' + (e.message || '伺服器錯誤')); }
  };

  // --- 動態品牌選單統計 ---
  const brandOptions = (() => {
    const counts = {};
    let unknownCount = 0;
    allDevices.forEach((d) => {
      const b = (d.device_brand || '').trim();
      if (!b) {
        unknownCount += 1;
      } else {
        counts[b] = (counts[b] || 0) + 1;
      }
    });
    const list = Object.entries(counts)
      .map(([brand, count]) => ({ brand, count }))
      .sort((a, b) => a.brand.localeCompare(b.brand, 'en'));
    return { list, unknownCount };
  })();

  // --- 綜合篩選邏輯 ---
  const filteredDevices = allDevices.filter(device => {
    const q = searchTerm.trim().toLowerCase();
    const matchText = !q ||
                      device.android_id.toLowerCase().includes(q) ||
                      (device.notes && device.notes.toLowerCase().includes(q)) ||
                      (device.device_model && device.device_model.toLowerCase().includes(q)) ||
                      (device.device_brand && device.device_brand.toLowerCase().includes(q)) ||
                      (device.imei && device.imei.toLowerCase().includes(q)) ||
                      (device.serial_number && device.serial_number.toLowerCase().includes(q)) ||
                      (device.current_wifi && device.current_wifi.toLowerCase().includes(q)) ||
                      (device.wifi_bssid && device.wifi_bssid.toLowerCase().includes(q)) ||
                      (device.indoor_floor && device.indoor_floor.toLowerCase().includes(q)) ||
                      (device.indoor_zone && device.indoor_zone.toLowerCase().includes(q)) ||
                      (device.department_code && device.department_code.toLowerCase().includes(q)) ||
                      (device.department_name_zh && device.department_name_zh.toLowerCase().includes(q)) ||
                      ((device.assigned_display_name || device.assigned_username) &&
                        (device.assigned_display_name || device.assigned_username).toLowerCase().includes(q));

    const matchOnline = filterOnline === 'all' ? true :
                        filterOnline === 'online' ? device.is_online : !device.is_online;

    const matchActive = filterActive === 'all' ? true :
                        filterActive === 'active' ? device.is_active : !device.is_active;

    const matchDepartment =
      filterDepartment === 'all' ? true :
      filterDepartment === 'unassigned' ? !device.department_code :
      device.department_code === filterDepartment;

    const matchBrand =
      filterBrand === 'all' ? true :
      filterBrand === 'unknown' ? !device.device_brand :
      device.device_brand === filterBrand;

    return matchText && matchOnline && matchActive && matchDepartment && matchBrand;
  }).sort((a, b) => {
    const notesA = (a.notes || '').toString();
    const notesB = (b.notes || '').toString();
    const notesCmp = notesA.localeCompare(notesB, 'zh-Hant');
    if (notesCmp !== 0) return notesCmp;
    const modelA = (a.device_model || '').toString();
    const modelB = (b.device_model || '').toString();
    return modelA.localeCompare(modelB, 'zh-Hant');
  });

  const isOnline = Boolean(liveDevice ? liveDevice.is_online : selectedDevice?.is_online);
  const btnDisabledClass = !isOnline ? "opacity-50 cursor-not-allowed filter grayscale" : "hover:-translate-y-0.5 shadow-sm";

  // Reset Ready 取自每 10 秒刷新的清單，而不是開啟 Modal 當下的快照
  const resetReady = !!liveDevice?.reset_ready;
  const canResetPassword = isOnline && resetReady && canSecurityOps;
  const resetPasswordBlockedReason =
    !canSecurityOps ? '您的角色／部門未授權鎖屏密碼操作' :
    !isOnline ? '設備離線中' :
    !resetReady ? '尚未就緒：請確認裝置已為 Device Owner，且無密碼時請點「立即同步」，已有密碼時需解鎖一次' : '';

  // 「可否加密送出」同樣取自每 10 秒刷新的清單
  const canSeal = !!liveDevice?.can_seal;
  const canSwitchWifi = isOnline && canSeal && canSecurityOps;
  const switchWifiBlockedReason =
    !canSecurityOps ? '您的角色／部門未授權切換 Wi-Fi' :
    !isOnline ? '設備離線中' :
    !canSeal ? '尚未就緒：等設備下一次回報狀態（最多 5 分鐘，或 App 版本過舊）' : '';

  const filteredHistory = locationHistory.filter((loc) => {
    const locDate = new Date(loc.time).toDateString();
    return !selectedDate || locDate === selectedDate.toDateString();
  })
    .sort((a, b) => new Date(a.time) - new Date(b.time));

  const datePickerRef = useRef(null);

  // 線上與離線統計僅計算啟用中裝置 (is_active)，避免已停用裝置混淆離線數
  const activeDevicesList = allDevices.filter(d => d.is_active);
  const onlineActiveCount = activeDevicesList.filter(d => d.is_online).length;
  const offlineActiveCount = activeDevicesList.filter(d => !d.is_online).length;
  const deactivatedCount = allDevices.length - activeDevicesList.length;

  return (
    <>
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900">裝置狀態總覽</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isSelfScoped
                ? '目前顯示指派給您的裝置（唯讀檢視模式）。'
                : '快速檢視設備連線、所屬部門、Wi-Fi、電量走勢與遠端控制指令。'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            {canEditDevice && (
              <button
                type="button"
                onClick={() => { setApAnchorDraft(null); setShowApAnchorModal(true); }}
                className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-3 py-1 text-xs font-semibold text-indigo-700 transition"
              >
                <Layers className="w-3.5 h-3.5" />
                Wi-Fi AP 樓層設定
              </button>
            )}
            <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
              篩選顯示：{filteredDevices.length} / {allDevices.length}
            </span>
            <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-xs font-semibold text-emerald-700">
              啟用中線上：{onlineActiveCount}
            </span>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 mt-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">線上設備（啟用中）</p>
            <p className="mt-1.5 text-2xl font-bold text-emerald-600">{onlineActiveCount}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">離線設備（不含已停用）</p>
            <p className="mt-1.5 text-2xl font-bold text-slate-700">{offlineActiveCount}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">已啟用</p>
            <p className="mt-1.5 text-2xl font-bold text-indigo-600">{activeDevicesList.length}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">已停用</p>
            <p className="mt-1.5 text-2xl font-bold text-slate-500">{deactivatedCount}</p>
          </div>
        </div>
      </div>

      {/* 篩選與搜尋工具列 */}
      <div className="bg-white p-4 rounded-2xl shadow-sm flex flex-wrap gap-3 items-center border border-slate-200">
        <div className="flex-1 relative min-w-[230px]">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <Search className="h-4 w-4 text-slate-400" />
          </div>
          <input
            type="text"
            className="block w-full pl-9 pr-3 py-2 border border-slate-300 rounded-xl bg-slate-50 focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 focus:outline-none text-sm"
            placeholder="搜尋備註名稱、Android ID、IMEI、序號、品牌、型號、Wi-Fi、樓層、部門..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 font-semibold">部門:</label>
          <select
            value={filterDepartment}
            onChange={e => setFilterDepartment(e.target.value)}
            className="border border-slate-300 rounded-xl bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
          >
            <option value="all">全部部門</option>
            <option value="unassigned">未分配部門</option>
            {departments.map((dept) => (
              <option key={dept.dept_code} value={dept.dept_code}>
                {dept.dept_name_zh || dept.dept_code} ({dept.dept_code})
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 font-semibold">品牌:</label>
          <select
            value={filterBrand}
            onChange={e => setFilterBrand(e.target.value)}
            className="border border-slate-300 rounded-xl bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
          >
            <option value="all">全部品牌</option>
            {brandOptions.list.map(({ brand, count }) => (
              <option key={brand} value={brand}>
                {brand} ({count})
              </option>
            ))}
            {brandOptions.unknownCount > 0 && (
              <option value="unknown">未知品牌 ({brandOptions.unknownCount})</option>
            )}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 font-semibold">連線:</label>
          <select value={filterOnline} onChange={e => setFilterOnline(e.target.value)} className="border border-slate-300 rounded-xl bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none">
            <option value="all">全部顯示</option>
            <option value="online">🟢 僅顯示線上</option>
            <option value="offline">⚪ 僅顯示離線</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-600 font-semibold">啟用:</label>
          <select value={filterActive} onChange={e => setFilterActive(e.target.value)} className="border border-slate-300 rounded-xl bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 focus:outline-none">
            <option value="all">全部顯示</option>
            <option value="active">✅ 僅顯示啟用中</option>
            <option value="inactive">🚫 僅顯示已停用</option>
          </select>
        </div>
      </div>

      {/* 設備列表 */}
      <div className="grid grid-cols-1 gap-3.5">
        {filteredDevices.map(device => (
          <div
            key={device.id}
            className={`bg-white p-4 rounded-2xl shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-slate-200 border-l-4 transition duration-200 ease-out ${device.is_active ? 'border-l-indigo-500 hover:shadow-md' : 'border-l-red-500 opacity-90 hover:shadow-md'
              }`}
          >
            <div className="flex items-center gap-3 min-w-0 w-full lg:w-[44%]">
              <span className={`inline-flex h-3.5 w-3.5 rounded-full shrink-0 ${device.is_online ? 'bg-emerald-500 shadow-[0_0_8px_rgba(34,197,94,0.35)]' : 'bg-slate-300'}`} title={device.is_online ? '上線中' : '離線'} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <span className="truncate">{device.notes || '未命名'}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${device.is_active ? 'bg-indigo-100 text-indigo-700' : 'bg-red-100 text-red-700'}`}>
                    {device.is_active ? '啟用中' : '已停用'}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${device.is_online ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                    {device.is_online ? '線上' : '離線'}
                  </span>
                  <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold border ${
                    device.department_code
                      ? 'bg-sky-50 text-sky-700 border-sky-200'
                      : 'bg-slate-50 text-slate-500 border-slate-200'
                  }`}>
                    <Building2 className="w-3 h-3" />
                    {device.department_name_zh || device.department_code || '未分配部門'}
                  </span>
                  {(device.assigned_display_name || device.assigned_username) && (
                    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold border bg-violet-50 text-violet-700 border-violet-200">
                      <User className="w-3 h-3" />
                      {device.assigned_display_name || device.assigned_username}
                    </span>
                  )}
                  {device.device_brand && (
                    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold border bg-amber-50 text-amber-800 border-amber-200">
                      <Tag className="w-3 h-3" />
                      {device.device_brand}
                    </span>
                  )}
                  {(device.indoor_floor || device.wifi_bssid) && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold border ${
                        device.indoor_floor
                          ? 'bg-teal-50 text-teal-700 border-teal-200'
                          : 'bg-slate-50 text-slate-600 border-slate-200'
                      }`}
                      title={device.wifi_bssid ? `AP BSSID: ${device.wifi_bssid}${device.wifi_rssi !== null && device.wifi_rssi !== undefined ? ` (${device.wifi_rssi} dBm)` : ''}` : ''}
                    >
                      <Layers className="w-3 h-3" />
                      {device.indoor_floor
                        ? `${device.indoor_floor}${device.indoor_zone ? ` · ${device.indoor_zone}` : ''}${device.indoor_elevation_m !== null && device.indoor_elevation_m !== undefined ? ` (${device.indoor_elevation_m}m)` : ''}`
                        : `AP ${device.wifi_bssid.slice(-8)}${device.wifi_rssi !== null && device.wifi_rssi !== undefined ? ` (${device.wifi_rssi}dBm)` : ''}`}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                  <span className="truncate">{device.device_model || '未知設備'}</span>
                  <span className="truncate font-mono">ID: {device.android_id}</span>
                  {device.imei && (
                    <span className="truncate font-mono text-slate-600">IMEI: {device.imei}</span>
                  )}
                  {device.serial_number && (
                    <span className="truncate font-mono text-slate-600">S/N: {device.serial_number}</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0 text-xs text-slate-500 w-full lg:w-[34%]">
              <span className="inline-flex items-center gap-1 text-gray-600">
                <Clock className="w-3.5 h-3.5" />
                {device.last_check_time && !isNaN(new Date(device.last_check_time).getTime())
                  ? new Date(device.last_check_time).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                  : '從未連線'}
              </span>
              <button
                type="button"
                onClick={() => openDeviceDetails(device, 'battery')}
                title={
                  device.is_charging
                    ? `${CHARGING_TYPE_LABELS[device.charging_type] || '充電中'} · 點擊檢視電量走勢圖與離線 Wi-Fi 紀錄`
                    : '檢視電量走勢圖與離線 Wi-Fi 紀錄'
                }
                className={`inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded-full border transition hover:opacity-80 ${
                  device.is_charging
                    ? 'text-amber-800 bg-amber-50 border-amber-300'
                    : device.battery_level !== null && device.battery_level !== undefined && device.battery_level <= 20
                      ? 'text-rose-700 bg-rose-50 border-rose-200'
                      : 'text-emerald-700 bg-emerald-50 border-emerald-200'
                }`}
              >
                {device.is_charging
                  ? <Zap className="w-3.5 h-3.5 text-amber-500 fill-amber-400 animate-pulse" />
                  : <Battery className="w-3.5 h-3.5" />}
                {device.battery_level !== null && device.battery_level !== undefined ? `${device.battery_level}%` : '-'}
                {device.is_charging && (
                  <span className="text-[10px] font-bold">
                    {device.charging_type === 'ac' ? 'AC' : device.charging_type === 'usb' ? 'USB' : device.charging_type === 'wireless' ? '無線' : '充電'}
                  </span>
                )}
                <TrendingUp className="w-3 h-3 opacity-70" />
              </button>
              <span className="inline-flex items-center gap-1 text-gray-600 min-w-0" title="目前連著的 Wi-Fi（最多延遲 5 分鐘）">
                <Wifi className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                <span className="truncate max-w-[120px]">{device.current_wifi || '—'}</span>
              </span>
              <div className="inline-flex items-center gap-1 text-gray-600 font-medium" title="定位來源">
                <Navigation className="w-3.5 h-3.5 text-purple-500" />
                <span>{LOCATION_SOURCE_LABELS[device.location_source] || device.location_source || '—'}</span>
              </div>
              <div className="inline-flex items-center gap-1 text-gray-600" title="裝置開機時間">
                <Power className="w-3.5 h-3.5 text-blue-500" />
                <span>
                  {device.boot_time
                    ? new Date(device.boot_time).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                    : '—'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {canEditDevice && (
                <>
                  <button
                    onClick={() => {
                      setEditFormData({
                        id: device.id,
                        device_model: device.device_model || '',
                        notes: device.notes || '',
                        department_code: device.department_code || '',
                        assigned_user_id: device.assigned_user_id ? String(device.assigned_user_id) : '',
                        imei: device.imei || '',
                        serial_number: device.serial_number || '',
                      });
                      setShowEditModal(true);
                    }}
                    className="p-2 text-slate-600 hover:text-indigo-600 bg-slate-50 hover:bg-indigo-50 rounded-xl transition border border-slate-200 shadow-sm"
                    title="修改資訊與部門"
                  >
                    <Edit className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => handleToggleActive(device)}
                    className={`p-2 rounded-xl transition border ${device.is_active
                      ? 'text-red-500 hover:bg-red-50 border-slate-200'
                      : 'text-green-600 hover:bg-green-50 bg-slate-50 border-slate-200'
                      }`}
                    title={device.is_active ? "停用設備" : "啟用設備"}
                  >
                    {device.is_active ? <ShieldOff className="w-4 h-4" /> : <Shield className="w-4 h-4" />}
                  </button>
                  <button
                    onClick={() => handleDeleteDevice(device)}
                    className="p-2 text-red-500 hover:text-red-700 hover:bg-red-50 bg-slate-50 border border-slate-200 rounded-xl transition"
                    title="刪除設備"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </>
              )}
              <button
                onClick={() => openDeviceDetails(device, 'control')}
                className="text-center bg-indigo-600 hover:bg-indigo-700 text-white font-semibold px-3.5 py-2 rounded-xl text-xs transition shadow-sm active:scale-95"
              >
                遠端控制
              </button>
            </div>
          </div>
        ))}

        {filteredDevices.length === 0 && (
          <div className="text-center text-slate-500 py-10 bg-white rounded-2xl shadow-sm border border-slate-200">
            找不到符合條件的設備
          </div>
        )}
      </div>
    </div>

      {/* ===================== 修改設備資訊 Modal ===================== */}
      {showEditModal && (
        <div className="fixed z-50 inset-0 !mt-0 overflow-y-auto bg-slate-950/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl p-6 border border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 mb-4">修改設備資訊與部門</h3>
            <form onSubmit={handleEditSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">設備顯示名稱 (型號)</label>
                <input required type="text" className="form-input" value={editFormData.device_model} onChange={e => setEditFormData({ ...editFormData, device_model: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">所屬部門</label>
                <select
                  className="form-select mt-1"
                  value={editFormData.department_code || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, department_code: e.target.value })}
                >
                  <option value="">未分配部門</option>
                  {departments.map((dept) => (
                    <option key={dept.dept_code} value={dept.dept_code}>
                      {dept.dept_name_zh || dept.dept_code} ({dept.dept_code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">指派用戶 (系統帳號)</label>
                <select
                  className="form-select mt-1"
                  value={editFormData.assigned_user_id || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, assigned_user_id: e.target.value })}
                >
                  <option value="">未指派用戶</option>
                  {assignableUsers.map((u) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.display_name || u.username}{u.department_code ? ` (${u.department_code})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">IMEI</label>
                  <input
                    type="text"
                    className="form-input font-mono"
                    value={editFormData.imei}
                    onChange={e => setEditFormData({ ...editFormData, imei: e.target.value })}
                    placeholder="手動輸入裝置 IMEI"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">序號 (Serial Number)</label>
                  <input
                    type="text"
                    className="form-input font-mono"
                    value={editFormData.serial_number}
                    onChange={e => setEditFormData({ ...editFormData, serial_number: e.target.value })}
                    placeholder="手動輸入裝置 S/N"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">管理員備註</label>
                <textarea className="form-input" rows="3" value={editFormData.notes} onChange={e => setEditFormData({ ...editFormData, notes: e.target.value })} placeholder="例如: 派發給哪位員工使用..."></textarea>
              </div>
              <div className="flex justify-end gap-2 mt-6">
                <button type="button" onClick={() => setShowEditModal(false)} className="px-4 py-2 border border-slate-200 rounded-2xl text-slate-600 hover:bg-slate-100 transition">取消</button>
                <button type="submit" className="px-4 py-2 bg-indigo-600 text-white rounded-2xl hover:bg-indigo-700 transition">儲存</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===================== 控制中心 Modal ===================== */}
      {selectedDevice && (() => {
        const selectedInstallBranchObj = availableBranches.find((b) => b.branch_name === selectedBranchName);
        const availableInstallVersions = selectedInstallBranchObj?.version_history || [];
        const selectedVersionObj = availableInstallVersions.find(
          (v) => String(v.version_code) === String(selectedInstallVersionCode)
        ) || (availableInstallVersions[0] || null);
        const currentInstalledForSelectedApp = installedApps.find((a) => a.app_id === selectedInstallApp);
        const installedVc = currentInstalledForSelectedApp
          ? (currentInstalledForSelectedApp.current_version_code ?? currentInstalledForSelectedApp.version_code ?? null)
          : null;
        const targetInstallVc = selectedInstallVersionCode
          ? Number(selectedInstallVersionCode)
          : (availableInstallVersions[0]?.version_code ?? null);
        const isDowngradeOrSame = installedVc !== null && targetInstallVc !== null && targetInstallVc <= installedVc;

        const tabBtnClass = (tabKey) =>
          `px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition flex items-center gap-2 whitespace-nowrap ${
            activeDeviceTab === tabKey
              ? 'border-indigo-600 text-indigo-700 bg-indigo-50/60'
              : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`;

        return (
        <>
        <div className="fixed z-50 inset-0 !mt-0 overflow-y-auto bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white rounded-[1.75rem] max-w-5xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh] border border-slate-200">
            {/* Header */}
            <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 px-6 py-4 flex items-center justify-between gap-4 text-white">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Cpu className="w-5 h-5 text-indigo-300 shrink-0" />
                  <h3 className="text-lg sm:text-xl font-bold truncate">
                    {selectedDevice.notes || selectedDevice.device_model || '未命名設備'}
                  </h3>
                  <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                    isOnline
                      ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                      : 'bg-slate-700/60 text-slate-300 border-slate-500/40'
                  }`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'}`} />
                    {isOnline ? '線上' : '離線'}
                  </span>
                  {(liveDevice?.department_code || selectedDevice.department_code) && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
                      <Building2 className="w-3 h-3" />
                      {liveDevice?.department_name_zh || selectedDevice.department_name_zh || liveDevice?.department_code || selectedDevice.department_code}
                    </span>
                  )}
                  {(liveDevice?.assigned_display_name || selectedDevice.assigned_display_name || liveDevice?.assigned_username || selectedDevice.assigned_username) && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-violet-500/20 text-violet-200 border border-violet-400/30">
                      <User className="w-3 h-3" />
                      {liveDevice?.assigned_display_name || selectedDevice.assigned_display_name || liveDevice?.assigned_username || selectedDevice.assigned_username}
                    </span>
                  )}
                </div>
                <p className="text-slate-300 text-xs mt-1 font-mono truncate">
                  {selectedDevice.device_model || '未知型號'} · ID: {selectedDevice.android_id}
                  {(liveDevice?.imei ?? selectedDevice.imei) ? ` · IMEI: ${liveDevice?.imei ?? selectedDevice.imei}` : ''}
                  {(liveDevice?.serial_number ?? selectedDevice.serial_number) ? ` · S/N: ${liveDevice?.serial_number ?? selectedDevice.serial_number}` : ''}
                </p>
              </div>
              <button
                onClick={closeDeviceDetails}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center text-xl leading-none transition shrink-0"
                title="關閉"
              >
                ×
              </button>
            </div>

            {/* 4-KPI Summary Bar */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 px-6 py-3 bg-slate-50 border-b border-slate-200">
              <div className="bg-white px-3.5 py-2.5 rounded-xl border border-slate-200/80 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-slate-500 font-medium">連線狀態</p>
                  <p className={`text-sm font-bold mt-0.5 ${isOnline ? 'text-emerald-600' : 'text-slate-500'}`}>
                    {isOnline ? '即時連線中' : '已離線'}
                  </p>
                </div>
                <span className={`w-2.5 h-2.5 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-slate-300'}`} />
              </div>

              {(() => {
                const liveBat = liveDevice?.battery_level ?? selectedDevice.battery_level;
                const liveChg = liveDevice?.is_charging ?? selectedDevice.is_charging;
                const liveChgType = liveDevice?.charging_type ?? selectedDevice.charging_type;
                return (
                  <div className="bg-white px-3.5 py-2.5 rounded-xl border border-slate-200/80 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-500 font-medium">設備電量</p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className={`text-sm font-bold ${(liveBat ?? 100) > 20 ? 'text-slate-900' : 'text-red-600'}`}>
                          {liveBat ?? '-'}%
                        </span>
                        {liveChg === true && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                            <Zap className="w-3 h-3 text-amber-500 fill-amber-400 animate-pulse" />
                            {CHARGING_TYPE_LABELS[liveChgType] || '充電中'}
                          </span>
                        )}
                        {liveChg === false && (
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500">
                            未充電
                          </span>
                        )}
                      </div>
                    </div>
                    {liveChg
                      ? <Zap className="w-5 h-5 text-amber-500 fill-amber-400 shrink-0" />
                      : <Battery className={`w-5 h-5 shrink-0 ${(liveBat ?? 100) > 20 ? 'text-emerald-500' : 'text-red-500'}`} />}
                  </div>
                );
              })()}

              <div className="bg-white px-3.5 py-2.5 rounded-xl border border-slate-200/80 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-slate-500 font-medium">目前 Wi-Fi / 樓層</p>
                  <p className="text-sm font-bold text-slate-900 mt-0.5 truncate" title={currentWifi || '未知（或未開定位）'}>
                    {currentWifi || '未知'}
                  </p>
                  {(liveDevice?.indoor_floor || liveDevice?.wifi_bssid) && (
                    <p className="text-[11px] text-slate-500 truncate mt-0.5 font-mono">
                      {liveDevice?.indoor_floor
                        ? `${liveDevice.indoor_floor}${liveDevice.indoor_zone ? ` · ${liveDevice.indoor_zone}` : ''}${liveDevice.indoor_elevation_m !== null && liveDevice.indoor_elevation_m !== undefined ? ` (${liveDevice.indoor_elevation_m}m)` : ''}`
                        : `${liveDevice.wifi_bssid}${liveDevice.wifi_rssi !== null && liveDevice.wifi_rssi !== undefined ? ` (${liveDevice.wifi_rssi}dBm)` : ''}`}
                    </p>
                  )}
                </div>
                <Wifi className="w-5 h-5 text-sky-500 shrink-0" />
              </div>

              <div className="bg-white px-3.5 py-2.5 rounded-xl border border-slate-200/80 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-slate-500 font-medium">已安裝 App</p>
                  <p className="text-sm font-bold text-slate-900 mt-0.5">{installedApps.length} 個</p>
                </div>
                <Smartphone className="w-5 h-5 text-indigo-500" />
              </div>
            </div>

            {/* Tab Bar */}
            <div className="flex overflow-x-auto bg-white border-b border-slate-200 px-4 sm:px-6">
              <button type="button" onClick={() => setActiveDeviceTab('control')} className={tabBtnClass('control')}>
                <Cpu className="w-4 h-4" />
                <span>控制與部署</span>
              </button>
              <button type="button" onClick={() => setActiveDeviceTab('apps')} className={tabBtnClass('apps')}>
                <Smartphone className="w-4 h-4" />
                <span>已安裝 App & Config</span>
                <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-mono">
                  {installedApps.length}
                </span>
              </button>
              <button type="button" onClick={() => setActiveDeviceTab('history')} className={tabBtnClass('history')}>
                <Clock className="w-4 h-4" />
                <span>指令紀錄</span>
                {pendingCommands.length > 0 ? (
                  <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-mono">
                    {pendingCommands.length} 待補
                  </span>
                ) : (
                  <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-mono">
                    {commandHistory.length}
                  </span>
                )}
              </button>
              <button type="button" onClick={() => setActiveDeviceTab('location')} className={tabBtnClass('location')}>
                <MapPin className="w-4 h-4" />
                <span>定位軌跡</span>
              </button>
              <button type="button" onClick={() => setActiveDeviceTab('indoor')} className={tabBtnClass('indoor')}>
                <Layers className="w-4 h-4" />
                <span>室內定位</span>
              </button>
              <button type="button" onClick={() => setActiveDeviceTab('battery')} className={tabBtnClass('battery')}>
                <TrendingUp className="w-4 h-4" />
                <span>電量走勢</span>
              </button>
            </div>

            {/* Tab Content Area */}
            <div className="p-5 sm:p-6 overflow-y-auto flex-1 bg-slate-50/80 space-y-5">
              {/* ===== TAB 1: 控制與部署 ===== */}
              {activeDeviceTab === 'control' && (
                !canScreenControl && !canControlDevice && !canSecurityOps ? (
                  <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-600 shadow-sm">
                    您目前為裝置唯讀權限，可切換至「已安裝 App & Config」、「指令紀錄」、「定位軌跡」、「室內定位」或「電量走勢」分頁查看設備資訊。
                  </div>
                ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  {/* 左側：遠端控制面板 */}
                  <div className="lg:col-span-7 space-y-4">
                    {/* 螢幕遠端控制焦點卡片 */}
                    {canScreenControl && (
                    <div className="bg-gradient-to-r from-purple-600 to-indigo-600 rounded-2xl p-5 text-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div>
                        <h4 className="font-bold text-base flex items-center gap-2">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                          </svg>
                          螢幕遠端控制
                        </h4>
                        <p className="text-xs text-indigo-100 mt-1">
                          即時檢視畫面並遠端操作觸控、按鍵與文字輸入
                        </p>
                      </div>
                      <button
                        disabled={!isOnline}
                        onClick={() => setShowScreenControl(true)}
                        className={`shrink-0 px-4 py-2.5 rounded-xl font-semibold text-sm bg-white text-indigo-700 shadow transition ${
                          isOnline ? 'hover:bg-indigo-50' : 'opacity-50 cursor-not-allowed'
                        }`}
                      >
                        {isOnline ? '啟動螢幕控制' : '設備離線中'}
                      </button>
                    </div>
                    )}

                    {/* 系統與裝置控制 + 診斷與同步工具 */}
                    {(canControlDevice || canSecurityOps) && (
                    <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-5">
                      <div className="flex justify-between items-center border-b border-slate-100 pb-2.5">
                        <h4 className="font-bold text-slate-800 text-sm">遠端指令 (MDM 控制)</h4>
                        {!isOnline && (
                          <span className="text-xs text-red-600 font-semibold bg-red-50 border border-red-200 px-2.5 py-0.5 rounded-full">
                            設備離線中，即時指令已停用
                          </span>
                        )}
                      </div>

                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2.5">
                          系統與安全控制
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          {canControlDevice && (
                          <button disabled={!isOnline} onClick={() => handleRemoteCommand('DC_restart')} className={`bg-red-50 text-red-700 hover:bg-red-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-red-200 transition ${btnDisabledClass}`}>
                            <RotateCcw className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">重啟裝置</span>
                          </button>
                          )}

                          <div className="flex flex-col items-stretch">
                            <button
                              disabled={!canResetPassword}
                              title={resetPasswordBlockedReason}
                              onClick={() => {
                                setLockPasswordMode('set');
                                setNewLockPassword('');
                                setConfirmLockPassword('');
                                setShowResetPassword(true);
                              }}
                              className={`bg-purple-50 text-purple-700 hover:bg-purple-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-purple-200 transition ${!canResetPassword ? 'opacity-50 cursor-not-allowed filter grayscale' : 'hover:-translate-y-0.5 shadow-sm'}`}
                            >
                              <Lock className="w-5 h-5 mb-1.5" />
                              <span className="text-xs font-semibold">鎖屏密碼管理</span>
                              {isOnline && resetPasswordBlockedReason && (
                                <span className="mt-1 text-[10px] leading-tight text-center text-gray-500">{resetPasswordBlockedReason}</span>
                              )}
                            </button>
                            {isOnline && canSecurityOps && !resetReady && (
                              <button
                                type="button"
                                onClick={() => requestDeviceStatusRefresh(selectedDevice.android_id)}
                                className="mt-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 underline text-center"
                              >
                                立即同步鎖屏就緒狀態
                              </button>
                            )}
                          </div>

                          <button
                            disabled={!canSwitchWifi}
                            title={switchWifiBlockedReason}
                            onClick={openSwitchWifiModal}
                            className={`bg-sky-50 text-sky-700 hover:bg-sky-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-sky-200 transition ${!canSwitchWifi ? 'opacity-50 cursor-not-allowed filter grayscale' : 'hover:-translate-y-0.5 shadow-sm'}`}
                          >
                            <Wifi className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">切換 Wi-Fi</span>
                            {isOnline && switchWifiBlockedReason && (
                              <span className="mt-1 text-[10px] leading-tight text-center text-gray-500">{switchWifiBlockedReason}</span>
                            )}
                          </button>

                          {canControlDevice && (
                          <button
                            disabled={!isOnline}
                            onClick={() => handleRemoteCommand('DC_emergency_release', { secret: "5HVQIGH2zJHr6FTFnBoUEzzZi52ZU2dM" })}
                            className={`bg-orange-50 text-orange-700 hover:bg-orange-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-orange-200 transition ${btnDisabledClass}`}
                          >
                            <ShieldOff className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">緊急解除鎖定</span>
                          </button>
                          )}
                        </div>
                      </div>

                      {canControlDevice && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2.5">
                          診斷、查詢與同步
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                          <button
                            disabled={!isOnline}
                            onClick={openGetAppData}
                            className={`bg-teal-50 text-teal-700 hover:bg-teal-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-teal-200 transition ${btnDisabledClass}`}
                          >
                            <Database className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">查詢 App 資料</span>
                          </button>

                          <button disabled={!isOnline} onClick={() => handleRemoteCommand('sync_apps')} className={`bg-blue-50 text-blue-700 hover:bg-blue-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-blue-200 transition ${btnDisabledClass}`}>
                            <DownloadCloud className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">同步清單</span>
                          </button>

                          <button disabled={!isOnline} onClick={() => handleRemoteCommand('fetch_logs')} className={`bg-slate-50 text-slate-700 hover:bg-slate-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-slate-200 transition ${btnDisabledClass}`}>
                            <SettingsIcon className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">提取 Log</span>
                          </button>

                          <button disabled={!isOnline} onClick={() => handleRemoteCommand('DC_play_sound')} className={`bg-amber-50 text-amber-700 hover:bg-amber-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-amber-200 transition ${btnDisabledClass}`}>
                            <Volume2 className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">播放聲音</span>
                          </button>

                          <button disabled={!isOnline} onClick={() => handleRemoteCommand('DC_stop_sound')} className={`bg-emerald-50 text-emerald-700 hover:bg-emerald-100 p-3.5 rounded-2xl flex flex-col items-center justify-center border border-emerald-200 transition ${btnDisabledClass}`}>
                            <VolumeX className="w-5 h-5 mb-1.5" />
                            <span className="text-xs font-semibold">停止聲音</span>
                          </button>
                        </div>
                      </div>
                      )}
                    </div>
                    )}
                  </div>

                  {/* 右側：推送並安裝應用程式（支援指定版本） */}
                  {canControlDevice && (
                  <div className="lg:col-span-5 bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                      <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                        <DownloadCloud className="w-4 h-4 text-indigo-600" />
                        推送並安裝應用程式
                      </h4>
                      {installedVc !== null && (
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                          裝置目前 v{installedVc}
                        </span>
                      )}
                    </div>

                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">1. 選擇應用程式</label>
                        <select
                          disabled={!isOnline}
                          value={selectedInstallApp}
                          onChange={(e) => setSelectedInstallApp(e.target.value)}
                          className={`w-full border border-slate-300 rounded-xl p-2.5 text-sm bg-slate-50 focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 ${!isOnline && 'opacity-50 cursor-not-allowed'}`}
                        >
                          {storeApps.map((app) => (
                            <option key={app.app_id} value={app.app_id}>
                              {app.name} ({app.app_id})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">2. 選擇分支 (Branch)</label>
                        <select
                          disabled={!isOnline || availableBranches.length === 0}
                          value={selectedBranchName}
                          onChange={(e) => {
                            setSelectedBranchName(e.target.value);
                            setSelectedInstallVersionCode('');
                          }}
                          className={`w-full border border-slate-300 rounded-xl p-2.5 text-sm bg-slate-50 focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 ${(!isOnline || availableBranches.length === 0) && 'opacity-50 cursor-not-allowed'}`}
                        >
                          <option value="">請選擇分支...</option>
                          {availableBranches.map((b) => (
                            <option key={b.branch_name} value={b.branch_name}>
                              {b.branch_name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">3. 選擇推送版本</label>
                        <select
                          disabled={!isOnline || !selectedBranchName || availableInstallVersions.length === 0}
                          value={selectedInstallVersionCode}
                          onChange={(e) => setSelectedInstallVersionCode(e.target.value)}
                          className={`w-full border border-slate-300 rounded-xl p-2.5 text-sm bg-slate-50 focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 ${(!isOnline || !selectedBranchName || availableInstallVersions.length === 0) && 'opacity-50 cursor-not-allowed'}`}
                        >
                          <option value="">
                            最新版本（自動選擇{availableInstallVersions[0] ? ` · v${availableInstallVersions[0].version_name} / code ${availableInstallVersions[0].version_code}` : ''}）
                          </option>
                          {availableInstallVersions.map((v, idx) => {
                            const tags = [];
                            if (idx === 0) tags.push('最新');
                            if (v.is_scheduled_pending) tags.push('定時排程中');
                            if (installedVc === v.version_code) tags.push('目前已安裝');
                            const suffix = tags.length > 0 ? ` [${tags.join(' · ')}]` : '';
                            return (
                              <option key={v.version_code} value={String(v.version_code)}>
                                v{v.version_name} (code {v.version_code}){suffix}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      {selectedVersionObj && (
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800">
                              將派發：v{selectedVersionObj.version_name} (code {selectedVersionObj.version_code})
                            </span>
                            {selectedVersionObj.created_at && (
                              <span className="text-[11px] text-slate-400">
                                {new Date(selectedVersionObj.created_at).toLocaleDateString('zh-HK')}
                              </span>
                            )}
                          </div>
                          {selectedVersionObj.release_notes && (
                            <p className="text-[11px] text-slate-600 whitespace-pre-wrap line-clamp-3">
                              {selectedVersionObj.release_notes}
                            </p>
                          )}
                        </div>
                      )}

                      {isDowngradeOrSame && (
                        <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-800">
                          ⚠️ 裝置目前已安裝 <b>v{installedVc}</b>，選擇版本 <b>v{targetInstallVc}</b> 不高於目前版本。Android 不允許直接降版或同版覆蓋，若需安裝舊版請先到「已安裝 App & Config」分頁卸載。
                        </div>
                      )}

                      <button
                        disabled={!isOnline || !selectedBranchName}
                        onClick={() => {
                          const extraData = {
                            target_app: selectedInstallApp,
                            branch_name: selectedBranchName,
                          };
                          if (selectedInstallVersionCode) {
                            extraData.version_code = Number(selectedInstallVersionCode);
                          }
                          handleRemoteCommand('AC_app_install', extraData);
                        }}
                        className={`w-full bg-indigo-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold hover:bg-indigo-700 transition shadow-sm ${btnDisabledClass} disabled:opacity-50 disabled:cursor-not-allowed`}
                      >
                        {selectedInstallVersionCode
                          ? `派發安裝指定版本 (code ${selectedInstallVersionCode})`
                          : '派發安裝最新版本'}
                      </button>
                    </div>
                  </div>
                  )}
                </div>
                )
              )}

              {/* ===== TAB 2: 已安裝 App & Config ===== */}
              {activeDeviceTab === 'apps' && (
                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
                  <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-2.5">
                    <h4 className="font-bold text-slate-800 flex items-center gap-2">
                      <Smartphone className="w-4 h-4 text-indigo-600" />
                      已安裝的企業應用程式
                    </h4>
                    <span className="text-xs text-slate-500">共 {installedApps.length} 個</span>
                  </div>
                  {loadingDetails ? (
                    <p className="text-gray-500 text-sm">同步中...</p>
                  ) : (
                    <div className="space-y-3">
                      {installedApps.length > 0 ? installedApps.map((app) => (
                        <div key={app.app_id} className="flex flex-col p-4 bg-slate-50/70 rounded-2xl border border-slate-200">
                          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                            <div>
                              <div className="font-bold text-slate-900">{app.name}</div>
                              <div className="text-xs text-slate-500 font-mono">{app.app_id}</div>
                            </div>
                            <div className="self-start sm:self-auto">
                              <span className="bg-emerald-100 text-emerald-800 text-xs px-2.5 py-1 rounded-full font-mono border border-emerald-200">
                                v{app.current_version_code || app.version_code}
                              </span>
                            </div>
                          </div>

                          {canControlDevice && (
                          <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-slate-200">
                            <button
                              onClick={() => handleManageConfig(app.app_id)}
                              className="text-xs bg-indigo-100 text-indigo-700 hover:bg-indigo-200 px-3 py-1.5 rounded-lg font-medium transition flex items-center"
                            >
                              ⚙️ Config
                            </button>

                            {app.app_id !== 'com.kowloondairy.mdmapp' && (
                              <button
                                onClick={() => handleRemoteCommand('AC_app_uninstall', { target_app: app.app_id })}
                                className="text-xs bg-red-100 text-red-700 hover:bg-red-200 px-3 py-1.5 rounded-lg font-medium transition flex items-center"
                                title="遠端卸載此 App"
                              >
                                🗑️ 卸載
                              </button>
                            )}
                          </div>
                          )}

                          {/* Config JSON 編輯區塊 */}
                          {editingConfigAppId === app.app_id && (
                            <div className="mt-3 border-t pt-3 border-slate-200">
                              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-2 gap-2">
                                <div className="flex flex-col gap-0.5">
                                  <span className="text-xs font-semibold text-gray-600">編輯 Config (JSON格式):</span>
                                  <span className="text-[11px] text-slate-500">
                                    最後同步：{currentConfigUpdatedAt
                                      ? new Date(currentConfigUpdatedAt).toLocaleString('zh-HK', { hour12: false })
                                      : '尚未同步'}
                                  </span>
                                </div>
                                <div className="flex gap-2 w-full sm:w-auto">
                                  <button
                                    onClick={() => { setEditingConfigAppId(null); setCurrentConfigUpdatedAt(null); setPendingUpdatedAt(null); }}
                                    className="flex-1 sm:flex-none text-xs px-3 py-1.5 border rounded-lg hover:bg-gray-100"
                                  >
                                    取消
                                  </button>
                                  <button
                                    onClick={handleSaveAndPushConfig}
                                    className="flex-1 sm:flex-none text-xs bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700"
                                  >
                                    儲存並推播
                                  </button>
                                </div>
                              </div>

                              {pendingUpdatedAt && pendingUpdatedAt !== currentConfigUpdatedAt && (
                                <div className="mb-2 flex items-center justify-between gap-2 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg p-2">
                                  <span>
                                    設備已於 {new Date(pendingUpdatedAt).toLocaleString('zh-HK', { hour12: false })} 回推新設定，textarea 內的內容可能已過時。
                                  </span>
                                  <button
                                    onClick={reloadCurrentConfig}
                                    className="shrink-0 px-2 py-1 bg-amber-600 text-white rounded hover:bg-amber-700"
                                  >
                                    重新載入
                                  </button>
                                </div>
                              )}

                              {/* MDMApp 專用：Pro / Dev Domain 快捷鈕 + 視覺化政策設定 */}
                              {app.app_id === MDM_APP_ID && (() => {
                                const active = currentDomainPreset();
                                const cfg = parseConfigJson();
                                const policyMode = ['blacklist', 'whitelist'].includes((cfg.app_policy_mode || '').toLowerCase())
                                  ? cfg.app_policy_mode.toLowerCase()
                                  : 'none';
                                const policyAction = (cfg.app_policy_action || '').toLowerCase() === 'uninstall' ? 'uninstall' : 'hide';
                                const activeListKey = policyMode === 'whitelist' ? 'app_whitelist' : 'app_blacklist';
                                const pkgList = Array.isArray(cfg[activeListKey]) ? cfg[activeListKey] : [];

                                const base = "text-xs px-3 py-1 rounded-full border transition";
                                const activeCls = "bg-indigo-600 text-white border-indigo-600";
                                const idleCls = "bg-white text-slate-700 border-slate-300 hover:bg-slate-50";

                                const boolToggles = [
                                  { key: 'allow_status_bar', label: '允許狀態列下拉', defaultVal: false },
                                  { key: 'allow_wifi_config', label: '允許修改 Wi-Fi 設定', defaultVal: false },
                                  { key: 'allow_mobile_config', label: '允許修改行動網路', defaultVal: false },
                                  { key: 'gps_enabled', label: 'GPS 定位啟用', defaultVal: true },
                                  { key: 'allow_change_date_time', label: '允許更改日期與時間（含 MDMApp 內修改）', defaultVal: false },
                                  { key: 'google_play_protect_enabled', label: 'Google Play Protect 防護開關', defaultVal: true },
                                ];

                                return (
                                  <div className="space-y-3 mb-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-xs text-slate-500">環境：</span>
                                      <button
                                        type="button"
                                        onClick={() => applyDomainPreset('pro')}
                                        className={`${base} ${active === 'pro' ? activeCls : idleCls}`}
                                        title={`${DOMAIN_PRESETS.pro.api_domain} / ${DOMAIN_PRESETS.pro.ws_domain}`}
                                      >
                                        Pro（正式）
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => applyDomainPreset('dev')}
                                        className={`${base} ${active === 'dev' ? activeCls : idleCls}`}
                                        title={`${DOMAIN_PRESETS.dev.api_domain} / ${DOMAIN_PRESETS.dev.ws_domain}`}
                                      >
                                        Dev（開發）
                                      </button>
                                      {active === null && (
                                        <span className="text-[11px] text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                          自訂 Domain
                                        </span>
                                      )}
                                    </div>

                                    {/* 系統權限與安全開關 */}
                                    <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2.5">
                                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                                        <ShieldCheck className="w-4 h-4 text-indigo-600" />
                                        系統控制與安全設定
                                      </div>
                                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                        {boolToggles.map((item) => {
                                          const checked = typeof cfg[item.key] === 'boolean' ? cfg[item.key] : item.defaultVal;
                                          return (
                                            <label
                                              key={item.key}
                                              className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-slate-100/70 cursor-pointer text-xs"
                                            >
                                              <span className="text-slate-700 font-medium">{item.label}</span>
                                              <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={(e) => patchConfigJson({ [item.key]: e.target.checked })}
                                                className="h-4 w-4 accent-indigo-600 rounded"
                                              />
                                            </label>
                                          );
                                        })}
                                      </div>
                                    </div>

                                    {/* Google Play 商店與應用程式黑/白名單政策 */}
                                    <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-3">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                                          <Store className="w-4 h-4 text-emerald-600" />
                                          Google Play 商店與應用程式管控政策
                                        </div>
                                        <label className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer text-xs">
                                          <input
                                            type="checkbox"
                                            checked={Boolean(cfg.hide_play_store)}
                                            onChange={(e) => patchConfigJson({ hide_play_store: e.target.checked })}
                                            className="h-3.5 w-3.5 accent-indigo-600 rounded"
                                          />
                                          <span className="font-medium text-slate-700">隱藏 Google Play 商店（僅用企業商城）</span>
                                        </label>
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <span className="text-slate-500 font-medium">管控模式：</span>
                                        {[
                                          { value: 'none', label: '無限制' },
                                          { value: 'blacklist', label: '黑名單（禁止指定 App）' },
                                          { value: 'whitelist', label: '白名單（僅核准 App + 企業商城）' },
                                        ].map((m) => (
                                          <button
                                            key={m.value}
                                            type="button"
                                            onClick={() => patchConfigJson({ app_policy_mode: m.value })}
                                            className={`px-3 py-1 rounded-full border font-medium transition ${
                                              policyMode === m.value ? activeCls : idleCls
                                            }`}
                                          >
                                            {m.label}
                                          </button>
                                        ))}
                                      </div>

                                      {policyMode !== 'none' && (
                                        <div className="space-y-2.5 pt-2 border-t border-slate-100">
                                          <div className="flex flex-wrap items-center gap-2 text-xs">
                                            <span className="text-slate-500 font-medium">違規處置：</span>
                                            {[
                                              { value: 'hide', label: '隱藏並停用（不移除資料）' },
                                              { value: 'uninstall', label: '自動靜默卸載' },
                                            ].map((act) => (
                                              <button
                                                key={act.value}
                                                type="button"
                                                onClick={() => patchConfigJson({ app_policy_action: act.value })}
                                                className={`px-3 py-1 rounded-full border font-medium transition ${
                                                  policyAction === act.value
                                                    ? 'bg-rose-600 text-white border-rose-600'
                                                    : idleCls
                                                }`}
                                              >
                                                {act.label}
                                              </button>
                                            ))}
                                          </div>

                                          <div className="flex flex-wrap gap-2">
                                            <input
                                              type="text"
                                              value={newPkgInput}
                                              onChange={(e) => setNewPkgInput(e.target.value)}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                  e.preventDefault();
                                                  addPolicyPackage(activeListKey, newPkgInput);
                                                }
                                              }}
                                              placeholder={
                                                policyMode === 'blacklist'
                                                  ? '輸入要封鎖的 Package ID（例如 com.google.android.youtube）'
                                                  : '輸入額外核准的 Package ID（企業商城 App 會自動包含）'
                                              }
                                              className="flex-1 min-w-[220px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                            />
                                            <button
                                              type="button"
                                              onClick={() => addPolicyPackage(activeListKey, newPkgInput)}
                                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-medium"
                                            >
                                              <Plus className="w-3.5 h-3.5" /> 新增套件
                                            </button>
                                          </div>

                                          {/* 快捷加入按鈕 */}
                                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                            <span className="text-slate-500">
                                              {policyMode === 'blacklist' ? '常用封鎖：' : '快速加入企業商城 App：'}
                                            </span>
                                            {(policyMode === 'blacklist'
                                              ? COMMON_POLICY_PACKAGES
                                              : storeApps.map((sa) => ({ pkg: sa.app_id, label: sa.name || sa.app_id }))
                                            ).map((item) => (
                                              <button
                                                key={item.pkg}
                                                type="button"
                                                onClick={() => addPolicyPackage(activeListKey, item.pkg)}
                                                className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-200 text-slate-700"
                                                title={item.pkg}
                                              >
                                                + {item.label}
                                              </button>
                                            ))}
                                          </div>

                                          {/* 目前清單 */}
                                          <div className="flex flex-wrap gap-1.5">
                                            {pkgList.length === 0 ? (
                                              <span className="text-[11px] text-slate-400 italic">
                                                {policyMode === 'blacklist'
                                                  ? '尚未加入任何黑名單套件'
                                                  : '尚未額外指定套件（系統程式、MDMApp 及企業商城 App 已自動核准）'}
                                              </span>
                                            ) : (
                                              pkgList.map((pkg) => (
                                                <span
                                                  key={pkg}
                                                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono border ${
                                                    policyMode === 'blacklist'
                                                      ? 'bg-rose-50 text-rose-800 border-rose-200'
                                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                                  }`}
                                                >
                                                  {policyMode === 'blacklist' && <Ban className="w-3 h-3" />}
                                                  {pkg}
                                                  <button
                                                    type="button"
                                                    onClick={() => removePolicyPackage(activeListKey, pkg)}
                                                    className="hover:opacity-70"
                                                    title="移除"
                                                  >
                                                    <X className="w-3 h-3" />
                                                  </button>
                                                </span>
                                              ))
                                            )}
                                          </div>

                                          <p className="text-[11px] text-slate-500 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200/80">
                                            {policyMode === 'whitelist'
                                              ? '白名單模式會自動放行系統程式、MDMApp 與所有後台企業商城上架 App，其餘新增第三方 App 會被立即隱藏或卸載；若要限制使用者不得瀏覽 Play 商店，請同時勾選「隱藏 Google Play 商店」。'
                                              : '黑名單模式會在設定推送及偵測到新安裝時，自動隱藏或卸載黑名單內的 App（系統防護會保留 MDMApp 本身）。'}
                                          </p>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                );
                              })()}
                              <textarea
                                className="w-full h-36 bg-slate-900 text-emerald-400 font-mono text-xs p-3 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                value={currentConfigText}
                                onChange={(e) => setCurrentConfigText(e.target.value)}
                              />
                            </div>
                          )}
                        </div>
                      )) : (
                        <div className="text-center py-8 text-gray-400 border-2 border-dashed rounded-2xl">
                          此設備尚未安裝任何被控端 App
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* ===== TAB 3: 指令執行紀錄 ===== */}
              {activeDeviceTab === 'history' && (
                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4 border-b border-slate-100 pb-2.5">
                    <div className="flex items-center gap-2">
                      <h4 className="font-bold text-slate-800 flex items-center">
                        <Clock className="w-5 h-5 mr-2 text-indigo-500" /> 指令執行紀錄
                      </h4>
                      <span className="text-xs text-slate-500">({commandHistory.length} 筆)</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={commandFilterAction}
                        onChange={(e) => setCommandFilterAction(e.target.value)}
                        className="border border-gray-300 rounded-lg px-2 py-1 text-xs focus:ring-indigo-500"
                      >
                        <option value="">全部指令</option>
                        {commandActions.map((act) => (
                          <option key={act} value={act}>{act}</option>
                        ))}
                      </select>

                      <label className="inline-flex items-center gap-1 text-xs text-gray-600 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={excludeInputCommands}
                          onChange={(e) => setExcludeInputCommands(e.target.checked)}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        隱藏遠端觸控/按鍵
                      </label>

                      <button
                        type="button"
                        onClick={() => fetchCommandHistory(selectedDevice.android_id)}
                        disabled={loadingCommandHistory}
                        className="inline-flex items-center gap-1 text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded-lg border border-slate-300 transition disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingCommandHistory ? 'animate-spin' : ''}`} />
                        重新整理
                      </button>
                    </div>
                  </div>

                  {pendingCommands.length > 0 && (
                    <div className="mb-3 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900">
                      <div className="font-semibold mb-1">
                        待補派 / 等待裝置 ACK 佇列 ({pendingCommands.length} 筆)
                      </div>
                      <div className="space-y-1">
                        {pendingCommands.map((p) => (
                          <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 bg-white/70 px-2 py-1 rounded border border-amber-200/80">
                            <span className="font-mono font-medium">
                              {p.action}{p.target_app ? ` · ${p.target_app}` : ''}
                            </span>
                            <span className="text-[11px] text-amber-700 font-mono">
                              {p.task_id} · {p.created_at ? new Date(p.created_at).toLocaleString('zh-HK', { hour12: false }) : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {loadingCommandHistory && commandHistory.length === 0 ? (
                    <p className="text-gray-500 text-sm">載入指令紀錄中...</p>
                  ) : commandHistory.length === 0 ? (
                    <div className="text-center py-8 text-gray-400 border-2 border-dashed rounded-2xl text-sm">
                      尚無指令執行紀錄
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
                      {commandHistory.map((item) => {
                        const rd = item.result_data && typeof item.result_data === 'object' ? item.result_data : null;
                        const targetApp = rd?.target_app || rd?.command_payload?.target_app;
                        const summary = rd?.msg || rd?.message || rd?.reason;
                        const isExpanded = expandedCommandId === item.id;
                        return (
                          <div key={item.id} className="border border-slate-200 rounded-xl bg-slate-50/70">
                            <button
                              type="button"
                              onClick={() => setExpandedCommandId(isExpanded ? null : item.id)}
                              className="w-full text-left px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 hover:bg-slate-100/70 transition rounded-xl"
                            >
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${getCommandStatusBadgeClass(item.status)}`}>
                                    {item.status || 'unknown'}
                                  </span>
                                  <span className="font-mono text-xs font-bold text-gray-800">{item.action}</span>
                                  {targetApp && (
                                    <span className="text-[11px] text-slate-600 font-mono truncate">{targetApp}</span>
                                  )}
                                </div>
                                {summary && (
                                  <div className="text-xs text-gray-600 mt-0.5 truncate">{summary}</div>
                                )}
                              </div>
                              <div className="text-[11px] text-gray-500 font-mono shrink-0 sm:text-right">
                                <div>{item.created_at ? new Date(item.created_at).toLocaleString('zh-HK', { hour12: false }) : ''}</div>
                                <div className="text-[10px] text-gray-400">{item.task_id}</div>
                              </div>
                            </button>
                            {isExpanded && (
                              <div className="px-3 pb-2.5 pt-1 border-t border-slate-200">
                                <pre className="bg-slate-900 text-slate-100 text-[11px] p-2.5 rounded-lg overflow-x-auto whitespace-pre-wrap break-all">
{JSON.stringify(item.result_data, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ===== TAB 4: 定位軌跡 ===== */}
              {activeDeviceTab === 'location' && (
                <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 border-b border-slate-100 pb-3">
                    <h4 className="font-bold text-slate-800 flex items-center gap-2">
                      <History className="w-5 h-5 text-indigo-500" /> 歷史座標軌跡
                    </h4>
                    <div className="flex items-center gap-2">
                      <DatePicker
                        ref={datePickerRef}
                        selected={selectedDate}
                        onChange={(date) => setSelectedDate(date || null)}
                        dateFormat="yyyy-MM-dd"
                        placeholderText="依日期查詢軌跡"
                        className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                        shouldCloseOnSelect={true}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            const parsedDate = new Date(e.target.value);
                            if (!isNaN(parsedDate.getTime())) {
                              setSelectedDate(parsedDate);
                            }
                            if (datePickerRef.current) datePickerRef.current.setOpen(false);
                            e.target.blur();
                          }
                        }}
                      />
                      {selectedDate && (
                        <button
                          type="button"
                          onClick={() => setSelectedDate(null)}
                          className="text-xs px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600"
                        >
                          顯示最新
                        </button>
                      )}
                    </div>
                  </div>

                  {loadingDetails ? (
                    <p className="text-gray-500 text-sm">讀取中...</p>
                  ) : selectedDate && filteredHistory.length === 0 ? (
                    <div className="flex h-72 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50 text-slate-500">
                      <p className="text-sm font-medium">該日期尚無 GPS 軌跡</p>
                      <p className="mt-1 text-xs">請選擇其他有資料的日期，或點擊「顯示最新」。</p>
                    </div>
                  ) : (
                    <div className="rounded-2xl overflow-hidden border border-slate-200 h-[520px]">
                      <LocationMap locationHistory={filteredHistory} selectedDate={selectedDate} />
                    </div>
                  )}
                </div>
              )}

              {/* ===== TAB 5: 室內定位 ===== */}
              {activeDeviceTab === 'indoor' && (
                <DeviceIndoorTab
                  androidId={selectedDevice.android_id}
                  liveDevice={liveDevice || selectedDevice}
                  onQuickTagAp={(ap, existingAnchor) => {
                    setApAnchorDraft(
                      existingAnchor || { bssid: ap.bssid, ssid: ap.ssid || '' }
                    );
                    setShowApAnchorModal(true);
                  }}
                />
              )}

              {/* ===== TAB 6: 電量走勢 ===== */}
              {activeDeviceTab === 'battery' && (
                <BatteryTrendChart
                  androidId={selectedDevice.android_id}
                  liveDevice={liveDevice || selectedDevice}
                />
              )}
            </div>
          </div>
        </div>

              {/* ===== 跨分頁共用的操作子彈窗（移出 space-y-5 外避免上方白邊） ===== */}
              {showSwitchWifi && (
                <div className="fixed inset-0 z-[70] !mt-0 flex items-center justify-center bg-black/50 px-4">
                  <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
                    <h4 className="font-bold text-gray-800 mb-1">轉 Wi-Fi</h4>
                    <p className="text-xs text-gray-500 mb-3 break-all">
                      設備：{selectedDevice.notes || selectedDevice.device_model} ({selectedDevice.android_id})<br />
                      目前 Wi-Fi：{currentWifi || '未知'}
                    </p>

                    <div className="grid grid-cols-2 gap-2 mb-4">
                      <button
                        type="button"
                        onClick={() => { setSwitchWifiMode('profile'); setAllowSameSsid(false); }}
                        className={`py-2 px-3 rounded-xl text-xs font-semibold border transition ${
                          switchWifiMode === 'profile'
                            ? 'bg-sky-600 text-white border-sky-600'
                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        從 Wi-Fi 列表選取
                      </button>
                      <button
                        type="button"
                        onClick={() => { setSwitchWifiMode('manual'); setAllowSameSsid(false); }}
                        className={`py-2 px-3 rounded-xl text-xs font-semibold border transition ${
                          switchWifiMode === 'manual'
                            ? 'bg-sky-600 text-white border-sky-600'
                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        手動輸入
                      </button>
                    </div>

                    {switchWifiMode === 'profile' ? (
                      <div className="space-y-3">
                        <div>
                          <label className="block text-sm text-gray-700 mb-1" htmlFor="switch-wifi-profile">
                            選擇企業 Wi-Fi 設定檔
                          </label>
                          <select
                            id="switch-wifi-profile"
                            value={selectedWifiProfileId}
                            onChange={(e) => { setSelectedWifiProfileId(e.target.value); setAllowSameSsid(false); }}
                            className="w-full border border-gray-300 rounded-lg p-2 text-sm bg-white focus:ring-sky-500"
                          >
                            <option value="">請選擇 Wi-Fi 設定檔...</option>
                            {wifiProfiles.filter((p) => p.is_active).map((p) => (
                              <option key={p.id} value={String(p.id)}>
                                {p.name} ({p.ssid}) · {p.test_status === 'passed' ? '✅ 已驗證' : p.test_status === 'failed' ? '❌ 測試失敗' : '⚠️ 未測試'}
                              </option>
                            ))}
                          </select>
                          {wifiProfiles.filter((p) => p.is_active).length === 0 && (
                            <p className="text-xs text-amber-700 mt-1.5">
                              目前尚無已儲存的 Wi-Fi 設定檔，請改用「手動輸入」或先至「Wi-Fi 管理」新增。
                            </p>
                          )}
                        </div>
                        {selectedWifiProfile && (
                          <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-xs text-slate-600 space-y-1">
                            <div>SSID：<span className="font-mono font-semibold text-slate-800">{selectedWifiProfile.ssid}</span>（{selectedWifiProfile.security_type === 'OPEN' ? '開放網路' : '已儲存加密密碼'}）</div>
                            {selectedWifiProfile.test_status !== 'passed' && (
                              <div className="text-amber-700">提醒：此設定檔尚未在「Wi-Fi 管理」通過單機測試驗證。</div>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div>
                          <label className="block text-sm text-gray-700 mb-1" htmlFor="switch-wifi-name">Wi-Fi 名稱</label>
                          <input
                            id="switch-wifi-name"
                            type="text"
                            autoComplete="off"
                            autoFocus
                            value={wifiName}
                            onChange={(e) => setWifiName(e.target.value)}
                            className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-sky-500"
                          />
                          {wifiName !== '' && !wifiNameOk && <p className="text-xs text-red-600 mt-1">名稱太長（中文字每個算 3 個字元，上限 32）</p>}
                        </div>
                        <div>
                          <label className="block text-sm text-gray-700 mb-1" htmlFor="switch-wifi-password">Wi-Fi 密碼</label>
                          <input
                            id="switch-wifi-password"
                            type="text"
                            autoComplete="off"
                            maxLength={63}
                            value={wifiPassword}
                            onChange={(e) => setWifiPassword(e.target.value)}
                            className="w-full border border-gray-300 rounded-lg p-2 text-sm font-mono focus:ring-sky-500"
                          />
                          {!wifiPasswordOk && <p className="text-xs text-red-600 mt-1">密碼要 8 到 63 個半形字元</p>}
                        </div>
                      </div>
                    )}

                    {isSameAsCurrentWifi && (
                      <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-900 space-y-1.5">
                        <div>設備目前已經連著「{currentWifi}」。</div>
                        <label className="flex items-start gap-2 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allowSameSsid}
                            onChange={(e) => setAllowSameSsid(e.target.checked)}
                            className="mt-0.5 rounded border-amber-400"
                          />
                          <span>允許原地套用新密碼並重連（必須提供非空密碼；失敗將從裝置加密保險箱還原舊密碼）</span>
                        </label>
                      </div>
                    )}

                    <p className="text-xs text-gray-500 mt-3 leading-relaxed">
                      在新 Wi-Fi 上連不到後台時，裝置約 90 秒後會自動退回上次成功連線的 Wi-Fi 設定。
                    </p>
                    <div className="mt-5 flex justify-end gap-2">
                      <button onClick={closeSwitchWifi} className="px-4 py-2 rounded-lg text-sm border border-gray-300 text-gray-700 hover:bg-gray-50">取消</button>
                      <button
                        disabled={!canSubmitSwitchWifi}
                        onClick={handleSwitchWifi}
                        className="px-4 py-2 rounded-lg text-sm font-medium bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        轉 Wi-Fi
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {showResetPassword && (
                <div className="fixed inset-0 z-[70] !mt-0 flex items-center justify-center bg-black/50 px-4">
                  <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
                    <h4 className="font-bold text-gray-800 mb-1">鎖定畫面密碼管理</h4>
                    <p className="text-xs text-gray-500 mb-4 break-all">
                      設備：{selectedDevice.notes || selectedDevice.device_model} ({selectedDevice.android_id})
                    </p>

                    <div className="grid grid-cols-2 gap-2 mb-4">
                      <button
                        type="button"
                        onClick={() => setLockPasswordMode('set')}
                        className={`py-2 px-3 rounded-xl text-xs font-semibold border transition ${
                          lockPasswordMode === 'set'
                            ? 'bg-purple-600 text-white border-purple-600'
                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        設定 / 重設密碼
                      </button>
                      <button
                        type="button"
                        onClick={() => setLockPasswordMode('clear')}
                        className={`py-2 px-3 rounded-xl text-xs font-semibold border transition ${
                          lockPasswordMode === 'clear'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        取消鎖屏密碼
                      </button>
                    </div>

                    {lockPasswordMode === 'set' ? (
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs font-semibold text-gray-700 mb-1" htmlFor="new-lock-password">
                            新密碼（4 到 8 位數字）
                          </label>
                          <input
                            id="new-lock-password"
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            autoFocus
                            maxLength={8}
                            value={newLockPassword}
                            onChange={(e) => setNewLockPassword(e.target.value.replace(/[^0-9]/g, ''))}
                            className="w-full border border-gray-300 rounded-lg p-2.5 text-lg tracking-widest font-mono focus:ring-purple-500"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-gray-700 mb-1" htmlFor="confirm-lock-password">
                            再次確認新密碼
                          </label>
                          <input
                            id="confirm-lock-password"
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={8}
                            value={confirmLockPassword}
                            onChange={(e) => setConfirmLockPassword(e.target.value.replace(/[^0-9]/g, ''))}
                            className="w-full border border-gray-300 rounded-lg p-2.5 text-lg tracking-widest font-mono focus:ring-purple-500"
                          />
                          {confirmLockPassword && newLockPassword !== confirmLockPassword && (
                            <p className="text-xs text-rose-600 mt-1">兩次輸入的密碼不一致</p>
                          )}
                        </div>
                        <p className="text-xs text-gray-500 leading-relaxed">
                          • 若裝置原本未設鎖屏，將直接設定並立即上鎖。<br />
                          • 系統以裝置 RSA 公鑰加密送出且不留存明文，若遺失可再重設或取消鎖屏（支援 Direct Boot 開機狀態連線救援）。
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-xs text-rose-900 space-y-1.5 leading-relaxed">
                        <p className="font-bold">將會清除平板目前的鎖屏 PIN 碼／密碼：</p>
                        <p>• 執行後裝置將回復為「無密碼／滑動解鎖」狀態（需注意該裝置目前未套用強制密碼長度原則）。</p>
                        <p>• 若忘記密碼或現場人員無法解鎖，只要平板仍在線或重開機連上已知 Wi-Fi，均可透過此操作遠端救援。</p>
                      </div>
                    )}

                    <div className="mt-5 flex justify-end gap-2">
                      <button onClick={closeResetPassword} className="px-4 py-2 rounded-lg text-sm border border-gray-300 text-gray-700 hover:bg-gray-50">
                        取消
                      </button>
                      {lockPasswordMode === 'set' ? (
                        <button
                          disabled={!/^[0-9]{4,8}$/.test(newLockPassword) || newLockPassword !== confirmLockPassword}
                          onClick={handleResetLockScreenPassword}
                          className="px-4 py-2 rounded-lg text-sm font-medium bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          設定 / 重設密碼
                        </button>
                      ) : (
                        <button
                          onClick={handleResetLockScreenPassword}
                          className="px-4 py-2 rounded-lg text-sm font-medium bg-rose-600 text-white hover:bg-rose-700"
                        >
                          確認取消鎖屏
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {showGetAppData && (() => {
                const clientApps = installedApps.filter((a) => a.app_id !== MDM_APP_ID);
                const baseQueries = getDataTarget === MDM_APP_ID
                  ? MDM_SELF_QUERIES
                  : CLIENT_DEFAULT_QUERIES.filter((q) => isSuperuser || !q.superuserOnly);
                const knownValues = new Set(baseQueries.map((q) => q.value));
                const probedExtra = (probedQueriesByApp[getDataTarget] || [])
                  .filter((name) => !knownValues.has(name) && (isSuperuser || name !== 'sql_query'))
                  .map((name) => ({ value: name, label: `${name}（已探測）`, hasArg: true, argPlaceholder: '選填 query_arg' }));
                const customIdx = baseQueries.findIndex((q) => q.value === '__custom__');
                const queries = customIdx >= 0
                  ? [...baseQueries.slice(0, customIdx), ...probedExtra, baseQueries[customIdx]]
                  : [...baseQueries, ...probedExtra];
                const activeQuery = queries.find((q) => q.value === getDataQuery) || queries[0];
                const isSqlMode = activeQuery?.isSql;
                const isCustomMode = activeQuery?.isCustom;
                const sqlData = getDataResult?.dataRow?.result_data;
                const hasSqlTable = sqlData && Array.isArray(sqlData.columns) && Array.isArray(sqlData.rows);

                return (
                  <div className="fixed inset-0 z-[70] !mt-0 flex items-center justify-center bg-black/50 px-4">
                    <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl p-6 max-h-[90vh] overflow-y-auto">
                      <h4 className="font-bold text-gray-800 mb-1">查詢 App 資料 (get_app_data)</h4>
                      <p className="text-xs text-gray-500 mb-4 break-all">
                        設備：{selectedDevice.notes || selectedDevice.device_model} ({selectedDevice.android_id})
                      </p>

                      <label className="block text-sm text-gray-700 mb-1">目標 App（依設備已安裝程式）</label>
                      <div className="flex gap-2">
                        <select
                          value={getDataTarget}
                          onChange={(e) => {
                            const next = e.target.value;
                            setGetDataTarget(next);
                            const nextList = next === MDM_APP_ID
                              ? MDM_SELF_QUERIES
                              : CLIENT_DEFAULT_QUERIES.filter((q) => isSuperuser || !q.superuserOnly);
                            setGetDataQuery(nextList[0]?.value || '');
                            setGetDataArg('');
                            setCustomQueryName('');
                            setGetDataResult(null);
                            setGetDataError(null);
                          }}
                          disabled={getDataBusy || probingQueries}
                          className="flex-1 border border-gray-300 rounded-lg p-2 text-sm focus:ring-teal-500"
                        >
                          <option value={MDM_APP_ID}>MDMApp 自己 ({MDM_APP_ID})</option>
                          {clientApps.map((app) => (
                            <option key={app.app_id} value={app.app_id}>
                              {app.name} ({app.app_id})
                            </option>
                          ))}
                        </select>

                        {getDataTarget !== MDM_APP_ID && (
                          <button
                            type="button"
                            onClick={() => probeAppQueries(getDataTarget)}
                            disabled={getDataBusy || probingQueries}
                            className="shrink-0 px-3 py-2 text-xs rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 disabled:opacity-50"
                            title="呼叫 list_queries 取得該 App 註冊的所有查詢名稱"
                          >
                            {probingQueries ? '探測中…' : '探測可用查詢'}
                          </button>
                        )}
                      </div>

                      <label className="block text-sm text-gray-700 mb-1 mt-3">查詢類型</label>
                      <select
                        value={getDataQuery}
                        onChange={(e) => {
                          setGetDataQuery(e.target.value);
                          setGetDataArg('');
                          setCustomQueryName('');
                          setGetDataResult(null);
                          setGetDataError(null);
                        }}
                        disabled={getDataBusy}
                        className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-teal-500"
                      >
                        {queries.map((q) => (
                          <option key={q.value} value={q.value}>{q.label}</option>
                        ))}
                      </select>

                      {isCustomMode && (
                        <>
                          <label className="block text-sm text-gray-700 mb-1 mt-3">自訂查詢名稱 (query)</label>
                          <input
                            type="text"
                            value={customQueryName}
                            onChange={(e) => setCustomQueryName(e.target.value)}
                            placeholder="例如: unsynced_entries / list_queries"
                            disabled={getDataBusy}
                            className="w-full border border-gray-300 rounded-lg p-2 text-sm font-mono focus:ring-teal-500"
                          />
                        </>
                      )}

                      {isSqlMode ? (
                        <div className="mt-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                            <label className="text-sm text-gray-700">唯讀 SQL 查詢語句 (query_arg)</label>
                            <span className="text-[11px] bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded">
                              僅 Superuser 可用 · 唯讀 SELECT / WITH / PRAGMA · 上限 200 筆 / 180 KB
                            </span>
                          </div>
                          <textarea
                            rows={4}
                            value={getDataArg}
                            onChange={(e) => setGetDataArg(e.target.value)}
                            placeholder={activeQuery.argPlaceholder}
                            disabled={getDataBusy}
                            className="w-full border border-gray-300 rounded-lg p-2 text-xs font-mono bg-slate-50 focus:ring-teal-500"
                          />
                          <div className="flex flex-wrap gap-1.5 mt-1.5">
                            <button
                              type="button"
                              onClick={() => setGetDataArg("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
                              className="text-[11px] px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
                            >
                              所有資料表結構
                            </button>
                            <button
                              type="button"
                              onClick={() => setGetDataArg('SELECT id, lineId, taskName, date, isSynced, oprId FROM time_entries ORDER BY id DESC LIMIT 20')}
                              className="text-[11px] px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
                            >
                              最近 20 筆工時
                            </button>
                            <button
                              type="button"
                              onClick={() => setGetDataArg('SELECT * FROM settings')}
                              className="text-[11px] px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
                            >
                              Room settings 表
                            </button>
                          </div>
                        </div>
                      ) : activeQuery?.hasArg && (
                        <>
                          <label className="block text-sm text-gray-700 mb-1 mt-3">參數 (query_arg)</label>
                          <input
                            type="text"
                            value={getDataArg}
                            onChange={(e) => setGetDataArg(e.target.value)}
                            placeholder={activeQuery.argPlaceholder || ''}
                            disabled={getDataBusy}
                            className="w-full border border-gray-300 rounded-lg p-2 text-sm font-mono focus:ring-teal-500"
                          />
                        </>
                      )}

                      <div className="mt-4 flex justify-end gap-2">
                        <button
                          onClick={closeGetAppData}
                          disabled={getDataBusy}
                          className="px-4 py-2 rounded-lg text-sm border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                          關閉
                        </button>
                        <button
                          onClick={handleGetAppData}
                          disabled={getDataBusy || !getDataQuery}
                          className="px-4 py-2 rounded-lg text-sm font-medium bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50"
                        >
                          {getDataBusy ? '查詢中…' : '送出'}
                        </button>
                      </div>

                      {getDataError && (
                        <div className="mt-4 bg-red-50 border border-red-200 text-red-700 text-xs p-3 rounded-lg">
                          {getDataError}
                        </div>
                      )}
                      {getDataResult && (
                        <div className="mt-4 space-y-3">
                          {getDataResult.statusRow && (
                            <div className={`text-xs p-2 rounded-lg border ${
                              getDataResult.statusRow.result_data?.status === 'completed'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-red-50 border-red-200 text-red-700'
                            }`}>
                              status={getDataResult.statusRow.result_data?.status}
                              {getDataResult.statusRow.result_data?.msg
                                ? ` · ${getDataResult.statusRow.result_data.msg}` : ''}
                            </div>
                          )}
                          {getDataResult.dataRow && (
                            <div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 mb-1">
                                <span>
                                  action={getDataResult.dataRow.action} · task_id={getDataResult.dataRow.task_id} ·
                                  created_at={getDataResult.dataRow.created_at}
                                </span>
                                {hasSqlTable && (
                                  <button
                                    type="button"
                                    onClick={() => setShowSqlRawJson((v) => !v)}
                                    className="px-2 py-0.5 rounded border border-gray-300 bg-gray-50 text-gray-700 hover:bg-gray-100"
                                  >
                                    {showSqlRawJson ? '切換表格檢視' : '切換 JSON 檢視'}
                                  </button>
                                )}
                              </div>

                              {hasSqlTable && !showSqlRawJson ? (
                                <div className="space-y-2">
                                  <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
                                    <span>共 {sqlData.row_count ?? sqlData.rows.length} 筆</span>
                                    {sqlData.truncated && (
                                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                                        結果已截斷 ({sqlData.truncated_reason || 'limit'})
                                      </span>
                                    )}
                                  </div>
                                  <div className="border border-gray-200 rounded-lg max-h-[40vh] overflow-auto">
                                    <table className="min-w-full divide-y divide-gray-200 text-xs">
                                      <thead className="bg-gray-100 sticky top-0">
                                        <tr>
                                          {sqlData.columns.map((col, idx) => (
                                            <th key={idx} className="px-2.5 py-1.5 text-left font-mono font-semibold text-gray-700 whitespace-nowrap">
                                              {col}
                                            </th>
                                          ))}
                                        </tr>
                                      </thead>
                                      <tbody className="bg-white divide-y divide-gray-100 font-mono">
                                        {sqlData.rows.length === 0 ? (
                                          <tr>
                                            <td colSpan={Math.max(sqlData.columns.length, 1)} className="px-3 py-4 text-center text-gray-400">
                                              查無資料 (0 rows)
                                            </td>
                                          </tr>
                                        ) : sqlData.rows.map((row, rIdx) => (
                                          <tr key={rIdx} className="hover:bg-slate-50">
                                            {sqlData.columns.map((_, cIdx) => {
                                              const cell = row[cIdx];
                                              const text = cell === null || cell === undefined
                                                ? 'NULL'
                                                : typeof cell === 'object' ? JSON.stringify(cell) : String(cell);
                                              return (
                                                <td key={cIdx} className="px-2.5 py-1.5 text-gray-800 whitespace-pre-wrap break-all max-w-xs">
                                                  {cell === null || cell === undefined ? <span className="text-gray-400 italic">NULL</span> : text}
                                                </td>
                                              );
                                            })}
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              ) : (
                                <pre className="bg-slate-900 text-slate-100 text-xs p-3 rounded-lg max-h-[40vh] overflow-auto whitespace-pre-wrap break-all">
{JSON.stringify(getDataResult.dataRow.result_data, null, 2)}
                                </pre>
                              )}
                            </div>
                          )}
                          {!getDataResult.dataRow && getDataResult.statusRow?.result_data?.status === 'failed' && (
                            <p className="text-xs text-gray-500">沒有收到資料 row。可能是指令失敗、或 target_app 未安裝/未回應。</p>
                          )}
                        </div>
                      )}
                      <p className="text-xs text-gray-500 mt-3">
                        說明：MDMApp 自己的查詢會直接讀 Room DB。其他整合 <code>mdm-client</code> 的 App 會由 MDMApp 轉發 broadcast 查詢並回送到後端 <code>device_command_results</code>。上限等待 20 秒。
                      </p>
                    </div>
                  </div>
                );
              })()}
        </>
        );
      })()}

      {/* ===================== 螢幕遠端控制子視窗 ===================== */}
      {/* 🔥 修正：移出 installedApps.map() 迴圈，整個頁面只會 mount 一個 RemoteScreen 實例 */}
      {selectedDevice && showScreenControl && (
        <RemoteScreen 
          device={selectedDevice}
          onClose={() => setShowScreenControl(false)}
        />
      )}

      {/* ===================== Wi-Fi AP 樓層錨點設定 Modal ===================== */}
      <WifiApAnchorModal
        open={showApAnchorModal}
        onClose={() => { setShowApAnchorModal(false); setApAnchorDraft(null); }}
        initialDraft={apAnchorDraft}
        onSaved={() => fetchDevices()}
      />
    </>
  );
};

export default DeviceMonitoringV2;
