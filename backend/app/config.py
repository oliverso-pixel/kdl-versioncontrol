import os
from typing import List
from pydantic_settings import BaseSettings
from dotenv import load_dotenv
from urllib.parse import quote_plus

load_dotenv()

class Settings(BaseSettings):
    API_VERSION: str = os.getenv("API_VERSION", "1.0.0")
    # 環境標記：pro（正式）/ dev（開發）
    # dev 場會停寫 MSSQL；兩場皆正常寫 MySQL
    ENV: str = os.getenv("ENV", "pro").lower()

    @property
    def IS_DEV(self) -> bool:
        return self.ENV == "dev"

    @property
    def IS_PROD(self) -> bool:
        return self.ENV == "pro"

    DB_HOST: str = os.getenv("DB_HOST", "localhost")
    DB_PORT: int = int(os.getenv("DB_PORT", 3306))
    DB_USER: str = os.getenv("DB_USER", "root")
    DB_PASSWORD: str = os.getenv("DB_PASSWORD", "")
    DB_NAME: str = os.getenv("DB_NAME", "version_control_db")

    MSSQL_HOST: str = os.getenv("MSSQL_HOST", "125.215.171.25")
    MSSQL_PORT: int = int(os.getenv("MSSQL_PORT", 32123))
    MSSQL_USER: str = os.getenv("MSSQL_USER", "FleetGPS")
    MSSQL_PASSWORD: str = os.getenv("MSSQL_PASSWORD", "")
    MSSQL_NAME: str = os.getenv("MSSQL_NAME", "ADDON")

    # Redis
    REDIS_HOST: str = os.getenv("REDIS_HOST", "localhost")
    REDIS_PORT: int = int(os.getenv("REDIS_PORT", 6379))
    REDIS_PASSWORD: str = os.getenv("REDIS_PASSWORD", "")
    REDIS_DB: int = int(os.getenv("REDIS_DB", 0))
    REDIS_MAX_CONNECTIONS: int = int(os.getenv("REDIS_MAX_CONNECTIONS", 50))
    
    @property
    def DATABASE_URL(self) -> str:
        password = quote_plus(self.DB_PASSWORD)
        return f"mysql+pymysql://{self.DB_USER}:{password}@{self.DB_HOST}:{self.DB_PORT}/{self.DB_NAME}"

    @property
    def MSSQL_URL(self) -> str:
        password = quote_plus(self.MSSQL_PASSWORD)
        return f"mssql+pymssql://{self.MSSQL_USER}:{password}@{self.MSSQL_HOST}:{self.MSSQL_PORT}/{self.MSSQL_NAME}"
    
    @property
    def REDIS_URL(self) -> str:
        if self.REDIS_PASSWORD:
            return f"redis://:{self.REDIS_PASSWORD}@{self.REDIS_HOST}:{self.REDIS_PORT}/{self.REDIS_DB}"
        return f"redis://{self.REDIS_HOST}:{self.REDIS_PORT}/{self.REDIS_DB}"

    # Screen Control
    SCREEN_FRAME_TTL: int = int(os.getenv("SCREEN_FRAME_TTL", 5))
    SCREEN_MAX_FPS: int = int(os.getenv("SCREEN_MAX_FPS", 15))
    SCREEN_QUALITY: int = int(os.getenv("SCREEN_QUALITY", 60))
    SCREEN_SCALE: int = int(os.getenv("SCREEN_SCALE", 2))
    
    SECRET_KEY: str = os.getenv("SECRET_KEY")
    ALGORITHM: str = os.getenv("ALGORITHM", "HS256")
    ACCESS_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", 30))
    
    HOST: str = os.getenv("HOST", "0.0.0.0")
    PORT: int = int(os.getenv("PORT", 8000))
    
    APK_STORAGE_PATH: str = os.getenv("APK_STORAGE_PATH", "./app/static/apks/")
    MAX_FILE_SIZE: int = int(os.getenv("MAX_FILE_SIZE", 500000000))

    # Nominatim 反向地理編碼 server (查詢中文地址用)；留空 = 停用反查，改用裝置回報的 address
    NOMINATIM_BASE_URL: str = os.getenv("NOMINATIM_BASE_URL", "")
    # 地址回填任務：每隔多少秒補一輪、每輪最多幾筆
    GEOCODE_BACKFILL_INTERVAL: int = int(os.getenv("GEOCODE_BACKFILL_INTERVAL", 300))
    GEOCODE_BACKFILL_BATCH: int = int(os.getenv("GEOCODE_BACKFILL_BATCH", 100))

    CORS_ORIGINS: List[str] = [
        "http://localhost:3000",
        "http://localhost:8080",
        "http://10.10.205.205:3000",
        "http://10.10.205.205:3001",
        "http://10.10.205.205"
    ]
    
    class Config:
        case_sensitive = True

settings = Settings()
