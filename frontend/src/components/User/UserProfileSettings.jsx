import React, { useEffect, useState } from 'react';
import {
  UserCircle,
  Mail,
  Lock,
  Save,
  KeyRound,
  Building2,
  Shield,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import api from '../../services/api';
import AuthUser from '../../models/AuthUser';
import { formatDateTime } from '../../utils/date';

const ROLE_BADGES = {
  superuser: { label: '超級管理員', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  3: { label: '高級管理員', cls: 'bg-purple-50 text-purple-700 border-purple-200' },
  2: { label: '一般管理員', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  1: { label: '一般使用者', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
};

const UserProfileSettings = () => {
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState(null);

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileBanner, setProfileBanner] = useState(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordBanner, setPasswordBanner] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const data = await api.getMyProfile();
        if (cancelled) return;
        setProfile(data);
        setDisplayName(data.display_name || '');
        setEmail(data.email || '');
        AuthUser.updateProfileStorage({
          displayName: data.display_name,
          email: data.email,
        });
        window.dispatchEvent(new Event('user-profile-updated'));
      } catch (err) {
        if (!cancelled) {
          setProfileBanner({
            type: 'error',
            text: `載入個人資料失敗：${err?.response?.data?.detail || err?.message || '未知錯誤'}`,
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setProfileBanner(null);

    const cleanName = (displayName || '').trim();
    const cleanEmail = (email || '').trim();

    if (!cleanName) {
      setProfileBanner({ type: 'error', text: '請輸入顯示名稱' });
      return;
    }
    if (cleanName.length > 100) {
      setProfileBanner({ type: 'error', text: '顯示名稱長度不可超過 100 字元' });
      return;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      setProfileBanner({ type: 'error', text: '請輸入有效的電子郵件格式' });
      return;
    }

    setSavingProfile(true);
    try {
      const res = await api.updateMyProfile({
        display_name: cleanName,
        email: cleanEmail,
      });
      const updated = res?.user || {};
      const nextDisplay = updated.display_name || cleanName;
      const nextEmail = updated.email || cleanEmail;
      setProfile((prev) => ({ ...(prev || {}), ...updated, display_name: nextDisplay, email: nextEmail }));
      setDisplayName(nextDisplay);
      setEmail(nextEmail);
      AuthUser.updateProfileStorage({ displayName: nextDisplay, email: nextEmail });
      window.dispatchEvent(new Event('user-profile-updated'));
      setProfileBanner({ type: 'success', text: '個人基本資料已成功更新' });
    } catch (err) {
      setProfileBanner({
        type: 'error',
        text: err?.response?.data?.detail || err?.message || '更新個人資料失敗',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPasswordBanner(null);

    if (!currentPassword) {
      setPasswordBanner({ type: 'error', text: '請輸入目前密碼' });
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      setPasswordBanner({ type: 'error', text: '新密碼長度至少需 6 個字元' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordBanner({ type: 'error', text: '兩次輸入的新密碼不一致' });
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordBanner({ type: 'error', text: '新密碼不可與目前密碼相同' });
      return;
    }

    setSavingPassword(true);
    try {
      const res = await api.changeMyPassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordBanner({
        type: 'success',
        text: res?.detail || '密碼已成功更新，下次登入請使用新密碼',
      });
    } catch (err) {
      setPasswordBanner({
        type: 'error',
        text: err?.response?.data?.detail || err?.message || '修改密碼失敗',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  const roleBadge = profile?.is_superuser
    ? ROLE_BADGES.superuser
    : (ROLE_BADGES[profile?.permission_level] || ROLE_BADGES[1]);

  if (loading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500 shadow-sm">
        載入個人帳號資料中...
      </div>
    );
  }

  return (
    <div className="w-full max-w-4xl space-y-6">
      {/* 帳號概覽卡 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-14 h-14 rounded-2xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center text-lg font-bold shrink-0">
            {(displayName || profile?.display_name || 'U').slice(0, 2)}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900 truncate">
                {displayName || profile?.display_name || '未命名使用者'}
              </h2>
              <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${roleBadge.cls}`}>
                <Shield className="w-3.5 h-3.5" />
                {profile?.role_name_zh || roleBadge.label}
              </span>
              {profile?.department_code && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                  <Building2 className="w-3.5 h-3.5" />
                  {profile.department_name_zh || profile.department_code} ({profile.department_code})
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {profile?.email || '尚未設定電子郵件'}
              {profile?.last_login ? ` · 最後登入：${formatDateTime(profile.last_login)}` : ''}
            </p>
          </div>
        </div>
      </div>

      {/* Card 1: 個人基本資料 */}
      <form
        onSubmit={handleSaveProfile}
        className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-5"
      >
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <UserCircle className="w-5 h-5 text-indigo-600" />
          <div>
            <h3 className="text-base font-bold text-slate-900">個人基本資料</h3>
            <p className="text-xs text-slate-500">
              修改顯示名稱與電子郵件（電子郵件亦用於「忘記密碼」重設連結接收）。
            </p>
          </div>
        </div>

        {profileBanner && (
          <div
            className={`rounded-xl px-4 py-3 text-xs font-medium flex items-center gap-2 border ${
              profileBanner.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {profileBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{profileBanner.text}</span>
          </div>
        )}

        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              顯示名稱 (Display Name) <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              maxLength={100}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="輸入介面顯示名稱"
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              電子郵件 (Email) <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-4 py-2.5 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingProfile}
            className="inline-flex items-center px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition"
          >
            <Save className="w-4 h-4 mr-2" />
            {savingProfile ? '儲存中...' : '儲存個人資料'}
          </button>
        </div>
      </form>

      {/* Card 2: 修改登入密碼 */}
      <form
        onSubmit={handleChangePassword}
        className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-5"
      >
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <KeyRound className="w-5 h-5 text-indigo-600" />
          <div>
            <h3 className="text-base font-bold text-slate-900">修改登入密碼</h3>
            <p className="text-xs text-slate-500">
              驗證目前密碼後即可設定新密碼（至少 6 個字元）。
            </p>
          </div>
        </div>

        {passwordBanner && (
          <div
            className={`rounded-xl px-4 py-3 text-xs font-medium flex items-center gap-2 border ${
              passwordBanner.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {passwordBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{passwordBanner.text}</span>
          </div>
        )}

        <div className="grid gap-5 sm:grid-cols-3">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              目前密碼 <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showCurrentPw ? 'text' : 'password'}
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="輸入目前密碼"
                className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-10 py-2.5 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowCurrentPw((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                title={showCurrentPw ? '隱藏密碼' : '顯示密碼'}
              >
                {showCurrentPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              新密碼 <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showNewPw ? 'text' : 'password'}
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="至少 6 個字元"
                className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-10 py-2.5 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowNewPw((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                title={showNewPw ? '隱藏密碼' : '顯示密碼'}
              >
                {showNewPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              確認新密碼 <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showConfirmPw ? 'text' : 'password'}
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次輸入新密碼"
                className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-10 py-2.5 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPw((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                title={showConfirmPw ? '隱藏密碼' : '顯示密碼'}
              >
                {showConfirmPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingPassword}
            className="inline-flex items-center px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition"
          >
            <KeyRound className="w-4 h-4 mr-2" />
            {savingPassword ? '更新中...' : '更新登入密碼'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default UserProfileSettings;
