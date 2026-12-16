import asyncio
import base64
import json
import logging
import time
from io import BytesIO
from typing import Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from jose import JWTError, jwt
from PIL import Image
from sqlalchemy import and_
from sqlalchemy.orm import Session

from ...config import settings
from ...core.device_commands import SUPERUSER_ONLY_ACTIONS
from ...core.redis_manager import redis_manager
from ...core.rbac import UserAccess, require_device_access, require_permission
from ...core.security import verify_token
from ...core.utils import get_hkt_now
from ...database import SessionLocal, get_db
from ...models import Device
from ...models.screen_session import ScreenControlLog, ScreenControlSession
from ...schemas.screen_control import (
    GestureRequest,
    KeyEventRequest,
    ScreenCaptureRequest,
    SwipeGestureRequest,
    TextInputRequest,
    TouchEventRequest,
)
from .mdm import ws_manager

logger = logging.getLogger("v2.screen_control")
logger.setLevel(logging.INFO)

router = APIRouter(tags=["Screen Control (v2)"])

IDLE_AUTO_STOP_SECONDS = 30


# ============ 圖片處理工具 ============

async def compress_image(image_base64: str, quality: int = 60, scale: int = 2) -> str:
    """壓縮並縮放圖片"""
    try:
        image_data = base64.b64decode(image_base64)
        img = Image.open(BytesIO(image_data))

        if scale > 1:
            new_size = (img.width // scale, img.height // scale)
            img = img.resize(new_size, Image.Resampling.LANCZOS)

        if img.mode != "RGB":
            img = img.convert("RGB")

        buffer = BytesIO()
        img.save(buffer, format="JPEG", quality=quality, optimize=True)
        compressed = base64.b64encode(buffer.getvalue()).decode("utf-8")
        return compressed
    except Exception as e:
        logger.error(f"圖片壓縮失敗: {e}")
        return image_base64


# ============ WebSocket 連線管理（給前端用） ============

class ScreenStreamManager:
    """管理前端的螢幕串流 WebSocket 連線與記憶體內 Session 快取"""

    def __init__(self):
        self.active_streams: Dict[str, WebSocket] = {}
        self.active_sessions: Dict[str, dict] = {}
        self.latest_frames: Dict[str, str] = {}
        self.last_frame_sent_at: Dict[str, float] = {}
        self.idle_stop_tasks: Dict[str, asyncio.Task] = {}

    def cancel_idle_stop(self, android_id: str):
        task = self.idle_stop_tasks.pop(android_id, None)
        if task and not task.done():
            task.cancel()

    def set_session(self, android_id: str, session_data: dict):
        self.active_sessions[android_id] = dict(session_data)

    def clear_session(self, android_id: str):
        self.active_sessions.pop(android_id, None)
        self.latest_frames.pop(android_id, None)
        self.last_frame_sent_at.pop(android_id, None)

    async def is_session_active(self, android_id: str) -> bool:
        if android_id in self.active_streams:
            return True
        mem = self.active_sessions.get(android_id)
        if mem and mem.get("active"):
            return True
        redis_session = await redis_manager.get_screen_session(android_id)
        return bool(redis_session and redis_session.get("active"))

    async def connect(self, websocket: WebSocket, android_id: str):
        self.cancel_idle_stop(android_id)

        old = self.active_streams.get(android_id)
        if old is not None and old is not websocket:
            try:
                await old.close(code=1000)
            except Exception:
                pass

        await websocket.accept()
        self.active_streams[android_id] = websocket
        logger.info(f"🖥️ [Screen Stream] 前端已連線 | 設備: {android_id}")

        existing = self.active_sessions.get(android_id) or {}
        session_info = {
            **existing,
            "active": True,
            "connected_at": get_hkt_now().isoformat(),
        }
        self.active_sessions[android_id] = session_info
        await redis_manager.set_screen_session(android_id, session_info)

    def disconnect(
        self,
        android_id: str,
        websocket: Optional[WebSocket] = None,
        schedule_auto_stop: bool = True,
    ):
        current = self.active_streams.get(android_id)
        if websocket is not None and current is not None and current is not websocket:
            return

        if android_id in self.active_streams:
            del self.active_streams[android_id]
            logger.info(f"🔌 [Screen Stream] 前端已斷線 | 設備: {android_id}")

        if schedule_auto_stop:
            self._schedule_idle_stop(android_id)

    def _schedule_idle_stop(self, android_id: str):
        self.cancel_idle_stop(android_id)

        async def _auto_stop():
            try:
                await asyncio.sleep(IDLE_AUTO_STOP_SECONDS)
                if android_id in self.active_streams:
                    return
                logger.info(
                    f"⏱️ [Screen Stream] 超過 {IDLE_AUTO_STOP_SECONDS} 秒無觀看者，自動停止裝置端推流 | 設備: {android_id}"
                )
                session_data = self.active_sessions.get(android_id) or await redis_manager.get_screen_session(android_id)
                self.clear_session(android_id)
                await redis_manager.delete_screen_session(android_id)
                await redis_manager.clear_screen_frame(android_id)

                if session_data and session_data.get("session_id"):
                    db = SessionLocal()
                    try:
                        active_session = db.query(ScreenControlSession).filter(
                            ScreenControlSession.session_id == session_data.get("session_id")
                        ).first()
                        if active_session and active_session.is_active:
                            active_session.is_active = False
                            active_session.ended_at = get_hkt_now()
                            db.commit()
                    except Exception as e:
                        logger.debug(f"自動關閉 DB session 失敗: {e}")
                    finally:
                        db.close()

                await ws_manager.send_command(android_id, {
                    "action": "DC_stop_capture",
                    "target_app": "com.kowloondairy.mdmapp",
                    "task_id": f"autostop_{int(get_hkt_now().timestamp()*1000)}",
                })
            except asyncio.CancelledError:
                pass
            except Exception as e:
                logger.debug(f"idle auto-stop 失敗: {e}")
            finally:
                self.idle_stop_tasks.pop(android_id, None)

        self.idle_stop_tasks[android_id] = asyncio.create_task(_auto_stop())

    async def send_frame(self, android_id: str, frame_data: dict) -> bool:
        """發送畫面給前端 — 直接轉發 device 已壓縮的 JPEG，並快取最新幀"""
        image_base64 = frame_data.get("image_base64")
        if image_base64:
            self.latest_frames[android_id] = image_base64

        ws = self.active_streams.get(android_id)
        if not ws:
            return False

        # 記憶體內最小幀間隔備援（當 Redis 未啟用時仍可平滑限流）
        max_fps = max(int(settings.SCREEN_MAX_FPS or 15), 1)
        min_interval = 1.0 / max_fps
        now_mono = time.monotonic()
        last_mono = self.last_frame_sent_at.get(android_id, 0.0)
        if now_mono - last_mono < min_interval:
            return False

        if not await redis_manager.set_fps_limit(android_id, max_fps):
            return False

        try:
            await ws.send_json(frame_data)
            self.last_frame_sent_at[android_id] = now_mono
            await redis_manager.increment_frame_count(android_id)
            return True
        except Exception as e:
            logger.error(f"發送畫面失敗: {e}")
            self.disconnect(android_id, ws)
            return False

    async def send_error(self, android_id: str, error_message: str):
        """發送錯誤訊息給前端觀看者"""
        ws = self.active_streams.get(android_id)
        if not ws:
            return
        try:
            await ws.send_json({
                "type": "error",
                "message": error_message,
                "timestamp": get_hkt_now().timestamp() * 1000,
            })
        except Exception as e:
            logger.error(f"發送錯誤訊息失敗: {e}")
            self.disconnect(android_id, ws)


screen_stream_manager = ScreenStreamManager()


# ============ HTTP API Endpoints ============

@router.post("/admin/devices/{android_id}/screen/start")
async def start_screen_capture(
    android_id: str,
    request: ScreenCaptureRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 啟動或更新螢幕截取"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    is_ws_online = android_id in ws_manager.active_devices
    if not is_ws_online and not device.is_online:
        raise HTTPException(status_code=400, detail="Device is offline")

    quality = max(1, min(100, int(request.quality)))
    scale = max(1, min(4, int(request.scale)))

    screen_stream_manager.cancel_idle_stop(android_id)

    existing_session = (
        screen_stream_manager.active_sessions.get(android_id)
        or await redis_manager.get_screen_session(android_id)
    )
    reuse = bool(existing_session and existing_session.get("active"))

    if reuse and existing_session.get("session_id"):
        session_id = existing_session["session_id"]
    else:
        session_id = f"screen_{android_id}_{int(get_hkt_now().timestamp()*1000)}"
        db_session = ScreenControlSession(
            device_id=device.id,
            admin_user=token_payload.get("sub", "admin"),
            session_id=session_id,
            quality=quality,
            scale=scale,
        )
        db.add(db_session)
        db.commit()

    session_info = {
        "session_id": session_id,
        "quality": quality,
        "scale": scale,
        "active": True,
        "admin_user": token_payload.get("sub"),
    }
    screen_stream_manager.set_session(android_id, session_info)
    await redis_manager.set_screen_session(android_id, session_info)

    # 無論首次啟動或複用，都發送最新 quality / scale 給裝置即時套用
    command = {
        "action": "DC_screen_capture",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": session_id,
        "quality": quality,
        "scale": scale,
    }
    success = await ws_manager.send_command(android_id, command)

    if not success:
        if not reuse:
            screen_stream_manager.clear_session(android_id)
            await redis_manager.delete_screen_session(android_id)
        raise HTTPException(status_code=400, detail="Failed to send command to device (device offline)")

    logger.info(
        f"📸 [Screen Capture] {'更新/複用' if reuse else '已啟動'} | 設備: {android_id} | Session: {session_id} | quality={quality}, scale={scale}"
    )
    return {
        "status": "reused" if reuse else "started",
        "session_id": session_id,
        "quality": quality,
        "scale": scale,
        "message": "Screen capture updated" if reuse else "Screen capture started",
    }


@router.post("/admin/devices/{android_id}/screen/stop")
async def stop_screen_capture(
    android_id: str,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 停止螢幕截取"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    screen_stream_manager.cancel_idle_stop(android_id)

    session_data = (
        screen_stream_manager.active_sessions.get(android_id)
        or await redis_manager.get_screen_session(android_id)
    )

    if session_data and session_data.get("session_id"):
        active_session = db.query(ScreenControlSession).filter(
            ScreenControlSession.session_id == session_data.get("session_id")
        ).first()
        if active_session:
            active_session.is_active = False
            active_session.ended_at = get_hkt_now()
            db.commit()

    screen_stream_manager.clear_session(android_id)
    await redis_manager.delete_screen_session(android_id)
    await redis_manager.clear_screen_frame(android_id)

    command = {
        "action": "DC_stop_capture",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": f"stop_{int(get_hkt_now().timestamp()*1000)}",
    }
    await ws_manager.send_command(android_id, command)

    logger.info(f"⏹️ [Screen Capture] 已停止 | 設備: {android_id}")
    screen_stream_manager.disconnect(android_id, schedule_auto_stop=False)

    return {"status": "stopped", "message": "Screen capture stopped"}


@router.post("/admin/devices/{android_id}/screen/touch")
async def send_touch_event(
    android_id: str,
    request: TouchEventRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 發送觸控事件"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    if not await screen_stream_manager.is_session_active(android_id):
        raise HTTPException(status_code=400, detail="No active screen session")

    task_id = f"touch_{int(get_hkt_now().timestamp()*1000)}"
    command = {
        "action": "DC_touch_event",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": task_id,
        "x": request.x,
        "y": request.y,
        "touch_action": request.action,
    }

    log_session(db, device.id, "tap", json.dumps({"x": request.x, "y": request.y}))
    success = await ws_manager.send_command(android_id, command)

    if not success:
        raise HTTPException(status_code=400, detail="Device offline")

    return {"status": "sent", "task_id": task_id}


@router.post("/admin/devices/{android_id}/screen/key")
async def send_key_event(
    android_id: str,
    request: KeyEventRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 發送按鍵事件"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    task_id = f"key_{int(get_hkt_now().timestamp()*1000)}"
    command = {
        "action": "DC_key_event",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": task_id,
        "keycode": request.keycode,
    }

    log_session(db, device.id, "key", json.dumps({"keycode": request.keycode}))
    success = await ws_manager.send_command(android_id, command)

    if not success:
        raise HTTPException(status_code=400, detail="Device offline")

    return {"status": "sent", "task_id": task_id}


@router.post("/admin/devices/{android_id}/screen/input")
async def send_text_input(
    android_id: str,
    request: TextInputRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 發送文字輸入"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    task_id = f"input_{int(get_hkt_now().timestamp()*1000)}"
    command = {
        "action": "DC_input_text",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": task_id,
        "text": request.text,
    }

    log_session(db, device.id, "input_text", json.dumps({"text": request.text}))
    success = await ws_manager.send_command(android_id, command)

    if not success:
        raise HTTPException(status_code=400, detail="Device offline")

    return {"status": "sent", "task_id": task_id}


@router.post("/admin/devices/{android_id}/screen/swipe")
async def send_swipe_gesture(
    android_id: str,
    request: SwipeGestureRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 發送滑動手勢"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    task_id = f"swipe_{int(get_hkt_now().timestamp()*1000)}"
    command = {
        "action": "DC_swipe",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": task_id,
        "start_x": request.start_x,
        "start_y": request.start_y,
        "end_x": request.end_x,
        "end_y": request.end_y,
        "duration": request.duration,
    }

    log_session(db, device.id, "swipe", json.dumps(request.dict()))
    success = await ws_manager.send_command(android_id, command)

    if not success:
        raise HTTPException(status_code=400, detail="Device offline")

    return {"status": "sent", "task_id": task_id}


@router.post("/admin/devices/{android_id}/screen/gesture")
async def send_gesture(
    android_id: str,
    request: GestureRequest,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.screen")),
):
    """[Admin] 發送統一手勢（tap / long-press / swipe / drag / multi-touch）。"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    if not await screen_stream_manager.is_session_active(android_id):
        raise HTTPException(status_code=400, detail="No active screen session")

    task_id = f"gesture_{int(get_hkt_now().timestamp()*1000)}"
    strokes_payload = [
        {
            "points": [{"x": p.x, "y": p.y} for p in stroke.points],
            "duration_ms": stroke.duration_ms,
            "start_ms": stroke.start_ms,
        }
        for stroke in request.strokes
    ]

    command = {
        "action": "DC_gesture",
        "target_app": "com.kowloondairy.mdmapp",
        "task_id": task_id,
        "strokes": strokes_payload,
    }

    summary = ", ".join(
        f"{len(s.points)}pt/{s.duration_ms}ms" for s in request.strokes
    )
    log_session(db, device.id, "gesture", summary)

    success = await ws_manager.send_command(android_id, command)
    if not success:
        raise HTTPException(status_code=400, detail="Device offline")

    return {"status": "sent", "task_id": task_id}


@router.get("/admin/devices/{android_id}/screen/status")
async def get_screen_status(
    android_id: str,
    db: Session = Depends(get_db),
    access: UserAccess = Depends(require_permission("devices.view", "devices.screen")),
):
    """取得螢幕控制狀態"""
    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    require_device_access(access, device)

    session_data = (
        screen_stream_manager.active_sessions.get(android_id)
        or await redis_manager.get_screen_session(android_id)
    )
    is_online = (android_id in ws_manager.active_devices) or await redis_manager.is_device_online(android_id)
    frame_count = await redis_manager.get_frame_count(android_id)
    queue_length = await redis_manager.get_command_queue_length(android_id)

    return {
        "android_id": android_id,
        "is_online": is_online,
        "has_active_session": bool(session_data and session_data.get("active")),
        "session_data": session_data,
        "frame_count": frame_count,
        "command_queue_length": queue_length,
    }


def _sanitize_ws_strokes(raw_strokes) -> list:
    """驗證並規範化透過 WebSocket 傳入的手勢 strokes"""
    if not isinstance(raw_strokes, list) or not raw_strokes:
        return []
    out = []
    for s in raw_strokes[:10]:
        if not isinstance(s, dict):
            continue
        raw_pts = s.get("points")
        if not isinstance(raw_pts, list) or not raw_pts:
            continue
        pts = []
        for p in raw_pts[:100]:
            if not isinstance(p, dict):
                continue
            try:
                pts.append({"x": int(p["x"]), "y": int(p["y"])})
            except (KeyError, TypeError, ValueError):
                continue
        if not pts:
            continue
        try:
            duration_ms = max(1, min(10000, int(s.get("duration_ms", 50))))
        except (TypeError, ValueError):
            duration_ms = 50
        try:
            start_ms = max(0, int(s.get("start_ms", 0)))
        except (TypeError, ValueError):
            start_ms = 0
        out.append({"points": pts, "duration_ms": duration_ms, "start_ms": start_ms})
    return out


# ============ WebSocket Endpoint（給前端接收畫面） ============

@router.websocket("/ws/screen/live/{android_id}")
async def screen_stream_websocket(
    websocket: WebSocket,
    android_id: str,
    token: str = Query(...),
    db: Session = Depends(get_db),
):
    """前端接收螢幕畫面與低延遲控制指令的 WebSocket"""
    try:
        jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    except JWTError:
        await websocket.close(code=1008)
        return

    device = db.query(Device).filter(Device.android_id == android_id).first()
    if not device:
        await websocket.close(code=1008)
        return

    await screen_stream_manager.connect(websocket, android_id)

    # 若已有快取畫面（記憶體優先，其次 Redis），連線後立即推送首幀
    initial_b64 = screen_stream_manager.latest_frames.get(android_id)
    if not initial_b64:
        cached_bytes = await redis_manager.get_screen_frame(android_id)
        if cached_bytes:
            initial_b64 = base64.b64encode(cached_bytes).decode()
    if initial_b64:
        try:
            await websocket.send_json({
                "type": "screen_frame",
                "image_base64": initial_b64,
                "source": "cache",
                "timestamp": get_hkt_now().timestamp() * 1000,
            })
        except Exception:
            pass

    try:
        while True:
            data = await websocket.receive_text()
            try:
                msg = json.loads(data)
            except json.JSONDecodeError:
                continue

            msg_type = msg.get("type")

            if msg_type == "request_frame":
                cached_b64 = screen_stream_manager.latest_frames.get(android_id)
                if not cached_b64:
                    cached_bytes = await redis_manager.get_screen_frame(android_id)
                    if cached_bytes:
                        cached_b64 = base64.b64encode(cached_bytes).decode()
                if cached_b64:
                    await websocket.send_json({
                        "type": "screen_frame",
                        "image_base64": cached_b64,
                        "source": "cache",
                        "timestamp": get_hkt_now().timestamp() * 1000,
                    })
                else:
                    await ws_manager.send_command(android_id, {
                        "action": "DC_request_frame",
                        "target_app": "com.kowloondairy.mdmapp",
                        "task_id": f"frame_{int(get_hkt_now().timestamp()*1000)}",
                    })

            elif msg_type == "gesture":
                strokes = _sanitize_ws_strokes(msg.get("strokes"))
                if not strokes:
                    continue
                ok = await ws_manager.send_command(android_id, {
                    "action": "DC_gesture",
                    "target_app": "com.kowloondairy.mdmapp",
                    "task_id": f"gesture_{int(get_hkt_now().timestamp()*1000)}",
                    "strokes": strokes,
                })
                if not ok:
                    await screen_stream_manager.send_error(android_id, "裝置已離線，無法執行手勢操作")

            elif msg_type == "key":
                try:
                    keycode = int(msg.get("keycode"))
                except (TypeError, ValueError):
                    continue
                ok = await ws_manager.send_command(android_id, {
                    "action": "DC_key_event",
                    "target_app": "com.kowloondairy.mdmapp",
                    "task_id": f"key_{int(get_hkt_now().timestamp()*1000)}",
                    "keycode": keycode,
                })
                if not ok:
                    await screen_stream_manager.send_error(android_id, "裝置已離線，無法發送按鍵")

            elif msg_type == "input_text":
                text = msg.get("text")
                if not isinstance(text, str) or not text:
                    continue
                ok = await ws_manager.send_command(android_id, {
                    "action": "DC_input_text",
                    "target_app": "com.kowloondairy.mdmapp",
                    "task_id": f"input_{int(get_hkt_now().timestamp()*1000)}",
                    "text": text,
                })
                if not ok:
                    await screen_stream_manager.send_error(android_id, "裝置已離線，無法輸入文字")

            elif msg_type == "control":
                command = {
                    "action": f"DC_{msg.get('action')}",
                    "target_app": "com.kowloondairy.mdmapp",
                    "task_id": f"ctrl_{int(get_hkt_now().timestamp()*1000)}",
                    **msg.get("params", {}),
                }
                if command.get("action") in SUPERUSER_ONLY_ACTIONS:
                    continue
                await ws_manager.send_command(android_id, command)

    except WebSocketDisconnect:
        logger.info(f"🔌 [Screen Stream] 前端正常斷線，保留 device 端 capture Service {IDLE_AUTO_STOP_SECONDS} 秒 | 設備: {android_id}")
    except Exception as e:
        logger.warning(f"⚠️ [Screen Stream] WebSocket 異常結束 | 設備: {android_id} | {e}")
    finally:
        screen_stream_manager.disconnect(android_id, websocket)


# ============ 輔助函式 ============

def log_session(db: Session, device_id: int, action: str, params: str):
    """記錄操作日誌"""
    try:
        active_session = db.query(ScreenControlSession).filter(
            and_(
                ScreenControlSession.device_id == device_id,
                ScreenControlSession.is_active == True,
            )
        ).first()

        if active_session:
            log = ScreenControlLog(
                session_id=active_session.id,
                action=action,
                params=params,
            )
            db.add(log)
            db.commit()
    except Exception as e:
        logger.error(f"記錄操作日誌失敗: {e}")
