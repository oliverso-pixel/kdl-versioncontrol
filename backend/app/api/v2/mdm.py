from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect, Query, Request
from starlette.websockets import WebSocketState
from fastapi.responses import JSONResponse
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_, text, func
from pydantic import BaseModel
from typing import Dict, Any, List, Optional, Literal
from datetime import datetime, time, date, timedelta
from ...database import get_db, get_mssql_db
from ...config import settings
from ...core.security import verify_token, verify_api_key
from ...core.rbac import (
    UserAccess,
    filter_devices_query,
    require_device_access,
    require_permission,
)
from ...core.utils import (
    get_hkt_now, hkt_naive_now, hkt_naive_to_epoch_ms,
    hkt_naive_to_iso, parse_scheduled_at_hkt,
)
from ...core.redis_manager import redis_manager
from ...core.geocoder import reverse_geocode_zh
from ...core.system_settings import is_mssql_sync_allowed_now
from ...core.device_commands import (
    CommandRejected,
    SUPERUSER_ONLY_ACTIONS,
    prepare_admin_command,
    _is_valid_wifi_name,
    _is_valid_wifi_password,
)
from ...core.wifi_profile_crypto import encrypt_wifi_password, decrypt_wifi_password
from ...models import (
    Device, Application, Branch, Version, SystemSetting,
    UpdateLog, AdminUser, MdmNotification, MdmNotificationDelivery, MdmNotificationWebAck,
    WifiApAnchor, WifiProfile,
)
from ...models.department import Department
import json
import hashlib
import secrets
import string
import logging
import base64

logger = logging.getLogger("v2.mdm.websocket")
logger.setLevel(logging.INFO)

router = APIRouter(tags=["MDM Control (v2)"])

def generate_device_key():
    alphabet = string.ascii_letters + string.digits
    return ''.join(secrets.choice(alphabet) for _ in range(32))

class DeviceRegisterRequest(BaseModel):
    android_id: str
    device_model: str
    os_version: str
    hardware_id: Optional[str] = None
    additional_info: Optional[Dict] = None
    app_signature: Optional[Dict] = None

# ----------------- HTTP Endpoints ----------------- #

@router.post("/devices/register")
async def register_device(
    payload: DeviceRegisterRequest,
    db: Session = Depends(get_db)
):
    """1. 設備首次登記 (防重複機制 + 儲存 additional_info)"""

    logger.info(f"📥 [/devices/register] 收到設備登記請求 Data: {payload.dict()}")

    device = None
    
    # 將 dict 轉為 JSON 字串以便存入 TEXT 欄位
    add_info_str = json.dumps(payload.additional_info) if payload.additional_info else None
    
    if payload.hardware_id:
        device = db.query(Device).filter(Device.hardware_id == payload.hardware_id).first()
        
    if not device:
        device = db.query(Device).filter(Device.android_id == payload.android_id).first()
    
    new_key = generate_device_key()
    
    if device:
        # 裝置已存在 -> 更新資料
        device.android_id = payload.android_id 
        device.hardware_id = payload.hardware_id if payload.hardware_id else device.hardware_id
        device.device_api_key = new_key
        device.device_model = payload.device_model
        device.os_version = payload.os_version
        device.app_signature = payload.app_signature
        
        if add_info_str:
            device.additional_info = add_info_str
            
        device.is_active = True
    else:
        # 全新裝置 -> 寫入所有資料
        device = Device(
            android_id=payload.android_id,
            hardware_id=payload.hardware_id,
            device_model=payload.device_model,
            os_version=payload.os_version,
            app_signature=payload.app_signature,
            device_api_key=new_key,
            additional_info=add_info_str  # 寫入 additional_info
        )
        db.add(device)
    
    db.commit()
    return {"status": "success", "android_id": payload.android_id, "api_key": new_key}

@router.post("/devices/{android_id}/report-data")
async def report_app_data(
    android_id: str,
    api_key: str,
    payload: dict,
    db: Session = Depends(get_db)
):
    """MDM App 回傳 App A 的資料"""
    device = db.query(Device).filter(and_(Device.android_id == android_id, Device.device_api_key == api_key)).first()
    if not device:
        raise HTTPException(status_code=401, detail="Unauthorized")
    
    # 存入資料庫
    db.execute(
        text("INSERT INTO device_command_results (device_id, task_id, action, result_data) VALUES (:d, :t, :a, :r)"),
        {"d": device.id, "t": payload.get('task_id', 'none'), "a": payload.get('action'), "r": json.dumps(payload.get('data'))}
    )
    db.commit()
    return {"status": "recorded"}

@router.post("/admin/devices/{android_id}/screen/control")
async def screen_control(
    android_id: str,
    action: str,  # "start_capture" | "stop_capture" | "tap" | "swipe" | "key"
    params: dict = {},
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """遠端螢幕控制"""
    
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)
    
    task_id = f"screen_{int(get_hkt_now().timestamp()*1000)}"
    
    command = {
        "task_id": task_id,
        "target_app": "com.kowloondairy.mdmapp",
        "action": f"DC_{action}",
        **params
    }

    # 這裡的 action/params 由呼叫端自訂：重設鎖定畫面密碼只能走 /command
    # （那裡才有 superuser 檢查與遮蔽密碼的歷史紀錄），否則可從這裡繞過
    if command.get("action") in SUPERUSER_ONLY_ACTIONS:
        raise HTTPException(status_code=403, detail="This command must use the command endpoint")
       
    success = await ws_manager.send_command(android_id, command)
    
    if not success:
        raise HTTPException(status_code=400, detail="Device offline")
    
    return {"status": "command_sent", "task_id": task_id}

# ----------------- WebSocket Manager ----------------- #

def _is_ws_connected(websocket: WebSocket) -> bool:
    return (
        websocket.application_state == WebSocketState.CONNECTED
        and websocket.client_state == WebSocketState.CONNECTED
    )


class DeviceWSManager:
    def __init__(self):
        self.active_devices: Dict[str, WebSocket] = {}
        # Reset Ready（可否遠端重設鎖定畫面密碼），由裝置在 status_update 回報。
        # 刻意只放記憶體、不加 DB 欄位：本專案沒有 migration，漏跑 ALTER TABLE 會弄壞所有裝置查詢。
        # 伺服器重啟後會暫時顯示「未就緒」，直到各裝置下一次回報。
        self.reset_ready: Dict[str, bool] = {}
        # 加密新密碼用：裝置回報的公開鎖匙與一次性號碼 (nonce)。同樣只放記憶體。
        # 號碼用過即刪，要等裝置下一次回報新號碼才能再重設（防止重播）。
        self.reset_public_key: Dict[str, str] = {}
        self.reset_nonce: Dict[str, str] = {}
        # Current Wi-Fi：裝置目前連著的 Wi-Fi 名稱（None = 不是 Wi-Fi 或讀不到）。同樣只放記憶體。
        self.current_wifi: Dict[str, Optional[str]] = {}
        # 最新 Wi-Fi BSSID / AP 掃描快照（供前端「室內定位」即時顯示與自動探索未標記 AP）
        self.latest_wifi_scan: Dict[str, dict] = {}
        # 最新即時充電狀態快照（電源插拔事件會即時寫入）
        self.charging_status: Dict[str, dict] = {}

    async def connect(self, websocket: WebSocket, android_id: str, db: Session):
        await websocket.accept()
        old = self.active_devices.get(android_id)
        self.active_devices[android_id] = websocket
        if old is not None and old is not websocket and old.application_state == WebSocketState.CONNECTED:
            try:
                await old.close(code=1000)
            except Exception:
                pass
        if self.active_devices.get(android_id) is websocket:
            db.execute(text("UPDATE devices SET is_online = 1, last_check_time = NOW() WHERE android_id = :aid"), {"aid": android_id})
            db.commit()

    def is_current(self, android_id: str, websocket: WebSocket) -> bool:
        return self.active_devices.get(android_id) is websocket

    def disconnect(self, android_id: str, db: Session = None, websocket: WebSocket = None):
        current = self.active_devices.get(android_id)
        if current is None:
            return
        if websocket is not None and current is not websocket:
            return
        del self.active_devices[android_id]
        if db is not None:
            db.execute(text("UPDATE devices SET is_online = 0 WHERE android_id = :aid"), {"aid": android_id})
            db.commit()

    async def send_command(self, android_id: str, command: dict) -> bool:
        """發送指令給指定設備，成功回傳 True，設備離線或發送失敗回傳 False"""
        websocket = self.active_devices.get(android_id)
        if websocket is None:
            logger.warning(f"⚠️ [WS 指令發送失敗] 設備不在線: {android_id}")
            return False
        if not _is_ws_connected(websocket):
            logger.warning(f"⚠️ [WS 指令發送失敗] 連線已關閉: {android_id}")
            if self.active_devices.get(android_id) is websocket:
                self.active_devices.pop(android_id, None)
            return False
        try:
            await websocket.send_json(command)
            logger.info(f"📤 [WS 指令已發送] 設備: {android_id} | 指令: {command.get('action')}")
            return True
        except (WebSocketDisconnect, RuntimeError) as e:
            logger.warning(f"⚠️ [WS 指令發送失敗] 連線已中斷 | 設備: {android_id} | {e}")
            if self.active_devices.get(android_id) is websocket:
                self.active_devices.pop(android_id, None)
            return False
        except Exception as e:
            logger.error(f"❌ [WS 指令發送異常] 設備: {android_id} | 錯誤: {e}")
            # 連線已失效，清掉它
            if self.active_devices.get(android_id) is websocket:
                self.active_devices.pop(android_id, None)
            return False

ws_manager = DeviceWSManager()


_INVALID_BSSIDS = {"00:00:00:00:00:00", "02:00:00:00:00:00"}
_BRAND_NORMALIZATION = {
    "samsung": "Samsung",
    "google": "Google",
    "lenovo": "Lenovo",
    "xiaomi": "Xiaomi",
    "redmi": "Redmi",
    "huawei": "Huawei",
    "honor": "Honor",
    "oppo": "OPPO",
    "vivo": "vivo",
    "asus": "ASUS",
    "zebra": "Zebra",
    "honeywell": "Honeywell",
    "unitech": "Unitech",
    "urovo": "Urovo",
    "sunmi": "SUNMI",
}


