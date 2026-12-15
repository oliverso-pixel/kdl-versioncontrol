"""Symmetric encryption for stored Wi-Fi profile passwords using Fernet derived from SECRET_KEY."""
import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from ..config import settings


def _get_fernet() -> Fernet:
    secret = (settings.SECRET_KEY or "fallback-dev-secret-key").encode("utf-8")
    digest = hashlib.sha256(b"kdl-mdm-wifi-profile:" + secret).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_wifi_password(plain: str) -> str:
    """Encrypt a plaintext Wi-Fi password for database storage."""
    if plain is None:
        plain = ""
    return _get_fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_wifi_password(token: str) -> str:
    """Decrypt a stored Wi-Fi password token. Raises ValueError on tamper/mismatch."""
    if not token:
        return ""
    try:
        return _get_fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Unable to decrypt stored Wi-Fi password") from exc
