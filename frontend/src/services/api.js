// src/services/api.js
import { API_BASE } from '../utils/constants';
import { WS_BASE } from '../utils/constants';

class ApiService {
  constructor() {
    this.token = localStorage.getItem('token');
  }

  setToken(token) {
    this.token = token;
    localStorage.setItem('token', token);
  }

  // 取得後端 API 版本與執行環境 (pro / dev)，供 Sidebar 顯示
  async getMeta() {
    return this.request('/api/meta', { skipAuth: true });
  }

  clearToken() {
    this.token = null;
    localStorage.removeItem('token');
  }

  async request(endpoint, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    if (this.token && !options.skipAuth) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    try {
      const response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
      });

      if (!response.ok) {
        if (response.status === 401) {
          this.clearToken();
          window.location.href = '/login';
        }

        const errorData = await response.json().catch(() => ({}));

        const error = new Error(`API Error: ${response.status}`);
        error.response = { data: errorData };

        throw error;
      }

      return await response.json();
    } catch (error) {
      console.error('API Request failed:', error);
      throw error;
    }
  }

  // Auth methods
  async login(apiKey) {
    const data = await this.request(`/api/auth/token?api_key=${apiKey}`, {
      method: 'POST',
      skipAuth: true,
    });
    this.setToken(data.access_token);
    return data;
  }

  // Application methods
  async getApplications() {
    return this.request('/api/admin/applications');
  }

  async createApplication(appData) {
    return this.request('/api/admin/applications', {
      method: 'POST',
      body: JSON.stringify(appData),
    });
  }

  async updateApplication(appId, appData) {
    return this.request(`/api/admin/applications/${appId}`, {
      method: 'PUT',
      body: JSON.stringify(appData),
    });
  }

  async deleteApplication(appId, permanent = false) {
    return this.request(`/api/admin/applications/${appId}?permanent=${permanent}`, {
      method: 'DELETE',
    });
  }

  // Branch methods
  async getBranches(applicationId = null) {
    let query = '/api/admin/branches';
    if (applicationId) {
      query += `?application_id=${applicationId}`;
    }
    return this.request(query);
  }

  async createBranch(branchData) {
    return this.request('/api/admin/branches', {
      method: 'POST',
      body: JSON.stringify(branchData),
    });
  }

  async updateBranch(branchId, branchData) {
    return this.request(`/api/admin/branches/${branchId}`, {
      method: 'PUT',
      body: JSON.stringify(branchData),
    });
  }

  async deleteBranch(branchId, permanent = false, deleteFiles = false) {
    return this.request(`/api/admin/branches/${branchId}?permanent=${permanent}&delete_files=${deleteFiles}`, {
      method: 'DELETE',
    });
  }

  // Version methods
  async getVersions(applicationId = null, branchId = null) {
    let query = '/api/admin/versions';
    const params = new URLSearchParams();
    
    if (applicationId) params.append('application_id', applicationId);
    if (branchId) params.append('branch_id', branchId);
    
    if (params.toString()) {
      query += `?${params.toString()}`;
    }
    
    return this.request(query);
  }

  async parseAPK(file) {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`${API_BASE}/api/admin/parse-apk`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.token}`,
      },
      body: formData,
    });
    if (!response.ok) {
      let msg = `Parse APK failed (${response.status})`;
      try {
        const err = await response.json();
        if (err.detail) msg = err.detail;
      } catch (_) {}
      throw new Error(msg);
    }
    return response.json();
  }

  async uploadAPK(formData) {
    try {
      // 將所有參數都放在查詢字符串中
      const queryParams = new URLSearchParams();
      
      // 必要參數
      queryParams.append('application_id', formData.get('application_id'));
      queryParams.append('branch_id', formData.get('branch_id'));
      const vc = formData.get('version_code');
      if (vc !== null && String(vc).trim() !== '') {
        queryParams.append('version_code', vc);
      }
      const vn = formData.get('version_name');
      if (vn !== null && String(vn).trim() !== '') {
        queryParams.append('version_name', vn);
      }
      
      // 額外參數也放在查詢字符串中
      const forceUpdate = formData.get('force_update');
      queryParams.append('force_update', forceUpdate === 'true' || forceUpdate === true ? 'true' : 'false');
      
      const minVersion = formData.get('min_supported_version') || '0';
      queryParams.append('min_supported_version', minVersion);
      
      const releaseNotes = formData.get('release_notes') || '';
      queryParams.append('release_notes', releaseNotes);

      const scheduledAt = formData.get('scheduled_at');
      if (scheduledAt) {
        queryParams.append('scheduled_at', scheduledAt);
      }

      // 只有檔案在 FormData 中
      const uploadFormData = new FormData();
      uploadFormData.append('file', formData.get('file'));

      console.log('Full query string:', queryParams.toString());

      const response = await fetch(`${API_BASE}/api/admin/upload-apk?${queryParams.toString()}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.token}`,
        },
        body: uploadFormData,
      });

      if (!response.ok) {
        let errorMessage = `Upload failed with status ${response.status}`;
        try {
          const errorData = await response.json();
          if (errorData.detail) {
            errorMessage = errorData.detail;
          }
        } catch (e) {
          // 無法解析錯誤響應
        }
        throw new Error(errorMessage);
      }

      return response.json();
    } catch (error) {
      console.error('Upload error:', error);
      throw error;
    }
  }

  async get(endpoint) {
    const headers = {
      'Authorization': `Bearer ${this.token}`,
    };

    try {
      const response = await fetch(`${API_BASE}${endpoint}`, {
        method: 'GET',
        headers,
      });

      if (!response.ok) {
        if (response.status === 401) {
          this.clearToken();
          window.location.href = '/login';
        }
        throw new Error(`API Error: ${response.status}`);
      }

      return await response.json();
    } catch (error) {
      console.error('API Request failed:', error);
      throw error;
    }
  }

  async updateVersion(versionId, versionData) {
    return this.request(`/api/admin/versions/${versionId}`, {
      method: 'PUT',
      body: JSON.stringify(versionData),
    });
  }

  async deleteVersion(versionId, permanent = false, deleteFile = false) {
    return this.request(`/api/admin/versions/${versionId}?permanent=${permanent}&delete_file=${deleteFile}`, {
      method: 'DELETE',
    });
  }

  // Update logs
  async getUpdateLogs(filters = {}) {
    const params = new URLSearchParams();
    Object.keys(filters).forEach(key => {
      if (filters[key]) params.append(key, filters[key]);
    });
    
    let query = '/api/admin/logs';
    if (params.toString()) {
      query += `?${params.toString()}`;
    }
    
    return this.request(query);
  }

  // V2 Login (Username + Password)
  async loginV2(username, password) {
    const formData = new URLSearchParams();
    formData.append('username', username);
    formData.append('password', password);

    const response = await fetch(`${API_BASE}/api/v2/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.detail || '登入失敗');
    }

    const data = await response.json();

    await this.setToken(data.access_token);

    return data;
  }

  // Users Management V2
  async getUsers() { return this.request('/api/v2/admin/users'); }
  async getAssignableUsers() { return this.request('/api/v2/admin/assignable-users'); }
  async sendNotification(payload) {
    return this.request('/api/v2/admin/notifications/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  async getNotifications({ limit = 50, targetType = '' } = {}) {
    const params = new URLSearchParams();
    params.append('limit', String(limit));
    if (targetType) params.append('target_type', targetType);
    return this.request(`/api/v2/admin/notifications?${params.toString()}`);
  }
  async getNotificationDeliveries(notificationId) {
    return this.request(`/api/v2/admin/notifications/${notificationId}/deliveries`);
  }
  async revokeNotification(notificationId) {
    return this.request(`/api/v2/admin/notifications/${notificationId}/revoke`, {
      method: 'POST',
    });
  }
  async getActiveWebNotifications() {
    return this.request('/api/v2/notifications/active');
  }
  async ackWebNotification(notificationId) {
    return this.request(`/api/v2/notifications/${notificationId}/ack`, {
      method: 'POST',
    });
  }
  async getDepartments() { return this.request('/api/v2/departments'); }
  async getAdminDepartments() { return this.request('/api/v2/admin/departments'); }
  async createDepartment(data) { return this.request('/api/v2/admin/departments', { method: 'POST', body: JSON.stringify(data) }); }
  async updateDepartment(deptId, data) { return this.request(`/api/v2/admin/departments/${deptId}`, { method: 'PUT', body: JSON.stringify(data) }); }
  async deleteDepartment(deptId, force = false) { return this.request(`/api/v2/admin/departments/${deptId}?force=${force}`, { method: 'DELETE' }); }
  async getAppVersionDistribution(includeInactive = false) {
    return this.request(`/api/v2/admin/dashboard/app-version-distribution?include_inactive=${includeInactive}`);
  }
  async getAppConfigDistribution(includeInactive = false) {
    return this.request(`/api/v2/admin/dashboard/app-config-distribution?include_inactive=${includeInactive}`);
  }
  async bulkUpdateAppConfigs(payload) {
    return this.request('/api/v2/admin/dashboard/app-configs/bulk-update', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  async createUser(data) { return this.request('/api/v2/admin/users', { method: 'POST', body: JSON.stringify(data) }); }
  async deleteUser(userId) { return this.request(`/api/v2/admin/users/${userId}`, { method: 'DELETE' }); }
  async toggleUserActiveStatus(userId) { return this.request(`/api/v2/admin/users/${userId}/toggle-active`, { method: 'PATCH' }); }
  async updateUserPermission(userId, action) { return this.request(`/api/v2/admin/users/${userId}/permission?action=${action}`, { method: 'PATCH' }); }
  async updateUserAppPermissions(userId, selectedApp) { return this.request(`/api/v2/admin/users/${userId}/AppPermissions`, { method: 'PATCH', body: JSON.stringify(selectedApp), }); }

  // Store Management V2
  async getStoreApps() { return this.request('/api/v2/admin/store/apps'); }
  async getStoreAppDetails(appId) { return this.request(`/api/v2/admin/store/apps/${appId}/details`); }

  // Device V2 APIs
  async sendDeviceCommandV2(androidId, payload) {
    return this.request(`/api/v2/admin/devices/${androidId}/command`, {
      method: 'POST', body: JSON.stringify(payload)
    });
  }
  async getDeviceCommandResult(androidId, taskId) {
    return this.request(`/api/v2/admin/devices/${androidId}/command-result/${encodeURIComponent(taskId)}`);
  }
  async getDeviceCommandHistory(androidId, { action = '', limit = 50, excludeInput = true } = {}) {
    const params = new URLSearchParams();
    if (action) params.append('action', action);
    params.append('limit', String(limit));
    params.append('exclude_input', excludeInput ? 'true' : 'false');
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/command-history?${params.toString()}`);
  }
  async getDeviceInstalledApps(androidId) {
    return this.request(`/api/v2/admin/devices/${androidId}/installed-apps`);
  }
  async getDeviceLocationHistory(androidId, date = null) {
    const query = date ? `?date=${encodeURIComponent(date)}` : '';
    return this.request(`/api/v2/admin/devices/${androidId}/location-history${query}`);
  }
  async getDeviceBatteryHistory(androidId, { date = null, hours = 24, limit = 600 } = {}) {
    const params = new URLSearchParams();
    if (date) {
      params.append('date', date);
    } else {
      params.append('hours', String(hours));
    }
    params.append('limit', String(limit));
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/battery-history?${params.toString()}`);
  }

  // Factory Wi-Fi Indoor Positioning & AP Anchors
  async getDeviceIndoorHistory(androidId, { date = null, limit = 100 } = {}) {
    const params = new URLSearchParams();
    if (date) params.append('date', date);
    params.append('limit', String(limit));
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/indoor-history?${params.toString()}`);
  }
  async getIndoorApAnchors() {
    return this.request('/api/v2/admin/indoor/ap-anchors');
  }
  async saveIndoorApAnchor(data) {
    return this.request('/api/v2/admin/indoor/ap-anchors', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
  async updateIndoorApAnchor(anchorId, data) {
    return this.request(`/api/v2/admin/indoor/ap-anchors/${anchorId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }
  async deleteIndoorApAnchor(anchorId) {
    return this.request(`/api/v2/admin/indoor/ap-anchors/${anchorId}`, {
      method: 'DELETE',
    });
  }

  // Enterprise Wi-Fi Profiles, Canary Test & Batch Rollout
  async getWifiProfiles() {
    return this.request('/api/v2/admin/wifi-profiles');
  }
  async createWifiProfile(data) {
    return this.request('/api/v2/admin/wifi-profiles', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
  async updateWifiProfile(profileId, data) {
    return this.request(`/api/v2/admin/wifi-profiles/${profileId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }
  async deleteWifiProfile(profileId) {
    return this.request(`/api/v2/admin/wifi-profiles/${profileId}`, {
      method: 'DELETE',
    });
  }
  async testWifiProfile(profileId, payload) {
    return this.request(`/api/v2/admin/wifi-profiles/${profileId}/test`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  async deployWifiProfile(profileId, payload) {
    return this.request(`/api/v2/admin/wifi-profiles/${profileId}/deploy`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  // V2 Session Config & RBAC
  async getSessionConfig() {
    return this.request('/api/v2/auth/session-config');
  }

  async getMyPermissions() {
    return this.request('/api/v2/auth/me/permissions');
  }

  async getPermissionsCatalog() {
    return this.request('/api/v2/admin/permissions/catalog');
  }

  async getRoles() {
    return this.request('/api/v2/admin/roles');
  }

  async createRole(data) {
    return this.request('/api/v2/admin/roles', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateRole(roleId, data) {
    return this.request(`/api/v2/admin/roles/${roleId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteRole(roleId) {
    return this.request(`/api/v2/admin/roles/${roleId}`, {
      method: 'DELETE',
    });
  }

  async getDepartmentPolicies(params = {}) {
    const qs = new URLSearchParams();
    if (params.dept_id) qs.set('dept_id', String(params.dept_id));
    if (params.role_id) qs.set('role_id', String(params.role_id));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/v2/admin/department-policies${suffix}`);
  }

  async updateDepartmentPolicies(data) {
    return this.request('/api/v2/admin/department-policies', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async updateUserRoleDept(userId, data) {
    return this.request(`/api/v2/admin/users/${userId}/role-dept`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // V2 Current User Profile
  async getMyProfile() {
    return this.request('/api/v2/users/me');
  }

  async updateMyProfile(data) {
    return this.request('/api/v2/users/me/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async changeMyPassword(data) {
    return this.request('/api/v2/users/me/password', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // System settings
  async getSystemSettings() {
    return this.request('/api/admin/settings');
  }

  async updateSystemSettings(settings) {
    return this.request('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  }

  async testEmailSettings(data) {
    return this.request('/api/admin/settings/email/test', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // API Key management
  async getApiKeys() {
    return this.request('/api/admin/api-keys');
  }

  async createApiKey(data) {
    return this.request('/api/admin/api-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async revokeApiKey(keyId) {
    return this.request(`/api/admin/api-keys/${keyId}/revoke`, {
      method: 'POST',
    });
  }

  // Database management
  async getDatabaseStats() {
    return this.request('/api/admin/database/stats');
  }

  async getDatabaseBackups() {
    return this.request('/api/admin/database/backups');
  }

  async backupDatabase() {
    return this.request('/api/admin/database/backup', {
      method: 'POST',
    });
  }

  async downloadDatabaseBackup(filename) {
    const token = this.token || localStorage.getItem('token') || '';
    const response = await fetch(
      `${API_BASE}/api/admin/database/backups/${encodeURIComponent(filename)}/download`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} }
    );
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.detail || `下載失敗 (${response.status})`);
    }
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  }

  async deleteDatabaseBackup(filename) {
    return this.request(`/api/admin/database/backups/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    });
  }

  async previewDatabaseTable(tableName, { limit = 50, offset = 0 } = {}) {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return this.request(
      `/api/admin/database/tables/${encodeURIComponent(tableName)}/preview?${params.toString()}`
    );
  }

  async exportDatabaseTable(tableName, format = 'csv', limit = 50000) {
    const token = this.token || localStorage.getItem('token') || '';
    const params = new URLSearchParams({
      table: tableName,
      format,
      limit: String(limit),
    });
    const response = await fetch(`${API_BASE}/api/admin/database/export?${params.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.detail || `匯出失敗 (${response.status})`);
    }
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    link.download = `${tableName}_${today}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  }

  async previewDatabaseCleanup(payload) {
    return this.request('/api/admin/database/cleanup/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async cleanupDatabase(payload = { days: 90, targets: ['update_logs', 'orphan_apks'] }) {
    return this.request('/api/admin/database/cleanup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async optimizeDatabaseTables(tables = null) {
    return this.request('/api/admin/database/optimize', {
      method: 'POST',
      body: JSON.stringify(tables ? { tables } : {}),
    });
  }

  async createDevice(deviceData) {
    return this.request('/api/admin/devices', {
      method: 'POST',
      body: JSON.stringify(deviceData),
    });
  }

  async getDevices(queryString = '') {
    console.log(queryString);
    return this.request(`/api/admin/devices?${queryString}`);
  }

  async getDeviceDetails(deviceId) {
    return this.request(`/api/admin/devices/${deviceId}?include_logs=true`);
  }

  async updateDevice(deviceId, deviceData) {
    return this.request(`/api/admin/devices/${deviceId}`, {
      method: 'PUT',
      body: JSON.stringify(deviceData),
    });
  }

  async deleteDevice(deviceId, permanent = false) {
    return this.request(`/api/admin/devices/${deviceId}?permanent=${permanent}`, {
      method: 'DELETE',
    });
  }

  async activateDevice(deviceId) {
    return this.request(`/api/admin/devices/${deviceId}/activate`, {
      method: 'POST',
    });
  }

  async sendDeviceCommand(androidId, commandPayload) {
    return this.request(`/api/v2/admin/devices/${androidId}/command`, {
      method: 'POST',
      body: JSON.stringify(commandPayload),
    });
  }

  async getDeviceStatistics(days = 30) {
    return this.request(`/api/admin/devices/stats/summary?days=${days}`);
  }

  async bulkDeactivateDevices(daysInactive) {
    return this.request(`/api/admin/devices/bulk/deactivate?days_inactive=${daysInactive}`, {
      method: 'POST',
    });
  }

  // Statistics
  async getStatistics(period = 'week') {
    return this.request(`/api/admin/statistics?period=${period}`);
  }

  // Version check
  async checkVersion(data) {
    return this.request('/api/check-version', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Download reporting
  async reportDownload(data) {
    return this.request('/api/report-download', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Device V2 APIs
  async getAllDevicesV2() {
    return this.request('/api/v2/admin/devices');
  }

  // 取得指定裝置的 App Config
  async getDeviceAppConfig(androidId, appId) {
    return this.request(`/api/v2/admin/devices/${androidId}/configs/${appId}`);
  }

  // 更新指定裝置的 App Config
  async updateDeviceAppConfig(androidId, appId, configData) {
    return this.request(`/api/v2/admin/devices/${androidId}/configs/${appId}`, {
      method: 'POST',
      body: JSON.stringify(configData),
    });
  }

  // ==================== 螢幕遠端控制 API ====================
  
  /**
   * 啟動或更新螢幕截取（開始推送畫面）
   * @param {string} androidId - 設備的 Android ID
   * @param {number} quality - JPEG 壓縮品質 (1-100)
   * @param {number} scale - 縮放倍數 (1=原尺寸, 2=50%, 3=33%, 4=25%)
   */
  async startScreenCapture(androidId, quality = 50, scale = 2) {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/start`, {
      method: 'POST',
      body: JSON.stringify({ quality, scale }),
    });
  }

  /**
   * 停止螢幕截取
   * @param {string} androidId - 設備的 Android ID
   */
  async stopScreenCapture(androidId) {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/stop`, {
      method: 'POST',
    });
  }

  /**
   * 發送統一手勢（tap / long-press / swipe / drag / multi-touch）
   * @param {string} androidId - 設備的 Android ID
   * @param {Array} strokes - 手勢筆劃陣列
   */
  async sendGesture(androidId, strokes) {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/gesture`, {
      method: 'POST',
      body: JSON.stringify({ strokes }),
    });
  }

  /**
   * 發送觸控事件（點擊螢幕）
   * @param {string} androidId - 設備的 Android ID
   * @param {number} x - X 座標
   * @param {number} y - Y 座標
   * @param {string} action - 'tap' | 'down' | 'move' | 'up' (預設: tap)
   */
  async sendTouchEvent(androidId, x, y, action = 'tap') {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/touch`, {
      method: 'POST',
      body: JSON.stringify({ x, y, action }),
    });
  }

  /**
   * 發送按鍵事件（虛擬按鍵）
   * @param {string} androidId - 設備的 Android ID
   * @param {number} keycode - Android Keycode (3=HOME, 4=BACK, 187=RECENT)
   */
  async sendKeyEvent(androidId, keycode) {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/key`, {
      method: 'POST',
      body: JSON.stringify({ keycode }),
    });
  }

  /**
   * 發送文字輸入（輸入文字到焦點輸入框）
   * @param {string} androidId - 設備的 Android ID
   * @param {string} text - 要輸入的文字
   */
  async sendTextInput(androidId, text) {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/input`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  }

  /**
   * 發送滑動手勢（swipe）
   * @param {string} androidId - 設備的 Android ID
   * @param {number} startX - 起始 X 座標
   * @param {number} startY - 起始 Y 座標
   * @param {number} endX - 結束 X 座標
   * @param {number} endY - 結束 Y 座標
   * @param {number} duration - 持續時間（毫秒，預設 300ms）
   */
  async sendSwipeGesture(androidId, startX, startY, endX, endY, duration = 300) {
    return this.request(`/api/v2/admin/devices/${encodeURIComponent(androidId)}/screen/swipe`, {
      method: 'POST',
      body: JSON.stringify({
        start_x: startX,
        start_y: startY,
        end_x: endX,
        end_y: endY,
        duration,
      }),
    });
  }

  /**
   * 旋轉螢幕方向
   * @param {string} androidId - 設備的 Android ID
   * @param {number} rotation - 0=正常, 1=90度, 2=180度, 3=270度
   */
  async rotateScreen(androidId, rotation) {
    return this.sendDeviceCommandV2(androidId, {
      action: 'DC_rotate_screen',
      target_app: 'com.kowloondairy.mdmapp',
      task_id: `rotate_${Date.now()}`,
      rotation: rotation
    });
  }

  /**
   * 截取單一畫面快照（非即時串流）
   * @param {string} androidId - 設備的 Android ID
   * @returns {Promise<{image_base64: string}>} Base64 編碼的 JPEG 圖片
   */
  async captureScreenshot(androidId) {
    return this.sendDeviceCommandV2(androidId, {
      action: 'DC_screenshot',
      target_app: 'com.kowloondairy.mdmapp',
      task_id: `screenshot_${Date.now()}`
    });
  }

  /**
   * 取得螢幕即時串流的 WebSocket URL
   * @param {string} androidId - 設備的 Android ID
   * @returns {string} WebSocket URL
   */
  getScreenStreamWSUrl(androidId) {
    const token = this.token || localStorage.getItem('token') || '';
    return `${WS_BASE}/api/v2/ws/screen/live/${encodeURIComponent(androidId)}?token=${encodeURIComponent(token)}`;
  }
  async forgotPassword(email) {
    return this.request('/api/v2/auth/forgotPassword', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({ email }),
    });
  }

  async resetPassword(token, newPassword) {
    return this.request('/api/v2/auth/resetPassword', {
      method: 'POST',
      skipAuth: true,
      body: JSON.stringify({
        token: token,
        new_password: newPassword
      }),
    });
  }
}

const apiService = new ApiService();
export default apiService;