def _normalize_bssid(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip().upper().replace("-", ":")
    if len(cleaned) != 17 or cleaned in _INVALID_BSSIDS:
        return None
    parts = cleaned.split(":")
    if len(parts) != 6:
        return None
    for p in parts:
        if len(p) != 2 or any(ch not in "0123456789ABCDEF" for ch in p):
            return None
    return cleaned


def _safe_int(val: Any) -> Optional[int]:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(val)
    except (TypeError, ValueError):
        return None


def _safe_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _normalize_charging(
    raw_is_charging: Any,
    raw_charging_type: Any,
    raw_battery_status: Any = None,
) -> tuple[Optional[bool], Optional[str], Optional[str]]:
    is_charging: Optional[bool]
    if isinstance(raw_is_charging, bool):
        is_charging = raw_is_charging
    elif isinstance(raw_is_charging, (int, float)):
        is_charging = bool(raw_is_charging)
    elif isinstance(raw_is_charging, str):
        low = raw_is_charging.strip().lower()
        if low in ("true", "1", "yes"):
            is_charging = True
        elif low in ("false", "0", "no"):
            is_charging = False
        else:
            is_charging = None
    else:
        is_charging = None

    charging_type: Optional[str] = None
    if isinstance(raw_charging_type, str):
        ct = raw_charging_type.strip().lower()
        if ct in ("ac", "usb", "wireless", "none"):
            charging_type = ct

    battery_status: Optional[str] = None
    if isinstance(raw_battery_status, str):
        bs = raw_battery_status.strip().lower()
        if bs in ("charging", "full", "discharging", "not_charging", "unknown"):
            battery_status = bs

    if is_charging is False and charging_type is None:
        charging_type = "none"

    return is_charging, charging_type, battery_status


def _sanitize_wifi_scan_aps(raw_list: Any) -> List[dict]:
    if not isinstance(raw_list, list):
        return []
    dedup: Dict[str, dict] = {}
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        bssid = _normalize_bssid(item.get("bssid"))
        if not bssid:
            continue
        rssi = _safe_int(item.get("rssi"))
        if rssi is None or rssi <= -127 or rssi >= 0:
            continue
        freq = _safe_int(item.get("freq") if "freq" in item else item.get("frequency")) or 0
        raw_ssid = item.get("ssid")
        ssid = raw_ssid.strip()[:100] if isinstance(raw_ssid, str) and raw_ssid.strip() else None
        prev = dedup.get(bssid)
        if prev is None or rssi > prev["rssi"]:
            dedup[bssid] = {"bssid": bssid, "ssid": ssid, "rssi": rssi, "freq": freq}
    return sorted(dedup.values(), key=lambda x: x["rssi"], reverse=True)[:16]


def _extract_device_brand(device: Device) -> Optional[str]:
    raw_brand = None
    if device.additional_info:
        try:
            info = json.loads(device.additional_info) if isinstance(device.additional_info, str) else device.additional_info
            if isinstance(info, dict):
                raw_brand = info.get("brand") or info.get("manufacturer")
        except Exception:
            pass
    if not raw_brand and device.device_model:
        parts = str(device.device_model).strip().split()
        if parts:
            raw_brand = parts[0]
    if not isinstance(raw_brand, str) or not raw_brand.strip():
        return None
    cleaned = raw_brand.strip()
    mapped = _BRAND_NORMALIZATION.get(cleaned.lower())
    if mapped:
        return mapped
    if cleaned.isupper() or cleaned.islower():
        return cleaned.title()
    return cleaned


def _resolve_indoor_location(
    db: Session,
    wifi_bssid: Optional[str],
    wifi_rssi: Optional[int],
    wifi_freq: Optional[int],
    scan_aps: List[dict],
) -> Optional[dict]:
    """依已設定的 Wi-Fi AP 錨點計算裝置目前樓層、棟別、區域、高度與平面質心座標。"""
    ap_signals: Dict[str, dict] = {}
    for ap in scan_aps or []:
        ap_signals[ap["bssid"]] = {
            "rssi": ap["rssi"],
            "freq": ap.get("freq") or 0,
            "connected": bool(wifi_bssid and ap["bssid"] == wifi_bssid),
        }
    if wifi_bssid:
        prev = ap_signals.get(wifi_bssid)
        ap_signals[wifi_bssid] = {
            "rssi": wifi_rssi if wifi_rssi is not None else (prev["rssi"] if prev else -65),
            "freq": wifi_freq if wifi_freq else (prev["freq"] if prev else 0),
            "connected": True,
        }

    if not ap_signals:
        return None

    anchors = db.query(WifiApAnchor).filter(
        WifiApAnchor.is_active == True,
        WifiApAnchor.bssid.in_(list(ap_signals.keys())),
    ).all()
    if not anchors:
        return None

    now_hkt = hkt_naive_now()
    floor_scores: Dict[tuple, float] = {}
    floor_candidates: Dict[tuple, List[tuple]] = {}

    for anchor in anchors:
        anchor.last_seen_at = now_hkt
        sig = ap_signals[anchor.bssid]
        rssi = sig["rssi"]
        freq = sig["freq"]
        # 轉為線性訊號權重，5GHz 穿樓板衰減強故權重 x1.5，目前連線 AP x1.2
        weight = 10.0 ** ((max(min(rssi, -20), -100) + 100) / 20.0)
        if freq >= 5000:
            weight *= 1.5
        if sig["connected"]:
            weight *= 1.2

        key = (anchor.building or "", anchor.floor_code or "")
        floor_scores[key] = floor_scores.get(key, 0.0) + weight
        floor_candidates.setdefault(key, []).append((anchor, weight, rssi))

    if not floor_scores:
        return None

    winning_key = max(floor_scores.items(), key=lambda kv: kv[1])[0]
    winners = sorted(floor_candidates[winning_key], key=lambda item: item[1], reverse=True)
    primary_anchor = winners[0][0]

    # 高度優先取主導 AP 自身設定（同一樓層若有不同高度的夾層或天花板高度也可細分）
    elevation_val = (
        float(primary_anchor.elevation_m)
        if primary_anchor.elevation_m is not None
        else next((float(a.elevation_m) for a, _, _ in winners if a.elevation_m is not None), None)
    )
    zone_val = primary_anchor.zone_name or next((a.zone_name for a, _, _ in winners if a.zone_name), None)

    xy_items = [(float(a.pos_x), float(a.pos_y), w) for a, w, _ in winners if a.pos_x is not None and a.pos_y is not None]
    indoor_x = None
    indoor_y = None
    if xy_items:
        w_sum = sum(item[2] for item in xy_items)
        if w_sum > 0:
            indoor_x = round(sum(item[0] * item[2] for item in xy_items) / w_sum, 3)
            indoor_y = round(sum(item[1] * item[2] for item in xy_items) / w_sum, 3)

    return {
        "indoor_building": primary_anchor.building,
        "indoor_floor": primary_anchor.floor_code,
        "indoor_zone": zone_val,
        "indoor_elevation_m": elevation_val,
        "indoor_x": indoor_x,
        "indoor_y": indoor_y,
    }

# ----------------- Pending-Command Queue (offline-safe push) ----------------- #

async def queue_or_send_command(
    db: Session, device: Device, payload: dict,
    *, dedup: bool = True, expires_in_seconds: int = 7 * 24 * 3600,
    wait_for_ack: bool = False
) -> bool:
    """
    嘗試即時透過 WS 推送；若裝置離線，就落入 device_pending_commands，
    等下次 WS 連線時由 flush_pending_commands 補派。

    - dedup=True：同一 device × action × target_app 只保留最新一筆 pending，
      舊的直接標 delivered 作廢，避免堆積多個版本更新指令。
    - wait_for_ack=True：先入列再發送，且不因 send_command 成功就標 delivered，
      直到收到 command_result (completed/failed) 才標 delivered；確保半開連線
      掉包時重連會自動重試。
    - 回傳：是否即時派送成功。
    """
    task_id = payload.get("task_id") or f"cmd_{int(get_hkt_now().timestamp()*1000)}_{device.id}"
    payload["task_id"] = task_id

    target_app = payload.get("target_app")
    action = payload.get("action", "unknown")

    def _enqueue_pending() -> None:
        try:
            if dedup:
                db.execute(text("""
                    UPDATE device_pending_commands
                    SET delivered_at = NOW()
                    WHERE device_id = :d_id
                      AND action = :act
                      AND (target_app <=> :tgt)
                      AND delivered_at IS NULL
                """), {"d_id": device.id, "act": action, "tgt": target_app})

            db.execute(text("""
                INSERT INTO device_pending_commands
                    (device_id, task_id, action, target_app, payload, created_at, expires_at)
                VALUES
                    (:d_id, :t_id, :act, :tgt, :pl, NOW(),
                     DATE_ADD(NOW(), INTERVAL :exp SECOND))
            """), {
                "d_id": device.id,
                "t_id": task_id,
                "act": action,
                "tgt": target_app,
                "pl": json.dumps(payload, ensure_ascii=False),
                "exp": expires_in_seconds,
            })
            db.commit()
        except Exception as e:
            db.rollback()
            logger.error(f"❌ [佇列入列失敗] {device.android_id} | {action}: {e}")

    if wait_for_ack:
        _enqueue_pending()
        pushed = await ws_manager.send_command(device.android_id, payload)
        if not pushed:
            logger.info(f"📦 [佇列入列] 設備離線，指令已暫存 | {device.android_id} | {action} | task={task_id}")
        return pushed

    pushed = await ws_manager.send_command(device.android_id, payload)
    if pushed:
        return True

    # 離線 → 入佇列
    _enqueue_pending()
    logger.info(f"📦 [佇列入列] 設備離線，指令已暫存 | {device.android_id} | {action} | task={task_id}")
    return False


async def flush_pending_commands(db: Session, device: Device) -> int:
    """
    裝置 WS 連線成功後呼叫一次。
    依 created_at 順序派送未過期、未送達的指令；
    `update_config` 保留待 ACK 狀態直到裝置回報 completed/failed，其餘送出即標 delivered。
    回傳：實際派送成功的筆數。
    """
    rows = db.execute(text("""
        SELECT id, task_id, action, payload
        FROM device_pending_commands
        WHERE device_id = :d_id
          AND delivered_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW())
        ORDER BY created_at ASC
    """), {"d_id": device.id}).fetchall()

    if not rows:
        return 0

    sent = 0
    dirty = False
    for row in rows:
        try:
            cmd = json.loads(row.payload)
        except Exception:
            # 壞資料直接標作廢
            db.execute(text("UPDATE device_pending_commands SET delivered_at = NOW() WHERE id = :id"),
                       {"id": row.id})
            dirty = True
            continue

        ok = await ws_manager.send_command(device.android_id, cmd)
        if not ok:
            # 當下又斷了，停止繼續 flush
            break
        sent += 1
        if row.action not in ("update_config", "DC_notification"):
            db.execute(text("""
                UPDATE device_pending_commands
                SET delivered_at = NOW()
                WHERE id = :id
            """), {"id": row.id})
            dirty = True
        elif row.action == "DC_notification":
            db.execute(text("""
                UPDATE mdm_notification_deliveries
                SET status = 'sent', sent_at = COALESCE(sent_at, NOW())
                WHERE task_id = :t_id AND status = 'queued'
            """), {"t_id": row.task_id})
            dirty = True

    if dirty:
        db.commit()
    if sent:
        logger.info(f"📤 [佇列補派] 設備 {device.android_id} 上線補送 {sent} 筆指令")
    return sent

@router.websocket("/ws/device/{android_id}")
async def device_websocket(
    websocket: WebSocket, 
    android_id: str, 
    api_key: str = Query(...),
    db: Session = Depends(get_db)
):
    """監聽連線、維持心跳、即時狀態回報"""

    device = db.query(Device).filter(and_(Device.android_id == android_id, Device.device_api_key == api_key)).first()
    if not device:
        await websocket.close(code=1008)
        return

    def _cleanup() -> None:
        # 任何原因離開 handler 都要清走這條連線，否則設備會一直顯示在線
        try:
            db.rollback()  # DB 出錯後 session 可能已壞，先 rollback 才能寫 is_online = 0
            ws_manager.disconnect(android_id, db, websocket)
        except Exception:
            logger.exception(f"❌ [MDM WS] 清理連線失敗 | 設備: {android_id}")
            ws_manager.disconnect(android_id, None, websocket)

    async def _send_json(payload: dict) -> None:
        if not _is_ws_connected(websocket):
            raise WebSocketDisconnect(code=1000)
        try:
            await websocket.send_json(payload)
        except RuntimeError as e:
            if not _is_ws_connected(websocket) or "close message has been sent" in str(e):
                raise WebSocketDisconnect(code=1000) from e
            raise

    try:
        await ws_manager.connect(websocket, android_id, db)
        if not ws_manager.is_current(android_id, websocket):
            _cleanup()
            return

        await redis_manager.set_device_online(android_id, {
            "device_model": device.device_model,
            "os_version": device.os_version
        })
        await _send_json({
            "type": "connected",
            "status": "success",
            "message": "Connected to V2 MDM WebSocket Service",
            "device_model": device.device_model,
            "timestamp": get_hkt_now().isoformat()
        })
        if not ws_manager.is_current(android_id, websocket):
            _cleanup()
            return
        try:
            await flush_pending_commands(db, device)
        except Exception as e:
            logger.error(f"❌ [佇列補派異常] {android_id}: {e}")
    except WebSocketDisconnect:
        logger.info(f"🔌 [MDM WS] 連線初始化期間已中斷 | 設備: {android_id}")
        _cleanup()
        return
    except Exception:
        logger.exception(f"❌ [MDM WS] 連線初始化失敗 | 設備: {android_id}")
        if websocket.application_state == WebSocketState.CONNECTED:
            try:
                await websocket.close(code=1011)
            except Exception:
                pass
        _cleanup()
        return
    
    try:
        while True:
            if not _is_ws_connected(websocket):
                break

            data = await websocket.receive_text()

            if not data or not data.strip():
                continue

            try:
                message = json.loads(data)
            except json.JSONDecodeError:
                logger.info(f"📥 [MDM WS 收到資料] 來自設備: {android_id} | 內容: {data}")
                await _send_json({"type": "error", "message": "Invalid JSON format"})
                continue

            # 心跳 ping 太頻繁，略過日誌；其他 type 照常輸出
            if message.get("type") != "ping":
                logger.info(f"📥 [MDM WS 收到資料] 來自設備: {android_id} | 內容: {data}")

            if message.get("type") == "ping":
                await _send_json({"type": "pong", "status": "success", "message": ""})
                device.last_check_time = get_hkt_now()
                db.commit()

                await redis_manager.set_device_online(android_id)
            
            # 處理即時狀態回報 (GPS, 電量)
            if message.get("type") == "status_update":

                # per-device rate limit：阻止單一裝置佔用處理能力
                allowed, retry_after_ms = await redis_manager.check_status_rate_limit(android_id, cost=1)
                if not allowed:
                    logger.warning(f"⛔ [rate_limit] 設備 {android_id} 超過限制，retry_after={retry_after_ms}ms")
                    await _send_json({
                        "type": "status_update_ack",
                        "status": "throttled",
                        "retry_after_ms": retry_after_ms,
                    })
                    continue

                gps_time_raw = message.get("GPStime")
                if gps_time_raw:
                    if isinstance(gps_time_raw, (int, float)):
                        # 將毫秒轉換為秒 (除以 1000) 並轉為 datetime
                        gps_time = datetime.fromtimestamp(gps_time_raw / 1000.0)
                    else:
                        try:
                            gps_time = datetime.fromisoformat(str(gps_time_raw))
                        except ValueError:
                            gps_time = get_hkt_now()
                else:
                    gps_time = get_hkt_now()

                if gps_time.tzinfo is not None:
                    gps_time = gps_time.replace(tzinfo=None)

                boot_time_raw = message.get("boot_time")
                boot_time = (
                    datetime.fromtimestamp(boot_time_raw / 1000.0)
                    if isinstance(boot_time_raw, (int, float))
                    else None
                )

                route = message.get("route", message.get("Route"))
                altitude = message.get("altitude", message.get("Altitude"))
                satellites = message.get("satellites_used", message.get("Satellites"))
                conn_status = message.get("connection_status", message.get("Connection_status", "online"))
                location_source = message.get("location_source")
                is_charging, charging_type, battery_status = _normalize_charging(
                    message.get("is_charging"),
                    message.get("charging_type"),
                    message.get("battery_status"),
                )
                raw_wifi = message.get("wifi_ssid")
                wifi_ssid = raw_wifi.strip() if isinstance(raw_wifi, str) and raw_wifi.strip() else None
                wifi_bssid = _normalize_bssid(message.get("wifi_bssid"))
                wifi_rssi = _safe_int(message.get("wifi_rssi"))
                wifi_freq = _safe_int(message.get("wifi_frequency"))
                wifi_scan_aps = _sanitize_wifi_scan_aps(message.get("wifi_scan_aps"))
                wifi_scan_json = json.dumps(wifi_scan_aps, ensure_ascii=False) if wifi_scan_aps else None

                # 一律由後端反查地址；Nominatim 失敗/未設定時才退回裝置回報的 address
                # (此處尚未執行任何 SQL，5 秒反查預算不會佔住 DB 連線)
                address = None
                if message.get("lat") and message.get("lng"):
                    address = await reverse_geocode_zh(message["lat"], message["lng"])
                if not address:
                    address = message.get("address", message.get("Address"))

                # 將所有同步 DB 寫入丟去 threadpool，不阻塞 WS event loop
                # (這樣其他裝置的 WS 封包仍可在 DB IO 期間被處理)
                def _persist_single_sync() -> None:
                    indoor = _resolve_indoor_location(db, wifi_bssid, wifi_rssi, wifi_freq, wifi_scan_aps)
                    is_newer_report = (not device.gps_time or gps_time >= device.gps_time)
                    if is_newer_report:
                        if message.get("battery") is not None:
                            device.battery_level = message.get("battery")
                        if is_charging is not None:
                            device.is_charging = is_charging
                        if charging_type is not None:
                            device.charging_type = charging_type
                        if boot_time is not None:
                            device.boot_time = boot_time
                        # 沒定位 (lat/lng 為 null) 時 GPStime 只是報告時間：保留最後已知位置
                        if message.get("lat") is not None and message.get("lng") is not None:
                            device.latitude = message.get("lat")
                            device.longitude = message.get("lng")
                            device.route = route
                            device.altitude = altitude
                            device.address = address
                            device.satellites = satellites
                            device.gps_time = gps_time
                            device.location_source = location_source
                        if wifi_bssid is not None:
                            device.wifi_bssid = wifi_bssid
                            device.wifi_rssi = wifi_rssi
                            device.wifi_frequency = wifi_freq
                        if indoor is not None:
                            device.indoor_building = indoor["indoor_building"]
                            device.indoor_floor = indoor["indoor_floor"]
                            device.indoor_zone = indoor["indoor_zone"]
                            device.indoor_elevation_m = indoor["indoor_elevation_m"]
                            device.indoor_x = indoor["indoor_x"]
                            device.indoor_y = indoor["indoor_y"]
                            device.indoor_updated_at = hkt_naive_now()

                    device.last_check_time = get_hkt_now()

                    has_fix = message.get("lat") is not None and message.get("lng") is not None
                    if (
                        has_fix
                        or message.get("battery") is not None
                        or wifi_ssid is not None
                        or wifi_bssid is not None
                        or bool(wifi_scan_aps)
                    ):
                        db.execute(text("""
                            INSERT INTO device_location_history
                            (device_id, latitude, longitude, battery_level, is_charging, charging_type,
                             route, altitude, address, satellites, gps_time, connection_status, wifi_ssid,
                             wifi_bssid, wifi_rssi, wifi_frequency, wifi_scan_json,
                             indoor_building, indoor_floor, indoor_zone, indoor_elevation_m, indoor_x, indoor_y)
                            VALUES (:d_id, :lat, :lng, :bat, :is_charging, :charging_type,
                             :route, :alt, :addr, :sat, :gps_time, :conn_status, :wifi_ssid,
                             :wifi_bssid, :wifi_rssi, :wifi_frequency, :wifi_scan_json,
                             :indoor_building, :indoor_floor, :indoor_zone, :indoor_elevation_m, :indoor_x, :indoor_y)
                        """), {
                            "d_id": device.id,
                            "lat": message.get("lat"),
                            "lng": message.get("lng"),
                            "bat": message.get("battery"),
                            "is_charging": 1 if is_charging is True else (0 if is_charging is False else None),
                            "charging_type": charging_type,
                            "route": route,
                            "alt": altitude,
                            "addr": address,
                            "sat": satellites,
                            "gps_time": gps_time,
                            "conn_status": conn_status,
                            "wifi_ssid": wifi_ssid,
                            "wifi_bssid": wifi_bssid,
                            "wifi_rssi": wifi_rssi,
                            "wifi_frequency": wifi_freq,
                            "wifi_scan_json": wifi_scan_json,
                            "indoor_building": indoor["indoor_building"] if indoor else None,
                            "indoor_floor": indoor["indoor_floor"] if indoor else None,
                            "indoor_zone": indoor["indoor_zone"] if indoor else None,
                            "indoor_elevation_m": indoor["indoor_elevation_m"] if indoor else None,
                            "indoor_x": indoor["indoor_x"] if indoor else None,
                            "indoor_y": indoor["indoor_y"] if indoor else None,
                        })

                    db.commit()

                    if not settings.IS_PROD:
                        logger.debug(f"[non-prod:{settings.ENV}] 跳過 MSSQL 寫入 (status_update) | {android_id}")
                    elif is_mssql_sync_allowed_now(db) and message.get("lat") and message.get("lng"):
                        mssql_db = next(get_mssql_db())
                        if mssql_db:
                            try:
                                mssql_db.execute(text("""
                                    INSERT INTO GPSLocationHistory
                                    (DeviceID, Route, Battery_level, Latitude, Longitude, Altitude, Address, Satellites, GPStime, Connection_status)
                                    VALUES (:dev_id, :route, :bat, :lat, :lng, :alt, :addr, :sat, :gps_time, :conn_status)
                                """), {
                                    "dev_id": device.android_id,
                                    "route": route,
                                    "bat": message.get("battery"),
                                    "lat": message.get("lat"),
                                    "lng": message.get("lng"),
                                    "alt": altitude,
                                    "addr": address,
                                    "sat": satellites,
                                    "gps_time": gps_time,
                                    "conn_status": conn_status
                                })
                                mssql_db.commit()
                            except Exception as e:
                                logger.error(f"寫入 MSSQL 失敗: {e}")
                                mssql_db.rollback()
                            finally:
                                mssql_db.close()

                await run_in_threadpool(_persist_single_sync)
                 # Reset Ready：舊版 App 不帶此欄位 → 維持「未就緒」。
                # 補送的舊紀錄 (resent) 也不帶，所以不會用過期狀態覆寫。
                if isinstance(message.get("reset_ready"), bool):
                    ws_manager.reset_ready[android_id] = message["reset_ready"]
                if isinstance(message.get("reset_public_key"), str) and isinstance(message.get("reset_nonce"), str):
                    ws_manager.reset_public_key[android_id] = message["reset_public_key"]
                    ws_manager.reset_nonce[android_id] = message["reset_nonce"]
                # Current Wi-Fi：舊版 App 與補送的舊紀錄不帶此欄位 → 不更新
                if "wifi_ssid" in message and isinstance(message["wifi_ssid"], (str, type(None))):
                    ws_manager.current_wifi[android_id] = message["wifi_ssid"]
                if wifi_bssid is not None or wifi_scan_aps or wifi_ssid is not None:
                    ws_manager.latest_wifi_scan[android_id] = {
                        "wifi_ssid": wifi_ssid,
                        "wifi_bssid": wifi_bssid,
                        "wifi_rssi": wifi_rssi,
                        "wifi_frequency": wifi_freq,
                        "scan_aps": wifi_scan_aps,
                        "updated_at": hkt_naive_to_iso(hkt_naive_now()),
                    }
                if is_charging is not None:
                    ws_manager.charging_status[android_id] = {
                        "is_charging": is_charging,
                        "charging_type": charging_type,
                        "battery_status": battery_status,
                        "battery": _safe_int(message.get("battery")),
                        "updated_at": hkt_naive_to_iso(hkt_naive_now()),
                    }

                await _send_json({
                    "type": "status_update_ack",
                    "status": "success",
                    "updated_at": get_hkt_now().isoformat()
                })

            elif message.get("type") == "charging_status_update":
                is_charging, charging_type, battery_status = _normalize_charging(
                    message.get("is_charging"),
                    message.get("charging_type"),
                    message.get("battery_status"),
                )
                bat_level = _safe_int(message.get("battery"))
                if bat_level is not None and not (0 <= bat_level <= 100):
                    bat_level = None

                def _persist_charging_sync() -> None:
                    if is_charging is not None:
                        device.is_charging = is_charging
                    if charging_type is not None:
                        device.charging_type = charging_type
                    if bat_level is not None:
                        device.battery_level = bat_level
                    device.last_check_time = get_hkt_now()
                    db.commit()

                await run_in_threadpool(_persist_charging_sync)
                if is_charging is not None:
                    ws_manager.charging_status[android_id] = {
                        "is_charging": is_charging,
                        "charging_type": charging_type,
                        "battery_status": battery_status,
                        "battery": bat_level if bat_level is not None else device.battery_level,
                        "updated_at": hkt_naive_to_iso(hkt_naive_now()),
                    }
                await _send_json({
                    "type": "charging_status_ack",
                    "status": "success",
                    "updated_at": get_hkt_now().isoformat(),
                })

            # 處理批次補送 (離線後上線時一次送多筆)
            elif message.get("type") == "status_update_batch":
                batch_id = message.get("batch_id")
                raw_items = message.get("items") or []
                MAX_BATCH = 200

                if not isinstance(raw_items, list) or len(raw_items) == 0:
                    await _send_json({
                        "type": "status_update_batch_ack",
                        "status": "error",
                        "batch_id": batch_id,
                        "reason": "empty_items"
                    })
                    continue

                if len(raw_items) > MAX_BATCH:
                    await _send_json({
                        "type": "status_update_batch_ack",
                        "status": "error",
                        "batch_id": batch_id,
                        "reason": f"batch_too_large (max {MAX_BATCH})"
                    })
                    continue

                # per-device rate limit：一次批次只扣 1 個 token (伺服器端已 coalesce)
                allowed, retry_after_ms = await redis_manager.check_status_rate_limit(android_id, cost=1)
                if not allowed:
                    logger.warning(f"⛔ [rate_limit batch] 設備 {android_id} 超過限制，retry_after={retry_after_ms}ms")
                    await _send_json({
                        "type": "status_update_batch_ack",
                        "status": "throttled",
                        "batch_id": batch_id,
                        "retry_after_ms": retry_after_ms,
                    })
                    continue

                # 解析每一筆並標準化 gps_time
                parsed_items = []
                for it in raw_items:
                    gps_time_raw = it.get("GPStime")
                    if gps_time_raw is not None:
                        if isinstance(gps_time_raw, (int, float)):
                            gt = datetime.fromtimestamp(gps_time_raw / 1000.0)
                        else:
                            try:
                                gt = datetime.fromisoformat(str(gps_time_raw))
                            except ValueError:
                                gt = get_hkt_now()
                    else:
                        gt = get_hkt_now()
                    if gt.tzinfo is not None:
                        gt = gt.replace(tzinfo=None)

                    boot_time_raw = it.get("boot_time")
                    bt = (
                        datetime.fromtimestamp(boot_time_raw / 1000.0)
                        if isinstance(boot_time_raw, (int, float))
                        else None
                    )

                    raw_item_wifi = it.get("wifi_ssid")
                    item_wifi = raw_item_wifi.strip() if isinstance(raw_item_wifi, str) and raw_item_wifi.strip() else None
                    item_bssid = _normalize_bssid(it.get("wifi_bssid"))
                    item_rssi = _safe_int(it.get("wifi_rssi"))
                    item_freq = _safe_int(it.get("wifi_frequency"))
                    item_scan_aps = _sanitize_wifi_scan_aps(it.get("wifi_scan_aps"))
                    item_scan_json = json.dumps(item_scan_aps, ensure_ascii=False) if item_scan_aps else None
                    item_charging, item_charging_type, _ = _normalize_charging(
                        it.get("is_charging"),
                        it.get("charging_type"),
                        it.get("battery_status"),
                    )

                    parsed_items.append({
                        "gps_time": gt,
                        "boot_time": bt,
                        "battery": it.get("battery"),
                        "is_charging": item_charging,
                        "charging_type": item_charging_type,
                        "lat": it.get("lat"),
                        "lng": it.get("lng"),
                        "route": it.get("route", it.get("Route")),
                        "altitude": it.get("altitude", it.get("Altitude")),
                        "satellites": it.get("satellites_used", it.get("Satellites")),
                        "conn_status": it.get("connection_status", it.get("Connection_status", "online")),
                        "location_source": it.get("location_source"),
                        "client_address": it.get("address", it.get("Address")),
                        "wifi_ssid": item_wifi,
                        "wifi_bssid": item_bssid,
                        "wifi_rssi": item_rssi,
                        "wifi_frequency": item_freq,
                        "wifi_scan_aps": item_scan_aps,
                        "wifi_scan_json": item_scan_json,
                    })

                # 伺服器端 coalescing：電量用「最新 GPStime」那筆；
                # 位置只用「最新一筆有定位」的，沒定位的報告不可清空最後已知位置
                latest = max(parsed_items, key=lambda x: x["gps_time"])
                fixed_items = [p for p in parsed_items if p["lat"] is not None and p["lng"] is not None]
                latest_fix = max(fixed_items, key=lambda x: x["gps_time"]) if fixed_items else None
                wifi_items = [p for p in parsed_items if p["wifi_bssid"] is not None or p["wifi_scan_aps"]]
                latest_wifi = max(wifi_items, key=lambda x: x["gps_time"]) if wifi_items else None

                # 只對 latest_fix 做一次 reverse geocode (避免 N 次外部呼叫)
                latest_address = None
                if latest_fix is not None:
                    latest_address = await reverse_geocode_zh(latest_fix["lat"], latest_fix["lng"])
                    if not latest_address:
                        latest_address = latest_fix["client_address"]

                # 將所有同步 DB 寫入丟去 threadpool，避免阻塞 WS 的 event loop
                # (這是本次重點：其他裝置的 WS 封包能在 DB IO 期間繼續被處理)
                def _persist_batch_sync() -> int:
                    for p in parsed_items:
                        if p["wifi_bssid"] is not None or p["wifi_scan_aps"]:
                            p["indoor"] = _resolve_indoor_location(
                                db, p["wifi_bssid"], p["wifi_rssi"], p["wifi_frequency"], p["wifi_scan_aps"]
                            )
                        else:
                            p["indoor"] = None

                    if not device.gps_time or latest["gps_time"] > device.gps_time:
                        if latest["battery"] is not None:
                            device.battery_level = latest["battery"]
                        if latest.get("is_charging") is not None:
                            device.is_charging = latest["is_charging"]
                        if latest.get("charging_type") is not None:
                            device.charging_type = latest["charging_type"]
                        if latest["boot_time"] is not None:
                            device.boot_time = latest["boot_time"]
                    if latest_fix is not None and (not device.gps_time or latest_fix["gps_time"] > device.gps_time):
                        device.latitude = latest_fix["lat"]
                        device.longitude = latest_fix["lng"]
                        device.route = latest_fix["route"]
                        device.altitude = latest_fix["altitude"]
                        device.address = latest_address
                        device.satellites = latest_fix["satellites"]
                        device.gps_time = latest_fix["gps_time"]
                        device.location_source = latest_fix["location_source"]
                    if latest_wifi is not None and (not device.gps_time or latest_wifi["gps_time"] >= device.gps_time):
                        if latest_wifi["wifi_bssid"] is not None:
                            device.wifi_bssid = latest_wifi["wifi_bssid"]
                            device.wifi_rssi = latest_wifi["wifi_rssi"]
                            device.wifi_frequency = latest_wifi["wifi_frequency"]
                        lw_indoor = latest_wifi.get("indoor")
                        if lw_indoor is not None:
                            device.indoor_building = lw_indoor["indoor_building"]
                            device.indoor_floor = lw_indoor["indoor_floor"]
                            device.indoor_zone = lw_indoor["indoor_zone"]
                            device.indoor_elevation_m = lw_indoor["indoor_elevation_m"]
                            device.indoor_x = lw_indoor["indoor_x"]
                            device.indoor_y = lw_indoor["indoor_y"]
                            device.indoor_updated_at = hkt_naive_now()

                    device.last_check_time = get_hkt_now()

                    history_rows = [
                        {
                            "d_id": device.id,
                            "lat": p["lat"],
                            "lng": p["lng"],
                            "bat": p["battery"],
                            "is_charging": 1 if p.get("is_charging") is True else (0 if p.get("is_charging") is False else None),
                            "charging_type": p.get("charging_type"),
                            "route": p["route"],
                            "alt": p["altitude"],
                            "addr": (latest_address if p is latest_fix else p["client_address"]),
                            "sat": p["satellites"],
                            "gps_time": p["gps_time"],
                            "conn_status": p["conn_status"],
                            "wifi_ssid": p["wifi_ssid"],
                            "wifi_bssid": p["wifi_bssid"],
                            "wifi_rssi": p["wifi_rssi"],
                            "wifi_frequency": p["wifi_frequency"],
                            "wifi_scan_json": p["wifi_scan_json"],
                            "indoor_building": p["indoor"]["indoor_building"] if p.get("indoor") else None,
                            "indoor_floor": p["indoor"]["indoor_floor"] if p.get("indoor") else None,
                            "indoor_zone": p["indoor"]["indoor_zone"] if p.get("indoor") else None,
                            "indoor_elevation_m": p["indoor"]["indoor_elevation_m"] if p.get("indoor") else None,
                            "indoor_x": p["indoor"]["indoor_x"] if p.get("indoor") else None,
                            "indoor_y": p["indoor"]["indoor_y"] if p.get("indoor") else None,
                        }
                        for p in parsed_items
                        if (p["lat"] is not None and p["lng"] is not None)
                        or p["battery"] is not None
                        or p["wifi_ssid"] is not None
                        or p["wifi_bssid"] is not None
                        or bool(p["wifi_scan_aps"])
                    ]
                    if history_rows:
                        db.execute(text("""
                            INSERT INTO device_location_history
                            (device_id, latitude, longitude, battery_level, is_charging, charging_type,
                             route, altitude, address, satellites, gps_time, connection_status, wifi_ssid,
                             wifi_bssid, wifi_rssi, wifi_frequency, wifi_scan_json,
                             indoor_building, indoor_floor, indoor_zone, indoor_elevation_m, indoor_x, indoor_y)
                            VALUES (:d_id, :lat, :lng, :bat, :is_charging, :charging_type,
                             :route, :alt, :addr, :sat, :gps_time, :conn_status, :wifi_ssid,
                             :wifi_bssid, :wifi_rssi, :wifi_frequency, :wifi_scan_json,
                             :indoor_building, :indoor_floor, :indoor_zone, :indoor_elevation_m, :indoor_x, :indoor_y)
                        """), history_rows)

                    db.commit()

                    mssql_rows = [
                        {
                            "dev_id": device.android_id,
                            "route": r["route"],
                            "bat": r["bat"],
                            "lat": r["lat"],
                            "lng": r["lng"],
                            "alt": r["alt"],
                            "addr": r["addr"],
                            "sat": r["sat"],
                            "gps_time": r["gps_time"],
                            "conn_status": r["conn_status"],
                        }
                        for r in history_rows if r["lat"] and r["lng"]
                    ]

                    if not settings.IS_PROD:
                        logger.debug(f"[non-prod:{settings.ENV}] 跳過 MSSQL 寫入 (history batch) | {android_id}")
                    elif mssql_rows and is_mssql_sync_allowed_now(db):
                        mssql_db = next(get_mssql_db())
                        if mssql_db:
                            try:
                                mssql_db.execute(text("""
                                    INSERT INTO GPSLocationHistory
                                    (DeviceID, Route, Battery_level, Latitude, Longitude, Altitude, Address, Satellites, GPStime, Connection_status)
                                    VALUES (:dev_id, :route, :bat, :lat, :lng, :alt, :addr, :sat, :gps_time, :conn_status)
                                """), mssql_rows)
                                mssql_db.commit()
                            except Exception as e:
                                logger.error(f"批次寫入 MSSQL 失敗: {e}")
                                mssql_db.rollback()
                            finally:
                                mssql_db.close()

                    return len(history_rows)

                history_count = await run_in_threadpool(_persist_batch_sync)

                logger.info(f"✅ [批次補送] 設備 {android_id} 共 {len(parsed_items)} 筆 (history {history_count}) batch_id={batch_id}")

                await _send_json({
                    "type": "status_update_batch_ack",
                    "status": "success",
                    "batch_id": batch_id,
                    "count": len(parsed_items),
                    "updated_at": get_hkt_now().isoformat()
                })

            elif message.get("type") == "sync_apps":
                apps_list = message.get("apps", [])
                # logger.info(f"📥 [MDM WS App 同步] 設備: {android_id} | 清單: {apps_list}")

                reported_app_ids = {app['app_id'] for app in apps_list}
                # (app_model, reported_version_code, branch) 之後用於比對是否需要派送更新
                pending_update_checks: List[tuple] = []
                # (app_id, default_config) 新補齊預設設定的第三方 App，commit 後自動補推
                newly_seeded_configs: List[tuple] = []

                for app_data in apps_list:
                    app_model = db.query(Application).filter(Application.app_id == app_data['app_id']).first()
                    if not app_model:
                        continue

                    branch_name = app_data.get('branch') or "stable"
                    branch_model = db.query(Branch).filter(and_(
                        Branch.application_id == app_model.id,
                        Branch.branch_name == branch_name,
                        Branch.is_active == True
                    )).first()
                    branch_id = branch_model.id if branch_model else None

                    db.execute(
                        text("""INSERT INTO device_installed_apps
                                   (device_id, application_id, current_version_code, branch_id)
                               VALUES (:d_id, :a_id, :v_code, :b_id)
                               ON DUPLICATE KEY UPDATE
                                   current_version_code = :v_code,
                                   branch_id = :b_id"""),
                        {"d_id": device.id, "a_id": app_model.id,
                         "v_code": app_data['version_code'], "b_id": branch_id}
                    )

                    existing_config = db.execute(
                        text("SELECT id FROM device_app_configs WHERE device_id = :d_id AND app_id = :a_id"),
                        {"d_id": device.id, "a_id": app_model.app_id}
                    ).first()
                    if not existing_config and app_model.default_config:
                        seed_res = db.execute(
                            text("""INSERT IGNORE INTO device_app_configs (device_id, app_id, config_data, updated_at)
                               VALUES (:d_id, :a_id, :conf, NOW())"""),
                            {"d_id": device.id, "a_id": app_model.app_id, "conf": json.dumps(app_model.default_config)}
                        )
                        if seed_res.rowcount > 0 and app_model.app_id != "com.kowloondairy.mdmapp":
                            newly_seeded_configs.append((app_model.app_id, app_model.default_config))

                    if branch_model:
                        pending_update_checks.append((app_model, app_data['version_code'], branch_model))

                existing_installed = db.execute(
                    text("""
                        SELECT a.app_id, dia.application_id
                        FROM device_installed_apps dia
                        JOIN applications a ON dia.application_id = a.id
                        WHERE dia.device_id = :d_id
                    """), {"d_id": device.id}
                ).fetchall()

                for row in existing_installed:
                    if row.app_id not in reported_app_ids:
                        db.execute(
                            text("DELETE FROM device_installed_apps WHERE device_id = :d_id AND application_id = :a_id"),
                            {"d_id": device.id, "a_id": row.application_id}
                        )
                        db.execute(
                            text("DELETE FROM device_app_configs WHERE device_id = :d_id AND app_id = :app_id"),
                            {"d_id": device.id, "app_id": row.app_id}
                        )
                        db.execute(
                            text("""UPDATE device_pending_commands
                               SET delivered_at = NOW()
                               WHERE device_id = :d_id
                                 AND action = 'update_config'
                                 AND target_app = :app_id
                                 AND delivered_at IS NULL"""),
                            {"d_id": device.id, "app_id": row.app_id}
                        )
                        logger.info(f"🗑️ [MDM WS App 卸載] 設備 {android_id} 已移除 App: {row.app_id}，相關設定已清除")

                db.commit()

                # 版本落差補推：僅對 latest version 標記 force_update=True 的 App 自動派送 AC_app_install。
                # queue_or_send_command 預設 dedup=True，相同 (device, action, target_app) 的舊 pending 會被作廢。
                for app_model, reported_vc, branch_model in pending_update_checks:
                    latest = db.query(Version).filter(and_(
                        Version.application_id == app_model.id,
                        Version.branch_id == branch_model.id,
                        Version.is_active == True
                    )).order_by(Version.version_code.desc()).first()
                    if not latest:
                        continue
                    if reported_vc >= latest.version_code:
                        continue
                    min_sup = latest.min_supported_version or 0
                    should_force = bool(latest.force_update) or (min_sup > 0 and reported_vc < min_sup)
                    if not should_force:
                        continue

                    scheduled_at_ms = hkt_naive_to_epoch_ms(latest.scheduled_at)
                    expires_in_seconds = 7 * 24 * 3600
                    if scheduled_at_ms is not None:
                        delta_sec = int((scheduled_at_ms / 1000) - get_hkt_now().timestamp())
                        expires_in_seconds = max(expires_in_seconds, delta_sec + 7 * 24 * 3600)

                    payload = {
                        "task_id": f"sync_{int(get_hkt_now().timestamp()*1000)}_{device.id}_{app_model.id}",
                        "action": "AC_app_install",
                        "target_app": app_model.app_id,
                        "branch_name": branch_model.branch_name,
                        "version_code": latest.version_code,
                        "download_url": latest.apk_download_url,
                        "apk_hash": latest.apk_file_hash or "",
                        "force_update": True,
                    }
                    if scheduled_at_ms is not None:
                        payload["scheduled_at_ms"] = scheduled_at_ms
                    await queue_or_send_command(
                        db, device, payload, expires_in_seconds=expires_in_seconds
                    )
                    logger.info(f"🚀 [sync_apps 補推] {android_id} | {app_model.app_id} "
                                f"{reported_vc} → {latest.version_code} (branch={branch_model.branch_name})")

                for target_app_id, default_cfg in newly_seeded_configs:
                    cfg_payload = {
                        "task_id": f"cfg_init_{int(get_hkt_now().timestamp()*1000)}_{device.id}_{target_app_id}",
                        "action": "update_config",
                        "target_app": target_app_id,
                        "data": default_cfg,
                    }
                    await queue_or_send_command(db, device, cfg_payload, wait_for_ack=True)
                    logger.info(f"🚀 [sync_apps 預設設定補推] {android_id} | {target_app_id}")

                await _send_json({"type": "sync_apps_ack", "status": "success"})

            elif message.get("type") == "sync_configs":
                logger.info(f"📥 [MDM WS 取得所有 Config] 設備: {android_id}")
                configs = db.execute(text("SELECT app_id, config_data FROM device_app_configs WHERE device_id = :d_id"), {"d_id": device.id}).fetchall()
                result = {row.app_id: json.loads(row.config_data) for row in configs}
                await _send_json({
                    "type": "sync_configs_result",
                    "status": "success",
                    "configs": result
                })

            elif message.get("type") == "get_config":
                target_app = message.get("app_id")
                logger.info(f"📥 [MDM WS 取得單一 Config] 設備: {android_id} | App: {target_app}")
                query = text("SELECT config_data FROM device_app_configs WHERE device_id = :d_id AND app_id = :a_id")
                result = db.execute(query, {"d_id": device.id, "a_id": target_app}).first()
                await _send_json({
                    "type": "get_config_result",
                    "app_id": target_app,
                    "status": "success",
                    "config": json.loads(result[0]) if result else {}
                })

            elif message.get("type") in ["report_download", "report_install", "report_updated"]:
                app_id = message.get("app_id")
                version_code = message.get("version_code")
                status = message.get("status", "success") # e.g., "started", "success", "failed"
                error_msg = message.get("error_message")
                task_id = message.get("task_id") # 必須從 JSON 中取得 task_id
                
                update_type = message.get("type").replace("report_", "") 

                logger.info(f"📥 [MDM WS 回報狀態] 設備: {android_id} | App: {app_id} | 類型: {update_type} | 狀態: {status}")

                if task_id:
                    try:
                        result_data = {
                            "app_id": app_id,
                            "version_code": version_code,
                            "status": f"{update_type}_{status}", # 例如: download_success, install_started
                            "message": error_msg or f"已執行: {update_type} ({status})"
                        }
                        db.execute(text("""
                            INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
                            VALUES (:d_id, :t_id, :act, :res, NOW())
                        """), {
                            "d_id": device.id,
                            "t_id": task_id,
                            "act": "AC_app_install", # 統一名稱以便關聯同一個指令
                            "res": json.dumps(result_data, ensure_ascii=False)
                        })
                    except Exception as e:
                        logger.error(f"寫入 Command History 失敗: {e}")

                # 處理原本的安裝紀錄與配發 Config 邏輯
                app_model = db.query(Application).filter(Application.app_id == app_id).first()
                if app_model:
                    # 寫入 UpdateLog 歷史 (供統計面板使用)
                    version = db.query(Version).filter(and_(Version.application_id == app_model.id, Version.version_code == version_code)).first()
                    update_log = UpdateLog(
                        device_id=device.id,
                        application_id=app_model.id,
                        branch_id=version.branch_id if version else None,
                        from_version="unknown", 
                        to_version=str(version_code),
                        update_type=update_type,
                        status=status
                    )
                    if error_msg and hasattr(update_log, 'additional_info'):
                        update_log.additional_info = json.dumps({"error": error_msg})
                    db.add(update_log)
                    
                    if update_type == "install" and status == "success":
                        _branch_id = version.branch_id if version else None
                        db.execute(text("""
                            INSERT INTO device_installed_apps
                                (device_id, application_id, current_version_code, branch_id)
                            VALUES (:d_id, :a_id, :v_code, :b_id)
                            ON DUPLICATE KEY UPDATE
                                current_version_code = :v_code,
                                branch_id = COALESCE(:b_id, branch_id)
                        """), {"d_id": device.id, "a_id": app_model.id,
                               "v_code": version_code, "b_id": _branch_id})
                        
                        existing_config = db.execute(
                            text("SELECT id FROM device_app_configs WHERE device_id = :d_id AND app_id = :a_id"),
                            {"d_id": device.id, "a_id": app_model.app_id}
                        ).first()
                        
                        if not existing_config and app_model.default_config:
                            db.execute(
                                text("""INSERT IGNORE INTO device_app_configs (device_id, app_id, config_data, updated_at) 
                                   VALUES (:d_id, :a_id, :conf, NOW())"""),
                                {
                                    "d_id": device.id, 
                                    "a_id": app_model.app_id, 
                                    "conf": json.dumps(app_model.default_config)
                                }
                            )

                db.commit()
                
                await _send_json({
                    "type": f"report_{update_type}_ack", 
                    "status": "success", 
                    "app_id": app_id
                })

            elif message.get("type") == "command_result":
                task_id = message.get("task_id")
                action = message.get("action")
                status = message.get("status")  # 例如: "received", "completed", "failed"
                result_data = message.get("result_data", {})
                
                result_data["status"] = status
                
                if task_id and action:
                    try:
                        db.execute(text("""
                            INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
                            VALUES (:d_id, :t_id, :act, :res, NOW())
                        """), {
                            "d_id": device.id,
                            "t_id": task_id,
                            "act": action,
                            "res": json.dumps(result_data, ensure_ascii=False)
                        })
                        if status in ("completed", "failed"):
                            db.execute(text("""
                                UPDATE device_pending_commands
                                SET delivered_at = NOW()
                                WHERE device_id = :d_id
                                  AND task_id = :t_id
                                  AND delivered_at IS NULL
                            """), {"d_id": device.id, "t_id": task_id})
                            if action == "DC_notification":
                                if status == "completed":
                                    db.execute(text("""
                                        UPDATE mdm_notification_deliveries
                                        SET status = 'delivered',
                                            delivered_at = NOW(),
                                            sent_at = COALESCE(sent_at, NOW())
                                        WHERE task_id = :t_id
                                    """), {"t_id": task_id})
                                else:
                                    db.execute(text("""
                                        UPDATE mdm_notification_deliveries
                                        SET status = 'failed',
                                            error_message = :err
                                        WHERE task_id = :t_id
                                    """), {
                                        "t_id": task_id,
                                        "err": str(result_data.get("message") or "notification_failed"),
                                    })
                            elif action == "DC_notification_ack" and status == "completed":
                                db.execute(text("""
                                    UPDATE mdm_notification_deliveries
                                    SET acknowledged_at = COALESCE(acknowledged_at, NOW()),
                                        status = 'delivered',
                                        delivered_at = COALESCE(delivered_at, NOW())
                                    WHERE task_id = :t_id
                                """), {"t_id": task_id})
                            elif action == "DC_switch_wifi" and task_id:
                                tested_profile = db.query(WifiProfile).filter(
                                    WifiProfile.last_test_task_id == task_id
                                ).first()
                                if tested_profile:
                                    res_msg = str(result_data.get("message") or result_data.get("msg") or "").strip()
                                    tested_profile.last_test_at = hkt_naive_now()
                                    if status == "completed":
                                        tested_profile.test_status = "passed"
                                        tested_profile.last_test_message = res_msg or "測試連線成功並已連回後台"
                                    else:
                                        tested_profile.test_status = "failed"
                                        tested_profile.last_test_message = res_msg or "連線失敗（已自動回滾）"
                        db.commit()
                    except Exception as e:
                        db.rollback()
                        logger.error(f"❌ [MDM WS 指令回報錯誤] 設備 {android_id} : {e}")
                    else:
                        logger.info(f"📝 [MDM WS 指令回報] 設備 {android_id} | 任務 {task_id} ({action}) | 狀態: {status}")
                        await _send_json({
                            "type": "command_result_ack",
                            "task_id": task_id,
                            "status": "success"
                        })

            elif message.get("type") == "report_config":
                target_app_id = message.get("app_id")
                new_config = message.get("config_data")
                
                if target_app_id and new_config:
                    try:
                        config_json = json.dumps(new_config)
                        db.execute(text("""
                            INSERT INTO device_app_configs (device_id, app_id, config_data, updated_at) 
                            VALUES (:d_id, :a_id, :conf, NOW())
                            ON DUPLICATE KEY UPDATE config_data = :conf, updated_at = NOW()
                        """), {
                            "d_id": device.id, 
                            "a_id": target_app_id, 
                            "conf": config_json
                        })
                        db.commit()
                    except Exception as e:
                        db.rollback()
                        logger.error(f"❌ [Config 同步錯誤] 設備 {android_id} 更新設定失敗: {e}")
                    else:
                        await _send_json({
                            "type": "report_config_ack",
                            "app_id": target_app_id,
                            "status": "success"
                        })
                        logger.info(f"🔄 [Config 同步] 設備 {android_id} 已更新 {target_app_id} 的設定")

            elif message.get("type") == "screen_frame":
                # MDM App 回傳的螢幕畫面
                task_id = message.get("task_id")
                image_base64 = message.get("image_base64")

                if image_base64:
                    # 有設定 Redis 時才解碼快取（異常時不阻塞串流）
                    if redis_manager.client:
                        try:
                            await redis_manager.cache_screen_frame(
                                android_id,
                                base64.b64decode(image_base64),
                                ttl=5,
                            )
                        except Exception as e:
                            logger.debug(f"快取螢幕畫面失敗 (略過): {e}")

                    # 轉發給前端
                    from .screen_control import screen_stream_manager
                    await screen_stream_manager.send_frame(android_id, {
                        "type": "screen_frame",
                        "task_id": task_id,
                        "image_base64": image_base64,
                        "timestamp": message.get("timestamp") or get_hkt_now().timestamp() * 1000,
                    })

                    logger.debug(f"🖼️ [MDM WS] 轉發螢幕畫面 | 設備: {android_id} | 大小: {len(image_base64)} bytes")

            elif message.get("type") in (
                "screen_capture_permission_denied",
                "screen_capture_error",
                "screen_control_error",
            ):
                err_type = message.get("type")
                default_msg = (
                    "使用者拒絕了裝置端的螢幕錄製權限"
                    if err_type == "screen_capture_permission_denied"
                    else "裝置端螢幕控制發生錯誤"
                )
                error_msg = message.get("message") or default_msg
                logger.warning(f"⚠️ [MDM WS] {err_type} | 設備: {android_id} | {error_msg}")
                from .screen_control import screen_stream_manager
                await screen_stream_manager.send_error(android_id, error_msg)
                
            elif message.get("type") == "heartbeat":
                await _send_json({"type": "heartbeat_ack"})
                device.last_check_time = get_hkt_now()
                db.commit()


    except WebSocketDisconnect:
        pass
    except RuntimeError as e:
        if not _is_ws_connected(websocket) or "disconnect message has been received" in str(e) or "close message has been sent" in str(e):
            logger.info(f"🔌 [MDM WS] 連線已關閉，結束 handler | 設備: {android_id}")
        else:
            logger.exception(f"❌ [MDM WS] handler 異常，關閉連線 | 設備: {android_id}")
            if websocket.application_state == WebSocketState.CONNECTED:
                try:
                    await websocket.close(code=1011)  # 讓 App 知道要重連
                except Exception:
                    pass
    except Exception:
        logger.exception(f"❌ [MDM WS] handler 異常，關閉連線 | 設備: {android_id}")
        if websocket.application_state == WebSocketState.CONNECTED:
            try:
                await websocket.close(code=1011)  # 讓 App 知道要重連
            except Exception:
                pass
    finally:
        _cleanup()

@router.post("/admin/devices/{android_id}/command")
async def send_admin_command(
    android_id: str,
    command: dict,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.control", "devices.security_ops")),
):
    """管理員後台發送指令給 MDM，並寫入 Command History"""
    
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    req_action = command.get("action")
    is_sql_req = req_action == "get_app_data" and command.get("query") == "sql_query"
    needs_sec_ops = (req_action in SUPERUSER_ONLY_ACTIONS) or is_sql_req
    if needs_sec_ops:
        if not access.has_permission("devices.security_ops"):
            raise HTTPException(status_code=403, detail="您沒有執行此高風險裝置指令的權限")
    elif not access.has_permission("devices.control"):
        raise HTTPException(status_code=403, detail="您沒有發送裝置控制指令的權限")

    if req_action == "DC_switch_wifi" and command.get("wifi_profile_id") not in (None, ""):
        try:
            profile_id = int(command["wifi_profile_id"])
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="Invalid wifi_profile_id")
        profile = db.query(WifiProfile).filter(WifiProfile.id == profile_id).first()
        if not profile:
            raise HTTPException(status_code=404, detail="找不到指定的 Wi-Fi 設定檔")
        command = dict(command)
        command["ssid"] = profile.ssid
        if profile.security_type == "OPEN" or not profile.password_enc:
            command["wifi_password"] = ""
        else:
            try:
                command["wifi_password"] = decrypt_wifi_password(profile.password_enc)
            except ValueError as exc:
                raise HTTPException(status_code=500, detail=str(exc))

    # 規則檢查（誰可以發、格式），並取得一份「可安全寫入歷史」的副本（密碼/密鑰已遮蔽）
    operator_ctx = {
        "sub": access.username,
        "is_superuser": access.is_superuser,
        "allow_security_ops": access.has_permission("devices.security_ops"),
    }
    uses_nonce = command.get("action") in SUPERUSER_ONLY_ACTIONS
    try:
        command, history_command = prepare_admin_command(command, operator_ctx, {
            "android_id": android_id,
            "public_key": ws_manager.reset_public_key.get(android_id),
            "nonce": ws_manager.reset_nonce.get(android_id),
            "current_wifi": ws_manager.current_wifi.get(android_id),
        })
    except CommandRejected as rejected:
        raise HTTPException(status_code=rejected.status_code, detail=rejected.detail)
    if uses_nonce:
        # 一次性號碼只用一次；裝置用完會換新的並在下一次 status_update 回報
        ws_manager.reset_nonce.pop(android_id, None)

    if command.get("action") == "AC_app_install" and command.get("version_code") not in (None, ""):
        try:
            req_vc = int(command["version_code"])
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="Invalid version_code")

        target_app_id = command.get("target_app")
        branch_name = command.get("branch_name") or "stable"
        app_obj = db.query(Application).filter(
            Application.app_id == target_app_id,
            Application.is_active == True,
        ).first()
        branch_obj = (
            db.query(Branch).filter(
                Branch.application_id == app_obj.id,
                Branch.branch_name == branch_name,
                Branch.is_active == True,
            ).first()
            if app_obj else None
        )
        ver_obj = (
            db.query(Version).filter(
                Version.application_id == app_obj.id,
                Version.branch_id == branch_obj.id,
                Version.version_code == req_vc,
                Version.is_active == True,
            ).first()
            if branch_obj else None
        )
        if not ver_obj:
            raise HTTPException(
                status_code=404,
                detail=f"Version {req_vc} not found for {target_app_id}/{branch_name}",
            )

        command["version_code"] = ver_obj.version_code
        command["download_url"] = ver_obj.apk_download_url
        command["apk_hash"] = ver_obj.apk_file_hash or ""
        history_command["version_code"] = ver_obj.version_code
        history_command["version_name"] = ver_obj.version_name

    try:
        success = await ws_manager.send_command(android_id, command)
    except Exception as e:
        logger.error(f"❌ [指令發送異常] 設備 {android_id}: {e}")
        success = False
    
    # 如果前端沒有傳 task_id，我們自動產生一個確保後續追蹤
    task_id = command.get("task_id", f"task_{int(get_hkt_now().timestamp()*1000)}")
    action = command.get("action", "unknown_action")
    
    status = "sent" if success else "offline_failed"
    result_data = {
        "status": status, 
        "command_payload": history_command,
        "message": "指令已發送至設備" if success else "設備離線，指令發送失敗"
    }
    
    try:
        db.execute(text("""
            INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
            VALUES (:d_id, :t_id, :act, :res, NOW())
        """), {
            "d_id": device.id,
            "t_id": task_id,
            "act": action,
            "res": json.dumps(result_data, ensure_ascii=False)
        })
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(f"寫入 Command History 失敗: {e}")

    if not success:
        return JSONResponse(
            status_code=400,
            content={"status": "device_offline", "task_id": task_id, "message": "設備離線或連線已中斷"}
        )
        
    return {"status": "command_sent", "task_id": task_id}

