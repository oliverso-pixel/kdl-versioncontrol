import redis.asyncio as aioredis
from redis.asyncio import ConnectionPool
from typing import Optional, Any
import json
import logging
import time
from ..config import settings

logger = logging.getLogger(__name__)

class RedisManager:
    def __init__(self):
        self.pool: Optional[ConnectionPool] = None
        self.client: Optional[aioredis.Redis] = None
    
    async def initialize(self):
        """初始化 Redis 連接池"""
        try:
            self.pool = ConnectionPool.from_url(
                settings.REDIS_URL,
                max_connections=settings.REDIS_MAX_CONNECTIONS,
                decode_responses=False  # 支援二進位數據
            )
            self.client = aioredis.Redis(connection_pool=self.pool)
            
            # 測試連接
            await self.client.ping()
            logger.info("✅ Redis 連線成功")
            
        except Exception as e:
            logger.error(f"❌ Redis 連線失敗: {e}")
            raise
    
    async def close(self):
        """關閉連接"""
        if self.client:
            await self.client.close()
        if self.pool:
            await self.pool.disconnect()
    
    # ==================== 螢幕畫面快取 ====================
    
    async def cache_screen_frame(
        self, 
        android_id: str, 
        frame_data: bytes,
        ttl: int = None
    ) -> bool:
        """快取螢幕畫面"""
        if not self.client:
            return False
        try:
            key = f"screen:frame:{android_id}"
            ttl = ttl or settings.SCREEN_FRAME_TTL
            await self.client.setex(key, ttl, frame_data)
            return True
        except Exception as e:
            logger.debug(f"快取畫面失敗: {e}")
            return False
    
    async def get_screen_frame(self, android_id: str) -> Optional[bytes]:
        """取得快取的螢幕畫面"""
        if not self.client:
            return None
        try:
            key = f"screen:frame:{android_id}"
            return await self.client.get(key)
        except Exception as e:
            logger.debug(f"讀取快取畫面失敗: {e}")
            return None
    
    async def clear_screen_frame(self, android_id: str):
        """清除快取的螢幕畫面"""
        if not self.client:
            return
        try:
            key = f"screen:frame:{android_id}"
            await self.client.delete(key)
        except Exception as e:
            logger.debug(f"清除快取畫面失敗: {e}")
    
    # ==================== Session 管理 ====================
    
    async def set_screen_session(
        self, 
        android_id: str, 
        session_data: dict,
        ttl: int = 3600
    ):
        """設定螢幕控制 Session"""
        if not self.client:
            return
        try:
            key = f"screen:session:{android_id}"
            await self.client.setex(key, ttl, json.dumps(session_data))
        except Exception as e:
            logger.debug(f"寫入螢幕 Session 失敗: {e}")
    
    async def get_screen_session(self, android_id: str) -> Optional[dict]:
        """取得螢幕控制 Session"""
        if not self.client:
            return None
        try:
            key = f"screen:session:{android_id}"
            data = await self.client.get(key)
            return json.loads(data) if data else None
        except Exception as e:
            logger.debug(f"讀取螢幕 Session 失敗: {e}")
            return None
    
    async def delete_screen_session(self, android_id: str):
        """刪除螢幕控制 Session"""
        if not self.client:
            return
        try:
            key = f"screen:session:{android_id}"
            await self.client.delete(key)
        except Exception as e:
            logger.debug(f"刪除螢幕 Session 失敗: {e}")
    
    # ==================== 指令佇列 ====================
    
    async def push_command(self, android_id: str, command: dict) -> int:
        """推送指令到佇列"""
        if not self.client:
            return 0
        try:
            key = f"commands:{android_id}"
            return await self.client.rpush(key, json.dumps(command))
        except Exception as e:
            logger.debug(f"push_command 失敗: {e}")
            return 0
    
    async def pop_command(self, android_id: str) -> Optional[dict]:
        """彈出指令（FIFO）"""
        if not self.client:
            return None
        try:
            key = f"commands:{android_id}"
            data = await self.client.lpop(key)
            return json.loads(data) if data else None
        except Exception as e:
            logger.debug(f"pop_command 失敗: {e}")
            return None
    
    async def get_command_queue_length(self, android_id: str) -> int:
        """取得指令佇列長度"""
        if not self.client:
            return 0
        try:
            key = f"commands:{android_id}"
            return await self.client.llen(key)
        except Exception as e:
            logger.debug(f"get_command_queue_length 失敗: {e}")
            return 0
    
    # ==================== 連線狀態 ====================
    
    async def set_device_online(self, android_id: str, metadata: dict = None):
        """標記設備上線"""
        if not self.client:
            return
        try:
            key = f"device:online:{android_id}"
            data = metadata or {}
            data["online_at"] = str(int(time.time()))
            await self.client.setex(key, 60, json.dumps(data))  # 60秒心跳
        except Exception as e:
            logger.debug(f"set_device_online 失敗: {e}")
    
    async def is_device_online(self, android_id: str) -> bool:
        """檢查設備是否在線"""
        if not self.client:
            return False
        try:
            key = f"device:online:{android_id}"
            return await self.client.exists(key) > 0
        except Exception as e:
            logger.debug(f"is_device_online 失敗: {e}")
            return False
    
    async def get_online_devices(self) -> list:
        """取得所有在線設備"""
        if not self.client:
            return []
        try:
            pattern = "device:online:*"
            keys = await self.client.keys(pattern)
            return [key.decode().split(":")[-1] for key in keys]
        except Exception as e:
            logger.debug(f"get_online_devices 失敗: {e}")
            return []
    
    # ==================== 統計與監控 ====================
    
    async def increment_frame_count(self, android_id: str):
        """增加畫面傳輸計數"""
        if not self.client:
            return
        try:
            key = f"stats:frames:{android_id}"
            await self.client.incr(key)
            await self.client.expire(key, 3600)  # 1小時後過期
        except Exception as e:
            logger.debug(f"increment_frame_count 失敗: {e}")
    
    async def get_frame_count(self, android_id: str) -> int:
        """取得畫面傳輸計數"""
        if not self.client:
            return 0
        try:
            key = f"stats:frames:{android_id}"
            count = await self.client.get(key)
            return int(count) if count else 0
        except Exception as e:
            logger.debug(f"get_frame_count 失敗: {e}")
            return 0
    
    async def set_fps_limit(self, android_id: str, max_fps: int = 15):
        """設定 FPS 限制（使用 Token Bucket；Redis 異常時 fail-open）"""
        if not self.client:
            return True
        key = f"fps:limit:{android_id}"
        now_ms = int(time.time() * 1000)
        cap = float(max(max_fps, 1))

        try:
            data = await self.client.hgetall(key)
            if data:
                tokens = float(data.get(b"tokens", cap))
                last_refill = int(data.get(b"last_refill", now_ms))
            else:
                tokens = cap
                last_refill = now_ms

            elapsed_sec = max(0.0, (now_ms - last_refill) / 1000.0)
            tokens = min(cap, tokens + elapsed_sec * cap)

            if tokens >= 1.0:
                tokens -= 1.0
                await self.client.hset(key, mapping={
                    "tokens": tokens,
                    "last_refill": now_ms
                })
                await self.client.expire(key, 30)
                return True

            await self.client.hset(key, mapping={
                "tokens": tokens,
                "last_refill": now_ms
            })
            await self.client.expire(key, 30)
            return False
        except Exception as e:
            logger.debug(f"set_fps_limit 失敗 (fail-open): {e}")
            return True

    # ==================== status_update rate limit ====================
    async def check_status_rate_limit(
        self,
        android_id: str,
        cost: int = 1,
        capacity: int = 60,
        refill_per_sec: float = 2.0,
    ) -> tuple[bool, int]:
        """
        Token bucket per-device，用來限制 status_update / status_update_batch 的頻率。
        - capacity: 60 → 允許短時間 burst 60 筆
        - refill_per_sec: 2.0 → 持續速率 120/min，正常 5 分鐘一筆遠低於上限
        - cost: 一次請求消耗幾個 token (單筆=1，批次=1，因為伺服器端已 coalesce)

        Returns:
            (allowed, retry_after_ms) — allowed=False 時 retry_after_ms 為建議等待毫秒數
        """
        key = f"ratelimit:status:{android_id}"
        now_ms = int(time.time() * 1000)

        try:
            data = await self.client.hgetall(key)
            if data:
                tokens = float(data.get(b"tokens", capacity))
                last_refill = int(data.get(b"last_refill", now_ms))
            else:
                tokens = float(capacity)
                last_refill = now_ms

            # 根據經過時間補充 token
            elapsed_sec = max(0, (now_ms - last_refill) / 1000.0)
            tokens = min(float(capacity), tokens + elapsed_sec * refill_per_sec)

            if tokens >= cost:
                tokens -= cost
                await self.client.hset(key, mapping={
                    "tokens": tokens,
                    "last_refill": now_ms,
                })
                await self.client.expire(key, 300)  # 5 分鐘無活動後過期
                return True, 0

            # 不足：計算要等多久才有足夠 token
            deficit = cost - tokens
            retry_after_ms = int((deficit / refill_per_sec) * 1000)
            await self.client.hset(key, mapping={
                "tokens": tokens,
                "last_refill": now_ms,
            })
            await self.client.expire(key, 300)
            return False, retry_after_ms

        except Exception as e:
            logger.error(f"check_status_rate_limit 失敗 (fail-open): {e}")
            # Redis 不可用時 fail-open，避免雪崩
            return True, 0


# 全域實例
redis_manager = RedisManager()
