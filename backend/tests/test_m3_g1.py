from __future__ import annotations

import asyncio
import fnmatch
import json
import socket
import time
from pathlib import Path
from typing import Any, AsyncIterator

import httpx
import pytest
import pytest_asyncio
import uvicorn
import websockets

from main import app
from simulator import simulate_deliveries
from storage import close_store, get_store
from ws_hub import (
    InMemoryBroadcaster,
    RedisBroadcaster,
    WebSocketHub,
    get_ws_hub,
    reset_ws_hub,
)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest_asyncio.fixture
async def live_server(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[dict[str, Any]]:
    db_path = tmp_path / "test-m3-g1.sqlite3"
    monkeypatch.setenv("STORE", "sqlite")
    monkeypatch.setenv("SQLITE_PATH", str(db_path))
    monkeypatch.setenv("JWT_SECRET", "test-only-jwt-secret-key-32-bytes-minimum")
    monkeypatch.setenv("ADMIN_EMAIL", "referee@krikbuzz.live")
    monkeypatch.setenv("ADMIN_PASSWORD", "super-secret-admin-pass")
    monkeypatch.setenv("ADMIN_NAME", "Chief Referee")
    monkeypatch.setenv("DISABLE_DEMO_LOOP", "1")
    monkeypatch.delenv("REDIS_URL", raising=False)

    await close_store()
    reset_ws_hub()

    port = _find_free_port()
    config = uvicorn.Config(
        app=app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        ws="websockets",
    )
    server = uvicorn.Server(config)
    server.install_signal_handlers = lambda: None  # type: ignore[method-assign]

    server_task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.02)

    base_http = f"http://127.0.0.1:{port}"
    base_ws = f"ws://127.0.0.1:{port}"

    async with httpx.AsyncClient(base_url=base_http, timeout=10.0) as client:
        login_res = await client.post(
            "/api/auth/login",
            json={
                "email": "referee@krikbuzz.live",
                "password": "super-secret-admin-pass",
            },
        )
        assert login_res.status_code == 200
        admin_token = login_res.json()["token"]
        yield {
            "http": base_http,
            "ws": base_ws,
            "client": client,
            "admin_token": admin_token,
            "admin_headers": {"Authorization": f"Bearer {admin_token}"},
        }

    server.should_exit = True
    try:
        await asyncio.wait_for(server_task, timeout=5.0)
    except asyncio.TimeoutError:
        server_task.cancel()
        try:
            await server_task
        except asyncio.CancelledError:
            pass
    reset_ws_hub()
    await close_store()


async def _recv_json(ws: Any, timeout: float = 3.0) -> dict[str, Any]:
    raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
    return json.loads(raw)


