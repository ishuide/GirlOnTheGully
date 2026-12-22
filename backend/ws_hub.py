from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from config import get_redis_channel_prefix, get_redis_url

logger = logging.getLogger(__name__)

MessageCallback = Callable[[str, dict[str, Any]], Awaitable[None]]


def format_ball_ws_message(ball: dict[str, Any]) -> dict[str, Any]:
    """Wrap a persisted ball record as the canonical WebSocket JSON payload."""
    return {
        "type": "ball",
        **ball,
        "seq": int(ball["seq"]),
    }


class BallBroadcaster(Protocol):
    async def start(self, on_message: MessageCallback) -> None: ...

    async def publish(self, match_id: str, message: dict[str, Any]) -> None: ...

    async def stop(self) -> None: ...


class InMemoryBroadcaster:
    """Single-instance broadcaster used when REDIS_URL is not configured."""

    def __init__(self) -> None:
        self._on_message: MessageCallback | None = None

    async def start(self, on_message: MessageCallback) -> None:
        self._on_message = on_message

    async def publish(self, match_id: str, message: dict[str, Any]) -> None:
        if self._on_message is not None:
            await self._on_message(match_id, message)

    async def stop(self) -> None:
        self._on_message = None


class RedisBroadcaster:
    """Multi-instance broadcaster backed by Redis Pub/Sub."""

    def __init__(
        self,
        redis_url: str | None = None,
        channel_prefix: str = "krikbuzz:match",
        redis_client: Any | None = None,
    ) -> None:
        self._redis_url = redis_url
        self._channel_prefix = channel_prefix
        self._pattern = f"{channel_prefix}:*"
        self._client = redis_client
        self._owns_client = redis_client is None
        self._pubsub: Any | None = None
        self._on_message: MessageCallback | None = None
        self._stop_event = asyncio.Event()
        self._listener_task: asyncio.Task[None] | None = None

    def _channel_for(self, match_id: str) -> str:
        return f"{self._channel_prefix}:{match_id}"

    async def start(self, on_message: MessageCallback) -> None:
        self._on_message = on_message
        self._stop_event = asyncio.Event()

        if self._client is None:
            if not self._redis_url:
                raise ValueError("redis_url or redis_client is required for RedisBroadcaster")
            import redis.asyncio as aioredis

            self._client = aioredis.from_url(self._redis_url, decode_responses=True)
            self._owns_client = True

        self._pubsub = self._client.pubsub(ignore_subscribe_messages=True)
        await self._pubsub.psubscribe(self._pattern)
        self._listener_task = asyncio.create_task(self._listen_loop())

    async def _listen_loop(self) -> None:
        prefix = f"{self._channel_prefix}:"
        while not self._stop_event.is_set():
            try:
                if self._pubsub is None:
                    break
                raw_msg = await self._pubsub.get_message(
                    ignore_subscribe_messages=True,
                    timeout=0.5,
                )
                if raw_msg is None:
                    continue
                msg_type = raw_msg.get("type")
                if msg_type not in {"pmessage", "message"}:
                    continue

                channel = raw_msg.get("channel", "")
                if isinstance(channel, bytes):
                    channel = channel.decode("utf-8")
                if not channel.startswith(prefix):
                    continue
                match_id = channel[len(prefix) :]

                data = raw_msg.get("data")
                if isinstance(data, bytes):
                    data = data.decode("utf-8")
                payload = json.loads(data) if isinstance(data, str) else data
                if not isinstance(payload, dict):
                    continue

                if self._on_message is not None:
                    await self._on_message(match_id, payload)
            except asyncio.CancelledError:
                break
            except Exception:
                logger.exception("Error reading message from Redis Pub/Sub")
                await asyncio.sleep(0.1)

    async def publish(self, match_id: str, message: dict[str, Any]) -> None:
        if self._client is None:
            raise RuntimeError("RedisBroadcaster has not been started")
        try:
            await self._client.publish(
                self._channel_for(match_id),
                json.dumps(message),
            )
        except Exception:
            logger.warning(
                "Redis Pub/Sub publish failed for match '%s'; falling back to local delivery",
                match_id,
                exc_info=True,
            )
            if self._on_message is not None:
                await self._on_message(match_id, message)

    async def stop(self) -> None:
        self._stop_event.set()
        if self._listener_task is not None:
            self._listener_task.cancel()
            try:
                await self._listener_task
            except asyncio.CancelledError:
                pass
            self._listener_task = None

        if self._pubsub is not None:
            try:
                if hasattr(self._pubsub, "punsubscribe"):
                    await self._pubsub.punsubscribe(self._pattern)
                if hasattr(self._pubsub, "aclose"):
                    await self._pubsub.aclose()
                elif hasattr(self._pubsub, "close"):
                    await self._pubsub.close()
            except Exception:
                logger.debug("Error closing Redis pubsub", exc_info=True)
            self._pubsub = None

        if self._owns_client and self._client is not None:
            try:
                if hasattr(self._client, "aclose"):
                    await self._client.aclose()
                elif hasattr(self._client, "close"):
                    await self._client.close()
            except Exception:
                logger.debug("Error closing Redis client", exc_info=True)
            self._client = None

        self._on_message = None


