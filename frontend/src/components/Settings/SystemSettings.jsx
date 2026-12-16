import React, { useState, useEffect } from 'react';
import { Settings, Key, Shield, Database, Save, Plus, Clock, Info } from 'lucide-react';
import api from '../../services/api';
import { formatDateTime } from '../../utils/date';
import DatabaseManagementPanel from './DatabaseManagementPanel';

const DEFAULT_SETTINGS = {
  general: {
    system_name: '版本控制中心',
    max_file_size: 500,
  },
  mssql_sync: {
    sleep_start: '00:00',
    sleep_end: '06:00',
  },
  security: {
    api_key_expiry: 30,
    max_login_attempts: 5,
    session_timeout: 60,
  },
};

const mergeSettings = (raw) => ({
  general: {
    system_name: raw?.general?.system_name ?? DEFAULT_SETTINGS.general.system_name,
    max_file_size: Number(raw?.general?.max_file_size ?? DEFAULT_SETTINGS.general.max_file_size) || 500,
  },
  mssql_sync: {
    sleep_start: raw?.mssql_sync?.sleep_start ?? DEFAULT_SETTINGS.mssql_sync.sleep_start,
    sleep_end: raw?.mssql_sync?.sleep_end ?? DEFAULT_SETTINGS.mssql_sync.sleep_end,
  },
  security: {
    api_key_expiry: Number(raw?.security?.api_key_expiry ?? DEFAULT_SETTINGS.security.api_key_expiry),
    max_login_attempts: Number(raw?.security?.max_login_attempts ?? DEFAULT_SETTINGS.security.max_login_attempts) || 5,
    session_timeout: Number(raw?.security?.session_timeout ?? DEFAULT_SETTINGS.security.session_timeout) || 60,
  },
});

