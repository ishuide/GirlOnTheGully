from __future__ import annotations

import asyncio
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

from ai_commentary import drain_background_tasks
from main import app
from match_analytics import OUT_OF_SCOPE_REFUSAL
from moderation import reset_chat_rate_limiter
from predictions import bucket_for_runs, score_prediction_bucket
from simulator import simulate_deliveries
from storage import close_store, get_store
from ws_hub import get_ws_hub, reset_ws_hub


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest_asyncio.fixture
async def live_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[dict[str, Any]]:
    db_path = tmp_path / "test-m4-m5-m6-g2.sqlite3"
    monkeypatch.setenv("STORE", "sqlite")
    monkeypatch.setenv("SQLITE_PATH", str(db_path))
    monkeypatch.setenv("JWT_SECRET", "test-only-jwt-secret-key-32-bytes-minimum")
    monkeypatch.setenv("ADMIN_EMAIL", "referee@krikbuzz.live")
    monkeypatch.setenv("ADMIN_PASSWORD", "super-secret-admin-pass")
    monkeypatch.setenv("ADMIN_NAME", "Chief Referee")
    monkeypatch.setenv("DISABLE_DEMO_LOOP", "1")
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.delenv("AI_GATEWAY_API_KEY", raising=False)

    await drain_background_tasks()
    await close_store()
    reset_ws_hub()
    reset_chat_rate_limiter()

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
        admin_res = await client.post(
            "/api/auth/login",
            json={
                "email": "referee@krikbuzz.live",
                "password": "super-secret-admin-pass",
            },
        )
        assert admin_res.status_code == 200
        admin_token = admin_res.json()["token"]
        yield {
            "http": base_http,
            "ws": base_ws,
            "client": client,
            "admin_headers": {"Authorization": f"Bearer {admin_token}"},
        }

    await drain_background_tasks()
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
    reset_chat_rate_limiter()
    await close_store()


async def _signup_fan(client: httpx.AsyncClient, email: str, name: str) -> dict[str, Any]:
    res = await client.post(
        "/api/auth/signup",
        json={"email": email, "password": "fanpassword123", "name": name},
    )
    assert res.status_code == 201
    data = res.json()
    return {
        "user": data["user"],
        "token": data["token"],
        "headers": {"Authorization": f"Bearer {data['token']}"},
    }


