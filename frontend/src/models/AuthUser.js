import api from '../services/api';

class AuthUser {
  static fromStorage() {
    const rawTimeout = localStorage.getItem('sessionTimeoutMinutes');
    return new AuthUser({
      token: localStorage.getItem('token'),
      apiMode: localStorage.getItem('apiMode') || 'v2',
      userId: localStorage.getItem('userId'),
      userName: localStorage.getItem('userName'),
      displayName: localStorage.getItem('displayName'),
      email: localStorage.getItem('userEmail'),
      appId: localStorage.getItem('appId'),
      departmentCode: localStorage.getItem('departmentCode'),
      isSuperuser: localStorage.getItem('isSuperuser') === 'true',
      permissionLevel: parseInt(localStorage.getItem('permissionLevel') || '1', 10),
      sessionTimeoutExempt: localStorage.getItem('sessionTimeoutExempt') === 'true',
      sessionTimeoutMinutes: rawTimeout ? parseInt(rawTimeout, 10) : 60,
    });
  }

  constructor(data = {}) {
    this.token = data.token || null;
    this.apiMode = data.apiMode || 'v2';
    this.userId = data.userId || null;
    this.userName = data.userName || '';
    this.displayName = data.displayName || '';
    this.email = data.email || '';
    this.appId = data.appId || null;
    this.departmentCode = data.departmentCode || null;
    this.isSuperuser = !!data.isSuperuser;
    this.permissionLevel = data.permissionLevel || 1;
    this.sessionTimeoutExempt = !!data.sessionTimeoutExempt;
    this.sessionTimeoutMinutes = data.sessionTimeoutMinutes ?? 60;
  }

  getDisplayName() {
    return (this.displayName || '').trim() || this.userName || '';
  }

  saveToStorage() {
    localStorage.setItem('token', this.token || '');
    localStorage.setItem('apiMode', this.apiMode || 'v2');
    localStorage.setItem('isSuperuser', this.isSuperuser ? 'true' : 'false');
    localStorage.setItem('userId', String(this.userId || ''));
    localStorage.setItem('userName', this.userName || '');
    localStorage.setItem('displayName', this.displayName || '');
    localStorage.setItem('userEmail', this.email || '');
    localStorage.setItem('appId', this.appId || '');
    localStorage.setItem('departmentCode', this.departmentCode || '');
    localStorage.setItem('permissionLevel', String(this.permissionLevel || 1));
    localStorage.setItem('sessionTimeoutExempt', this.sessionTimeoutExempt ? 'true' : 'false');
    if (this.sessionTimeoutMinutes !== null && this.sessionTimeoutMinutes !== undefined) {
      localStorage.setItem('sessionTimeoutMinutes', String(this.sessionTimeoutMinutes));
    } else {
      localStorage.removeItem('sessionTimeoutMinutes');
    }
  }

  static updateProfileStorage({ displayName, email }) {
    if (displayName !== undefined && displayName !== null) {
      localStorage.setItem('displayName', String(displayName));
    }
    if (email !== undefined && email !== null) {
      localStorage.setItem('userEmail', String(email));
    }
  }

  static async loginWithCredentials(username, password) {
    const data = await api.loginV2(username, password);
    
    const isSuper = Boolean(data.user?.is_superuser);
    const uid = data.user?.user_id;
    const isExempt = Boolean(data.session_timeout_exempt ?? data.user?.session_timeout_exempt ?? (String(uid) === '1'));
    const timeoutMins = isExempt ? null : (data.session_timeout_minutes ?? data.user?.session_timeout_minutes ?? 60);
    
    const user = new AuthUser({
      token: data.access_token,
      apiMode: 'v2',
      userId: uid,
      userName: data.user?.user_name,
      displayName: data.user?.display_name || data.user?.user_name,
      email: data.user?.email || '',
      appId: data.user?.app_id,
      departmentCode: data.user?.department_code,
      isSuperuser: isSuper,
      permissionLevel: data.user?.permission_level,
      sessionTimeoutExempt: isExempt,
      sessionTimeoutMinutes: timeoutMins,
    });

    user.saveToStorage();

    return user;
  }

  static async loginWithApiKey(apiKey) {
    const data = await api.loginV2(apiKey);
    
    const user = new AuthUser({
      token: data.access_token,
      apiMode: 'v1',
      userName: `API_KEY_${apiKey.substring(0, 4)}...`,
      displayName: `API Key (${apiKey.substring(0, 4)}...)`,
      isSuperuser: false,
      permissionLevel: 1,
      sessionTimeoutExempt: false,
      sessionTimeoutMinutes: 60,
    });

    user.saveToStorage();

    return user;
  }

  isAccessibleLevel(requiredLevel) {
    if (this.isSuperuser) return true;
    return this.permissionLevel >= requiredLevel;
  }

  static logoutAndClear() {
    const authKeys = [
      'token', 'apiMode', 'isSuperuser', 'userId', 'userName',
      'displayName', 'userEmail',
      'appId', 'departmentCode', 'permissionLevel',
      'sessionTimeoutExempt', 'sessionTimeoutMinutes',
    ];
    authKeys.forEach(key => localStorage.removeItem(key));
  }
}

export default AuthUser;
