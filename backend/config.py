from __future__ import annotations

import os
import secrets

_EPHEMERAL_DEV_JWT_SECRET: str | None = None


def get_jwt_secret() -> str:
    global _EPHEMERAL_DEV_JWT_SECRET
    secret = os.environ.get("JWT_SECRET", "").strip()
    if secret:
        return secret
    if _EPHEMERAL_DEV_JWT_SECRET is None:
        _EPHEMERAL_DEV_JWT_SECRET = secrets.token_urlsafe(32)
    return _EPHEMERAL_DEV_JWT_SECRET


def get_jwt_expires_minutes() -> int:
    raw = os.environ.get("JWT_EXPIRES_MINUTES", "1440").strip()
    try:
        value = int(raw)
        return max(1, value)
    except ValueError:
        return 1440


def get_admin_seed_config() -> tuple[str, str, str] | None:
    email = os.environ.get("ADMIN_EMAIL", "").strip().lower()
    password = os.environ.get("ADMIN_PASSWORD", "")
    name = os.environ.get("ADMIN_NAME", "Match Referee").strip() or "Match Referee"
    if not email or not password:
        return None
    return email, password, name


def get_demo_sim_interval() -> float:
    raw = os.environ.get("DEMO_SIM_INTERVAL_SECONDS", "2.5").strip()
    try:
        value = float(raw)
    except ValueError:
        value = 2.5
    # Guarantee at least 1 delivery every 3 seconds when active.
    return max(0.05, min(value, 3.0))


def is_demo_loop_disabled() -> bool:
    return os.environ.get("DISABLE_DEMO_LOOP", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }


def get_redis_url() -> str | None:
    url = os.environ.get("REDIS_URL", "").strip()
    return url or None


def get_redis_channel_prefix() -> str:
    return os.environ.get("REDIS_CHANNEL_PREFIX", "krikbuzz:match").strip() or "krikbuzz:match"