async def _recv_until_type(
    ws: Any,
    target_type: str,
    timeout: float = 3.0,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        remaining = max(0.05, deadline - time.monotonic())
        raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
        msg = json.loads(raw)
        if msg.get("type") == target_type:
            return msg


@pytest.mark.asyncio
async def test_predictions_locking_duplicates_scoring_and_leaderboard(
    live_env: dict[str, Any],
) -> None:
    # Verify pure bucket scoring helpers (exact=10, adjacent=3, non-adjacent=0).
    assert bucket_for_runs(0) == "0-5"
    assert bucket_for_runs(5) == "0-5"
    assert bucket_for_runs(6) == "6-10"
    assert bucket_for_runs(10) == "6-10"
    assert bucket_for_runs(11) == "11+"
    assert score_prediction_bucket("6-10", "6-10") == 10
    assert score_prediction_bucket("0-5", "6-10") == 3
    assert score_prediction_bucket("11+", "6-10") == 3
    assert score_prediction_bucket("0-5", "11+") == 0

    client: httpx.AsyncClient = live_env["client"]
    ws_base = live_env["ws"]
    fan_exact = await _signup_fan(client, "exact@example.com", "Aarav")
    fan_adj_low = await _signup_fan(client, "low@example.com", "Diya")
    fan_adj_high = await _signup_fan(client, "high@example.com", "Kabir")
    fan_late = await _signup_fan(client, "late@example.com", "Meera")

    # Submit 3 predictions for innings 1, over 1 BEFORE over 1 starts.
    p1 = await client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 1, "bucket": "6-10"},
        headers=fan_exact["headers"],
    )
    assert p1.status_code == 201
    p2 = await client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 1, "bucket": "0-5"},
        headers=fan_adj_low["headers"],
    )
    assert p2.status_code == 201
    p3 = await client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 1, "bucket": "11+"},
        headers=fan_adj_high["headers"],
    )
    assert p3.status_code == 201

    # Duplicate prediction for the same fan/over -> 409.
    dup = await client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 1, "bucket": "11+"},
        headers=fan_exact["headers"],
    )
    assert dup.status_code == 409

    # Append 5 legal balls totaling 6 runs (1+1+2+1+1 = 6) so over 1 has started.
    store = await get_store()
    for ball_in_over, runs in [(1, 1), (2, 1), (3, 2), (4, 1), (5, 1)]:
        await store.append_ball(
            "demo",
            {
                "innings": 1,
                "over": 1,
                "ball_in_over": ball_in_over,
                "runs": runs,
                "runs_off_bat": runs,
                "extra_runs": 0,
                "extra_type": None,
                "is_legal": True,
                "is_wicket": False,
                "wicket_type": None,
                "batter": "R. Sharma",
                "bowler": "M. Siraj",
                "commentary": "Deterministic test ball",
            },
        )

    # Now over 1 is LOCKED -> 409. Over 2 is still open -> 201.
    locked_res = await client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 1, "bucket": "6-10"},
        headers=fan_late["headers"],
    )
    assert locked_res.status_code == 409

    open_over2 = await client.post(
        "/api/matches/demo/predictions",
        json={"innings": 1, "over": 2, "bucket": "0-5"},
        headers=fan_late["headers"],
    )
    assert open_over2.status_code == 201

    # Complete over 1 via simulator with a fixed 1-run legal delivery (total = 7 -> "6-10").
    class _FixedRng:
        def choices(self, population: list[Any], weights: list[int], k: int = 1) -> list[Any]:
            return [population[1]]  # 1-run legal single

    async with websockets.connect(f"{ws_base}/ws?matchId=demo&since=5") as ws:
        await simulate_deliveries(store, "demo", count=1, rng=_FixedRng(), hub=get_ws_hub())  # type: ignore[arg-type]
        lb_event = await _recv_until_type(ws, "leaderboard_update", timeout=3.0)
        assert lb_event["over"] == 1
        assert lb_event["actual_runs"] == 7
        assert lb_event["actual_bucket"] == "6-10"
        assert lb_event["scored_count"] == 3

    # Verify ranked leaderboard via REST.
    lb_res = await client.get("/api/matches/demo/leaderboard")
    assert lb_res.status_code == 200
    rows = lb_res.json()["leaderboard"]
    assert rows[0]["name"] == "Aarav"
    assert rows[0]["rank"] == 1
    assert rows[0]["total_points"] == 10
    assert rows[0]["exact_hits"] == 1
    assert rows[0]["adjacent_hits"] == 0

    by_name = {r["name"]: r for r in rows}
    assert by_name["Diya"]["total_points"] == 3
    assert by_name["Diya"]["adjacent_hits"] == 1
    assert by_name["Kabir"]["total_points"] == 3
    assert by_name["Kabir"]["adjacent_hits"] == 1
    assert by_name["Meera"]["total_points"] == 0


@pytest.mark.asyncio
async def test_chat_rate_limit_429_moderation_422_and_ws_broadcast(
    live_env: dict[str, Any],
) -> None:
    client: httpx.AsyncClient = live_env["client"]
    ws_base = live_env["ws"]
    fan1 = await _signup_fan(client, "chatter1@example.com", "Rohan")
    fan2 = await _signup_fan(client, "chatter2@example.com", "Sanya")

    async with websockets.connect(f"{ws_base}/ws?matchId=demo&since=0") as ws:
        # 5 clean messages (including enthusiastic cricket banter) must succeed.
        clean_messages = [
            "What a killer yorker!",
            "Bumrah destroyed the stumps!",
            "Smashed it for six!",
            "Crowd is electric tonight!",
            "Great running between the wickets.",
        ]
        for text in clean_messages:
            res = await client.post(
                "/api/matches/demo/chat",
                json={"text": text},
                headers=fan1["headers"],
            )
            assert res.status_code == 201
            chat_evt = await _recv_until_type(ws, "chat", timeout=2.0)
            assert chat_evt["text"] == text
            assert chat_evt["user_name"] == "Rohan"

        # 6th message within 10s by the same user -> 429 Too Many Requests.
        rl_res = await client.post(
            "/api/matches/demo/chat",
            json={"text": "One too many!"},
            headers=fan1["headers"],
        )
        assert rl_res.status_code == 429
        assert "Retry-After" in rl_res.headers

        # Abusive message by fan2 -> 422, NOT persisted and NOT broadcast.
        abuse_res = await client.post(
            "/api/matches/demo/chat",
            json={"text": "you stupid asshole go die"},
            headers=fan2["headers"],
        )
        assert abuse_res.status_code == 422

        # Ensure no abusive chat event arrived over WS.
        try:
            evt = await _recv_until_type(ws, "chat", timeout=0.2)
            raise AssertionError(f"Abusive message should not be broadcast: {evt}")
        except asyncio.TimeoutError:
            pass

    # Verify history contains only the 5 clean messages.
    history_res = await client.get("/api/matches/demo/chat")
    assert history_res.status_code == 200
    texts = [m["text"] for m in history_res.json()["messages"]]
    assert texts == clean_messages


