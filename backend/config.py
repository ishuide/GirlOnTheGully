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


def get_chat_rate_limit() -> tuple[int, int]:
    raw_max = os.environ.get("CHAT_RATE_LIMIT_MAX", "5").strip()
    raw_window = os.environ.get("CHAT_RATE_LIMIT_WINDOW_SEC", "10").strip()
    try:
        max_messages = max(1, int(raw_max))
    except ValueError:
        max_messages = 5
    try:
        window_seconds = max(1, int(raw_window))
    except ValueError:
        window_seconds = 10
    return max_messages, window_seconds


def get_groq_api_key() -> str | None:
    return os.environ.get("GROQ_API_KEY", "").strip() or None


def get_groq_model() -> str:
    return os.environ.get("GROQ_MODEL", "llama-3.1-8b-instant").strip() or "llama-3.1-8b-instant"


def get_gemini_api_key() -> str | None:
    return (
        os.environ.get("GEMINI_API_KEY", "").strip()
        or os.environ.get("GOOGLE_API_KEY", "").strip()
        or None
    )


def get_gemini_model() -> str:
    return os.environ.get("GEMINI_MODEL", "gemini-2.0-flash").strip() or "gemini-2.0-flash"


def get_ai_gateway_api_key() -> str | None:
    return os.environ.get("AI_GATEWAY_API_KEY", "").strip() or None


def get_llm_model() -> str:
    return (
        os.environ.get("AI_SDK_DEFAULT_MODEL", "gateway:anthropic/claude-haiku-4.5").strip()
        or "gateway:anthropic/claude-haiku-4.5"
    )
