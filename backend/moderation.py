from __future__ import annotations

import json
import logging
import re
import time
import uuid
from collections import deque
from typing import Any

from config import get_chat_rate_limit, get_redis_url
from llm_client import generate_llm_text, has_llm_credentials

logger = logging.getLogger(__name__)

_LEET_MAP = str.maketrans(
    {
        "@": "a",
        "4": "a",
        "3": "e",
        "1": "i",
        "!": "i",
        "0": "o",
        "$": "s",
        "5": "s",
        "7": "t",
    }
)

# Deterministic fast moderation patterns (word-boundary safe so normal cricket
# banter like "What a killer yorker!" or "destroyed the stumps!" stays allowed).
_PROFANITY_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(
            r"\b(fuck|fucker|fucking|fck|motherfucker|bitch|bastard|asshole|cunt|"
            r"slut|whore|retard|retarded|nigger|faggot|shithead|dickhead|dumbass|"
            r"scumbag|chutiya|madarchod|bhenchod|harami)\b"
        ),
        "Abusive or profane language is not allowed",
    ),
    (
        re.compile(
            r"\b(kill yourself|kys|i will kill you|kill him|kill her|kill them|"
            r"go die|die in hell|hope you die|bomb the stadium|shoot them|"
            r"stupid idiot|pathetic trash|you are trash|worthless loser)\b"
        ),
        "Threats or harassing language are not allowed",
    ),
]


def _normalize_for_moderation(text: str) -> str:
    lowered = text.lower().translate(_LEET_MAP)
    # Collapse obfuscated asterisk/punctuation inside words (e.g. "f*ck" -> "fck").
    cleaned = re.sub(r"[^a-z0-9\s]+", "", lowered)
    return re.sub(r"\s+", " ", cleaned).strip()


async def moderate_chat_message(text: str) -> tuple[bool, str | None]:
    """Check chat message safety.

    Layer 1 runs a deterministic offline filter first; Layer 2 optionally invokes
    the configured LLM provider for nuanced toxicity detection.
    Returns ``(is_allowed, rejection_reason)``.
    """
    normalized = _normalize_for_moderation(text)
    raw_lower = re.sub(r"\s+", " ", text.lower()).strip()

    for candidate in (raw_lower, normalized):
        for pattern, reason in _PROFANITY_PATTERNS:
            if pattern.search(candidate):
                return False, reason

    if has_llm_credentials():
        system_prompt = (
            "You are a strict live-sports chat moderator. "
            "Allow enthusiastic cricket banter (e.g., 'killer yorker', 'destroyed the stumps', "
            "'smashed for six'). Flag only genuine abuse, slurs, harassment, hate speech, "
            "threats, or self-harm. Reply ONLY with compact JSON: "
            '{"flagged": true|false, "reason": "short reason"}.'
        )
        raw_reply = await generate_llm_text(system_prompt, text, timeout=3.0)
        if raw_reply:
            try:
                # Extract first JSON object in case provider wraps with markdown fences.
                match = re.search(r"\{.*\}", raw_reply, re.DOTALL)
                parsed = json.loads(match.group(0) if match else raw_reply)
                if bool(parsed.get("flagged")):
                    reason = str(parsed.get("reason") or "Flagged by AI moderation")
                    return False, reason
            except Exception:
                logger.debug("Could not parse AI moderation response: %r", raw_reply)

    return True, None


class ChatRateLimiter:
    """Sliding-window per-user rate limiter (Redis-backed when REDIS_URL is set)."""

    def __init__(
        self,
        max_messages: int | None = None,
        window_seconds: int | None = None,
        redis_url: str | None = None,
        redis_client: Any | None = None,
    ) -> None:
        cfg_max, cfg_window = get_chat_rate_limit()
        self.max_messages = max_messages if max_messages is not None else cfg_max
        self.window_seconds = (
            window_seconds if window_seconds is not None else cfg_window
        )
        self._redis_url = redis_url if redis_url is not None else get_redis_url()
        self._redis_client = redis_client
        self._buckets: dict[str, deque[float]] = {}

    async def _get_redis(self) -> Any | None:
        if self._redis_client is not None:
            return self._redis_client
        if not self._redis_url:
            return None
        try:
            import redis.asyncio as aioredis

            self._redis_client = aioredis.from_url(
                self._redis_url,
                decode_responses=True,
            )
            return self._redis_client
        except Exception:
            logger.debug("Failed to initialize Redis rate limiter; using memory")
            return None

    async def check_rate_limit(self, user_id: str) -> tuple[bool, float]:
        """Return ``(allowed, retry_after_seconds)``."""
        client = await self._get_redis()
        if client is not None:
            try:
                now_ms = int(time.time() * 1000)
                window_ms = self.window_seconds * 1000
                cutoff_ms = now_ms - window_ms
                key = f"krikbuzz:ratelimit:chat:{user_id}"

                await client.zremrangebyscore(key, 0, cutoff_ms)
                count = int(await client.zcard(key))
                if count >= self.max_messages:
                    oldest = await client.zrange(key, 0, 0, withscores=True)
                    if oldest:
                        oldest_ms = float(oldest[0][1])
                        retry_after = max(0.1, (oldest_ms + window_ms - now_ms) / 1000.0)
                    else:
                        retry_after = float(self.window_seconds)
                    return False, retry_after

                member = f"{now_ms}:{uuid.uuid4().hex}"
                await client.zadd(key, {member: now_ms})
                await client.pexpire(key, window_ms + 1000)
                return True, 0.0
            except Exception:
                logger.warning(
                    "Redis rate limit check failed; falling back to in-memory",
                    exc_info=True,
                )

        now = time.monotonic()
        cutoff = now - self.window_seconds
        dq = self._buckets.setdefault(user_id, deque())
        while dq and dq[0] <= cutoff:
            dq.popleft()

        if len(dq) >= self.max_messages:
            retry_after = max(0.1, (dq[0] + self.window_seconds) - now)
            return False, retry_after

        dq.append(now)
        return True, 0.0

    def reset(self) -> None:
        self._buckets.clear()


_rate_limiter: ChatRateLimiter | None = None


def get_chat_rate_limiter() -> ChatRateLimiter:
    global _rate_limiter
    if _rate_limiter is None:
        _rate_limiter = ChatRateLimiter()
    return _rate_limiter


def reset_chat_rate_limiter() -> None:
    global _rate_limiter
    _rate_limiter = None