@pytest.mark.asyncio
async def test_non_blocking_commentary_update_linked_by_seq(
    live_env: dict[str, Any],
) -> None:
    client: httpx.AsyncClient = live_env["client"]
    ws_base = live_env["ws"]
    admin_headers = live_env["admin_headers"]

    async with websockets.connect(f"{ws_base}/ws?matchId=demo&since=0") as ws:
        t0 = time.perf_counter()
        sim_res = await client.post(
            "/api/matches/demo/simulate",
            json={"count": 1},
            headers=admin_headers,
        )
        assert sim_res.status_code == 200

        ball_evt = await _recv_until_type(ws, "ball", timeout=1.0)
        elapsed_ball = time.perf_counter() - t0
        assert ball_evt["seq"] == 1
        assert elapsed_ball < 1.0

        comm_evt = await _recv_until_type(ws, "commentary_update", timeout=2.0)
        assert comm_evt["seq"] == 1
        assert comm_evt["match_id"] == "demo"
        assert isinstance(comm_evt["commentary"], str) and len(comm_evt["commentary"]) > 10

    await drain_background_tasks()
    balls_res = await client.get("/api/matches/demo/balls?since=0")
    assert balls_res.status_code == 200
    assert balls_res.json()["balls"][0]["commentary"] == comm_evt["commentary"]


@pytest.mark.asyncio
async def test_ask_the_match_exact_stats_and_refusal(
    live_env: dict[str, Any],
) -> None:
    client: httpx.AsyncClient = live_env["client"]
    store = await get_store()

    # Record 1 complete over (6 legal balls) on "ind-aus-t20":
    # Y. Jaiswal: 6+4+4+2 = 16 runs off 4 balls; S. Gill: 1 = 1 run off 2 balls (1 wicket).
    # Plus 1 wide (1 extra) -> total 18/1 in 1.0 over (Wait: M. Starc gets 1/18).
    balls_spec = [
        ("Y. Jaiswal", "M. Starc", 6, 0, None, True, False),
        ("Y. Jaiswal", "M. Starc", 4, 0, None, True, False),
        ("Y. Jaiswal", "M. Starc", 0, 1, "wide", False, False),
        ("Y. Jaiswal", "M. Starc", 4, 0, None, True, False),
        ("Y. Jaiswal", "M. Starc", 2, 0, None, True, False),
        ("S. Gill", "M. Starc", 1, 0, None, True, False),
        ("S. Gill", "M. Starc", 0, 0, None, True, True),
    ]
    legal = 0
    for batter, bowler, bat_runs, extra_runs, extra_type, is_legal, is_wicket in balls_spec:
        ball_in_over = (legal % 6) + 1 if is_legal else (legal % 6)
        await store.append_ball(
            "ind-aus-t20",
            {
                "innings": 1,
                "over": 1,
                "ball_in_over": ball_in_over,
                "runs": bat_runs + extra_runs,
                "runs_off_bat": bat_runs,
                "extra_runs": extra_runs,
                "extra_type": extra_type,
                "is_legal": is_legal,
                "is_wicket": is_wicket,
                "wicket_type": "caught" if is_wicket else None,
                "batter": batter,
                "bowler": bowler,
                "commentary": "Test delivery",
            },
        )
        if is_legal:
            legal += 1

    # Score query
    score_res = await client.post(
        "/api/matches/ind-aus-t20/ask",
        json={"question": "What is the current score?"},
    )
    assert score_res.status_code == 200
    score_ans = score_res.json()["answer"]
    assert "18/1" in score_ans
    assert "1.0" in score_ans

    # Top scorer query
    top_res = await client.post(
        "/api/matches/ind-aus-t20/ask",
        json={"question": "Who is the top scorer?"},
    )
    assert top_res.status_code == 200
    top_ans = top_res.json()["answer"]
    assert "Y. Jaiswal" in top_ans
    assert "16" in top_ans

    # Top bowler query
    bowl_res = await client.post(
        "/api/matches/ind-aus-t20/ask",
        json={"question": "Who is the best bowler?"},
    )
    assert bowl_res.status_code == 200
    bowl_ans = bowl_res.json()["answer"]
    assert "M. Starc" in bowl_ans
    assert "1 wicket" in bowl_ans

    # Over 1 summary
    over_res = await client.post(
        "/api/matches/ind-aus-t20/ask",
        json={"question": "Give me the over 1 summary"},
    )
    assert over_res.status_code == 200
    assert "18 runs" in over_res.json()["answer"]

    # Out-of-scope refusals
    for oos_q in (
        "What is the weather forecast tomorrow?",
        "Who will win the World Cup next year?",
    ):
        oos_res = await client.post(
            "/api/matches/ind-aus-t20/ask",
            json={"question": oos_q},
        )
        assert oos_res.status_code == 200
        assert oos_res.json()["answer"] == OUT_OF_SCOPE_REFUSAL


