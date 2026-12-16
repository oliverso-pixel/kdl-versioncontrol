"""Runtime email configuration loader & sender (Mailtrap API / SMTP) backed by `system_settings`."""
from email.header import Header
from email.mime.text import MIMEText
from email.utils import formataddr
import smtplib
from typing import Any, Dict, Optional

import mailtrap as mt
from sqlalchemy.orm import Session

from .system_settings import _load_settings_map, get_system_name

DEFAULT_EMAIL_CONFIG: Dict[str, Any] = {
    "provider": "mailtrap_api",
    "smtp_server": "sandbox.smtp.mailtrap.io",
    "smtp_port": 2525,
    "smtp_use_tls": True,
    "smtp_username": "",
    "smtp_password": "",
    "mailtrap_api_token": "430db30b3ffbfe9a158640c034607db0",
    "sender_email": "hello@demomailtrap.co",
    "sender_name": "維記牛奶後台系統",
    "reset_base_url": "http://localhost:3000",
}

_TRUTHY = {"true", "1", "yes", "on"}
_SECRET_KEYS = {"smtp_password", "mailtrap_api_token"}


def _parse_bool(val: Any, default: bool = True) -> bool:
    if isinstance(val, bool):
        return val
    if val is None:
        return default
    return str(val).strip().lower() in _TRUTHY


def _parse_port(val: Any, default: int = 2525) -> int:
    try:
        port = int(float(str(val).strip()))
        if 1 <= port <= 65535:
            return port
    except Exception:
        pass
    return default


def get_email_config(db: Session, overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Load `email.*` settings from `system_settings`, applying optional overrides cleanly."""
    try:
        mapping = _load_settings_map(db)
    except Exception:
        mapping = {}

    cfg: Dict[str, Any] = dict(DEFAULT_EMAIL_CONFIG)

    def _raw(key: str) -> Optional[str]:
        val = mapping.get(("email", key))
        return None if val is None else str(val)

    for key in ("provider", "smtp_server", "sender_email", "reset_base_url"):
        val = _raw(key)
        if val is not None and val.strip() != "":
            cfg[key] = val.strip()

    for key in ("smtp_username", "smtp_password", "mailtrap_api_token"):
        val = _raw(key)
        if val is not None:
            cfg[key] = val.strip()

    sender_name_raw = _raw("sender_name")
    if sender_name_raw is not None:
        cfg["sender_name"] = sender_name_raw.strip()

    port_raw = _raw("smtp_port")
    if port_raw is not None and port_raw.strip() != "":
        cfg["smtp_port"] = _parse_port(port_raw, DEFAULT_EMAIL_CONFIG["smtp_port"])

    tls_raw = _raw("smtp_use_tls")
    if tls_raw is not None and tls_raw.strip() != "":
        cfg["smtp_use_tls"] = _parse_bool(tls_raw, DEFAULT_EMAIL_CONFIG["smtp_use_tls"])

    if isinstance(overrides, dict):
        for key, ov_val in overrides.items():
            if key not in DEFAULT_EMAIL_CONFIG:
                continue
            if key in _SECRET_KEYS:
                if ov_val is not None and str(ov_val).strip() != "":
                    cfg[key] = str(ov_val).strip()
            elif key == "smtp_port":
                if ov_val is not None and str(ov_val).strip() != "":
                    cfg[key] = _parse_port(ov_val, cfg["smtp_port"])
            elif key == "smtp_use_tls":
                if ov_val is not None and str(ov_val).strip() != "":
                    cfg[key] = _parse_bool(ov_val, cfg["smtp_use_tls"])
            elif ov_val is not None:
                s_val = str(ov_val).strip()
                if key in ("smtp_username", "sender_name") or s_val != "":
                    cfg[key] = s_val

    provider = str(cfg.get("provider") or "mailtrap_api").strip().lower()
    cfg["provider"] = provider if provider in ("mailtrap_api", "smtp") else "mailtrap_api"

    if not str(cfg.get("sender_name") or "").strip():
        cfg["sender_name"] = get_system_name(db) or "版本控制中心"

    return cfg


def send_email(
    db: Session,
    to_email: str,
    subject: str,
    html_content: str,
    category: str = "System",
    overrides: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Send an HTML email using `system_settings` (`mailtrap_api` or `smtp`)."""
    recipient = (to_email or "").strip()
    if not recipient:
        raise ValueError("收件者信箱不可為空")

    cfg = get_email_config(db, overrides=overrides)
    sender_email = str(cfg.get("sender_email") or "").strip()
    sender_name = str(cfg.get("sender_name") or "").strip() or get_system_name(db)
    if not sender_email:
        raise ValueError("寄件者信箱 (sender_email) 尚未設定")

    provider = cfg["provider"]
    if provider == "smtp":
        smtp_server = str(cfg.get("smtp_server") or "").strip()
        if not smtp_server:
            raise ValueError("SMTP 伺服器位址 (smtp_server) 不可為空")
        try:
            smtp_port = int(cfg.get("smtp_port"))
        except (TypeError, ValueError):
            raise ValueError("SMTP 連接埠無效")
        if smtp_port < 1 or smtp_port > 65535:
            raise ValueError("SMTP 連接埠須介於 1 至 65535")

        msg = MIMEText(html_content, "html", "utf-8")
        msg["Subject"] = Header(subject, "utf-8")
        msg["From"] = formataddr((str(Header(sender_name, "utf-8")), sender_email))
        msg["To"] = recipient

        smtp_username = str(cfg.get("smtp_username") or "").strip()
        smtp_password = str(cfg.get("smtp_password") or "")
        use_tls = bool(cfg.get("smtp_use_tls", True))

        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_server, smtp_port, timeout=15) as server:
                if smtp_username:
                    server.login(smtp_username, smtp_password)
                server.sendmail(sender_email, [recipient], msg.as_string())
        else:
            with smtplib.SMTP(smtp_server, smtp_port, timeout=15) as server:
                server.ehlo()
                if use_tls:
                    server.starttls()
                    server.ehlo()
                if smtp_username:
                    server.login(smtp_username, smtp_password)
                server.sendmail(sender_email, [recipient], msg.as_string())

        return {"provider": "smtp", "server": smtp_server, "port": smtp_port}

    token = str(cfg.get("mailtrap_api_token") or "").strip()
    if not token:
        raise ValueError("Mailtrap API Token 尚未設定")

    client = mt.MailtrapClient(token=token)
    mail = mt.Mail(
        sender=mt.Address(email=sender_email, name=sender_name),
        to=[mt.Address(email=recipient)],
        subject=subject,
        html=html_content,
        category=category,
    )
    resp = client.send(mail)
    return {"provider": "mailtrap_api", "response": str(resp)}