@router.get("/admin/devices/{android_id}/command-result/{task_id}")
async def get_device_command_result(
    android_id: str,
    task_id: str,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """Return every device_command_results row for one task_id, newest first.

    Used by the admin UI to poll for the outcome of an async command (e.g.
    get_app_data): the first row inserted at send time has status "sent" or
    "offline_failed"; rows added later carry the actual reply payload under
    `result_data`. Returns an empty list until the device replies.
    """
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    rows = db.execute(text("""
        SELECT id, task_id, action, result_data, created_at
        FROM device_command_results
        WHERE device_id = :d_id AND task_id = :t_id
        ORDER BY created_at DESC, id DESC
        LIMIT 20
    """), {"d_id": device.id, "t_id": task_id}).fetchall()

    def _parse(raw):
        if raw is None:
            return None
        if isinstance(raw, (dict, list)):
            return raw
        try:
            return json.loads(raw)
        except Exception:
            return raw

    results = [
        {
            "id": r[0],
            "task_id": r[1],
            "action": r[2],
            "result_data": _parse(r[3]),
            "created_at": r[4].isoformat() if r[4] is not None else None,
        }
        for r in rows
    ]
    return {"task_id": task_id, "count": len(results), "results": results}


_INPUT_COMMAND_ACTIONS = (
    "DC_touch_event",
    "DC_key_event",
    "DC_input_text",
    "DC_swipe",
    "DC_gesture",
)


def _safe_parse_json(raw):
    if raw is None:
        return None
    if isinstance(raw, (dict, list)):
        return raw
    try:
        return json.loads(raw)
    except Exception:
        return raw


@router.get("/admin/devices/{android_id}/command-history")
async def get_device_command_history(
    android_id: str,
    action: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    exclude_input: bool = Query(True),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """[Web Panel] 查詢指定設備的指令執行歷史與待派送/待 ACK 佇列"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    where_clauses = ["device_id = :d_id"]
    params = {"d_id": device.id, "lim": limit}

    if action:
        where_clauses.append("action = :act")
        params["act"] = action
    elif exclude_input:
        placeholders = ", ".join(f":ex_{i}" for i in range(len(_INPUT_COMMAND_ACTIONS)))
        where_clauses.append(f"action NOT IN ({placeholders})")
        for i, act_name in enumerate(_INPUT_COMMAND_ACTIONS):
            params[f"ex_{i}"] = act_name

    where_sql = " AND ".join(where_clauses)
    rows = db.execute(text(f"""
        SELECT id, task_id, action, result_data, created_at
        FROM device_command_results
        WHERE {where_sql}
        ORDER BY created_at DESC, id DESC
        LIMIT :lim
    """), params).fetchall()

    history = []
    for r in rows:
        parsed = _safe_parse_json(r[3])
        status = parsed.get("status") if isinstance(parsed, dict) else None
        history.append({
            "id": r[0],
            "task_id": r[1],
            "action": r[2],
            "status": status,
            "result_data": parsed,
            "created_at": r[4].isoformat() if r[4] is not None else None,
        })

    pending = []
    try:
        pending_rows = db.execute(text("""
            SELECT id, task_id, action, target_app, payload, created_at, expires_at
            FROM device_pending_commands
            WHERE device_id = :d_id
              AND delivered_at IS NULL
              AND (expires_at IS NULL OR expires_at > NOW())
            ORDER BY created_at DESC
            LIMIT 50
        """), {"d_id": device.id}).fetchall()
        pending = [
            {
                "id": p[0],
                "task_id": p[1],
                "action": p[2],
                "target_app": p[3],
                "payload": _safe_parse_json(p[4]),
                "created_at": p[5].isoformat() if p[5] is not None else None,
                "expires_at": p[6].isoformat() if p[6] is not None else None,
            }
            for p in pending_rows
        ]
    except Exception as e:
        logger.warning(f"讀取 device_pending_commands 略過 ({android_id}): {e}")

    action_rows = db.execute(text("""
        SELECT DISTINCT action
        FROM device_command_results
        WHERE device_id = :d_id
        ORDER BY action ASC
    """), {"d_id": device.id}).fetchall()
    actions = [a[0] for a in action_rows if a[0]]

    return {
        "status": "success",
        "android_id": android_id,
        "count": len(history),
        "history": history,
        "pending_count": len(pending),
        "pending": pending,
        "actions": actions,
    }

# ----------------- Enterprise App Store Endpoints ----------------- #

@router.get("/store/apps")
async def get_store_apps(
    api_key: str = Query(...), 
    db: Session = Depends(get_db)
):
    """
    [Store] 獲取應用程式商城首頁 (所有 App 列表)
    返回所有啟用的 App，並附上各分支的最新版本號供首頁預覽
    """
    
    # 1. 查詢所有啟用中的 App（未達定時發布時間的版本不對裝置商城公開）
    apps = db.query(Application).filter(Application.is_active == True).all()
    now_hkt = hkt_naive_now()

    result = []
    for app in apps:
        query = text("""
            SELECT b.branch_name, v.version_name, v.version_code
            FROM branches b
            JOIN versions v ON v.branch_id = b.id
            WHERE b.application_id = :app_pk
              AND b.is_active = 1
              AND v.is_active = 1
              AND (v.scheduled_at IS NULL OR v.scheduled_at <= :now_hkt)
              AND v.version_code = (
                  SELECT MAX(v2.version_code)
                  FROM versions v2
                  WHERE v2.branch_id = b.id
                    AND v2.is_active = 1
                    AND (v2.scheduled_at IS NULL OR v2.scheduled_at <= :now_hkt)
              )
        """)
        latest_v = db.execute(query, {"app_pk": app.id, "now_hkt": now_hkt}).fetchall()
        
        result.append({
            "app_id": app.app_id,
            "name": app.name,
            "description": app.description,
            "branches_summary": [
                {
                    "branch_name": row.branch_name, 
                    "version_name": row.version_name, 
                    "version_code": row.version_code
                } for row in latest_v
            ]
        })
        
    return {"status": "success", "data": result}

@router.get("/store/apps/{app_id}/details")
async def get_store_app_details(
    app_id: str,
    api_key: str = Query(...),
    db: Session = Depends(get_db)
):
    """
    [Store] 取得單一 App 的詳細資訊
    包含：App介紹、所有分支，以及各分支的「最新版本(可下載)」與「歷史版本列表」
    """
    # 1. 取得 App 基本資訊
    app = db.query(Application).filter(
        Application.app_id == app_id, 
        Application.is_active == True
    ).first()
    
    if not app:
        raise HTTPException(status_code=404, detail="App not found")
        
    # 2. 取得所有啟用的分支
    branches = db.query(Branch).filter(
        Branch.application_id == app.id, 
        Branch.is_active == True
    ).all()
    
    app_data = {
        "app_id": app.app_id,
        "name": app.name,
        "description": app.description,
        "branches": []
    }
    
    # 3. 整理每個分支的版本資料（隱藏尚未到達定時發布時間的版本）
    now_hkt = hkt_naive_now()
    for b in branches:
        versions = db.query(Version).filter(
            Version.branch_id == b.id, 
            Version.is_active == True,
            or_(Version.scheduled_at == None, Version.scheduled_at <= now_hkt),
        ).order_by(Version.version_code.desc()).all()
        
        if not versions:
            continue
            
        # 第一筆即為最新版本
        latest_version = versions[0]
        
        branch_info = {
            "branch_name": b.branch_name,
            "description": b.description,
            "latest_version": {
                "version_code": latest_version.version_code,
                "version_name": latest_version.version_name,
                "download_url": latest_version.apk_download_url,
                "release_notes": latest_version.release_notes,
                "file_size": latest_version.file_size,
                "force_update": latest_version.force_update,
                "min_supported_version": latest_version.min_supported_version or 0,
                "created_at": latest_version.created_at.isoformat()
            },
            # 歷史版本列表 (不含下載網址，僅供展示)
            "version_history": [
                {
                    "version_code": v.version_code,
                    "version_name": v.version_name,
                    "release_notes": v.release_notes,
                    "min_supported_version": v.min_supported_version or 0,
                    "created_at": v.created_at.isoformat()
                } for v in versions
            ]
        }
        app_data["branches"].append(branch_info)
        
    return {"status": "success", "data": app_data}

# ----------------- Admin Web Panel Endpoints ----------------- #
# ----------------- Store ----------------- #

@router.get("/admin/store/apps")
async def get_admin_store_apps(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("store.view", "devices.view", "users.view")),
):
    """
    [Web Panel] 獲取應用程式商城首頁 (所有 App 列表)
    提供給 Web Panel 使用，透過 JWT Token 驗證。
    """
    apps = db.query(Application).filter(Application.is_active == True).all()
    
    result = []
    for app in apps:
        query = text("""
            SELECT branch_name, version_name, version_code 
            FROM latest_versions 
            WHERE app_id = :app_id
        """)
        latest_v = db.execute(query, {"app_id": app.app_id}).fetchall()
        
        result.append({
            "app_id": app.app_id,
            "name": app.name,
            "description": app.description,
            "branches_summary": [
                {
                    "branch_name": row.branch_name, 
                    "version_name": row.version_name, 
                    "version_code": row.version_code
                } for row in latest_v
            ]
        })
        
    return {"status": "success", "data": result}

@router.get("/admin/store/apps/{app_id}/details")
async def get_admin_store_app_details(
    app_id: str,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("store.view", "devices.view", "users.view")),
):
    """
    [Web Panel] 取得單一 App 的詳細資訊
    提供給 Web Panel 使用，透過 JWT Token 驗證。
    """
    app = db.query(Application).filter(
        Application.app_id == app_id, 
        Application.is_active == True
    ).first()
    
    if not app:
        raise HTTPException(status_code=404, detail="App not found")
        
    branches = db.query(Branch).filter(
        Branch.application_id == app.id, 
        Branch.is_active == True
    ).all()
    
    app_data = {
        "app_id": app.app_id,
        "name": app.name,
        "description": app.description,
        "default_config": app.default_config,
        "branches": []
    }
    
    now_hkt = hkt_naive_now()
    for b in branches:
        versions = db.query(Version).filter(
            Version.branch_id == b.id, 
            Version.is_active == True
        ).order_by(Version.version_code.desc()).all()
        
        latest_version = versions[0] if versions else None
        
        branch_info = {
            "id": b.id,
            "branch_name": b.branch_name,
            "description": b.description,
            "latest_version": {
                "id": latest_version.id,
                "version_code": latest_version.version_code,
                "version_name": latest_version.version_name,
                "download_url": latest_version.apk_download_url,
                "release_notes": latest_version.release_notes,
                "file_size": latest_version.file_size,
                "force_update": latest_version.force_update,
                "min_supported_version": latest_version.min_supported_version or 0,
                "scheduled_at": hkt_naive_to_iso(latest_version.scheduled_at),
                "is_scheduled_pending": bool(latest_version.scheduled_at and latest_version.scheduled_at > now_hkt),
                "apk_hash": latest_version.apk_file_hash,
                "created_at": latest_version.created_at.isoformat()
            } if latest_version else None,
            "version_history": [
                {
                    "id": v.id,
                    "version_code": v.version_code,
                    "version_name": v.version_name,
                    "download_url": v.apk_download_url,
                    "release_notes": v.release_notes,
                    "force_update": v.force_update,
                    "min_supported_version": v.min_supported_version or 0,
                    "scheduled_at": hkt_naive_to_iso(v.scheduled_at),
                    "is_scheduled_pending": bool(v.scheduled_at and v.scheduled_at > now_hkt),
                    "created_at": v.created_at.isoformat()
                } for v in versions
            ]
        }
        app_data["branches"].append(branch_info)
        
    return {"status": "success", "data": app_data}


@router.get("/admin/dashboard/app-version-distribution")
async def get_dashboard_app_version_distribution(
    include_inactive: bool = Query(False, description="是否包含已停用裝置"),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("dashboard.view")),
):
    """
    [Web Panel] 統計現有裝置上各企業 App 的已安裝版本比例與對應裝置清單。
    預設僅統計啟用中裝置 (devices.is_active = 1)。
    """
    now_hkt = hkt_naive_now()

    apps_list = db.query(Application).filter(Application.is_active == True).all()
    app_by_pk = {a.id: a for a in apps_list}

    branches_list = db.query(Branch).filter(Branch.is_active == True).all()
    branch_name_by_id = {b.id: b.branch_name for b in branches_list}

    versions_list = db.query(Version).filter(Version.is_active == True).all()
    ver_by_app_branch_vc = {}
    ver_by_app_vc = {}
    latest_vc_by_app = {}
    latest_name_by_app = {}

    for v in versions_list:
        ver_by_app_branch_vc[(v.application_id, v.branch_id, v.version_code)] = v
        existing_v = ver_by_app_vc.get((v.application_id, v.version_code))
        if existing_v is None or v.id > existing_v.id:
            ver_by_app_vc[(v.application_id, v.version_code)] = v

        # 排除尚未到達 scheduled_at 的預約發布版本
        if v.scheduled_at is None or v.scheduled_at <= now_hkt:
            prev_max = latest_vc_by_app.get(v.application_id)
            if prev_max is None or v.version_code > prev_max:
                latest_vc_by_app[v.application_id] = v.version_code
                latest_name_by_app[v.application_id] = v.version_name

    dept_map = {dept.dept_code: dept for dept in db.query(Department).all()}

    active_filter = "" if include_inactive else "AND d.is_active = 1"
    scope_filter = ""
    sql_params: Dict[str, Any] = {}
    if not access.is_superuser and access.data_scope == "department":
        if access.department_code:
            scope_filter = "AND d.department_code = :scope_dept"
            sql_params["scope_dept"] = access.department_code
        else:
            scope_filter = "AND 1 = 0"
    elif not access.is_superuser and access.data_scope == "self":
        if access.user_id is not None:
            scope_filter = "AND d.assigned_user_id = :scope_uid"
            sql_params["scope_uid"] = access.user_id
        else:
            scope_filter = "AND 1 = 0"

    rows = db.execute(text(f"""
        SELECT
            dia.application_id AS app_pk,
            dia.current_version_code AS version_code,
            dia.branch_id AS branch_id,
            dia.installed_at AS installed_at,
            d.id AS device_id,
            d.android_id AS android_id,
            d.notes AS notes,
            d.device_model AS device_model,
            d.department_code AS department_code,
            d.is_online AS is_online,
            d.is_active AS is_active,
            d.battery_level AS battery_level,
            d.last_check_time AS last_check_time
        FROM device_installed_apps dia
        JOIN devices d ON d.id = dia.device_id
        JOIN applications a ON a.id = dia.application_id
        WHERE a.is_active = 1 {active_filter} {scope_filter}
        ORDER BY d.notes ASC, d.device_model ASC, d.android_id ASC
    """), sql_params).fetchall()

    grouped: Dict[int, Dict[str, Any]] = {}
    for row in rows:
        app_obj = app_by_pk.get(row.app_pk)
        if not app_obj:
            continue

        if row.app_pk not in grouped:
            grouped[row.app_pk] = {
                "app_id": app_obj.app_id,
                "name": app_obj.name,
                "latest_version_code": latest_vc_by_app.get(row.app_pk),
                "latest_version_name": latest_name_by_app.get(row.app_pk),
                "total_installed": 0,
                "versions_map": {},
            }

        vc = int(row.version_code) if row.version_code is not None else 0
        matched_ver = (
            ver_by_app_branch_vc.get((row.app_pk, row.branch_id, vc))
            if row.branch_id is not None
            else None
        ) or ver_by_app_vc.get((row.app_pk, vc))

        ver_name = matched_ver.version_name if matched_ver else f"v{vc}"
        ver_key = (vc, ver_name)

        app_bucket = grouped[row.app_pk]
        app_bucket["total_installed"] += 1

        if ver_key not in app_bucket["versions_map"]:
            latest_vc = app_bucket["latest_version_code"]
            app_bucket["versions_map"][ver_key] = {
                "version_code": vc,
                "version_name": ver_name,
                "is_latest": bool(latest_vc is not None and vc >= latest_vc),
                "devices": [],
            }

        dept = dept_map.get(row.department_code) if row.department_code else None
        app_bucket["versions_map"][ver_key]["devices"].append({
            "id": row.device_id,
            "android_id": row.android_id,
            "notes": row.notes,
            "device_model": row.device_model,
            "department_code": row.department_code,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "branch_name": branch_name_by_id.get(row.branch_id) if row.branch_id else None,
            "is_online": bool(row.is_online),
            "is_active": bool(row.is_active),
            "battery_level": row.battery_level,
            "current_wifi": ws_manager.current_wifi.get(row.android_id),
            "last_check_time": row.last_check_time.isoformat() if row.last_check_time else None,
            "installed_at": row.installed_at.isoformat() if row.installed_at else None,
        })

    result = []
    for app_pk, bucket in grouped.items():
        total = bucket["total_installed"]
        versions_out = []
        for (_vc, _vname), v_data in sorted(
            bucket["versions_map"].items(), key=lambda kv: kv[0][0], reverse=True
        ):
            cnt = len(v_data["devices"])
            versions_out.append({
                "version_code": v_data["version_code"],
                "version_name": v_data["version_name"],
                "is_latest": v_data["is_latest"],
                "count": cnt,
                "percentage": round((cnt * 100.0) / total, 1) if total > 0 else 0.0,
                "devices": v_data["devices"],
            })

        result.append({
            "app_id": bucket["app_id"],
            "name": bucket["name"],
            "latest_version_code": bucket["latest_version_code"],
            "latest_version_name": bucket["latest_version_name"],
            "total_installed": total,
            "versions": versions_out,
        })

    result.sort(key=lambda item: (-item["total_installed"], item["name"] or item["app_id"]))
    return {"status": "success", "data": result}


def _require_superuser(access: UserAccess) -> None:
    if not (access.is_superuser or access.role_code == "superadmin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="僅超級管理員可使用此功能",
        )


def _parse_config_dict(raw: Any) -> Optional[Dict[str, Any]]:
    if raw is None:
        return None
    if isinstance(raw, dict):
        return raw if len(raw) > 0 else None
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return None
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict) and len(parsed) > 0:
                return parsed
        except Exception:
            return None
    return None


def _canonical_config_key(cfg: Optional[Dict[str, Any]]) -> str:
    if not cfg:
        return "unset"
    canonical = json.dumps(cfg, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:8]


def _summarize_config(cfg: Optional[Dict[str, Any]]) -> str:
    if not cfg:
        return "無設定資料"
    parts: List[str] = []
    for k in sorted(cfg.keys()):
        v = cfg[k]
        if isinstance(v, bool):
            v_str = "true" if v else "false"
        elif isinstance(v, (dict, list)):
            v_str = f"({len(v)}項)"
        else:
            s = str(v)
            v_str = s if len(s) <= 22 else f"{s[:19]}..."
        parts.append(f"{k}={v_str}")
        if len(parts) >= 3:
            break
    suffix = f" 等共 {len(cfg)} 項" if len(cfg) > 3 else ""
    return f"{', '.join(parts)}{suffix}"


@router.get("/admin/dashboard/app-config-distribution")
async def get_dashboard_app_config_distribution(
    include_inactive: bool = Query(False, description="是否包含已停用裝置"),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("dashboard.view")),
):
    """
    [Web Panel · Superuser Only] 統計現有裝置上各企業 App 的 Config 設置比例分佈與對應裝置清單。
    """
    _require_superuser(access)

    apps_list = db.query(Application).filter(Application.is_active == True).all()
    app_by_pk = {a.id: a for a in apps_list}
    branches_list = db.query(Branch).filter(Branch.is_active == True).all()
    branch_name_by_id = {b.id: b.branch_name for b in branches_list}
    dept_map = {dept.dept_code: dept for dept in db.query(Department).all()}

    active_filter = "" if include_inactive else "AND d.is_active = 1"

    rows = db.execute(text(f"""
        SELECT
            dia.application_id AS app_pk,
            dia.current_version_code AS version_code,
            dia.branch_id AS branch_id,
            d.id AS device_id,
            d.android_id AS android_id,
            d.notes AS notes,
            d.device_model AS device_model,
            d.department_code AS department_code,
            d.is_online AS is_online,
            d.is_active AS is_active,
            d.battery_level AS battery_level,
            d.is_charging AS is_charging,
            d.charging_type AS charging_type,
            d.last_check_time AS last_check_time,
            dac.config_data AS config_data,
            dac.updated_at AS config_updated_at
        FROM device_installed_apps dia
        JOIN devices d ON d.id = dia.device_id
        JOIN applications a ON a.id = dia.application_id
        LEFT JOIN device_app_configs dac
            ON dac.device_id = d.id AND dac.app_id = a.app_id
        WHERE a.is_active = 1 {active_filter}
        ORDER BY d.notes ASC, d.device_model ASC, d.android_id ASC
    """)).fetchall()

    grouped: Dict[int, Dict[str, Any]] = {}
    for row in rows:
        app_obj = app_by_pk.get(row.app_pk)
        if not app_obj:
            continue

        if row.app_pk not in grouped:
            default_cfg = _parse_config_dict(app_obj.default_config)
            grouped[row.app_pk] = {
                "app_id": app_obj.app_id,
                "name": app_obj.name,
                "default_config": default_cfg or {},
                "default_key": _canonical_config_key(default_cfg) if default_cfg else None,
                "total_installed": 0,
                "configs_map": {},
            }

        bucket = grouped[row.app_pk]
        bucket["total_installed"] += 1

        parsed_cfg = _parse_config_dict(row.config_data)
        cfg_key = _canonical_config_key(parsed_cfg)

        if cfg_key not in bucket["configs_map"]:
            is_default = bool(bucket["default_key"] and cfg_key == bucket["default_key"])
            bucket["configs_map"][cfg_key] = {
                "config_key": cfg_key,
                "is_unset": cfg_key == "unset",
                "is_default": is_default,
                "config_data": parsed_cfg or {},
                "summary": _summarize_config(parsed_cfg),
                "devices": [],
            }

        dept = dept_map.get(row.department_code) if row.department_code else None
        live_chg = ws_manager.charging_status.get(row.android_id) or {}
        resolved_bat = live_chg.get("battery") if live_chg.get("battery") is not None else row.battery_level
        resolved_chg = (
            live_chg.get("is_charging")
            if "is_charging" in live_chg
            else (bool(row.is_charging) if row.is_charging is not None else None)
        )
        resolved_chg_type = (
            live_chg.get("charging_type")
            if live_chg.get("charging_type") is not None
            else row.charging_type
        )

        bucket["configs_map"][cfg_key]["devices"].append({
            "id": row.device_id,
            "android_id": row.android_id,
            "notes": row.notes,
            "device_model": row.device_model,
            "department_code": row.department_code,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "branch_name": branch_name_by_id.get(row.branch_id) if row.branch_id else None,
            "version_code": row.version_code,
            "is_online": bool(row.is_online),
            "is_active": bool(row.is_active),
            "battery_level": resolved_bat,
            "is_charging": resolved_chg,
            "charging_type": resolved_chg_type,
            "current_wifi": ws_manager.current_wifi.get(row.android_id),
            "last_check_time": row.last_check_time.isoformat() if row.last_check_time else None,
            "config_updated_at": row.config_updated_at.isoformat() if row.config_updated_at else None,
        })

    result = []
    for _app_pk, bucket in grouped.items():
        total = bucket["total_installed"]
        sorted_entries = sorted(
            bucket["configs_map"].values(),
            key=lambda c: (-len(c["devices"]), 0 if c["is_default"] else (2 if c["is_unset"] else 1), c["config_key"]),
        )
        custom_idx = 0
        configs_out = []
        for entry in sorted_entries:
            if entry["is_unset"]:
                label = "未設定 / 空設定"
            elif entry["is_default"]:
                label = "預設設定 (Default)"
            else:
                custom_idx += 1
                label = f"設定組 #{custom_idx}"
            cnt = len(entry["devices"])
            configs_out.append({
                "config_key": entry["config_key"],
                "label": label,
                "is_unset": entry["is_unset"],
                "is_default": entry["is_default"],
                "config_data": entry["config_data"],
                "summary": entry["summary"],
                "count": cnt,
                "percentage": round((cnt * 100.0) / total, 1) if total > 0 else 0.0,
                "devices": entry["devices"],
            })

        result.append({
            "app_id": bucket["app_id"],
            "name": bucket["name"],
            "default_config": bucket["default_config"],
            "total_installed": total,
            "configs": configs_out,
        })

    result.sort(key=lambda item: (-item["total_installed"], item["name"] or item["app_id"]))
    return {"status": "success", "data": result}


class BulkAppConfigUpdateRequest(BaseModel):
    app_id: str
    scope: Literal["all", "single", "selected", "department", "config_group"]
    android_ids: Optional[List[str]] = None
    department_codes: Optional[List[str]] = None
    source_config_key: Optional[str] = None
    mode: Literal["replace", "merge"] = "replace"
    config_data: Dict[str, Any]
    also_update_default_config: bool = False
    include_inactive: bool = False


@router.post("/admin/dashboard/app-configs/bulk-update")
async def bulk_update_app_configs(
    req: BulkAppConfigUpdateRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.control")),
):
    """[Web Panel · Superuser Only] 統一、單一、多選、按部門或按設定群組批次更新並推播 App Config"""
    _require_superuser(access)

    app_obj = db.query(Application).filter(
        Application.app_id == req.app_id,
        Application.is_active == True,
    ).first()
    if not app_obj:
        raise HTTPException(status_code=404, detail="找不到指定的應用程式")

    if not isinstance(req.config_data, dict):
        raise HTTPException(status_code=422, detail="config_data 必須為 JSON 物件")

    active_filter = "" if req.include_inactive else "AND d.is_active = 1"

    rows = db.execute(text(f"""
        SELECT
            d.id AS device_id,
            d.android_id AS android_id,
            d.department_code AS department_code,
            dac.config_data AS config_data
        FROM device_installed_apps dia
        JOIN devices d ON d.id = dia.device_id
        LEFT JOIN device_app_configs dac
            ON dac.device_id = d.id AND dac.app_id = :app_id
        WHERE dia.application_id = :app_pk {active_filter}
        ORDER BY d.id ASC
    """), {"app_pk": app_obj.id, "app_id": app_obj.app_id}).fetchall()

    target_device_ids: List[int] = []
    existing_cfg_by_id: Dict[int, Optional[Dict[str, Any]]] = {}

    if req.scope == "all":
        for r in rows:
            target_device_ids.append(r.device_id)
            existing_cfg_by_id[r.device_id] = _parse_config_dict(r.config_data)

    elif req.scope in ("single", "selected"):
        wanted = [aid.strip() for aid in (req.android_ids or []) if isinstance(aid, str) and aid.strip()]
        if req.scope == "single":
            if len(wanted) != 1:
                raise HTTPException(status_code=422, detail="單一裝置更新需指定 1 個 android_id")
        elif not wanted:
            raise HTTPException(status_code=422, detail="請至少選擇一台目標裝置")

        wanted_set = set(wanted)
        row_by_aid = {r.android_id: r for r in rows}
        for aid in wanted:
            if aid in row_by_aid:
                r = row_by_aid[aid]
                target_device_ids.append(r.device_id)
                existing_cfg_by_id[r.device_id] = _parse_config_dict(r.config_data)
            elif req.scope == "single":
                d_row = db.query(Device).filter(Device.android_id == aid).first()
                if d_row:
                    cfg_row = db.execute(
                        text("SELECT config_data FROM device_app_configs WHERE device_id = :d_id AND app_id = :a_id"),
                        {"d_id": d_row.id, "a_id": app_obj.app_id},
                    ).first()
                    target_device_ids.append(d_row.id)
                    existing_cfg_by_id[d_row.id] = _parse_config_dict(cfg_row[0]) if cfg_row else None

    elif req.scope == "department":
        codes = [c.strip() for c in (req.department_codes or []) if isinstance(c, str) and c.strip()]
        if not codes:
            raise HTTPException(status_code=422, detail="請至少選擇一個部門群組")
        code_set = set(codes)
        include_unassigned = "__unassigned__" in code_set
        for r in rows:
            dc = (r.department_code or "").strip()
            if (not dc and include_unassigned) or (dc and dc in code_set):
                target_device_ids.append(r.device_id)
                existing_cfg_by_id[r.device_id] = _parse_config_dict(r.config_data)

    elif req.scope == "config_group":
        src_key = (req.source_config_key or "").strip()
        if not src_key:
            raise HTTPException(status_code=422, detail="請指定來源設定群組 config_key")
        for r in rows:
            parsed_existing = _parse_config_dict(r.config_data)
            if _canonical_config_key(parsed_existing) == src_key:
                target_device_ids.append(r.device_id)
                existing_cfg_by_id[r.device_id] = parsed_existing

    if not target_device_ids:
        raise HTTPException(status_code=400, detail="找不到符合條件的目標裝置")

    # Deduplicate preserving order
    seen_ids = set()
    unique_device_ids: List[int] = []
    for did in target_device_ids:
        if did not in seen_ids:
            seen_ids.add(did)
            unique_device_ids.append(did)

    devices = db.query(Device).filter(Device.id.in_(unique_device_ids)).all()
    device_by_id = {d.id: d for d in devices}

    pushed_online = 0
    queued_offline = 0
    results_out: List[Dict[str, Any]] = []
    now_ms = int(get_hkt_now().timestamp() * 1000)

    for did in unique_device_ids:
        device = device_by_id.get(did)
        if not device:
            continue

        existing_cfg = existing_cfg_by_id.get(did) or {}
        final_config = {**existing_cfg, **req.config_data} if req.mode == "merge" else dict(req.config_data)
        config_json = json.dumps(final_config, ensure_ascii=False)

        db.execute(text("""
            INSERT INTO device_app_configs (device_id, app_id, config_data, updated_at)
            VALUES (:d_id, :a_id, :conf, NOW())
            ON DUPLICATE KEY UPDATE config_data = :conf, updated_at = NOW()
        """), {"d_id": device.id, "a_id": app_obj.app_id, "conf": config_json})
        db.commit()

        task_id = f"bcfg_{now_ms}_{device.id}"
        payload = {
            "task_id": task_id,
            "action": "update_config",
            "target_app": app_obj.app_id,
            "data": final_config,
        }
        pushed = await queue_or_send_command(db, device, payload, wait_for_ack=True)
        if pushed:
            pushed_online += 1
        else:
            queued_offline += 1

        try:
            db.execute(text("""
                INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
                VALUES (:d_id, :t_id, :act, :res, NOW())
            """), {
                "d_id": device.id,
                "t_id": task_id,
                "act": "update_config",
                "res": json.dumps({
                    "status": "sent" if pushed else "offline_queued",
                    "target_app": app_obj.app_id,
                    "bulk_scope": req.scope,
                    "mode": req.mode,
                    "operator": access.username,
                    "config_data": final_config,
                }, ensure_ascii=False),
            })
            db.commit()
        except Exception as e:
            db.rollback()
            logger.error(f"寫入 Command History 失敗 (bulk update_config): {e}")

        results_out.append({
            "android_id": device.android_id,
            "pushed": pushed,
            "task_id": task_id,
        })

    if req.also_update_default_config:
        app_obj.default_config = dict(req.config_data)
        app_obj.updated_at = get_hkt_now()
        db.commit()

    logger.info(
        f"⚙️ [Bulk Config] operator={access.username} app={app_obj.app_id} scope={req.scope} "
        f"mode={req.mode} targets={len(results_out)} online={pushed_online} queued={queued_offline}"
    )

    return {
        "status": "success",
        "app_id": app_obj.app_id,
        "scope": req.scope,
        "mode": req.mode,
        "total_targets": len(results_out),
        "pushed_online": pushed_online,
        "queued_offline": queued_offline,
        "default_config_updated": bool(req.also_update_default_config),
        "results": results_out,
    }


# ----------------- installed-apps location-history ----------------- #

@router.get("/admin/devices/{android_id}/installed-apps")
async def get_device_installed_apps(
    android_id: str,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)
        
    query = text("""
        SELECT a.app_id, a.name, dia.current_version_code, dia.installed_at 
        FROM device_installed_apps dia
        JOIN applications a ON dia.application_id = a.id
        WHERE dia.device_id = :d_id
    """)
    apps = db.execute(query, {"d_id": device.id}).fetchall()
    return [{"app_id": row.app_id, "name": row.name, "version_code": row.current_version_code, "installed_at": row.installed_at} for row in apps]

@router.get("/admin/devices/{android_id}/location-history")
async def get_device_location_history(
    android_id: str,
    limit: int = 50,
    target_date: Optional[date] = Query(None, alias="date"),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """不帶 date：最新 limit 筆；帶 date=YYYY-MM-DD：該日全部軌跡 (上限 1000 筆)，由早到晚。
    時間以 gps_time (實際定位時刻) 為準，沒有才用 created_at，補送的離線點才會落在正確日期。"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    if target_date is not None:
        day_start = datetime.combine(target_date, time.min)
        query = text("""
            SELECT latitude, longitude, battery_level, connection_status, wifi_ssid,
                   COALESCE(gps_time, created_at) AS point_time
            FROM device_location_history
            WHERE device_id = :d_id
              AND latitude IS NOT NULL
              AND longitude IS NOT NULL
              AND COALESCE(gps_time, created_at) >= :day_start
              AND COALESCE(gps_time, created_at) < :day_end
            ORDER BY point_time ASC LIMIT 1000
        """)
        params = {"d_id": device.id, "day_start": day_start, "day_end": day_start + timedelta(days=1)}
    else:
        query = text("""
            SELECT latitude, longitude, battery_level, connection_status, wifi_ssid,
                   COALESCE(gps_time, created_at) AS point_time
            FROM device_location_history
            WHERE device_id = :d_id
              AND latitude IS NOT NULL
              AND longitude IS NOT NULL
            ORDER BY created_at DESC LIMIT :limit
        """)
        params = {"d_id": device.id, "limit": limit}

    history = db.execute(query, params).fetchall()
    return [
        {
            "lat": float(row.latitude),
            "lng": float(row.longitude),
            "battery": row.battery_level,
            "connection_status": row.connection_status,
            "wifi_ssid": row.wifi_ssid,
            "time": row.point_time,
        }
        for row in history
    ]


@router.get("/admin/devices/{android_id}/battery-history")
async def get_device_battery_history(
    android_id: str,
    target_date: Optional[date] = Query(None, alias="date"),
    hours: int = Query(24, ge=1, le=720),
    limit: int = Query(600, ge=10, le=2000),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """[V2 Web Panel] 取得設備電量走勢資料（包含離線補送點與當時 Wi-Fi SSID）"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    if target_date is not None:
        day_start = datetime.combine(target_date, time.min)
        query = text("""
            SELECT battery_level, is_charging, charging_type, connection_status, wifi_ssid, latitude, longitude,
                   COALESCE(gps_time, created_at) AS point_time
            FROM device_location_history
            WHERE device_id = :d_id
              AND battery_level IS NOT NULL
              AND COALESCE(gps_time, created_at) >= :day_start
              AND COALESCE(gps_time, created_at) < :day_end
            ORDER BY point_time ASC
            LIMIT :limit
        """)
        params = {
            "d_id": device.id,
            "day_start": day_start,
            "day_end": day_start + timedelta(days=1),
            "limit": limit,
        }
    else:
        cutoff = hkt_naive_now() - timedelta(hours=hours)
        query = text("""
            SELECT battery_level, is_charging, charging_type, connection_status, wifi_ssid, latitude, longitude,
                   COALESCE(gps_time, created_at) AS point_time
            FROM device_location_history
            WHERE device_id = :d_id
              AND battery_level IS NOT NULL
              AND COALESCE(gps_time, created_at) >= :cutoff
            ORDER BY point_time ASC
            LIMIT :limit
        """)
        params = {"d_id": device.id, "cutoff": cutoff, "limit": limit}

    rows = db.execute(query, params).fetchall()
    live_chg = ws_manager.charging_status.get(device.android_id) or {}
    return {
        "android_id": device.android_id,
        "is_online": bool(device.is_online),
        "battery_level": live_chg.get("battery") if live_chg.get("battery") is not None else device.battery_level,
        "is_charging": live_chg.get("is_charging") if "is_charging" in live_chg else (bool(device.is_charging) if device.is_charging is not None else None),
        "charging_type": live_chg.get("charging_type") if live_chg.get("charging_type") is not None else device.charging_type,
        "current_wifi": ws_manager.current_wifi.get(device.android_id),
        "points": [
            {
                "time": row.point_time.isoformat() if row.point_time else None,
                "battery": int(row.battery_level),
                "is_charging": bool(row.is_charging) if row.is_charging is not None else None,
                "charging_type": row.charging_type,
                "connection_status": row.connection_status or "online",
                "wifi_ssid": row.wifi_ssid,
                "has_location": bool(row.latitude is not None and row.longitude is not None),
                "lat": float(row.latitude) if row.latitude is not None else None,
                "lng": float(row.longitude) if row.longitude is not None else None,
            }
            for row in rows
        ],
    }

@router.get("/admin/devices/{android_id}/mssql-location-history")
async def get_mssql_location_history(
    android_id: str, 
    target_date: date = Query(..., description="查詢日期，格式 YYYY-MM-DD"),
    db: Session = Depends(get_db), 
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """[V2 Web Panel] 從 MSSQL 取得指定日期的 GPS 軌跡"""
    
    if not settings.IS_PROD:
        raise HTTPException(status_code=503, detail="MSSQL sync is only enabled in production environment")

    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)
        
    mssql_db = next(get_mssql_db())
    if not mssql_db:
        raise HTTPException(status_code=503, detail="MSSQL connection is not configured")
        
    try:
        query = text("""
            SELECT Latitude, Longitude, Battery_level, GPStime, Connection_status, Route 
            FROM DeviceLocationHistory 
            WHERE DeviceID = :d_id 
              AND CAST(GPStime AS DATE) = :t_date
            ORDER BY GPStime ASC
        """)
        
        history = mssql_db.execute(query, {"d_id": android_id, "t_date": target_date}).fetchall()
        
        return [
            {
                "lat": float(row.Latitude) if row.Latitude else None, 
                "lng": float(row.Longitude) if row.Longitude else None, 
                "battery": row.Battery_level, 
                "time": row.GPStime.isoformat() if row.GPStime else None,
                "status": row.Connection_status,
                "route": row.Route
            } for row in history if row.Latitude and row.Longitude
        ]
    except Exception as e:
        logger.error(f"查詢 MSSQL 失敗: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        mssql_db.close()

# ----------------- All Device ----------------- #
def _fmt_user_display(u: Optional[AdminUser]) -> Optional[str]:
    if not u:
        return None
    return (getattr(u, "display_name", None) or "").strip() or u.username


@router.get("/admin/devices")
async def get_all_devices_v2(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view", "dashboard.view", "notifications.view", "wifi.view")),
):

    """[V2 Web Panel] 取得所有裝置 (依使用者權限範圍過濾)，供後台清單與篩選使用"""
    
    devices = filter_devices_query(db.query(Device), access).order_by(Device.last_check_time.desc()).all()
    dept_map = {dept.dept_code: dept for dept in db.query(Department).all()}
    user_map = {u.id: u for u in db.query(AdminUser).all()}
    result = []
    for d in devices:
        dept = dept_map.get(d.department_code) if d.department_code else None
        assigned_user = user_map.get(d.assigned_user_id) if d.assigned_user_id else None
        live_chg = ws_manager.charging_status.get(d.android_id) or {}
        resolved_battery = live_chg.get("battery") if live_chg.get("battery") is not None else d.battery_level
        resolved_charging = (
            live_chg.get("is_charging")
            if "is_charging" in live_chg
            else (bool(d.is_charging) if d.is_charging is not None else None)
        )
        resolved_charging_type = (
            live_chg.get("charging_type")
            if live_chg.get("charging_type") is not None
            else d.charging_type
        )
        result.append({
            "id": d.id,
            "android_id": d.android_id,
            "hardware_id": d.hardware_id,
            "imei": d.imei,
            "serial_number": d.serial_number,
            "device_model": d.device_model,
            "device_brand": _extract_device_brand(d),
            "device_api_key": d.device_api_key,
            "is_online": bool(d.is_online),
            "battery_level": resolved_battery,
            "is_charging": resolved_charging,
            "charging_type": resolved_charging_type,
            "battery_status": live_chg.get("battery_status"),
            "latitude": float(d.latitude) if d.latitude else None,
            "longitude": float(d.longitude) if d.longitude else None,
            "is_active": bool(d.is_active),
            "last_check_time": d.last_check_time.isoformat() if d.last_check_time else None,
            "reset_ready": (
                ws_manager.reset_ready.get(d.android_id, False)
                and d.android_id in ws_manager.reset_public_key
                and d.android_id in ws_manager.reset_nonce
            ),
                        # 可否加密送出密碼（Switch Wi-Fi 用；不需要 Reset Ready）
            "can_seal": (
                d.android_id in ws_manager.reset_public_key
                and d.android_id in ws_manager.reset_nonce
            ),
            "current_wifi": ws_manager.current_wifi.get(d.android_id),
            "wifi_bssid": d.wifi_bssid,
            "wifi_rssi": d.wifi_rssi,
            "wifi_frequency": d.wifi_frequency,
            "wifi_scan_count": len((ws_manager.latest_wifi_scan.get(d.android_id) or {}).get("scan_aps") or []),
            "indoor_building": d.indoor_building,
            "indoor_floor": d.indoor_floor,
            "indoor_zone": d.indoor_zone,
            "indoor_elevation_m": float(d.indoor_elevation_m) if d.indoor_elevation_m is not None else None,
            "indoor_x": float(d.indoor_x) if d.indoor_x is not None else None,
            "indoor_y": float(d.indoor_y) if d.indoor_y is not None else None,
            "indoor_updated_at": hkt_naive_to_iso(d.indoor_updated_at),
            "boot_time": d.boot_time.isoformat() if d.boot_time else None,
            "location_source": d.location_source,
            "department_code": d.department_code,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "department_name_en": dept.dept_name_en if dept else None,
            "assigned_user_id": d.assigned_user_id,
            "assigned_username": assigned_user.username if assigned_user else None,
            "assigned_display_name": _fmt_user_display(assigned_user),
            "notes": d.notes
        })
    return result

# ----------------- Device App config ----------------- #
@router.get("/admin/devices/{android_id}/configs/{app_id}")
async def get_device_app_config(
    android_id: str,
    app_id: str,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):

    """[Web Panel] 取得指定設備的指定 App 設定 (附 updated_at 供同步 badge 顯示)"""

    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    query = text(
        "SELECT config_data, updated_at FROM device_app_configs "
        "WHERE device_id = :d_id AND app_id = :a_id"
    )
    row = db.execute(query, {"d_id": device.id, "a_id": app_id}).first()

    return {
        "status": "success",
        "config": json.loads(row[0]) if row else {},
        "updated_at": row[1].isoformat() if row and row[1] is not None else None,
    }

@router.post("/admin/devices/{android_id}/configs/{target_app_id}")
async def update_device_app_config(
    android_id: str, 
    target_app_id: str, 
    config_data: dict,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.control")),
):
    """[Web Panel] 修改設定並推播給線上設備"""
    
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)
        
    # 寫入資料庫
    config_json = json.dumps(config_data)
    db.execute(text("""
        INSERT INTO device_app_configs (device_id, app_id, config_data, updated_at) 
        VALUES (:d_id, :a_id, :conf, NOW())
        ON DUPLICATE KEY UPDATE config_data = :conf, updated_at = NOW()
    """), {"d_id": device.id, "a_id": target_app_id, "conf": config_json})
    db.commit()

    # 如果設備在線上，透過 WebSocket 即時推播指令
    task_id = f"cfg_{int(get_hkt_now().timestamp()*1000)}"
    payload = {
        "task_id": task_id,
        "action": "update_config",
        "target_app": target_app_id,
        "data": config_data,
    }
    # 透過 queue_or_send_command 發送：線上即推播，離線或半開掉包則重連自動重試直到 ACK
    pushed = await queue_or_send_command(db, device, payload, wait_for_ack=True)

    # 寫入指令歷史，方便追蹤是否成功推送
    try:
        db.execute(text("""
            INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
            VALUES (:d_id, :t_id, :act, :res, NOW())
        """), {
            "d_id": device.id,
            "t_id": task_id,
            "act": "update_config",
            "res": json.dumps({
                "status": "sent" if pushed else "offline_queued",
                "target_app": target_app_id,
                "config_data": config_data,
            }, ensure_ascii=False)
        })
        db.commit()
    except Exception as e:
        db.rollback()
        logger.error(f"寫入 Command History 失敗 (update_config): {e}")

    return {
        "status": "success",
        "pushed": pushed,
        "task_id": task_id,
        "message": "Config saved and push attempted"
    }

@router.get("/devices/{android_id}/configs/{app_id}")
async def device_get_specific_app_config(
    android_id: str, 
    app_id: str, 
    api_key: str = Query(...), 
    db: Session = Depends(get_db)
):
    """[App 端] 取得指定設備的指定單一 App 設定"""
    device = db.query(Device).filter(and_(Device.android_id == android_id, Device.device_api_key == api_key)).first()
    if not device:
        raise HTTPException(status_code=401, detail="Unauthorized")
        
    query = text("SELECT config_data FROM device_app_configs WHERE device_id = :d_id AND app_id = :a_id")
    result = db.execute(query, {"d_id": device.id, "a_id": app_id}).first()
    if result and result[0]:
        return {"status": "success", "config": json.loads(result[0])}

    app_model = db.query(Application).filter(Application.app_id == app_id).first()
    if app_model and app_model.default_config:
        db.execute(
            text("""INSERT IGNORE INTO device_app_configs (device_id, app_id, config_data, updated_at)
               VALUES (:d_id, :a_id, :conf, NOW())"""),
            {"d_id": device.id, "a_id": app_id, "conf": json.dumps(app_model.default_config)}
        )
        db.commit()
        latest = db.execute(query, {"d_id": device.id, "a_id": app_id}).first()
        return {
            "status": "success",
            "config": json.loads(latest[0]) if latest and latest[0] else app_model.default_config
        }

    return {"status": "success", "config": {}}


# ----------------- MDM Notifications (Push & Delivery Tracking) ----------------- #

class SendNotificationRequest(BaseModel):
    title: str
    body: str
    priority: str = "normal"  # normal | high | urgent
    channels: str = "both"  # both | app | web
    target_type: str  # all | devices | department | user
    device_ids: Optional[List[str]] = None
    department_code: Optional[str] = None
    user_id: Optional[int] = None
    expires_in_hours: int = 24
    effective_start_at: Optional[str] = None
    effective_end_at: Optional[str] = None


@router.post("/admin/notifications/send")
async def send_mdm_notification(
    req: SendNotificationRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("notifications.send")),
):
    """推送訊息通知到 App 與/或 Web（支援全部裝置、指定裝置、某部門或某用戶、生效日期時間與即時撤回）。"""
    title = (req.title or "").strip()
    body = (req.body or "").strip()
    if not title or len(title) > 200:
        raise HTTPException(status_code=422, detail="通知標題必須為 1 至 200 字元")
    if not body or len(body) > 2000:
        raise HTTPException(status_code=422, detail="通知內容必須為 1 至 2000 字元")

    priority = (req.priority or "normal").strip().lower()
    if priority not in ("normal", "high", "urgent"):
        raise HTTPException(status_code=422, detail="無效的通知優先級")

    channels = (req.channels or "both").strip().lower()
    if channels not in ("both", "app", "web"):
        raise HTTPException(status_code=422, detail="無效的顯示渠道 (both / app / web)")

    target_type = (req.target_type or "").strip().lower()
    if target_type not in ("all", "devices", "department", "user"):
        raise HTTPException(status_code=422, detail="無效的推送目標類型")

    if channels == "web" and target_type == "devices":
        raise HTTPException(status_code=422, detail="僅顯示於 Web 時不可選擇「指定裝置」")

    expires_in_hours = max(1, min(int(req.expires_in_hours or 24), 168))
    now_naive = hkt_naive_now()

    try:
        eff_start = parse_scheduled_at_hkt(req.effective_start_at)
        eff_end = parse_scheduled_at_hkt(req.effective_end_at)
    except Exception:
        raise HTTPException(status_code=422, detail="生效時間格式無效，請使用標準 ISO 日期時間")

    if eff_start is None:
        eff_start = now_naive
    if eff_end is None:
        eff_end = eff_start + timedelta(hours=expires_in_hours)
    if eff_end <= eff_start:
        raise HTTPException(status_code=422, detail="結束生效時間必須晚於開始生效時間")
    if eff_end <= now_naive:
        raise HTTPException(status_code=422, detail="結束生效時間必須晚於目前時間")

    expires_in_seconds = max(60, int((eff_end - now_naive).total_seconds()))
    sender_username = access.username
    sender_display_name = access.display_name or sender_username

    if not access.is_superuser and access.data_scope == "department":
        if target_type == "all":
            raise HTTPException(status_code=403, detail="部門主管僅能推播給所屬部門裝置或人員")
        if target_type == "department":
            req_dept = (req.department_code or "").strip()
            if req_dept and access.department_code and req_dept.lower() != access.department_code.lower():
                raise HTTPException(status_code=403, detail="僅能推播通知給所屬部門")

    target_value = None
    target_label = None
    targets: List[Device] = []
    send_to_app = channels in ("both", "app")

    if target_type == "all":
        target_label = "全部啟用裝置" if send_to_app else "全部 Web 用戶與裝置範圍"
        if send_to_app:
            targets = db.query(Device).filter(Device.is_active == True).all()
    elif target_type == "devices":
        raw_ids = [str(x).strip() for x in (req.device_ids or []) if str(x).strip()]
        unique_ids = list(dict.fromkeys(raw_ids))
        if not unique_ids:
            raise HTTPException(status_code=422, detail="請至少選擇一台目標裝置")
        targets = db.query(Device).filter(
            Device.is_active == True,
            Device.android_id.in_(unique_ids)
        ).all()
        if not access.is_superuser and access.data_scope == "department":
            my_dc = (access.department_code or "").strip().lower()
            if any((d.department_code or "").strip().lower() != my_dc for d in targets):
                raise HTTPException(status_code=403, detail="所選裝置包含非您所屬部門的設備")
        target_value = json.dumps(unique_ids, ensure_ascii=False)
        if len(targets) == 1:
            d0 = targets[0]
            target_label = f"指定裝置：{d0.notes or d0.device_model or d0.android_id}"
        else:
            target_label = f"指定裝置 ({len(targets)} 台)"
    elif target_type == "department":
        dept_code = (req.department_code or (access.department_code if access.data_scope == "department" else "") or "").strip()
        if not dept_code:
            raise HTTPException(status_code=422, detail="請選擇目標部門")
        dept = db.query(Department).filter(Department.dept_code == dept_code).first()
        if not dept:
            raise HTTPException(status_code=404, detail="找不到指定部門")
        target_value = dept_code
        target_label = f"部門：{dept.dept_name_zh} ({dept.dept_code})"
        if send_to_app:
            targets = db.query(Device).filter(
                Device.is_active == True,
                Device.department_code == dept_code
            ).all()
    elif target_type == "user":
        if not req.user_id:
            raise HTTPException(status_code=422, detail="請選擇目標用戶")
        target_user = db.query(AdminUser).filter(AdminUser.id == req.user_id).first()
        if not target_user:
            raise HTTPException(status_code=404, detail="找不到指定用戶")
        if not access.is_superuser and access.data_scope == "department":
            t_dc = (target_user.department_code or "").strip().lower()
            m_dc = (access.department_code or "").strip().lower()
            if not (
                (access.dept_id is not None and target_user.dept_id == access.dept_id)
                or (m_dc and t_dc == m_dc)
            ):
                raise HTTPException(status_code=403, detail="僅能推播給所屬部門人員")
        target_value = str(target_user.id)
        target_label = f"用戶：{_fmt_user_display(target_user)}"
        if send_to_app:
            targets = db.query(Device).filter(
                Device.is_active == True,
                Device.assigned_user_id == target_user.id
            ).all()

    if send_to_app and not targets:
        raise HTTPException(status_code=400, detail="此目標範圍內目前沒有可推送的啟用裝置")

    notification = MdmNotification(
        title=title,
        body=body,
        priority=priority,
        channels=channels,
        target_type=target_type,
        target_value=target_value,
        target_label=target_label,
        sender_username=sender_username,
        expires_in_hours=expires_in_hours,
        effective_start_at=eff_start,
        effective_end_at=eff_end,
        is_revoked=False,
        total_targets=len(targets),
        sent_online=0,
        queued_offline=0,
        created_at=now_naive,
    )
    db.add(notification)
    db.flush()

    now_hkt = get_hkt_now()
    sent_ts_ms = int(now_hkt.timestamp() * 1000)
    eff_start_ms = hkt_naive_to_epoch_ms(eff_start) or sent_ts_ms
    eff_end_ms = hkt_naive_to_epoch_ms(eff_end)

    sent_online = 0
    queued_offline = 0

    for idx, device in enumerate(targets):
        task_id = f"noti_{notification.id}_{device.id}_{sent_ts_ms}_{idx}"
        payload = {
            "task_id": task_id,
            "action": "DC_notification",
            "target_app": "com.kowloondairy.mdmapp",
            "notification_id": notification.id,
            "title": title,
            "body": body,
            "priority": priority,
            "sender": sender_display_name,
            "sent_at_ms": sent_ts_ms,
            "effective_start_at_ms": eff_start_ms,
            "effective_end_at_ms": eff_end_ms,
        }

        pushed = await queue_or_send_command(
            db,
            device,
            payload,
            dedup=False,
            expires_in_seconds=expires_in_seconds,
            wait_for_ack=True,
        )
        if pushed:
            sent_online += 1
        else:
            queued_offline += 1

        delivery = MdmNotificationDelivery(
            notification_id=notification.id,
            device_id=device.id,
            android_id=device.android_id,
            task_id=task_id,
            status="sent" if pushed else "queued",
            sent_at=now_naive if pushed else None,
            created_at=now_naive,
        )
        db.add(delivery)

        try:
            db.execute(text("""
                INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
                VALUES (:d_id, :t_id, :act, :res, NOW())
            """), {
                "d_id": device.id,
                "t_id": task_id,
                "act": "DC_notification",
                "res": json.dumps({
                    "status": "sent" if pushed else "queued",
                    "command_payload": payload,
                    "message": "通知已發送至設備" if pushed else "設備離線，通知已加入待送佇列",
                }, ensure_ascii=False),
            })
        except Exception as e:
            logger.warning(f"寫入 Notification Command History 失敗 ({device.android_id}): {e}")

    notification.sent_online = sent_online
    notification.queued_offline = queued_offline
    db.commit()

    return {
        "status": "success",
        "id": notification.id,
        "channels": channels,
        "target_type": target_type,
        "target_label": target_label,
        "effective_start_at": hkt_naive_to_iso(eff_start),
        "effective_end_at": hkt_naive_to_iso(eff_end),
        "total_targets": len(targets),
        "sent_online": sent_online,
        "queued_offline": queued_offline,
    }


@router.post("/admin/notifications/{notification_id}/revoke")
async def revoke_mdm_notification(
    notification_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("notifications.revoke")),
):
    """手動撤回／提早下架通知（同時停止 Web 端與平板端跑馬燈／緊急廣播及預約提醒）。"""
    noti = db.query(MdmNotification).filter(MdmNotification.id == notification_id).first()
    if not noti:
        raise HTTPException(status_code=404, detail="找不到指定通知")

    operator = access.username
    now_naive = hkt_naive_now()

    if not noti.is_revoked:
        noti.is_revoked = True
        noti.revoked_at = now_naive
        noti.revoked_by = operator

    # 作廢所有尚未送達的待派通知指令
    db.execute(text("""
        UPDATE device_pending_commands
        SET delivered_at = NOW()
        WHERE action = 'DC_notification'
          AND task_id LIKE :prefix
          AND delivered_at IS NULL
    """), {"prefix": f"noti_{notification_id}_%"})

    deliveries = db.query(MdmNotificationDelivery).filter(
        MdmNotificationDelivery.notification_id == notification_id
    ).all()
    device_ids = list({d.device_id for d in deliveries})
    devices = (
        db.query(Device).filter(Device.id.in_(device_ids), Device.is_active == True).all()
        if device_ids else []
    )
    ts_ms = int(get_hkt_now().timestamp() * 1000)
    revoked_pushed = 0
    for idx, dev in enumerate(devices):
        payload = {
            "task_id": f"noti_revoke_{notification_id}_{dev.id}_{ts_ms}_{idx}",
            "action": "DC_notification_revoke",
            "target_app": "com.kowloondairy.mdmapp",
            "notification_id": notification_id,
        }
        if await queue_or_send_command(db, dev, payload, dedup=False, expires_in_seconds=7 * 24 * 3600):
            revoked_pushed += 1

    db.commit()
    return {
        "status": "success",
        "notification_id": notification_id,
        "revoked_by": operator,
        "revoked_at": hkt_naive_to_iso(noti.revoked_at),
        "device_push_sent": revoked_pushed,
    }


@router.get("/admin/notifications")
async def list_mdm_notifications(
    limit: int = Query(50, ge=1, le=200),
    target_type: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("notifications.view")),
):
    """查詢 MDM 推送通知歷史及各狀態統計。"""
    query = db.query(MdmNotification)
    if target_type and target_type in ("all", "devices", "department", "user"):
        query = query.filter(MdmNotification.target_type == target_type)

    notifications = query.order_by(MdmNotification.created_at.desc(), MdmNotification.id.desc()).limit(limit).all()
    if not notifications:
        return {"status": "success", "items": []}

    noti_ids = [n.id for n in notifications]
    counts_rows = (
        db.query(
            MdmNotificationDelivery.notification_id,
            MdmNotificationDelivery.status,
            func.count(MdmNotificationDelivery.id),
        )
        .filter(MdmNotificationDelivery.notification_id.in_(noti_ids))
        .group_by(
            MdmNotificationDelivery.notification_id,
            MdmNotificationDelivery.status,
        )
        .all()
    )
    ack_rows = (
        db.query(
            MdmNotificationDelivery.notification_id,
            func.count(MdmNotificationDelivery.id),
        )
        .filter(
            MdmNotificationDelivery.notification_id.in_(noti_ids),
            MdmNotificationDelivery.acknowledged_at.isnot(None),
        )
        .group_by(MdmNotificationDelivery.notification_id)
        .all()
    )
    web_ack_rows = (
        db.query(
            MdmNotificationWebAck.notification_id,
            func.count(MdmNotificationWebAck.id),
        )
        .filter(MdmNotificationWebAck.notification_id.in_(noti_ids))
        .group_by(MdmNotificationWebAck.notification_id)
        .all()
    )

    stats_by_id: Dict[int, Dict[str, int]] = {}
    for nid, st, cnt in counts_rows:
        bucket = stats_by_id.setdefault(nid, {})
        bucket[st] = int(cnt)
    ack_by_id = {nid: int(cnt) for nid, cnt in ack_rows}
    web_ack_by_id = {nid: int(cnt) for nid, cnt in web_ack_rows}

    username_display_map = {
        u.username: _fmt_user_display(u) for u in db.query(AdminUser).all()
    }
    items = []
    for n in notifications:
        counts = stats_by_id.get(n.id, {})
        items.append({
            "id": n.id,
            "title": n.title,
            "body": n.body,
            "priority": n.priority,
            "channels": n.channels or "both",
            "target_type": n.target_type,
            "target_value": n.target_value,
            "target_label": n.target_label,
            "sender_username": n.sender_username,
            "sender_display_name": username_display_map.get(n.sender_username, n.sender_username),
            "expires_in_hours": n.expires_in_hours,
            "effective_start_at": hkt_naive_to_iso(n.effective_start_at),
            "effective_end_at": hkt_naive_to_iso(n.effective_end_at),
            "is_revoked": bool(n.is_revoked),
            "revoked_at": hkt_naive_to_iso(n.revoked_at),
            "revoked_by": n.revoked_by,
            "total_targets": n.total_targets,
            "sent_online": n.sent_online,
            "queued_offline": n.queued_offline,
            "delivered_count": counts.get("delivered", 0),
            "sent_count": counts.get("sent", 0),
            "queued_count": counts.get("queued", 0),
            "failed_count": counts.get("failed", 0),
            "acknowledged_count": ack_by_id.get(n.id, 0),
            "web_ack_count": web_ack_by_id.get(n.id, 0),
            "created_at": hkt_naive_to_iso(n.created_at),
        })

    return {"status": "success", "items": items}


@router.get("/admin/notifications/{notification_id}/deliveries")
async def get_notification_deliveries(
    notification_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("notifications.view")),
):
    """查詢單一通知在各目標裝置的送達狀態明細。"""
    noti = db.query(MdmNotification).filter(MdmNotification.id == notification_id).first()
    if not noti:
        raise HTTPException(status_code=404, detail="找不到指定通知紀錄")

    deliveries = db.query(MdmNotificationDelivery).filter(
        MdmNotificationDelivery.notification_id == notification_id
    ).order_by(MdmNotificationDelivery.id.asc()).all()

    device_ids = list({d.device_id for d in deliveries})
    devices_map = (
        {dev.id: dev for dev in db.query(Device).filter(Device.id.in_(device_ids)).all()}
        if device_ids else {}
    )
    dept_map = {dept.dept_code: dept for dept in db.query(Department).all()}
    all_users = db.query(AdminUser).all()
    user_map = {u.id: u for u in all_users}
    username_display_map = {u.username: _fmt_user_display(u) for u in all_users}

    items = []
    for deliv in deliveries:
        dev = devices_map.get(deliv.device_id)
        dept = dept_map.get(dev.department_code) if dev and dev.department_code else None
        assigned_user = user_map.get(dev.assigned_user_id) if dev and dev.assigned_user_id else None
        items.append({
            "id": deliv.id,
            "device_id": deliv.device_id,
            "android_id": deliv.android_id,
            "task_id": deliv.task_id,
            "device_model": dev.device_model if dev else None,
            "notes": dev.notes if dev else None,
            "department_code": dev.department_code if dev else None,
            "department_name_zh": dept.dept_name_zh if dept else None,
            "assigned_username": assigned_user.username if assigned_user else None,
            "assigned_display_name": _fmt_user_display(assigned_user),
            "is_online": bool(dev.is_online) if dev else False,
            "status": deliv.status,
            "error_message": deliv.error_message,
            "sent_at": hkt_naive_to_iso(deliv.sent_at),
            "delivered_at": hkt_naive_to_iso(deliv.delivered_at),
            "acknowledged_at": hkt_naive_to_iso(deliv.acknowledged_at),
            "created_at": hkt_naive_to_iso(deliv.created_at),
        })

    return {
        "status": "success",
        "notification": {
            "id": noti.id,
            "title": noti.title,
            "body": noti.body,
            "priority": noti.priority,
            "channels": noti.channels or "both",
            "target_type": noti.target_type,
            "target_label": noti.target_label,
            "sender_username": noti.sender_username,
            "sender_display_name": username_display_map.get(noti.sender_username, noti.sender_username),
            "expires_in_hours": noti.expires_in_hours,
            "effective_start_at": hkt_naive_to_iso(noti.effective_start_at),
            "effective_end_at": hkt_naive_to_iso(noti.effective_end_at),
            "is_revoked": bool(noti.is_revoked),
            "total_targets": noti.total_targets,
            "created_at": hkt_naive_to_iso(noti.created_at),
        },
        "deliveries": items,
    }


@router.get("/notifications/active")
async def get_active_web_notifications(
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token)
):
    """取得目前登入帳號在 Web 端生效中的通知（包含一般通知、重要跑馬燈、緊急廣播）。"""
    username = str(token_payload.get("sub") or token_payload.get("username") or "").strip()
    user = db.query(AdminUser).filter(AdminUser.username == username).first() if username else None

    now_naive = hkt_naive_now()
    candidates = (
        db.query(MdmNotification)
        .filter(
            MdmNotification.is_revoked == False,
            MdmNotification.channels.in_(["both", "web"]),
            or_(MdmNotification.effective_start_at.is_(None), MdmNotification.effective_start_at <= now_naive),
            or_(MdmNotification.effective_end_at.is_(None), MdmNotification.effective_end_at > now_naive),
        )
        .order_by(MdmNotification.created_at.desc(), MdmNotification.id.desc())
        .limit(100)
        .all()
    )

    matched = []
    for n in candidates:
        if n.target_type == "all":
            matched.append(n)
        elif n.target_type == "department" and user and user.department_code and n.target_value == user.department_code:
            matched.append(n)
        elif n.target_type == "user" and user and n.target_value == str(user.id):
            matched.append(n)

    ack_map: Dict[int, Any] = {}
    if user and matched:
        matched_ids = [n.id for n in matched]
        acks = db.query(MdmNotificationWebAck).filter(
            MdmNotificationWebAck.user_id == user.id,
            MdmNotificationWebAck.notification_id.in_(matched_ids),
        ).all()
        ack_map = {a.notification_id: a.acknowledged_at for a in acks}

    username_display_map = {
        u.username: _fmt_user_display(u) for u in db.query(AdminUser).all()
    }
    return {
        "status": "success",
        "items": [
            {
                "id": n.id,
                "title": n.title,
                "body": n.body,
                "priority": n.priority,
                "channels": n.channels or "both",
                "target_type": n.target_type,
                "target_label": n.target_label,
                "sender_username": n.sender_username,
                "sender_display_name": username_display_map.get(n.sender_username, n.sender_username),
                "effective_start_at": hkt_naive_to_iso(n.effective_start_at),
                "effective_end_at": hkt_naive_to_iso(n.effective_end_at),
                "created_at": hkt_naive_to_iso(n.created_at),
                "acknowledged": n.id in ack_map,
                "acknowledged_at": hkt_naive_to_iso(ack_map.get(n.id)),
            }
            for n in matched
        ],
    }


@router.post("/notifications/{notification_id}/ack")
async def ack_web_notification(
    notification_id: int,
    db: Session = Depends(get_db),
    token_payload: dict = Depends(verify_token)
):
    """Web 端用戶確認已閱緊急廣播或通知。"""
    noti = db.query(MdmNotification).filter(MdmNotification.id == notification_id).first()
    if not noti:
        raise HTTPException(status_code=404, detail="找不到指定通知")

    username = str(token_payload.get("sub") or token_payload.get("username") or "").strip()
    user = db.query(AdminUser).filter(AdminUser.username == username).first() if username else None
    if not user:
        raise HTTPException(status_code=401, detail="找不到對應帳號")

    existing = db.query(MdmNotificationWebAck).filter(
        MdmNotificationWebAck.notification_id == notification_id,
        MdmNotificationWebAck.user_id == user.id,
    ).first()
    if not existing:
        existing = MdmNotificationWebAck(
            notification_id=notification_id,
            user_id=user.id,
            username=user.username,
            acknowledged_at=hkt_naive_now(),
        )
        db.add(existing)
        db.commit()

    return {
        "status": "success",
        "notification_id": notification_id,
        "acknowledged_at": hkt_naive_to_iso(existing.acknowledged_at),
    }


# ----------------- 工廠 Wi-Fi 室內定位與 AP 錨點管理 ----------------- #


class WifiApAnchorPayload(BaseModel):
    bssid: str
    ssid: Optional[str] = None
    ap_name: Optional[str] = None
    building: Optional[str] = None
    floor_code: Optional[str] = None
    zone_name: Optional[str] = None
    elevation_m: Optional[float] = None
    pos_x: Optional[float] = None
    pos_y: Optional[float] = None
    notes: Optional[str] = None
    is_active: bool = True


def _serialize_anchor(anchor: WifiApAnchor) -> dict:
    return {
        "id": anchor.id,
        "bssid": anchor.bssid,
        "ssid": anchor.ssid,
        "ap_name": anchor.ap_name,
        "building": anchor.building,
        "floor_code": anchor.floor_code,
        "zone_name": anchor.zone_name,
        "elevation_m": float(anchor.elevation_m) if anchor.elevation_m is not None else None,
        "pos_x": float(anchor.pos_x) if anchor.pos_x is not None else None,
        "pos_y": float(anchor.pos_y) if anchor.pos_y is not None else None,
        "notes": anchor.notes,
        "is_active": bool(anchor.is_active),
        "last_seen_at": hkt_naive_to_iso(anchor.last_seen_at),
        "created_at": hkt_naive_to_iso(anchor.created_at),
        "updated_at": hkt_naive_to_iso(anchor.updated_at),
    }


def _refresh_devices_for_bssid(db: Session, bssid: str):
    """新增／更新 AP 錨點後，即時重算目前連線或掃描到此 BSSID 的裝置室內位置"""
    candidate_aids = {
        aid for aid, snap in ws_manager.latest_wifi_scan.items()
        if snap.get("wifi_bssid") == bssid or any(ap.get("bssid") == bssid for ap in (snap.get("scan_aps") or []))
    }
    db_devices = db.query(Device).filter(
        or_(Device.wifi_bssid == bssid, Device.android_id.in_(list(candidate_aids)) if candidate_aids else False)
    ).all()
    if not db_devices:
        return
    now_hkt = hkt_naive_now()
    for dev in db_devices:
        snap = ws_manager.latest_wifi_scan.get(dev.android_id) or {}
        resolved = _resolve_indoor_location(
            db,
            snap.get("wifi_bssid") or dev.wifi_bssid,
            snap.get("wifi_rssi") if snap.get("wifi_rssi") is not None else dev.wifi_rssi,
            snap.get("wifi_frequency") or dev.wifi_frequency,
            snap.get("scan_aps") or [],
        )
        if resolved:
            dev.indoor_building = resolved["indoor_building"]
            dev.indoor_floor = resolved["indoor_floor"]
            dev.indoor_zone = resolved["indoor_zone"]
            dev.indoor_elevation_m = resolved["indoor_elevation_m"]
            dev.indoor_x = resolved["indoor_x"]
            dev.indoor_y = resolved["indoor_y"]
            dev.indoor_updated_at = now_hkt
    db.commit()


@router.get("/admin/devices/{android_id}/indoor-history")
async def get_device_indoor_history(
    android_id: str,
    target_date: Optional[date] = Query(None, alias="date"),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """[V2 Web Panel] 取得裝置室內定位彙總、最近一次掃描到的周邊 AP 與歷史紀錄"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    if target_date is not None:
        day_start = datetime.combine(target_date, time.min)
        query = text("""
            SELECT COALESCE(gps_time, created_at) AS point_time,
                   connection_status, wifi_ssid, wifi_bssid, wifi_rssi, wifi_frequency, wifi_scan_json,
                   indoor_building, indoor_floor, indoor_zone, indoor_elevation_m, indoor_x, indoor_y
            FROM device_location_history
            WHERE device_id = :d_id
              AND (wifi_bssid IS NOT NULL OR wifi_ssid IS NOT NULL OR indoor_floor IS NOT NULL OR wifi_scan_json IS NOT NULL)
              AND COALESCE(gps_time, created_at) >= :day_start
              AND COALESCE(gps_time, created_at) < :day_end
            ORDER BY point_time DESC
            LIMIT :limit
        """)
        params = {
            "d_id": device.id,
            "day_start": day_start,
            "day_end": day_start + timedelta(days=1),
            "limit": limit,
        }
    else:
        query = text("""
            SELECT COALESCE(gps_time, created_at) AS point_time,
                   connection_status, wifi_ssid, wifi_bssid, wifi_rssi, wifi_frequency, wifi_scan_json,
                   indoor_building, indoor_floor, indoor_zone, indoor_elevation_m, indoor_x, indoor_y
            FROM device_location_history
            WHERE device_id = :d_id
              AND (wifi_bssid IS NOT NULL OR wifi_ssid IS NOT NULL OR indoor_floor IS NOT NULL OR wifi_scan_json IS NOT NULL)
            ORDER BY point_time DESC
            LIMIT :limit
        """)
        params = {"d_id": device.id, "limit": limit}

    rows = db.execute(query, params).fetchall()

    # 取得最新周邊掃描快照（記憶體優先，沒有則從 DB 最新一筆 wifi_scan_json 回退）
    latest_scan = dict(ws_manager.latest_wifi_scan.get(android_id) or {})
    if not latest_scan.get("scan_aps"):
        for r in rows:
            if r.wifi_scan_json:
                parsed = _safe_parse_json(r.wifi_scan_json)
                if isinstance(parsed, list) and parsed:
                    latest_scan = {
                        "wifi_ssid": r.wifi_ssid,
                        "wifi_bssid": r.wifi_bssid,
                        "wifi_rssi": r.wifi_rssi,
                        "wifi_frequency": r.wifi_frequency,
                        "scan_aps": parsed,
                        "updated_at": hkt_naive_to_iso(r.point_time),
                    }
                    break

    scan_aps = list(latest_scan.get("scan_aps") or [])
    anchor_bssids = {ap.get("bssid") for ap in scan_aps if ap.get("bssid")}
    if latest_scan.get("wifi_bssid"):
        anchor_bssids.add(latest_scan["wifi_bssid"])
    if device.wifi_bssid:
        anchor_bssids.add(device.wifi_bssid)

    anchor_map = {}
    if anchor_bssids:
        anchors = db.query(WifiApAnchor).filter(
            WifiApAnchor.is_active == True,
            WifiApAnchor.bssid.in_(list(anchor_bssids)),
        ).all()
        anchor_map = {a.bssid: _serialize_anchor(a) for a in anchors}

    annotated_scan_aps = []
    for ap in scan_aps:
        bssid = ap.get("bssid")
        anchor_info = anchor_map.get(bssid)
        annotated_scan_aps.append({
            **ap,
            "is_connected": bool(bssid and bssid == (latest_scan.get("wifi_bssid") or device.wifi_bssid)),
            "anchor": anchor_info,
        })

    return {
        "android_id": device.android_id,
        "current": {
            "wifi_ssid": ws_manager.current_wifi.get(device.android_id) or latest_scan.get("wifi_ssid"),
            "wifi_bssid": device.wifi_bssid or latest_scan.get("wifi_bssid"),
            "wifi_rssi": device.wifi_rssi if device.wifi_rssi is not None else latest_scan.get("wifi_rssi"),
            "wifi_frequency": device.wifi_frequency or latest_scan.get("wifi_frequency"),
            "connected_anchor": anchor_map.get(device.wifi_bssid or latest_scan.get("wifi_bssid")),
            "indoor_building": device.indoor_building,
            "indoor_floor": device.indoor_floor,
            "indoor_zone": device.indoor_zone,
            "indoor_elevation_m": float(device.indoor_elevation_m) if device.indoor_elevation_m is not None else None,
            "indoor_x": float(device.indoor_x) if device.indoor_x is not None else None,
            "indoor_y": float(device.indoor_y) if device.indoor_y is not None else None,
            "indoor_updated_at": hkt_naive_to_iso(device.indoor_updated_at),
        },
        "latest_scan": {
            **latest_scan,
            "scan_aps": annotated_scan_aps,
        },
        "history": [
            {
                "time": hkt_naive_to_iso(r.point_time),
                "connection_status": r.connection_status,
                "wifi_ssid": r.wifi_ssid,
                "wifi_bssid": r.wifi_bssid,
                "wifi_rssi": r.wifi_rssi,
                "wifi_frequency": r.wifi_frequency,
                "scan_count": len(_safe_parse_json(r.wifi_scan_json) or []) if r.wifi_scan_json else 0,
                "indoor_building": r.indoor_building,
                "indoor_floor": r.indoor_floor,
                "indoor_zone": r.indoor_zone,
                "indoor_elevation_m": float(r.indoor_elevation_m) if r.indoor_elevation_m is not None else None,
                "indoor_x": float(r.indoor_x) if r.indoor_x is not None else None,
                "indoor_y": float(r.indoor_y) if r.indoor_y is not None else None,
            }
            for r in rows
        ],
    }


@router.get("/admin/indoor/ap-anchors")
async def list_indoor_ap_anchors(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view")),
):
    """[V2 Web Panel] 列出已設定的 Wi-Fi AP 樓層錨點，並自動彙整裝置掃描到的未標記 AP"""
    anchors = db.query(WifiApAnchor).order_by(
        WifiApAnchor.building.asc(),
        WifiApAnchor.floor_code.asc(),
        WifiApAnchor.ap_name.asc(),
        WifiApAnchor.bssid.asc(),
    ).all()
    mapped_bssids = {a.bssid for a in anchors}

    discovered: Dict[str, dict] = {}

    def _accumulate(bssid_raw, ssid_raw, rssi_val, freq_val, seen_at, device_aid):
        bssid = _normalize_bssid(bssid_raw)
        if not bssid or bssid in mapped_bssids:
            return
        entry = discovered.get(bssid)
        if entry is None:
            entry = {
                "bssid": bssid,
                "ssid": ssid_raw,
                "max_rssi": rssi_val,
                "freq": freq_val,
                "devices": set(),
                "last_seen_at": seen_at,
            }
            discovered[bssid] = entry
        if not entry["ssid"] and ssid_raw:
            entry["ssid"] = ssid_raw
        if rssi_val is not None and (entry["max_rssi"] is None or rssi_val > entry["max_rssi"]):
            entry["max_rssi"] = rssi_val
            if freq_val:
                entry["freq"] = freq_val
        if not entry["freq"] and freq_val:
            entry["freq"] = freq_val
        if device_aid:
            entry["devices"].add(device_aid)
        if seen_at and (not entry["last_seen_at"] or seen_at > entry["last_seen_at"]):
            entry["last_seen_at"] = seen_at

    for aid, snap in ws_manager.latest_wifi_scan.items():
        seen_at = snap.get("updated_at")
        _accumulate(
            snap.get("wifi_bssid"),
            snap.get("wifi_ssid"),
            snap.get("wifi_rssi"),
            snap.get("wifi_frequency"),
            seen_at,
            aid,
        )
        for ap in snap.get("scan_aps") or []:
            _accumulate(
                ap.get("bssid"),
                ap.get("ssid"),
                ap.get("rssi"),
                ap.get("freq"),
                seen_at,
                aid,
            )

    # 補充近期 DB 歷史中看到的 BSSID（即使重啟後記憶體尚未重報也能列出）
    recent_rows = db.execute(text("""
        SELECT dlh.device_id, d.android_id, dlh.wifi_bssid, dlh.wifi_ssid, dlh.wifi_rssi, dlh.wifi_frequency,
               dlh.wifi_scan_json, COALESCE(dlh.gps_time, dlh.created_at) AS seen_at
        FROM device_location_history dlh
        INNER JOIN devices d ON d.id = dlh.device_id
        WHERE dlh.wifi_bssid IS NOT NULL OR dlh.wifi_scan_json IS NOT NULL
        ORDER BY dlh.id DESC
        LIMIT 200
    """)).fetchall()
    for r in recent_rows:
        seen_iso = hkt_naive_to_iso(r.seen_at)
        _accumulate(r.wifi_bssid, r.wifi_ssid, r.wifi_rssi, r.wifi_frequency, seen_iso, r.android_id)
        if r.wifi_scan_json:
            parsed = _safe_parse_json(r.wifi_scan_json)
            if isinstance(parsed, list):
                for ap in parsed:
                    if isinstance(ap, dict):
                        _accumulate(ap.get("bssid"), ap.get("ssid"), ap.get("rssi"), ap.get("freq"), seen_iso, r.android_id)

    discovered_list = sorted(
        [
            {
                "bssid": item["bssid"],
                "ssid": item["ssid"],
                "max_rssi": item["max_rssi"],
                "freq": item["freq"],
                "device_count": len(item["devices"]),
                "last_seen_at": item["last_seen_at"],
            }
            for item in discovered.values()
        ],
        key=lambda x: (x["device_count"], x["max_rssi"] if x["max_rssi"] is not None else -999),
        reverse=True,
    )

    return {
        "anchors": [_serialize_anchor(a) for a in anchors],
        "discovered_aps": discovered_list,
    }


@router.post("/admin/indoor/ap-anchors")
async def upsert_indoor_ap_anchor(
    payload: WifiApAnchorPayload,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.edit")),
):
    """[V2 Web Panel] 新增或更新 Wi-Fi AP 樓層／區域／高度錨點"""
    bssid = _normalize_bssid(payload.bssid)
    if not bssid:
        raise HTTPException(status_code=422, detail="BSSID 格式無效，請輸入如 AA:BB:CC:DD:EE:FF")

    anchor = db.query(WifiApAnchor).filter(WifiApAnchor.bssid == bssid).first()
    if not anchor:
        anchor = WifiApAnchor(bssid=bssid)
        db.add(anchor)

    anchor.ssid = payload.ssid.strip() if payload.ssid and payload.ssid.strip() else None
    anchor.ap_name = payload.ap_name.strip() if payload.ap_name and payload.ap_name.strip() else None
    anchor.building = payload.building.strip() if payload.building and payload.building.strip() else None
    anchor.floor_code = payload.floor_code.strip() if payload.floor_code and payload.floor_code.strip() else None
    anchor.zone_name = payload.zone_name.strip() if payload.zone_name and payload.zone_name.strip() else None
    anchor.elevation_m = payload.elevation_m
    anchor.pos_x = payload.pos_x
    anchor.pos_y = payload.pos_y
    anchor.notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None
    anchor.is_active = bool(payload.is_active)

    db.commit()
    db.refresh(anchor)
    _refresh_devices_for_bssid(db, bssid)
    return {"status": "success", "anchor": _serialize_anchor(anchor)}


@router.put("/admin/indoor/ap-anchors/{anchor_id}")
async def update_indoor_ap_anchor(
    anchor_id: int,
    payload: WifiApAnchorPayload,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.edit")),
):
    """[V2 Web Panel] 編輯指定 Wi-Fi AP 錨點"""
    anchor = db.query(WifiApAnchor).filter(WifiApAnchor.id == anchor_id).first()
    if not anchor:
        raise HTTPException(status_code=404, detail="找不到指定 AP 錨點")

    bssid = _normalize_bssid(payload.bssid)
    if not bssid:
        raise HTTPException(status_code=422, detail="BSSID 格式無效，請輸入如 AA:BB:CC:DD:EE:FF")

    conflict = db.query(WifiApAnchor).filter(
        WifiApAnchor.bssid == bssid,
        WifiApAnchor.id != anchor_id,
    ).first()
    if conflict:
        raise HTTPException(status_code=409, detail="此 BSSID 已被其他錨點使用")

    anchor.bssid = bssid
    anchor.ssid = payload.ssid.strip() if payload.ssid and payload.ssid.strip() else None
    anchor.ap_name = payload.ap_name.strip() if payload.ap_name and payload.ap_name.strip() else None
    anchor.building = payload.building.strip() if payload.building and payload.building.strip() else None
    anchor.floor_code = payload.floor_code.strip() if payload.floor_code and payload.floor_code.strip() else None
    anchor.zone_name = payload.zone_name.strip() if payload.zone_name and payload.zone_name.strip() else None
    anchor.elevation_m = payload.elevation_m
    anchor.pos_x = payload.pos_x
    anchor.pos_y = payload.pos_y
    anchor.notes = payload.notes.strip() if payload.notes and payload.notes.strip() else None
    anchor.is_active = bool(payload.is_active)

    db.commit()
    db.refresh(anchor)
    _refresh_devices_for_bssid(db, bssid)
    return {"status": "success", "anchor": _serialize_anchor(anchor)}


@router.delete("/admin/indoor/ap-anchors/{anchor_id}")
async def delete_indoor_ap_anchor(
    anchor_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.edit")),
):
    """[V2 Web Panel] 刪除指定 Wi-Fi AP 錨點"""
    anchor = db.query(WifiApAnchor).filter(WifiApAnchor.id == anchor_id).first()
    if not anchor:
        raise HTTPException(status_code=404, detail="找不到指定 AP 錨點")
    db.delete(anchor)
    db.commit()
    return {"status": "success"}


# ----------------- 企業 Wi-Fi 設定檔管理、單機測試與批次發佈 ----------------- #


class WifiProfileCreatePayload(BaseModel):
    name: str
    ssid: str
    security_type: str = "WPA2"  # WPA2 | OPEN
    password: Optional[str] = None
    description: Optional[str] = None
    is_active: bool = True


class WifiProfileUpdatePayload(BaseModel):
    name: str
    ssid: str
    security_type: str = "WPA2"
    password: Optional[str] = None  # 編輯時為 None 或空字串且原為 WPA2 時保留舊密碼
    description: Optional[str] = None
    is_active: bool = True


class WifiProfileTestPayload(BaseModel):
    android_id: str
    allow_same_ssid: bool = False


class WifiProfileDeployPayload(BaseModel):
    target_type: str = "devices"  # devices | department | all_online
    device_ids: List[str] = []
    department_code: Optional[str] = None
    allow_same_ssid: bool = False
    force_untested: bool = False


def _serialize_wifi_profile(p: WifiProfile, connected_count: int = 0) -> dict:
    return {
        "id": p.id,
        "name": p.name,
        "ssid": p.ssid,
        "security_type": p.security_type or "WPA2",
        "has_password": bool(p.password_enc),
        "description": p.description,
        "is_active": bool(p.is_active),
        "test_status": p.test_status or "untested",
        "last_test_device_id": p.last_test_device_id,
        "last_test_task_id": p.last_test_task_id,
        "last_test_at": hkt_naive_to_iso(p.last_test_at),
        "last_test_message": p.last_test_message,
        "updated_by": p.updated_by,
        "connected_device_count": connected_count,
        "created_at": hkt_naive_to_iso(p.created_at),
        "updated_at": hkt_naive_to_iso(p.updated_at),
    }


@router.get("/admin/wifi-profiles")
async def list_wifi_profiles(
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("wifi.view", "wifi.manage")),
):
    """[V2 Web Panel] 取得所有 Wi-Fi 設定檔（含密碼加密狀態、驗證狀態與目前連線裝置數）"""
    profiles = db.query(WifiProfile).order_by(WifiProfile.name.asc(), WifiProfile.id.asc()).all()
    ssid_counts: Dict[str, int] = {}
    for aid, wifi_name in ws_manager.current_wifi.items():
        if wifi_name and aid in ws_manager.active_devices:
            ssid_counts[wifi_name] = ssid_counts.get(wifi_name, 0) + 1
    return {
        "profiles": [_serialize_wifi_profile(p, ssid_counts.get(p.ssid, 0)) for p in profiles]
    }


@router.post("/admin/wifi-profiles")
async def create_wifi_profile(
    payload: WifiProfileCreatePayload,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("wifi.manage")),
):
    """[V2 Web Panel] 新增 Wi-Fi 設定檔（需 wifi.manage 權限）"""

    name = (payload.name or "").strip()
    ssid = (payload.ssid or "").strip()
    sec_type = (payload.security_type or "WPA2").strip().upper()
    if not name:
        raise HTTPException(status_code=422, detail="請輸入設定檔名稱")
    if not _is_valid_wifi_name(ssid):
        raise HTTPException(status_code=422, detail="Wi-Fi 名稱 (SSID) 需為 1 至 32 bytes 的有效字元")
    if sec_type not in ("WPA2", "OPEN"):
        raise HTTPException(status_code=422, detail="加密方式僅支援 WPA2 或 OPEN")

    raw_pw = payload.password or ""
    if sec_type == "OPEN":
        pw_enc = None
    else:
        if not raw_pw or not _is_valid_wifi_password(raw_pw):
            raise HTTPException(status_code=422, detail="WPA2 密碼需為 8 至 63 個半形可列印字元")
        pw_enc = encrypt_wifi_password(raw_pw)

    profile = WifiProfile(
        name=name,
        ssid=ssid,
        security_type=sec_type,
        password_enc=pw_enc,
        description=(payload.description or "").strip() or None,
        is_active=bool(payload.is_active),
        test_status="untested",
        updated_by=access.username,
    )
    db.add(profile)
    db.commit()
    db.refresh(profile)
    return {"status": "success", "profile": _serialize_wifi_profile(profile)}


@router.put("/admin/wifi-profiles/{profile_id}")
async def update_wifi_profile(
    profile_id: int,
    payload: WifiProfileUpdatePayload,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("wifi.manage")),
):
    """[V2 Web Panel] 編輯 Wi-Fi 設定檔；若修改 SSID / 加密方式 / 密碼，自動重設為待驗證狀態"""

    profile = db.query(WifiProfile).filter(WifiProfile.id == profile_id).first()
    if not profile:
        raise HTTPException(status_code=404, detail="找不到指定 Wi-Fi 設定檔")

    name = (payload.name or "").strip()
    ssid = (payload.ssid or "").strip()
    sec_type = (payload.security_type or "WPA2").strip().upper()
    if not name:
        raise HTTPException(status_code=422, detail="請輸入設定檔名稱")
    if not _is_valid_wifi_name(ssid):
        raise HTTPException(status_code=422, detail="Wi-Fi 名稱 (SSID) 需為 1 至 32 bytes 的有效字元")
    if sec_type not in ("WPA2", "OPEN"):
        raise HTTPException(status_code=422, detail="加密方式僅支援 WPA2 或 OPEN")

    credentials_changed = (ssid != profile.ssid) or (sec_type != profile.security_type)

    if sec_type == "OPEN":
        profile.password_enc = None
    else:
        if payload.password is not None and payload.password != "":
            if not _is_valid_wifi_password(payload.password):
                raise HTTPException(status_code=422, detail="WPA2 密碼需為 8 至 63 個半形可列印字元")
            profile.password_enc = encrypt_wifi_password(payload.password)
            credentials_changed = True
        elif not profile.password_enc:
            raise HTTPException(status_code=422, detail="首次設為 WPA2 時必須輸入密碼")

    profile.name = name
    profile.ssid = ssid
    profile.security_type = sec_type
    profile.description = (payload.description or "").strip() or None
    profile.is_active = bool(payload.is_active)
    profile.updated_by = access.username

    if credentials_changed:
        profile.test_status = "untested"
        profile.last_test_task_id = None
        profile.last_test_device_id = None
        profile.last_test_at = None
        profile.last_test_message = "設定或密碼已變更，請重新進行單機測試驗證"

    db.commit()
    db.refresh(profile)
    return {"status": "success", "profile": _serialize_wifi_profile(profile)}