@pytest.mark.asyncio
async def test_innings_summary_emits_three_grounded_highlights(
    live_env: dict[str, Any],
) -> None:
    ws_base = live_env["ws"]
    store = await get_store()

    # Shorten "csk-mi-night" to 1 over so 6 legal balls end innings 1 immediately.
    assert hasattr(store, "_db")
    await store._db().execute(  # type: ignore[union-attr]
        "UPDATE matches SET max_overs = 1 WHERE id = 'csk-mi-night'"
    )
    await store._db().commit()  # type: ignore[union-attr]

    # Deterministic 6-ball over: always a 4-run legal boundary -> 24/0 in 1.0 overs.
    class _FourRng:
        def choices(self, population: list[Any], weights: list[int], k: int = 1) -> list[Any]:
            return [population[4]]  # FOUR

    async with websockets.connect(f"{ws_base}/ws?matchId=csk-mi-night&since=0") as ws:
        await simulate_deliveries(
            store,
            "csk-mi-night",
            count=6,
            rng=_FourRng(),  # type: ignore[arg-type]
            hub=get_ws_hub(),
        )
        summary = await _recv_until_type(ws, "innings_summary", timeout=3.0)
        assert summary["match_id"] == "csk-mi-night"
        assert summary["innings"] == 1
        assert summary["total_runs"] == 24
        assert summary["wickets"] == 0
        assert summary["overs"] == "1.0"
        assert isinstance(summary["highlights"], list)
        assert len(summary["highlights"]) == 3
        assert "24/0" in summary["highlights"][0]
        assert "R. Gaikwad" in summary["highlights"][1]
        assert "24" in summary["highlights"][1]


@pytest.mark.asyncio
async def test_llm_hallucination_guardrail_rejects_invented_numbers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import match_analytics

    async def _fake_hallucinating_llm(
        _sys: str,
        _user: str,
        timeout: float = 3.5,
    ) -> str:
        return "Y. Jaiswal smashed 99 runs off 12 balls with a strike rate of 825.0!"

    monkeypatch.setattr(match_analytics, "has_llm_credentials", lambda: True)
    monkeypatch.setattr(match_analytics, "generate_llm_text", _fake_hallucinating_llm)

    facts = {"batter": "Y. Jaiswal", "runs": 16, "balls_faced": 4, "strike_rate": 400.0}
    det = "Top scorer is Y. Jaiswal with 16 run(s) off 4 ball(s) (SR: 400.0)."
    result = await match_analytics._maybe_phrase_with_llm("Who is top scorer?", facts, det)
    # Guardrail must reject the hallucinated numbers (99, 12, 825.0) and return det.
    assert result == det


@pytest.mark.asyncio
async def test_moderation_blocks_obfuscated_abuse_and_allows_banter() -> None:
    from moderation import moderate_chat_message

    allowed_ok, reason_ok = await moderate_chat_message("What a killer yorker, destroyed the stumps!")
    assert allowed_ok is True
    assert reason_ok is None

    for bad_msg in ("f*ck this umpire", "you are an @sshole", "chutiya bowler"):
        allowed, reason = await moderate_chat_message(bad_msg)
        assert allowed is False, f"Expected moderation block for: {bad_msg}"
        assert reason
