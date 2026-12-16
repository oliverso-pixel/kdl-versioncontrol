import React, { useState, useEffect } from 'react';
import {
  Settings, Key, Shield, Database, Save, Plus, Clock, Info,
  Mail, Send, CheckCircle2, AlertCircle, Eye, EyeOff,
} from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';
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
  email: {
    provider: 'mailtrap_api',
    smtp_server: 'sandbox.smtp.mailtrap.io',
    smtp_port: 2525,
    smtp_use_tls: true,
    smtp_username: '',
    smtp_password: '',
    smtp_password_set: false,
    mailtrap_api_token: '',
    mailtrap_api_token_set: false,
    sender_email: 'hello@demomailtrap.co',
    sender_name: '維記牛奶後台系統',
    reset_base_url: 'http://localhost:3000',
  },
};

const parseBool = (val, fallback = true) => {
  if (typeof val === 'boolean') return val;
  if (val === undefined || val === null || val === '') return fallback;
  return ['true', '1', 'yes', 'on'].includes(String(val).trim().toLowerCase());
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
  email: {
    provider: raw?.email?.provider || DEFAULT_SETTINGS.email.provider,
    smtp_server: raw?.email?.smtp_server ?? DEFAULT_SETTINGS.email.smtp_server,
    smtp_port: Number(raw?.email?.smtp_port ?? DEFAULT_SETTINGS.email.smtp_port) || 2525,
    smtp_use_tls: parseBool(raw?.email?.smtp_use_tls, DEFAULT_SETTINGS.email.smtp_use_tls),
    smtp_username: raw?.email?.smtp_username ?? '',
    smtp_password: '',
    smtp_password_set: Boolean(raw?.email?.smtp_password_set),
    mailtrap_api_token: '',
    mailtrap_api_token_set: Boolean(raw?.email?.mailtrap_api_token_set),
    sender_email: raw?.email?.sender_email ?? DEFAULT_SETTINGS.email.sender_email,
    sender_name: raw?.email?.sender_name ?? DEFAULT_SETTINGS.email.sender_name,
    reset_base_url: raw?.email?.reset_base_url ?? DEFAULT_SETTINGS.email.reset_base_url,
  },
});

