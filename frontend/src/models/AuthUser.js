import api from '../services/api';

class AuthUser {
  static fromStorage() {
    const rawTimeout = localStorage.getItem('sessionTimeoutMinutes');
    const rawPerms = localStorage.getItem('userPermissions');
    let parsedPerms = [];
    let hasPermsLoaded = false;
    if (rawPerms !== null) {
      try {
        const arr = JSON.parse(rawPerms);
        if (Array.isArray(arr)) {
          parsedPerms = arr;
          hasPermsLoaded = true;
        }
      } catch {
        parsedPerms = [];
      }
    }
    const rawDeptId = localStorage.getItem('deptId');
    const rawRoleId = localStorage.getItem('roleId');
    const rawRoleRank = localStorage.getItem('roleRank');
    return new AuthUser({
      token: localStorage.getItem('token'),
      apiMode: localStorage.getItem('apiMode') || 'v2',
      userId: localStorage.getItem('userId'),
      userName: localStorage.getItem('userName'),
      displayName: localStorage.getItem('displayName'),
      email: localStorage.getItem('userEmail'),
      appId: localStorage.getItem('appId'),
      deptId: rawDeptId ? parseInt(rawDeptId, 10) : null,
      departmentCode: localStorage.getItem('departmentCode'),
      isSuperuser: localStorage.getItem('isSuperuser') === 'true',
      permissionLevel: parseInt(localStorage.getItem('permissionLevel') || '1', 10),
      roleId: rawRoleId ? parseInt(rawRoleId, 10) : null,
      roleCode: localStorage.getItem('roleCode') || '',
      roleNameZh: localStorage.getItem('roleNameZh') || '',
      roleRank: rawRoleRank ? parseInt(rawRoleRank, 10) : null,
      dataScope: localStorage.getItem('dataScope') || '',
      permissions: parsedPerms,
      hasPermissionsLoaded: hasPermsLoaded,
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
    this.deptId = data.deptId ?? null;
    this.departmentCode = data.departmentCode || null;
    this.isSuperuser = !!data.isSuperuser;
    this.permissionLevel = data.permissionLevel || 1;
    this.roleId = data.roleId ?? null;
    this.roleCode = data.roleCode || '';
    this.roleNameZh = data.roleNameZh || '';
    this.roleRank = data.roleRank ?? (this.isSuperuser ? 100 : (this.permissionLevel >= 3 ? 70 : (this.permissionLevel === 2 ? 50 : 10)));
    this.dataScope = data.dataScope || (this.isSuperuser ? 'all' : (this.permissionLevel >= 3 ? 'all' : (this.permissionLevel === 2 ? 'department' : 'self')));
    this.permissions = Array.isArray(data.permissions) ? data.permissions : [];
    this.hasPermissionsLoaded = !!data.hasPermissionsLoaded;
    this.sessionTimeoutExempt = !!data.sessionTimeoutExempt;
    this.sessionTimeoutMinutes = data.sessionTimeoutMinutes ?? 60;
  }

  getDisplayName() {
    return (this.displayName || '').trim() || this.userName || '';
  }

  getRoleLabel() {
    return (this.roleNameZh || '').trim() || (
      this.isSuperuser
        ? '超級管理員'
        : this.permissionLevel >= 3
          ? '系統管理員'
          : this.permissionLevel === 2
            ? '部門主管'
            : '普通職員'
    );
  }

  hasPermission(key) {
    if (this.isSuperuser || this.roleCode === 'superadmin') return true;
    if (this.hasPermissionsLoaded) {
      return this.permissions.includes(key);
    }
    if (this.permissionLevel >= 3) {
      return key !== 'roles.manage' && key !== 'database.manage';
    }
    return ['dashboard.view', 'store.view', 'store.download', 'devices.view', 'notifications.view'].includes(key);
  }

  hasAnyPermission(keys = []) {
    if (this.isSuperuser || this.roleCode === 'superadmin') return true;
    return keys.some((k) => this.hasPermission(k));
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
    localStorage.setItem('deptId', this.deptId !== null && this.deptId !== undefined ? String(this.deptId) : '');
    localStorage.setItem('departmentCode', this.departmentCode || '');
    localStorage.setItem('permissionLevel', String(this.permissionLevel || 1));
    localStorage.setItem('roleId', this.roleId !== null && this.roleId !== undefined ? String(this.roleId) : '');
    localStorage.setItem('roleCode', this.roleCode || '');
    localStorage.setItem('roleNameZh', this.roleNameZh || '');
    localStorage.setItem('roleRank', this.roleRank !== null && this.roleRank !== undefined ? String(this.roleRank) : '');
    localStorage.setItem('dataScope', this.dataScope || '');
    if (this.hasPermissionsLoaded) {
      localStorage.setItem('userPermissions', JSON.stringify(this.permissions));
    } else {
      localStorage.removeItem('userPermissions');
    }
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

  static updateAccessStorage(accessData) {
    if (!accessData) return;
    if (accessData.is_superuser !== undefined) {
      localStorage.setItem('isSuperuser', accessData.is_superuser ? 'true' : 'false');
    }
    if (accessData.dept_id !== undefined) {
      localStorage.setItem('deptId', accessData.dept_id !== null ? String(accessData.dept_id) : '');
    }
    if (accessData.department_code !== undefined) {
      localStorage.setItem('departmentCode', accessData.department_code || '');
    }
    if (accessData.role_id !== undefined) {
      localStorage.setItem('roleId', accessData.role_id !== null ? String(accessData.role_id) : '');
    }
    if (accessData.role_code !== undefined) {
      localStorage.setItem('roleCode', accessData.role_code || '');
    }
    if (accessData.role_name_zh !== undefined) {
      localStorage.setItem('roleNameZh', accessData.role_name_zh || '');
    }
    if (accessData.role_rank !== undefined) {
      localStorage.setItem('roleRank', accessData.role_rank !== null ? String(accessData.role_rank) : '');
    }
    if (accessData.data_scope !== undefined) {
      localStorage.setItem('dataScope', accessData.data_scope || '');
    }
    if (Array.isArray(accessData.permissions)) {
      localStorage.setItem('userPermissions', JSON.stringify(accessData.permissions));
    }
    if (accessData.display_name) {
      localStorage.setItem('displayName', String(accessData.display_name));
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
      deptId: data.user?.dept_id ?? null,
      departmentCode: data.user?.department_code,
      isSuperuser: isSuper,
      permissionLevel: data.user?.permission_level,
      roleId: data.user?.role_id ?? null,
      roleCode: data.user?.role_code || '',
      roleNameZh: data.user?.role_name_zh || '',
      roleRank: data.user?.role_rank ?? null,
      dataScope: data.user?.data_scope || '',
      permissions: Array.isArray(data.user?.permissions) ? data.user.permissions : [],
      hasPermissionsLoaded: Array.isArray(data.user?.permissions),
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
      'appId', 'deptId', 'departmentCode', 'permissionLevel',
      'roleId', 'roleCode', 'roleNameZh', 'roleRank', 'dataScope', 'userPermissions',
      'sessionTimeoutExempt', 'sessionTimeoutMinutes',
    ];
    authKeys.forEach(key => localStorage.removeItem(key));
  }
}

export default AuthUser;
