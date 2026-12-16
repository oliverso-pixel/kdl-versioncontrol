import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AuthUser from '../../models/AuthUser';
import api from '../../services/api';

const Login = ({ onLogin }) => {
  const [mode, setMode] = useState('v2');
  const [apiKey, setApiKey] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [systemName, setSystemName] = useState('KDL 企業裝置管理中心');

  useEffect(() => {
    let cancelled = false;
    api.getMeta()
      .then((meta) => {
        if (!cancelled && meta?.system_name) {
          setSystemName(meta.system_name);
          document.title = meta.system_name;
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      let loggedInUser;

      if (mode === 'v1') {
        loggedInUser = await AuthUser.loginWithApiKey(apiKey);
      } else {
        loggedInUser = await AuthUser.loginWithCredentials(username, password);
      }

      onLogin(loggedInUser.token, loggedInUser.apiMode, loggedInUser.isSuperuser);
      
    } catch (err) {
      console.error("登入失敗:", err);

      const serverMessage = err.response?.data?.detail || err.message || '';

      if (err.response?.status === 403) {
        setError('權限不足，請確認帳號是否為 superuser');
      } else if (serverMessage) {
        // 💡 比對後端回傳的特定錯誤代碼
        if (serverMessage === "ACCOUNT_LOCKED_MAX_ATTEMPTS") {
          setError("帳號已被系統停用，請聯繫管理員或自行重設密碼。");
        }
        else if (serverMessage.startsWith("INVALID_PASSWORD_REMAINING_")) {
          const remaining = serverMessage.split("_").pop();
          setError(`帳號或密碼錯誤（剩餘嘗試次數：${remaining} 次）`);
        }
        else {
          setError(serverMessage === "帳號或密碼錯誤" ? "帳號或密碼錯誤，請重新輸入" : serverMessage);
        }
      } else {
        setError('帳號或密碼錯誤，請重新輸入');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 px-4">
      <div className="max-w-md w-full space-y-6 bg-white p-8 rounded-3xl shadow-2xl border border-slate-200/80">
        <div className="text-center space-y-1.5">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-black text-lg shadow-md shadow-indigo-500/30">
            MDM
          </div>
          <h2 className="text-2xl font-bold text-slate-900 pt-2">{systemName}</h2>
          <p className="text-xs text-slate-500">請登入您的管理員帳號以繼續操作</p>
        </div>
        <form className="space-y-5" onSubmit={handleSubmit}>
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">帳號 (Username)</label>
                <input type="text" required className="form-input mt-0" placeholder="請輸入帳號" value={username} onChange={(e) => setUsername(e.target.value)} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">密碼 (Password)</label>
                <input type="password" required className="form-input mt-0" placeholder="請輸入密碼" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <div className="flex justify-end">
                <Link
                  to="/forgot-password"
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-500 transition-colors"
                >
                  忘記密碼？
                </Link>
              </div>
            </div>
          {error && <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 font-medium">{error}</p>}
          <button type="submit" disabled={loading} className="w-full flex justify-center py-2.5 px-4 border border-transparent text-sm font-semibold rounded-xl text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition disabled:opacity-50">
            {loading ? '登入中...' : '登入控制台'}
          </button>
        </form>
      </div>
    </div>
  );
};
export default Login;