const SystemSettings = () => {
  const authUser = AuthUser.fromStorage();
  const canViewSettings = authUser.hasAnyPermission(['settings.view', 'settings.manage']);
  const canManageSettings = authUser.hasPermission('settings.manage');
  const canViewDb = authUser.hasAnyPermission(['database.view', 'database.manage']);

  const [activeTab, setActiveTab] = useState(canViewSettings ? 'general' : 'database');
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [apiMeta, setApiMeta] = useState({ env: null, is_prod: false });
  const [saving, setSaving] = useState(false);

  const [showSmtpPassword, setShowSmtpPassword] = useState(false);
  const [showMailtrapToken, setShowMailtrapToken] = useState(false);
  const [testEmail, setTestEmail] = useState(() => localStorage.getItem('userEmail') || '');
  const [testingEmail, setTestingEmail] = useState(false);
  const [emailTestResult, setEmailTestResult] = useState(null);

  useEffect(() => {
    if (canViewSettings) {
      fetchSettings();
    }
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

  const buildCleanSettingsPayload = () => {
    const emailCfg = settings.email || DEFAULT_SETTINGS.email;
    return {
      general: settings.general,
      mssql_sync: settings.mssql_sync,
      security: settings.security,
      email: {
        provider: emailCfg.provider || 'mailtrap_api',
        smtp_server: (emailCfg.smtp_server || '').trim(),
        smtp_port: String(emailCfg.smtp_port || 2525),
        smtp_use_tls: emailCfg.smtp_use_tls ? 'true' : 'false',
        smtp_username: (emailCfg.smtp_username || '').trim(),
        smtp_password: emailCfg.smtp_password || '',
        mailtrap_api_token: emailCfg.mailtrap_api_token || '',
        sender_email: (emailCfg.sender_email || '').trim(),
        sender_name: (emailCfg.sender_name || '').trim(),
        reset_base_url: (emailCfg.reset_base_url || '').trim(),
      },
    };
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateSystemSettings(buildCleanSettingsPayload());
      await fetchSettings();
      window.dispatchEvent(new Event('system-settings-updated'));
      alert('設定已儲存並即時生效');
    } catch (err) {
      console.error('Failed to save settings:', err);
      alert(`儲存失敗：${err?.response?.data?.detail || err?.message || '未知錯誤'}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestEmail = async () => {
    setEmailTestResult(null);
    const target = (testEmail || '').trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!target || !emailRegex.test(target)) {
      setEmailTestResult({ type: 'error', text: '請輸入有效的測試收件信箱' });
      return;
    }

    setTestingEmail(true);
    try {
      const cleanPayload = buildCleanSettingsPayload();
      const res = await api.testEmailSettings({
        to_email: target,
        config: cleanPayload.email,
      });
      setEmailTestResult({
        type: 'success',
        text: `${res?.detail || '測試郵件發送成功'}${res?.provider ? `（模式：${res.provider}）` : ''}`,
      });
    } catch (err) {
      setEmailTestResult({
        type: 'error',
        text: err?.response?.data?.detail || err?.message || '測試郵件發送失敗',
      });
    } finally {
      setTestingEmail(false);
    }
  };

  const tabs = [
    ...(canViewSettings ? [
      { id: 'general', name: '一般與同步設定', icon: Settings },
      { id: 'security', name: '安全設定', icon: Shield },
      { id: 'email', name: '郵件 / SMTP 設定', icon: Mail },
      { id: 'api', name: 'API 金鑰管理', icon: Key },
    ] : []),
    ...(canViewDb ? [{ id: 'database', name: '資料庫管理', icon: Database }] : []),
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

          {/* 郵件 / SMTP 設定 */}
          {activeTab === 'email' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-xs text-indigo-900 flex items-start gap-2">
                <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                <span>
                  設定忘記密碼重設郵件與系統測試信件的連線方式。儲存後會即時套用至後端，密碼與 API Token 欄位在頁面上會進行遮罩保護，留空儲存即可保留既有設定。
                </span>
              </div>

              {/* 發送模式選擇 */}
              <div className="grid gap-4 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSettings({
                    ...settings,
                    email: { ...settings.email, provider: 'mailtrap_api' },
                  })}
                  className={`text-left p-4 rounded-2xl border transition ${
                    settings.email.provider === 'mailtrap_api'
                      ? 'border-indigo-500 bg-indigo-50/70 shadow-sm'
                      : 'border-slate-200 bg-slate-50 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-900">Mailtrap API (SDK)</span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      settings.email.provider === 'mailtrap_api'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}>
                      {settings.email.provider === 'mailtrap_api' ? '使用中' : '切換'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    透過 Mailtrap Token 直接呼叫 API 發送郵件，不依賴本機對外 SMTP 連接埠。
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setSettings({
                    ...settings,
                    email: { ...settings.email, provider: 'smtp' },
                  })}
                  className={`text-left p-4 rounded-2xl border transition ${
                    settings.email.provider === 'smtp'
                      ? 'border-indigo-500 bg-indigo-50/70 shadow-sm'
                      : 'border-slate-200 bg-slate-50 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-900">標準 SMTP 伺服器</span>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      settings.email.provider === 'smtp'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-200 text-slate-600'
                    }`}>
                      {settings.email.provider === 'smtp' ? '使用中' : '切換'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    使用 Mailtrap SMTP (`sandbox.smtp.mailtrap.io`) 或企業內部 SMTP 伺服器發信。
                  </p>
                </button>
              </div>

              {/* 共用寄件者設定 */}
              <div className="grid gap-5 lg:grid-cols-3">
                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    寄件者信箱 (sender_email)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    發信時的 From 信箱地址（需已通過網域或寄件服務驗證）。
                  </p>
                  <input
                    type="email"
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm sm:text-sm"
                    value={settings.email.sender_email}
                    onChange={(e) => setSettings({
                      ...settings,
                      email: { ...settings.email, sender_email: e.target.value },
                    })}
                    placeholder="hello@demomailtrap.co"
                  />
                </div>

                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    寄件者名稱 (sender_name)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    顯示於收件者信箱的寄件人名稱；留空則自動沿用「系統名稱」。
                  </p>
                  <input
                    type="text"
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm sm:text-sm"
                    value={settings.email.sender_name}
                    onChange={(e) => setSettings({
                      ...settings,
                      email: { ...settings.email, sender_name: e.target.value },
                    })}
                    placeholder="維記牛奶後台系統"
                  />
                </div>

                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <label className="block text-sm font-semibold text-gray-800">
                    重設密碼連結前端網址 (reset_base_url)
                  </label>
                  <p className="text-xs text-gray-500 mt-0.5">
                    組合忘記密碼信件內按鈕網址的前綴（不含結尾斜線）。
                  </p>
                  <input
                    type="url"
                    className="mt-3 block w-full border border-gray-300 rounded-xl bg-white px-4 py-2.5 shadow-sm sm:text-sm font-mono"
                    value={settings.email.reset_base_url}
                    onChange={(e) => setSettings({
                      ...settings,
                      email: { ...settings.email, reset_base_url: e.target.value },
                    })}
                    placeholder="http://localhost:3000"
                  />
                </div>
              </div>

              {/* 模式專屬連線參數 */}
              {settings.email.provider === 'mailtrap_api' ? (
                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="block text-sm font-semibold text-gray-800">
                      Mailtrap API Token (mailtrap_api_token)
                    </label>
                    {settings.email.mailtrap_api_token_set && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        已設定
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    請輸入 Mailtrap API Token；若要保持目前資料庫中的 Token 不變，請留空直接儲存。
                  </p>
                  <div className="relative mt-3 max-w-xl">
                    <input
                      type={showMailtrapToken ? 'text' : 'password'}
                      className="block w-full border border-gray-300 rounded-xl bg-white pl-4 pr-10 py-2.5 shadow-sm sm:text-sm font-mono"
                      value={settings.email.mailtrap_api_token}
                      onChange={(e) => setSettings({
                        ...settings,
                        email: { ...settings.email, mailtrap_api_token: e.target.value },
                      })}
                      placeholder={
                        settings.email.mailtrap_api_token_set
                          ? '已設定（留空將保留現有 Token）'
                          : '輸入 Mailtrap API Token'
                      }
                    />
                    <button
                      type="button"
                      onClick={() => setShowMailtrapToken((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      title={showMailtrapToken ? '隱藏' : '顯示'}
                    >
                      {showMailtrapToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-gray-200 bg-slate-50 p-5 shadow-sm space-y-4">
                  <h4 className="text-sm font-bold text-slate-900">SMTP 伺服器連線參數</h4>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="lg:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        SMTP 伺服器 (smtp_server)
                      </label>
                      <input
                        type="text"
                        className="w-full rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-mono"
                        value={settings.email.smtp_server}
                        onChange={(e) => setSettings({
                          ...settings,
                          email: { ...settings.email, smtp_server: e.target.value },
                        })}
                        placeholder="sandbox.smtp.mailtrap.io"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        連接埠 (smtp_port)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        className="w-full rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-mono"
                        value={settings.email.smtp_port}
                        onChange={(e) => setSettings({
                          ...settings,
                          email: { ...settings.email, smtp_port: parseInt(e.target.value || '2525', 10) },
                        })}
                      />
                    </div>
                    <div className="flex items-end pb-2">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          className="h-4 w-4 text-indigo-600 rounded border-gray-300"
                          checked={Boolean(settings.email.smtp_use_tls)}
                          onChange={(e) => setSettings({
                            ...settings,
                            email: { ...settings.email, smtp_use_tls: e.target.checked },
                          })}
                        />
                        啟用 STARTTLS / TLS
                      </label>
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        SMTP 帳號 (smtp_username)
                      </label>
                      <input
                        type="text"
                        className="w-full rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm font-mono"
                        value={settings.email.smtp_username}
                        onChange={(e) => setSettings({
                          ...settings,
                          email: { ...settings.email, smtp_username: e.target.value },
                        })}
                        placeholder="選填（若伺服器不需驗證可留空）"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-xs font-semibold text-slate-700">
                          SMTP 密碼 (smtp_password)
                        </label>
                        {settings.email.smtp_password_set && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            已設定
                          </span>
                        )}
                      </div>
                      <div className="relative">
                        <input
                          type={showSmtpPassword ? 'text' : 'password'}
                          className="w-full rounded-xl border border-gray-300 bg-white pl-4 pr-10 py-2 text-sm font-mono"
                          value={settings.email.smtp_password}
                          onChange={(e) => setSettings({
                            ...settings,
                            email: { ...settings.email, smtp_password: e.target.value },
                          })}
                          placeholder={
                            settings.email.smtp_password_set
                              ? '已設定（留空將保留現有密碼）'
                              : '輸入 SMTP 密碼'
                          }
                        />
                        <button
                          type="button"
                          onClick={() => setShowSmtpPassword((v) => !v)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                          title={showSmtpPassword ? '隱藏' : '顯示'}
                        >
                          {showSmtpPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* 連線測試區 */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
                <div className="flex items-center gap-2">
                  <Send className="w-4 h-4 text-indigo-600" />
                  <h4 className="text-sm font-bold text-slate-900">郵件連線測試（發送測試信件）</h4>
                </div>
                <p className="text-xs text-slate-500">
                  會直接使用上方目前編輯的參數（未修改密碼／Token 則沿用已儲存密鑰）嘗試寄出測試信，驗證無誤後別忘了點擊下方「儲存設定」。
                </p>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="email"
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    placeholder="輸入接收測試郵件的信箱，例如 admin@company.com"
                    className="flex-1 rounded-xl border border-gray-300 bg-white px-4 py-2 text-sm focus:border-indigo-500 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={handleTestEmail}
                    disabled={testingEmail}
                    className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition shrink-0"
                  >
                    <Send className="w-3.5 h-3.5 mr-1.5" />
                    {testingEmail ? '發送測試中...' : '發送測試郵件'}
                  </button>
                </div>

                {emailTestResult && (
                  <div
                    className={`rounded-xl px-4 py-3 text-xs font-medium flex items-center gap-2 border ${
                      emailTestResult.type === 'success'
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-rose-50 text-rose-800 border-rose-200'
                    }`}
                  >
                    {emailTestResult.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    )}
                    <span>{emailTestResult.text}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* API 金鑰管理 */}
          {activeTab === 'api' && (
            <ApiKeyManagement expiryDays={settings.security.api_key_expiry} canManage={canManageSettings} />
          )}

          {/* 資料庫管理 */}
          {activeTab === 'database' && (
            <DatabaseManagementPanel />
          )}

          {/* 保存按鈕：僅在一般設定、安全設定與郵件設定分頁且具管理權限時顯示 */}
          {canManageSettings && (activeTab === 'general' || activeTab === 'security' || activeTab === 'email') && (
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
const ApiKeyManagement = ({ expiryDays = 30, canManage = true }) => {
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
          {canManage && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-xl text-white bg-indigo-600 hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4 mr-1" />
              新增金鑰
            </button>
          )}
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
                {canManage && key.is_active && (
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