async def _recv_ball(ws: Any, timeout: float = 3.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        remaining = max(0.05, deadline - time.monotonic())
        msg = await _recv_json(ws, timeout=remaining)
        if msg.get("type") == "ball":
            return msg


@pytest.mark.asyncio
async def test_ws_receives_ball_events_with_increasing_seq(
    live_server: dict[str, Any],
) -> None:
    ws_url = f"{live_server['ws']}/ws?matchId=demo&since=0"
    api_ws_url = f"{live_server['ws']}/api/ws?matchId=demo&since=0"
    client: httpx.AsyncClient = live_server["client"]
    headers = live_server["admin_headers"]

    async with websockets.connect(ws_url) as ws, websockets.connect(api_ws_url) as api_ws:
        t0 = time.perf_counter()
        sim_res = await client.post(
            "/api/matches/demo/simulate",
            json={"count": 4},
            headers=headers,
        )
        assert sim_res.status_code == 200

        msgs = [await _recv_ball(ws) for _ in range(4)]
        api_msgs = [await _recv_ball(api_ws) for _ in range(4)]
        elapsed = time.perf_counter() - t0

        assert elapsed < 1.0
        for batch in (msgs, api_msgs):
            assert all(m["type"] == "ball" for m in batch)
            assert [m["seq"] for m in batch] == [1, 2, 3, 4]
            assert all(m["match_id"] == "demo" for m in batch)


@pytest.mark.asyncio
async def test_ws_race_free_reconnect_replay_no_duplicates_or_gaps(
    live_server: dict[str, Any],
) -> None:
    ws_base = live_server["ws"]
    client: httpx.AsyncClient = live_server["client"]
    headers = live_server["admin_headers"]

    # Step 1: Initial 3 balls -> verify since=0 and since=-1 both include seq=1.
    sim1 = await client.post(
        "/api/matches/demo/simulate",
        json={"count": 3},
        headers=headers,
    )
    assert sim1.status_code == 200

    async with websockets.connect(f"{ws_base}/ws?matchId=demo&since=-1") as ws_neg:
        initial = [await _recv_ball(ws_neg) for _ in range(3)]
        assert [m["seq"] for m in initial] == [1, 2, 3]
        assert all(m["type"] == "ball" for m in initial)

    # Step 2: Client disconnected while 5 balls (seq 4..8) are emitted.
    sim2 = await client.post(
        "/api/matches/demo/simulate",
        json={"count": 5},
        headers=headers,
    )
    assert sim2.status_code == 200
    assert [b["seq"] for b in sim2.json()["emitted"]] == [4, 5, 6, 7, 8]

    # Step 3: Reconnect with since=3 while firing seq 9..12 concurrently to exercise
    # overlap between historical DB replay and buffered live hub delivery.
    async def reconnect_and_collect() -> list[dict[str, Any]]:
        collected: list[dict[str, Any]] = []
        async with websockets.connect(f"{ws_base}/ws?matchId=demo&since=3") as ws:
            while len(collected) < 9:
                collected.append(await _recv_ball(ws, timeout=3.0))
            # Verify no trailing duplicate ball messages arrive immediately after.
            deadline = time.monotonic() + 0.15
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                    msg = json.loads(raw)
                    if msg.get("type") == "ball":
                        raise AssertionError(
                            f"Unexpected duplicate/extra WS ball message: {msg}"
                        )
                except asyncio.TimeoutError:
                    break
        return collected

    collect_task = asyncio.create_task(reconnect_and_collect())
    await asyncio.sleep(0.01)
    sim3 = await client.post(
        "/api/matches/demo/simulate",
        json={"count": 4},
        headers=headers,
    )
    assert sim3.status_code == 200

    replayed_and_live = await collect_task
    seqs = [m["seq"] for m in replayed_and_live]
    assert seqs == [4, 5, 6, 7, 8, 9, 10, 11, 12]
    assert all(m["type"] == "ball" for m in replayed_and_live)


class _FakeAsyncRedisPubSub:
    def __init__(self, broker: _FakeAsyncRedisBroker) -> None:
        self._broker = broker
        self._patterns: list[str] = []
        self._queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    async def psubscribe(self, *patterns: str) -> None:
        for pattern in patterns:
            self._patterns.append(pattern)
            self._broker.register(pattern, self._queue)

    async def punsubscribe(self, *patterns: str) -> None:
        for pattern in patterns:
            if pattern in self._patterns:
                self._patterns.remove(pattern)
                self._broker.unregister(pattern, self._queue)

    async def get_message(
        self,
        ignore_subscribe_messages: bool = True,
        timeout: float = 0.5,
    ) -> dict[str, Any] | None:
        try:
            return await asyncio.wait_for(self._queue.get(), timeout=timeout)
        except asyncio.TimeoutError:
            return None

    async def aclose(self) -> None:
        for pattern in list(self._patterns):
            self._broker.unregister(pattern, self._queue)
        self._patterns.clear()


class _FakeAsyncRedisBroker:
    def __init__(self) -> None:
        self._subscribers: list[tuple[str, asyncio.Queue[dict[str, Any]]]] = []

    def register(self, pattern: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.append((pattern, queue))

    def unregister(self, pattern: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers = [
            item for item in self._subscribers if item != (pattern, queue)
        ]

    async def publish(self, channel: str, data: str) -> int:
        delivered = 0
        for pattern, queue in list(self._subscribers):
            if fnmatch.fnmatch(channel, pattern):
                queue.put_nowait(
                    {
                        "type": "pmessage",
                        "pattern": pattern,
                        "channel": channel,
                        "data": data,
                    }
                )
                delivered += 1
        return delivered


class _FakeAsyncRedisClient:
    def __init__(self, broker: _FakeAsyncRedisBroker) -> None:
        self._broker = broker

    def pubsub(self, ignore_subscribe_messages: bool = True) -> _FakeAsyncRedisPubSub:
        return _FakeAsyncRedisPubSub(self._broker)

    async def publish(self, channel: str, data: str) -> int:
        return await self._broker.publish(channel, data)


@pytest.mark.asyncio
async def test_multi_instance_redis_pubsub_fanout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_path = tmp_path / "test-redis-fanout.sqlite3"
    monkeypatch.setenv("STORE", "sqlite")
    monkeypatch.setenv("SQLITE_PATH", str(db_path))
    monkeypatch.delenv("REDIS_URL", raising=False)

    reset_ws_hub()
    assert isinstance(get_ws_hub().broadcaster, InMemoryBroadcaster)

    monkeypatch.setenv("REDIS_URL", "redis://localhost:6379/0")
    reset_ws_hub()
    assert isinstance(get_ws_hub().broadcaster, RedisBroadcaster)
    reset_ws_hub()
    monkeypatch.delenv("REDIS_URL", raising=False)

    await close_store()
    store = await get_store()

    broker = _FakeAsyncRedisBroker()
    hub_a = WebSocketHub(
        broadcaster=RedisBroadcaster(
            channel_prefix="krikbuzz:match",
            redis_client=_FakeAsyncRedisClient(broker),
        )
    )
    hub_b = WebSocketHub(
        broadcaster=RedisBroadcaster(
            channel_prefix="krikbuzz:match",
            redis_client=_FakeAsyncRedisClient(broker),
        )
    )

    await hub_a.start()
    await hub_b.start()
    sub_a, q_a = hub_a.subscribe("demo")
    sub_b, q_b = hub_b.subscribe("demo")

    try:
        t0 = time.perf_counter()
        # Instance A simulates 3 balls; Instance B simulates 2 more balls.
        await simulate_deliveries(store, "demo", count=3, hub=hub_a)
        await simulate_deliveries(store, "demo", count=2, hub=hub_b)

        async def drain_balls(q: asyncio.Queue[dict[str, Any]], expected: int) -> list[dict[str, Any]]:
            balls_out: list[dict[str, Any]] = []
            while len(balls_out) < expected:
                item = await asyncio.wait_for(q.get(), timeout=1.0)
                if item.get("type") == "ball":
                    balls_out.append(item)
            return balls_out

        msgs_a = await drain_balls(q_a, 5)
        msgs_b = await drain_balls(q_b, 5)
        elapsed = time.perf_counter() - t0

        assert elapsed < 1.0
        for batch in (msgs_a, msgs_b):
            assert [m["seq"] for m in batch] == [1, 2, 3, 4, 5]
            assert all(m["type"] == "ball" for m in batch)
            assert all(m["match_id"] == "demo" for m in batch)
    finally:
        hub_a.unsubscribe("demo", sub_a)
        hub_b.unsubscribe("demo", sub_b)
        await hub_a.stop()
        await hub_b.stop()
        await close_store()


@pytest.mark.asyncio
async def test_50_concurrent_clients_sub_second_fanout(
    live_server: dict[str, Any],
) -> None:
    ws_url = f"{live_server['ws']}/ws?matchId=demo&since=0"
    client: httpx.AsyncClient = live_server["client"]
    headers = live_server["admin_headers"]
    num_clients = 50

    connections = await asyncio.gather(
        *[websockets.connect(ws_url, open_timeout=10.0) for _ in range(num_clients)]
    )
    try:
        # Round 1: Single delivery broadcast to all 50 clients in < 1s.
        t0 = time.perf_counter()
        sim_res = await client.post(
            "/api/matches/demo/simulate",
            json={"count": 1},
            headers=headers,
        )
        assert sim_res.status_code == 200

        round1_msgs = await asyncio.gather(
            *[_recv_ball(ws, timeout=2.0) for ws in connections]
        )
        elapsed1 = time.perf_counter() - t0

        assert len(round1_msgs) == num_clients
        assert all(m["type"] == "ball" and m["seq"] == 1 for m in round1_msgs)
        assert elapsed1 < 1.0, f"50-client round 1 fan-out took {elapsed1:.3f}s (>= 1.0s)"

        # Round 2: Two rapid deliveries received in order by all 50 clients in < 1s.
        async def recv_pair(ws: Any) -> list[dict[str, Any]]:
            return [await _recv_ball(ws, timeout=2.0), await _recv_ball(ws, timeout=2.0)]

        t1 = time.perf_counter()
        sim_res2 = await client.post(
            "/api/matches/demo/simulate",
            json={"count": 2},
            headers=headers,
        )
        assert sim_res2.status_code == 200

        round2_batches = await asyncio.gather(*[recv_pair(ws) for ws in connections])
        elapsed2 = time.perf_counter() - t1

        for batch in round2_batches:
            assert [m["seq"] for m in batch] == [2, 3]
            assert all(m["type"] == "ball" for m in batch)
        assert elapsed2 < 1.0, f"50-client round 2 fan-out took {elapsed2:.3f}s (>= 1.0s)"
    finally:
        await asyncio.gather(*[ws.close() for ws in connections], return_exceptions=True)