@router.delete("/admin/wifi-profiles/{profile_id}")
async def delete_wifi_profile(
    profile_id: int,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("wifi.manage")),
):
    """[V2 Web Panel] 刪除 Wi-Fi 設定檔"""

    profile = db.query(WifiProfile).filter(WifiProfile.id == profile_id).first()
    if not profile:
        raise HTTPException(status_code=404, detail="找不到指定 Wi-Fi 設定檔")
    db.delete(profile)
    db.commit()
    return {"status": "success"}


async def _dispatch_wifi_switch_to_device(
    device: Device,
    profile: WifiProfile,
    plain_password: str,
    allow_same_ssid: bool,
    token_payload: dict,
    db: Session,
    task_prefix: str = "wifiprofile",
) -> tuple[bool, Optional[str], str]:
    """封裝並派送 DC_switch_wifi 指令至單一設備，回傳 (ok, task_id, reason)"""
    android_id = device.android_id
    if android_id not in ws_manager.active_devices or not device.is_online:
        return False, None, "設備離線中"

    task_id = f"{task_prefix}_{profile.id}_{int(get_hkt_now().timestamp()*1000)}_{secrets.token_hex(2)}"
    raw_cmd = {
        "action": "DC_switch_wifi",
        "task_id": task_id,
        "target_app": "com.kowloondairy.mdmapp",
        "ssid": profile.ssid,
        "wifi_password": plain_password,
        "allow_same_ssid": bool(allow_same_ssid),
        "wifi_profile_id": profile.id,
    }
    try:
        to_device, history_command = prepare_admin_command(raw_cmd, token_payload, {
            "android_id": android_id,
            "public_key": ws_manager.reset_public_key.get(android_id),
            "nonce": ws_manager.reset_nonce.get(android_id),
            "current_wifi": ws_manager.current_wifi.get(android_id),
        })
    except CommandRejected as rej:
        return False, None, rej.detail

    ws_manager.reset_nonce.pop(android_id, None)
    sent = await ws_manager.send_command(android_id, to_device)
    status_str = "sent" if sent else "offline_failed"
    result_data = {
        "status": status_str,
        "command_payload": history_command,
        "message": "指令已發送至設備" if sent else "設備離線，指令發送失敗",
    }
    try:
        db.execute(text("""
            INSERT INTO device_command_results (device_id, task_id, action, result_data, created_at)
            VALUES (:d_id, :t_id, :act, :res, NOW())
        """), {
            "d_id": device.id,
            "t_id": task_id,
            "act": "DC_switch_wifi",
            "res": json.dumps(result_data, ensure_ascii=False),
        })
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.error(f"寫入 Wi-Fi 指令紀錄失敗 ({android_id}): {exc}")

    if not sent:
        return False, task_id, "WebSocket 發送失敗（設備可能剛斷線）"
    return True, task_id, "已派送"


