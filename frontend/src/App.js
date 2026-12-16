import React, { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import {
  LayoutDashboard, Package, Smartphone, Users,
  Settings, LogOut, Menu, ShieldCheck, Building2, Bell, Wifi, UserCircle
} from 'lucide-react';
import Login from './components/Auth/Login';
import ForgotPassword from './components/User/ForgotPassword';
import Dashboard from './components/Dashboard/Dashboard';
import DeviceMonitoring from './components/Devices/DeviceMonitoring';
import SystemSettings from './components/Settings/SystemSettings';
import StoreManagement from './components/Store/StoreManagement';
import UserManagement from './components/User/UserManagement';
import UserProfileSettings from './components/User/UserProfileSettings';
import DepartmentManagement from './components/Departments/DepartmentManagement';
import NotificationCenter from './components/Notifications/NotificationCenter';
import WifiManagement from './components/Wifi/WifiManagement';
import {
  WebNotificationProvider,
  WebNotificationBell,
  WebNotificationMarqueeBar,
} from './components/Notifications/WebNotificationOverlay';
import AutoLogoutProvider from './components/AutoLogoutProvider';
import AuthUser from './models/AuthUser';
import api from './services/api';
import pkg from '../package.json';

const FRONTEND_VERSION = pkg.version;

const VIEW_META = {
  dashboard: { title: '營運儀表板', subtitle: '即時掌握裝置在線狀態、部門分佈、App 版本佔比與企業商城概況' },
  store: { title: '企業商城與版本控管', subtitle: '管理企業內部應用程式、發布頻道、定時更新與版本配置' },
  devices: { title: '設備監控中心', subtitle: '依部門篩選平板裝置、檢視電量走勢、Wi-Fi 狀態與遠端控制' },
  notifications: { title: '訊息通知中心', subtitle: '選擇全部裝置、指定裝置、部門或用戶推送通知並追蹤送達狀態' },
  wifi: { title: 'Wi-Fi 設定檔管理', subtitle: '集中管理企業 Wi-Fi 名稱與加密密碼，支援單機連線測試（失敗自動回滾）與批次發佈' },
  departments: { title: '部門管理', subtitle: '新增、編輯與維護企業部門代碼及關聯設備／帳號統計' },
  users_v2: { title: '帳號與權限管理', subtitle: '設定後台管理員帳號、部門歸屬與 App 存取權限' },
  settings: { title: '系統設定', subtitle: '管理一般參數、安全性策略、郵件伺服器與資料庫維護' },
  profile: { title: '個人帳號設定', subtitle: '更新您的顯示名稱、電子郵件與登入密碼' },
};

function MainLayout({ setIsAuthenticated }) {
  const [currentView, setCurrentView] = useState('dashboard');
  const [deviceInitialSearch, setDeviceInitialSearch] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [apiMeta, setApiMeta] = useState({ api_version: null, env: null, system_name: '版本控制中心' });
  const [currentUser, setCurrentUser] = useState(() => AuthUser.fromStorage());
  const user = currentUser;

  useEffect(() => {
    const syncUser = () => setCurrentUser(AuthUser.fromStorage());
    const refreshAccess = () => {
      if (localStorage.getItem('apiMode') !== 'v1') {
        api.getMyPermissions()
          .then((permData) => {
            if (permData) {
              AuthUser.updateAccessStorage(permData);
              setCurrentUser(AuthUser.fromStorage());
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener('user-profile-updated', syncUser);
    window.addEventListener('user-access-updated', refreshAccess);
    if (localStorage.getItem('apiMode') !== 'v1') {
      api.getMyProfile()
        .then((p) => {
          if (p) {
            AuthUser.updateProfileStorage({
              displayName: p.display_name,
              email: p.email,
            });
            AuthUser.updateAccessStorage(p);
            setCurrentUser(AuthUser.fromStorage());
          }
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener('user-profile-updated', syncUser);
      window.removeEventListener('user-access-updated', refreshAccess);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadMeta = () => {
      api.getMeta()
        .then(meta => {
          if (!cancelled && meta) {
            setApiMeta(meta);
            if (meta.system_name) {
              document.title = meta.system_name;
            }
          }
        })
        .catch(() => { /* 取不到就留空；Sidebar 會 fallback 顯示 "-" */ });
    };
    loadMeta();
    window.addEventListener('system-settings-updated', loadMeta);
    return () => {
      cancelled = true;
      window.removeEventListener('system-settings-updated', loadMeta);
    };
  }, []);

  const handleLogout = () => {
    AuthUser.logoutAndClear();
    setIsAuthenticated(false);
  };

  const handleNavigate = (view, options = {}) => {
    if (view === 'devices') {
      setDeviceInitialSearch(options.search || '');
    } else {
      setDeviceInitialSearch('');
    }
    setCurrentView(view);
  };

  const navigation = [
    ...(user.hasPermission('dashboard.view') ? [{ name: '營運儀表板', icon: LayoutDashboard, view: 'dashboard' }] : []),
    ...(user.hasPermission('store.view') ? [{ name: '企業商城', icon: Package, view: 'store' }] : []),
    ...(user.hasPermission('devices.view') ? [{ name: '設備監控', icon: Smartphone, view: 'devices' }] : []),
    ...(user.hasPermission('notifications.view') ? [{ name: '訊息通知', icon: Bell, view: 'notifications' }] : []),
    ...(user.hasAnyPermission(['wifi.view', 'wifi.manage']) ? [{ name: 'Wi-Fi 管理', icon: Wifi, view: 'wifi' }] : []),
    ...(user.hasAnyPermission(['departments.view', 'departments.manage']) ? [{ name: '部門管理', icon: Building2, view: 'departments' }] : []),
    ...(user.hasAnyPermission(['users.view', 'roles.manage']) ? [{ name: '帳號與權限', icon: Users, view: 'users_v2' }] : []),
    ...(user.hasAnyPermission(['settings.view', 'settings.manage', 'database.view', 'database.manage'])
      ? [{ name: '系統設定', icon: Settings, view: 'settings' }]
      : []),
    { name: '個人設定', icon: UserCircle, view: 'profile' },
  ];

  const activeMeta = VIEW_META[currentView] || VIEW_META.dashboard;

  const renderContent = () => {
    switch (currentView) {
      case 'dashboard':
        return <Dashboard onNavigate={handleNavigate} />;
      case 'store':
        if (!user.hasPermission('store.view')) return <Navigate to="/" replace />;
        return <StoreManagement />;
      case 'devices':
        if (!user.hasPermission('devices.view')) return <Navigate to="/" replace />;
        return <DeviceMonitoring initialSearch={deviceInitialSearch} />;
      case 'notifications':
        if (!user.hasPermission('notifications.view')) return <Navigate to="/" replace />;
        return <NotificationCenter />;
      case 'wifi':
        if (!user.hasAnyPermission(['wifi.view', 'wifi.manage'])) {
          return <Navigate to="/" replace />;
        }
        return <WifiManagement />;
      case 'departments':
        if (!user.hasAnyPermission(['departments.view', 'departments.manage'])) {
          return <Navigate to="/" replace />;
        }
        return <DepartmentManagement />;
      case 'users_v2':
        if (!user.hasAnyPermission(['users.view', 'roles.manage'])) {
          return <Navigate to="/" replace />;
        }
        return <UserManagement />;
      case 'settings':
        if (!user.hasAnyPermission(['settings.view', 'settings.manage', 'database.view', 'database.manage'])) {
          return <Navigate to="/" replace />;
        }
        return <SystemSettings />;
      case 'profile':
        return <UserProfileSettings />;
      default:
        return <Dashboard onNavigate={handleNavigate} />;
    }
  };

  return (
    <div className="h-screen flex overflow-hidden bg-slate-50 text-slate-900">
      {/* Sidebar */}
      <aside className={`${sidebarOpen ? 'w-64' : 'w-[76px]'} bg-slate-950 text-slate-100 border-r border-slate-800/80 transition-all duration-300 flex flex-col shrink-0`}>
        {/* Brand Bar */}
        <div className="flex h-16 items-center justify-between px-4 border-b border-slate-800/80">
          {sidebarOpen && (
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-indigo-600 flex items-center justify-center shadow-sm shadow-indigo-500/30 shrink-0">
                <ShieldCheck className="w-4 h-4 text-white" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold tracking-tight text-white truncate">{apiMeta.system_name || 'KDL MDM'}</p>
                <p className="text-[10px] text-slate-400 truncate">企業裝置管理控制台</p>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/80 transition mx-auto sm:mx-0"
            title={sidebarOpen ? '收合選單' : '展開選單'}
          >
            <Menu className="h-5 w-5" />
          </button>
        </div>

        {/* User Profile Card */}
        {sidebarOpen && user.getDisplayName() && (
          <button
            type="button"
            onClick={() => handleNavigate('profile')}
            title="點擊前往個人設定"
            className={`mx-3 mt-4 p-3 rounded-2xl border text-left transition ${
              currentView === 'profile'
                ? 'bg-indigo-600/20 border-indigo-400/50'
                : 'bg-slate-900/90 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 flex items-center justify-center text-xs font-bold shrink-0">
                {user.getDisplayName().slice(0, 2)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-white truncate">{user.getDisplayName()}</p>
                <p className="text-[11px] text-slate-400 truncate">
                  {user.getRoleLabel()}{user.departmentCode ? ` · ${user.departmentCode}` : ''}
                </p>
              </div>
              <UserCircle className="w-4 h-4 text-slate-400 shrink-0" />
            </div>
          </button>
        )}

        {/* Navigation */}
        <nav className="flex-1 space-y-1 px-3 py-4 overflow-y-auto">
          {navigation.map((item) => {
            const active = currentView === item.view;
            return (
              <button
                key={item.name}
                type="button"
                onClick={() => handleNavigate(item.view)}
                title={!sidebarOpen ? item.name : undefined}
                className={`group flex items-center px-3 py-2.5 text-sm font-medium rounded-xl w-full transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`}
              >
                <item.icon className={`${sidebarOpen ? 'mr-3' : 'mx-auto'} h-5 w-5 flex-shrink-0 ${active ? 'text-white' : 'text-slate-400 group-hover:text-slate-200'}`} />
                {sidebarOpen && <span className="truncate">{item.name}</span>}
              </button>
            );
          })}
        </nav>

        {/* Version Strip + Logout */}
        <div className="p-3 border-t border-slate-800/80 space-y-2">
          {sidebarOpen && (
            <div className="px-3 py-2 rounded-xl bg-slate-900/70 text-[11px] text-slate-400 space-y-1">
              <div className="flex items-center justify-between">
                <span>API</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-200 font-mono">v{apiMeta.api_version || '-'}</span>
                  {apiMeta.env && (
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                      apiMeta.env === 'dev'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    }`}>
                      {apiMeta.env.toUpperCase()}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between">
                <span>UI</span>
                <span className="text-slate-200 font-mono">v{FRONTEND_VERSION}</span>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleLogout}
            title={!sidebarOpen ? '登出' : undefined}
            className="text-slate-300 hover:bg-rose-500/10 hover:text-rose-300 group flex items-center px-3 py-2.5 text-sm font-medium rounded-xl w-full transition"
          >
            <LogOut className={`${sidebarOpen ? 'mr-3' : 'mx-auto'} h-5 w-5 flex-shrink-0 text-slate-400 group-hover:text-rose-300`} />
            {sidebarOpen && <span>登出系統</span>}
          </button>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="sticky top-0 z-10 bg-white/90 backdrop-blur border-b border-slate-200/80 px-6 py-3.5 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-slate-900 tracking-tight truncate">{activeMeta.title}</h1>
            <p className="text-xs text-slate-500 truncate hidden sm:block">{activeMeta.subtitle}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden md:inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
              {user.getRoleLabel()}
            </span>
            {user.departmentCode && (
              <span className="hidden md:inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200">
                部門: {user.departmentCode}
              </span>
            )}
            {apiMeta.env && (
              <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                apiMeta.env === 'dev'
                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}>
                {apiMeta.env === 'dev' ? 'DEV 測試環境' : 'PRO 正式環境'}
              </span>
            )}
            <WebNotificationBell />
          </div>
        </header>

        <WebNotificationMarqueeBar />

        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          <div className="max-w-[1600px] mx-auto">
            {renderContent()}
          </div>
        </main>
      </div>
    </div>
  );
}

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authStateTick, setAuthStateTick] = useState(0);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (token) {
      setIsAuthenticated(true);
    }
    setLoading(false);

    // 多重分頁面登出同步處理
    const handleStorageChange = (e) => {
      if ((e.key === 'token' || e.key === 'apiMode' || e.key === null) && !e.newValue) {
        setIsAuthenticated(false);
      }
    };

    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  const handleLogin = () => {
    setIsAuthenticated(true);
    setAuthStateTick(prev => prev + 1);
  };

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm">
        載入系統中...
      </div>
    );
  }

  return (
    <BrowserRouter>
      <Routes>
        {/* 登入頁面 */}
        <Route
          path="/login"
          element={!isAuthenticated ? <Login onLogin={handleLogin} /> : <Navigate to="/" replace />}
        />
        {/* 忘記密碼頁面 */}
        <Route
          path="/forgot-password"
          element={!isAuthenticated ? <ForgotPassword /> : <Navigate to="/" replace />}
        />
        <Route
          path="/*"
          element={
            isAuthenticated ? (
              <AutoLogoutProvider>
                <WebNotificationProvider>
                  <MainLayout
                    key={authStateTick}
                    setIsAuthenticated={setIsAuthenticated}
                  />
                </WebNotificationProvider>
              </AutoLogoutProvider>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