class WebSocketHub:
    """Tracks per-match local subscribers and fans out ball events via a broadcaster."""

    def __init__(self, broadcaster: BallBroadcaster | None = None) -> None:
        if broadcaster is not None:
            self.broadcaster: BallBroadcaster = broadcaster
        else:
            redis_url = get_redis_url()
            if redis_url:
                self.broadcaster = RedisBroadcaster(
                    redis_url=redis_url,
                    channel_prefix=get_redis_channel_prefix(),
                )
            else:
                self.broadcaster = InMemoryBroadcaster()

        self._subscribers: dict[str, dict[str, asyncio.Queue[dict[str, Any]]]] = {}
        self._started = False
        self._start_lock = asyncio.Lock()

    async def start(self) -> None:
        if self._started:
            return
        async with self._start_lock:
            if not self._started:
                await self.broadcaster.start(self._deliver_local)
                self._started = True

    async def stop(self) -> None:
        async with self._start_lock:
            if self._started:
                await self.broadcaster.stop()
                self._started = False
            self._subscribers.clear()

    def subscribe(self, match_id: str) -> tuple[str, asyncio.Queue[dict[str, Any]]]:
        """Synchronously register a local queue for ``match_id`` (race-free before DB query)."""
        sub_id = uuid.uuid4().hex
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._subscribers.setdefault(match_id, {})[sub_id] = queue
        return sub_id, queue

    def unsubscribe(self, match_id: str, sub_id: str) -> None:
        match_subs = self._subscribers.get(match_id)
        if not match_subs:
            return
        match_subs.pop(sub_id, None)
        if not match_subs:
            self._subscribers.pop(match_id, None)

    async def _deliver_local(self, match_id: str, message: dict[str, Any]) -> None:
        match_subs = self._subscribers.get(match_id)
        if not match_subs:
            return
        for queue in list(match_subs.values()):
            queue.put_nowait(message)

    async def publish_ball(self, match_id: str, ball: dict[str, Any]) -> None:
        if not self._started:
            await self.start()
        payload = format_ball_ws_message(ball)
        await self.broadcaster.publish(match_id, payload)

    async def publish_event(self, match_id: str, event: dict[str, Any]) -> None:
        if not self._started:
            await self.start()
        await self.broadcaster.publish(match_id, event)


_ws_hub: WebSocketHub | None = None


def get_ws_hub() -> WebSocketHub:
    global _ws_hub
    if _ws_hub is None:
        _ws_hub = WebSocketHub()
    return _ws_hub


async def start_ws_hub() -> WebSocketHub:
    hub = get_ws_hub()
    await hub.start()
    return hub


async def stop_ws_hub() -> None:
    global _ws_hub
    if _ws_hub is not None:
        await _ws_hub.stop()


def reset_ws_hub() -> None:
    global _ws_hub
    _ws_hub = None