const SystemSettings = () => {
  const [activeTab, setActiveTab] = useState('general');
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [apiMeta, setApiMeta] = useState({ env: null, is_prod: false });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchSettings();
    api.getMeta()
      .then((meta) => { if (meta) setApiMeta(meta); })
      .catch(() => {});
  }, []);

  const fetchSettings = async () => {
    try {
      const data = await api.getSystemSettings();
      setSettings(mergeSettings(data));
    } catch (err) {
      console.error('Failed to fetch settings:', err);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateSystemSettings(settings);
      window.dispatchEvent(new Event('system-settings-updated'));
      alert('設定已儲存並即時生效');
    } catch (err) {
      console.error('Failed to save settings:', err);
      alert(`儲存失敗：${err?.response?.data?.detail || err?.message || '未知錯誤'}`);
    } finally {
      setSaving(false);
    }
  };

  const tabs = [
    { id: 'general', name: '一般與同步設定', icon: Settings },
    { id: 'security', name: '安全設定', icon: Shield },
    { id: 'api', name: 'API 金鑰管理', icon: Key },
    { id: 'database', name: '資料庫管理', icon: Database },
  ];

  const isProdEnv = apiMeta.is_prod || apiMeta.env === 'pro';

  return (
    <div className="w-full space-y-6">
      <div className="w-full bg-white shadow-sm rounded-2xl border border-slate-200 overflow-hidden">
        <div className="border-b border-gray-200 bg-slate-50">
          <nav className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 overflow-x-auto" aria-label="Tabs">
            <div className="flex flex-wrap gap-2">
              {tabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex items-center rounded-2xl px-3 py-2 text-sm font-medium transition
                      ${activeTab === tab.id
                        ? 'bg-white text-indigo-700 shadow-sm'
                        : 'text-gray-600 hover:bg-white/80 hover:text-gray-900'
                      }
                    `}
                  >
                    <Icon className="h-5 w-5 mr-2" />
                    {tab.name}
                  </button>
                );
              })}
            </div>
          </nav>
        </div>

        <div className="p-6">
          {/* 一般與 MSSQL 同步設定 */}
          {activeTab === 'general' && (
            <div className="space-y-6">
              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    系統名稱 (system_name)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    顯示於登入頁、側邊欄與瀏覽器分頁標題，並作為重設密碼郵件寄件者名稱。
                  </p>
                  <input
                    type="text"
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                    value={settings.general.system_name}
                    onChange={(e) => setSettings({
                      ...settings,
                      general: { ...settings.general, system_name: e.target.value }
                    })}
                  />
                </div>

                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    最大上傳 APK 檔案大小 (MB)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    限制企業商城每次上傳 APK 的最大容量上限（1 ~ 5000 MB）。
                  </p>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm font-mono"
                    value={settings.general.max_file_size}
                    onChange={(e) => setSettings({
                      ...settings,
                      general: { ...settings.general, max_file_size: parseInt(e.target.value || '500', 10) }
                    })}
                  />
                </div>
              </div>

              {/* MSSQL 同步休眠時段 */}
              <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Clock className="w-4 h-4 text-indigo-600" />
                      MSSQL 位置同步暫停時段 (mssql_sync)
                    </h4>
                    <p className="text-xs text-slate-600 mt-0.5">
                      每日此時間區間內暫停寫入 MSSQL `GPSLocationHistory`（MySQL 正常寫入）；僅在正式環境 (`ENV=pro`) 啟用。
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${
                    isProdEnv
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}>
                    {isProdEnv ? 'PRO 正式環境：MSSQL 同步啟用中' : `目前環境 (${(apiMeta.env || 'dev').toUpperCase()})：MSSQL 同步已自動停用`}
                  </span>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      暫停寫入開始時間 (sleep_start)
                    </label>
                    <input
                      type="time"
                      value={settings.mssql_sync.sleep_start}
                      onChange={(e) => setSettings({
                        ...settings,
                        mssql_sync: { ...settings.mssql_sync, sleep_start: e.target.value }
                      })}
                      className="w-full rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      暫停寫入結束時間 (sleep_end)
                    </label>
                    <input
                      type="time"
                      value={settings.mssql_sync.sleep_end}
                      onChange={(e) => setSettings({
                        ...settings,
                        mssql_sync: { ...settings.mssql_sync, sleep_end: e.target.value }
                      })}
                      className="w-full rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-mono"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 安全設定 */}
          {activeTab === 'security' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900 flex items-start gap-2">
                <Info className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
                <span>
                  儲存後立即生效於登入鎖定、API 金鑰過期與前端閒置自動登出。注意：<strong>`user_id = 1` 的系統主帳號不受 `session_timeout` 限制，維持長時間登入。</strong>
                </span>
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    API 金鑰預設過期天數 (api_key_expiry)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    建立新 API 金鑰未手動指定到期日將自動套用此天數；設為 `0` 表示永不過期。
                  </p>
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm sm:text-sm font-mono"
                    value={settings.security.api_key_expiry}
                    onChange={(e) => setSettings({
                      ...settings,
                      security: { ...settings.security, api_key_expiry: parseInt(e.target.value || '0', 10) }
                    })}
                  />
                </div>

                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    最大登入失敗嘗試次數 (max_login_attempts)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    帳號連續輸入密碼錯誤達此次數將自動停用鎖定（1 ~ 50 次）。
                  </p>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm sm:text-sm font-mono"
                    value={settings.security.max_login_attempts}
                    onChange={(e) => setSettings({
                      ...settings,
                      security: { ...settings.security, max_login_attempts: parseInt(e.target.value || '5', 10) }
                    })}
                  />
                </div>

                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    會話超時時間 / 分鐘 (session_timeout)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    決定一般帳號的 JWT 有效期與閒置自動登出時間（5 ~ 43200 分鐘；對 `user_id = 1` 無效）。
                  </p>
                  <input
                    type="number"
                    min={5}
                    max={43200}
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm sm:text-sm font-mono"
                    value={settings.security.session_timeout}
                    onChange={(e) => setSettings({
                      ...settings,
                      security: { ...settings.security, session_timeout: parseInt(e.target.value || '60', 10) }
                    })}
                  />
                </div>
              </div>
            </div>
          )}

          {/* API 金鑰管理 */}
          {activeTab === 'api' && (
            <ApiKeyManagement expiryDays={settings.security.api_key_expiry} />
          )}

          {/* 資料庫管理 */}
          {activeTab === 'database' && (
            <DatabaseManagementPanel />
          )}

          {/* 保存按鈕：僅在一般設定與安全設定分頁顯示 */}
          {(activeTab === 'general' || activeTab === 'security') && (
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center px-5 py-2.5 border border-transparent text-sm font-semibold rounded-xl shadow-sm text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 transition"
              >
                <Save className="h-4 w-4 mr-2" />
                {saving ? '儲存中...' : '儲存設定'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// API 金鑰管理子元件
const ApiKeyManagement = ({ expiryDays = 30 }) => {
  const [apiKeys, setApiKeys] = useState([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');

  useEffect(() => {
    fetchApiKeys();
  }, []);

  const fetchApiKeys = async () => {
    try {
      const data = await api.getApiKeys();
      setApiKeys(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Failed to fetch API keys:', err);
    }
  };

  const handleCreateKey = async () => {
    if (!newKeyName.trim()) return;
    try {
      const result = await api.createApiKey({ name: newKeyName.trim() });
      alert(`新的 API Key: ${result.key}\n請妥善保管，此金鑰只會顯示一次！`);
      setShowCreateModal(false);
      setNewKeyName('');
      fetchApiKeys();
    } catch (err) {
      console.error('Failed to create API key:', err);
      alert(`建立失敗：${err?.response?.data?.detail || err?.message || '未知錯誤'}`);
    }
  };

  const handleRevokeKey = async (keyId) => {
    if (window.confirm('確定要撤銷這個 API Key 嗎？')) {
      try {
        await api.revokeApiKey(keyId);
        fetchApiKeys();
      } catch (err) {
        console.error('Failed to revoke API key:', err);
      }
    }
  };

  return (
    <>
      <div>
        <div className="flex justify-between items-center mb-4">
          <div>
            <h3 className="text-lg font-medium text-gray-900">API 金鑰列表</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              新建立金鑰預設效期：{expiryDays > 0 ? `${expiryDays} 天` : '永不過期'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-xl text-white bg-indigo-600 hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4 mr-1" />
            新增金鑰
          </button>
        </div>

        <div className="space-y-4">
          {apiKeys.map((key) => (
            <div key={key.id} className="bg-white border border-gray-200 rounded-2xl p-4 shadow-sm sm:flex sm:items-center sm:justify-between">
              <div className="space-y-1">
                <p className="font-medium text-gray-900">{key.name}</p>
                <p className="text-xs text-gray-500">建立時間：{formatDateTime(key.created_at) ?? '未知時間'}</p>
                <p className="text-xs text-gray-500">到期時間：{key.expires_at ? (formatDateTime(key.expires_at) ?? key.expires_at) : '永不過期'}</p>
                <p className="text-xs text-gray-500">最後使用：{formatDateTime(key.last_used) ?? '從未使用'}</p>
              </div>
              <div className="mt-4 flex items-center space-x-2 sm:mt-0">
                {key.is_active ? (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                    啟用
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">
                    已撤銷
                  </span>
                )}
                {key.is_active && (
                  <button
                    type="button"
                    onClick={() => handleRevokeKey(key.id)}
                    className="text-red-600 hover:text-red-900 text-sm"
                  >
                    撤銷
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 新增 API Key Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 !mt-0 bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-6 pt-5 pb-4">
              <h3 className="text-lg leading-6 font-medium text-gray-900 mb-4">
                新增 API 金鑰
              </h3>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  金鑰名稱
                </label>
                <input
                  type="text"
                  className="form-input"
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="例如：Production API Key"
                />
                <p className="text-xs text-gray-500 mt-2">
                  系統將套用安全設定預設過期時間：{expiryDays > 0 ? `${expiryDays} 天後到期` : '永不過期'}。
                </p>
              </div>
            </div>

            <div className="bg-gray-50 px-6 py-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleCreateKey}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
              >
                建立
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default SystemSettings;