@router.post("/admin/wifi-profiles/{profile_id}/test")
async def test_wifi_profile_on_device(
    profile_id: int,
    payload: WifiProfileTestPayload,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("wifi.manage")),
):
    """[V2 Web Panel] 在單一台測試裝置試連此 Wi-Fi 設定檔（Canary Test）"""

    profile = db.query(WifiProfile).filter(WifiProfile.id == profile_id).first()
    if not profile:
        raise HTTPException(status_code=404, detail="找不到指定 Wi-Fi 設定檔")

    device = db.query(Device).filter(Device.android_id == payload.android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="找不到指定測試設備")

    if profile.security_type == "OPEN" or not profile.password_enc:
        plain_pw = ""
    else:
        try:
            plain_pw = decrypt_wifi_password(profile.password_enc)
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    ok, task_id, reason = await _dispatch_wifi_switch_to_device(
        device=device,
        profile=profile,
        plain_password=plain_pw,
        allow_same_ssid=payload.allow_same_ssid,
        token_payload={"sub": access.username, "is_superuser": access.is_superuser, "allow_security_ops": True},
        db=db,
        task_prefix="wifitest",
    )
    if not ok:
        raise HTTPException(status_code=400, detail=reason)

    profile.test_status = "testing"
    profile.last_test_device_id = device.android_id
    profile.last_test_task_id = task_id
    profile.last_test_at = hkt_naive_now()
    profile.last_test_message = f"正在設備 {device.notes or device.android_id} 測試連線中（最長約 90 秒）..."
    db.commit()
    db.refresh(profile)

    return {
        "status": "testing",
        "task_id": task_id,
        "android_id": device.android_id,
        "profile": _serialize_wifi_profile(profile),
    }


