-- ============================================================================
-- MDM Database Cleanup & Optimization Script (MariaDB / MySQL)
-- Reference schema: /schema.sql
--
-- 本腳本供 DBA / 維護人員檢視後手動執行：
--   1. 第一部分：安全清理 9 個完全重複／冗餘索引（不改動任何欄位、外鍵與商業邏輯）
--   2. 第二部分：補齊高頻查詢複合索引（與後端啟動自動遷移等價）
--   3. 第三部分：建議先備份後再執行的可選清理項目（註解保護，視需求解除註解）
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 第一部分：移除重複與冗餘索引（安全性高，可直接執行）
-- 注意：若部分索引先前已移除，執行前可先用 SHOW INDEX FROM <table> 確認。
-- ----------------------------------------------------------------------------

-- 1. admin_users: UNIQUE KEY username / email 已具備索引功能
ALTER TABLE `admin_users`
  DROP INDEX `idx_username`,
  DROP INDEX `idx_email`;

-- 2. api_keys: UNIQUE KEY `key` 已具備索引功能
ALTER TABLE `api_keys`
  DROP INDEX `idx_api_key`;

-- 3. applications: UNIQUE KEY app_id 已具備索引功能
ALTER TABLE `applications`
  DROP INDEX `idx_app_id`;

-- 4. branches: UNIQUE KEY unique_app_branch (application_id, branch_name) 最左前綴已覆蓋 application_id
ALTER TABLE `branches`
  DROP INDEX `idx_application_id`;

-- 5. versions: UNIQUE KEY unique_version (application_id, branch_id, version_code) 與 idx_app_branch_version 完全重疊
ALTER TABLE `versions`
  DROP INDEX `idx_app_branch_version`;

-- 6. screen_control_logs / screen_control_sessions / system_settings: PRIMARY KEY (id) 不需額外建 id 普通索引
ALTER TABLE `screen_control_logs`
  DROP INDEX `ix_screen_control_logs_id`;

ALTER TABLE `screen_control_sessions`
  DROP INDEX `ix_screen_control_sessions_id`;

ALTER TABLE `system_settings`
  DROP INDEX `ix_system_settings_id`;


-- ----------------------------------------------------------------------------
-- 第二部分：效能查詢索引建議（對電量走勢圖與指令歷史查詢特別有效）
-- （若後端 main.py 已啟動過，部分索引可能已自動建立）
-- ----------------------------------------------------------------------------

-- 電量走勢圖與指定日期軌跡查詢索引：
-- ALTER TABLE `device_location_history`
--   ADD INDEX `idx_dlh_device_time` (`device_id`, `gps_time`, `created_at`);

-- 設備指令回報查詢索引：
-- ALTER TABLE `device_command_results`
--   ADD INDEX `idx_dcr_device_created` (`device_id`, `created_at`);


-- ----------------------------------------------------------------------------
-- 第三部分：可選進階結構清理（執行前請先備份並確認無既有依賴）
-- ----------------------------------------------------------------------------

-- [可選 1] 檢查並清理 devices 未使用遺留欄位 (imei, serial_number, app_version)
-- 建議先確認非空筆數為 0：
-- SELECT COUNT(*) AS non_empty_legacy
-- FROM `devices`
-- WHERE `imei` IS NOT NULL OR `serial_number` IS NOT NULL OR `app_version` IS NOT NULL;
--
-- ALTER TABLE `devices`
--   DROP COLUMN `imei`,
--   DROP COLUMN `serial_number`,
--   DROP COLUMN `app_version`;

-- [可選 2] 修正 devices.android_id 為 UNIQUE（與 SQLAlchemy model 對齊；需先確認無重複 android_id）
-- SELECT `android_id`, COUNT(*) AS cnt FROM `devices` GROUP BY `android_id` HAVING cnt > 1;
-- ALTER TABLE `devices`
--   DROP INDEX `idx_android_id`,
--   ADD UNIQUE KEY `uk_devices_android_id` (`android_id`);

-- [可選 3] 移除 admin_users.app_id 上無效的長 TEXT 前綴索引
-- ALTER TABLE `admin_users` DROP INDEX `fk_admin_users_app_id`;

-- [可選 4] 統一排序規則 (Collation) 至 utf8mb4_unicode_ci，避免 JOIN 時出現 Illegal mix of collations
-- ALTER TABLE `department` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ALTER TABLE `device_app_configs` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ALTER TABLE `device_command_results` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ALTER TABLE `device_installed_apps` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ALTER TABLE `device_location_history` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- ALTER TABLE `device_pending_commands` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- [可選 5] 為 device_app_configs 與 device_pending_commands 補上級聯外鍵，刪除裝置時自動清除關聯紀錄
-- 執行前請先清除孤兒資料：
-- DELETE FROM `device_app_configs` WHERE `device_id` NOT IN (SELECT `id` FROM `devices`);
-- DELETE FROM `device_pending_commands` WHERE `device_id` NOT IN (SELECT `id` FROM `devices`);
-- ALTER TABLE `device_app_configs`
--   ADD CONSTRAINT `fk_dac_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE;
-- ALTER TABLE `device_pending_commands`
--   ADD CONSTRAINT `fk_dpc_device` FOREIGN KEY (`device_id`) REFERENCES `devices` (`id`) ON DELETE CASCADE;

-- [可選 6] View 清理：device_update_history 目前未被程式使用；latest_versions 建議依 version_code 而非 id 取最新
-- DROP VIEW IF EXISTS `device_update_history`;