@router.post("/admin/wifi-profiles/{profile_id}/deploy")
async def deploy_wifi_profile(
    profile_id: int,
    payload: WifiProfileDeployPayload,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("wifi.manage")),
):
    """[V2 Web Panel] 批次發佈 Wi-Fi 設定檔至指定設備、部門或全部線上設備"""

    profile = db.query(WifiProfile).filter(WifiProfile.id == profile_id).first()
    if not profile:
        raise HTTPException(status_code=404, detail="找不到指定 Wi-Fi 設定檔")
    if not profile.is_active:
        raise HTTPException(status_code=400, detail="此 Wi-Fi 設定檔已停用，無法發佈")
    if profile.test_status != "passed" and not payload.force_untested:
        raise HTTPException(
            status_code=409,
            detail="此設定檔尚未通過單機連線測試驗證；請先測試成功，或明確勾選強制發佈。",
        )

    if profile.security_type == "OPEN" or not profile.password_enc:
        plain_pw = ""
    else:
        try:
            plain_pw = decrypt_wifi_password(profile.password_enc)
        except ValueError as exc:
            raise HTTPException(status_code=500, detail=str(exc))

    target_type = (payload.target_type or "devices").strip().lower()
    q = db.query(Device).filter(Device.is_active == True)
    if target_type == "devices":
        if not payload.device_ids:
            raise HTTPException(status_code=422, detail="請至少選擇一台目標設備")
        q = q.filter(Device.android_id.in_(list(set(payload.device_ids))))
    elif target_type == "department":
        if not payload.department_code:
            raise HTTPException(status_code=422, detail="請選擇目標部門")
        q = q.filter(Device.department_code == payload.department_code)
    elif target_type == "all_online":
        q = q.filter(Device.is_online == True)
    else:
        raise HTTPException(status_code=422, detail="不支援的 target_type")

    targets = q.all()
    sent_list = []
    skipped_list = []

    for dev in targets:
        ok, task_id, reason = await _dispatch_wifi_switch_to_device(
            device=dev,
            profile=profile,
            plain_password=plain_pw,
            allow_same_ssid=payload.allow_same_ssid,
            token_payload={"sub": access.username, "is_superuser": access.is_superuser, "allow_security_ops": True},
            db=db,
            task_prefix="wifideploy",
        )
        entry = {
            "android_id": dev.android_id,
            "name": dev.notes or dev.device_model or dev.android_id,
            "task_id": task_id,
            "reason": reason,
        }
        if ok:
            sent_list.append(entry)
        else:
            skipped_list.append(entry)

    return {
        "status": "success",
        "sent_count": len(sent_list),
        "skipped_count": len(skipped_list),
        "sent": sent_list,
        "skipped": skipped_list,
    }
