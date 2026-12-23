from __future__ import annotations

import asyncio
from pathlib import Path
from typing import AsyncIterator

import httpx
import pytest
import pytest_asyncio

from main import app
from storage import close_store, compute_scoreboard, get_store


@pytest_asyncio.fixture
async def client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[httpx.AsyncClient]:
    db_path = tmp_path / "test-krikbuzz.sqlite3"
    monkeypatch.setenv("STORE", "sqlite")
    monkeypatch.setenv("SQLITE_PATH", str(db_path))
    monkeypatch.setenv("JWT_SECRET", "test-only-jwt-secret-key-32-bytes-minimum")
    monkeypatch.setenv("ADMIN_EMAIL", "referee@krikbuzz.live")
    monkeypatch.setenv("ADMIN_PASSWORD", "super-secret-admin-pass")
    monkeypatch.setenv("ADMIN_NAME", "Chief Referee")
    monkeypatch.setenv("DISABLE_DEMO_LOOP", "1")

    await close_store()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    await close_store()


@pytest.mark.asyncio
async def test_health_endpoint(client: httpx.AsyncClient) -> None:
    res = await client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_signup_login_and_server_enforced_roles(client: httpx.AsyncClient) -> None:
    # Attempting to pass role="admin" on signup must be ignored; role is always "fan".
    signup_res = await client.post(
        "/api/auth/signup",
        json={
            "email": "FanOne@Example.com",
            "password": "fanpassword123",
            "name": "Aarav",
            "role": "admin",
        },
    )
    assert signup_res.status_code == 201
    signup_data = signup_res.json()
    assert isinstance(signup_data["token"], str) and len(signup_data["token"]) > 10
    assert signup_data["user"]["email"] == "fanone@example.com"
    assert signup_data["user"]["name"] == "Aarav"
    assert signup_data["user"]["role"] == "fan"
    assert "id" in signup_data["user"]

    # Duplicate email must fail with 409.
    dup_res = await client.post(
        "/api/auth/signup",
        json={
            "email": "fanone@example.com",
            "password": "fanpassword123",
            "name": "Aarav Duplicate",
        },
    )
    assert dup_res.status_code == 409

    # Login as fan succeeds.
    login_res = await client.post(
        "/api/auth/login",
        json={"email": "fanone@example.com", "password": "fanpassword123"},
    )
    assert login_res.status_code == 200
    assert login_res.json()["user"]["role"] == "fan"

    # Bad password fails with 401.
    bad_login = await client.post(
        "/api/auth/login",
        json={"email": "fanone@example.com", "password": "wrong-password"},
    )
    assert bad_login.status_code == 401

    # Seeded admin from env vars can log in with role="admin".
    admin_login = await client.post(
        "/api/auth/login",
        json={
            "email": "referee@krikbuzz.live",
            "password": "super-secret-admin-pass",
        },
    )
    assert admin_login.status_code == 200
    admin_data = admin_login.json()
    assert admin_data["user"]["role"] == "admin"
    assert admin_data["user"]["name"] == "Chief Referee"


@pytest.mark.asyncio
async def test_simulate_role_enforcement(client: httpx.AsyncClient) -> None:
    # 1. Unauthenticated -> 401
    unauth = await client.post("/api/matches/demo/simulate")
    assert unauth.status_code == 401

    # 2. Invalid Bearer token -> 401
    invalid = await client.post(
        "/api/matches/demo/simulate",
        headers={"Authorization": "Bearer not-a-valid-jwt"},
    )
    assert invalid.status_code == 401

    # 3. Authenticated fan -> 403
    fan_signup = await client.post(
        "/api/auth/signup",
        json={
            "email": "fan2@example.com",
            "password": "fanpassword123",
            "name": "Diya",
        },
    )
    fan_token = fan_signup.json()["token"]
    fan_sim = await client.post(
        "/api/matches/demo/simulate",
        headers={"Authorization": f"Bearer {fan_token}"},
    )
    assert fan_sim.status_code == 403

    # 4. Authenticated admin -> 200
    admin_login = await client.post(
        "/api/auth/login",
        json={
            "email": "referee@krikbuzz.live",
            "password": "super-secret-admin-pass",
        },
    )
    admin_token = admin_login.json()["token"]
    admin_sim = await client.post(
        "/api/matches/demo/simulate",
        json={"count": 3},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert admin_sim.status_code == 200
    payload = admin_sim.json()
    assert payload["match_id"] == "demo"
    assert [b["seq"] for b in payload["emitted"]] == [1, 2, 3]
    assert payload["last_seq"] == 3


@pytest.mark.asyncio
async def test_legal_ball_over_calculation_and_scoreboard(
    client: httpx.AsyncClient,
) -> None:
    store = await get_store()

    # Record 11 deliveries in match "ind-aus-t20":
    # 8 legal balls + 2 wides + 1 no-ball (with 4 off bat) -> 1.2 overs, 23 runs, 1 wicket.
    deliveries = [
        # (runs_off_bat, extra_runs, extra_type, is_legal, is_wicket)
        (0, 1, "wide", False, False),       # wide before first legal ball -> 0.0
        (4, 0, None, True, False),          # legal 1 -> 0.1
        (1, 0, None, True, False),          # legal 2 -> 0.2
        (4, 1, "no_ball", False, False),    # no-ball + 4 -> still 0.2 (5 runs)
        (0, 0, None, True, True),           # legal 3 (wicket) -> 0.3
        (2, 0, None, True, False),          # legal 4 -> 0.4
        (0, 1, "wide", False, False),       # wide -> still 0.4
        (1, 0, None, True, False),          # legal 5 -> 0.5
        (6, 0, None, True, False),          # legal 6 -> 1.0
        (0, 0, None, True, False),          # legal 7 -> 1.1
        (2, 0, None, True, False),          # legal 8 -> 1.2
    ]

    legal_so_far = 0
    for bat, extra, extra_type, is_legal, is_wicket in deliveries:
        over = (legal_so_far // 6) + 1
        ball_in_over = (legal_so_far % 6) + 1 if is_legal else (legal_so_far % 6)
        await store.append_ball(
            "ind-aus-t20",
            {
                "innings": 1,
                "over": over,
                "ball_in_over": ball_in_over,
                "runs": bat + extra,
                "runs_off_bat": bat,
                "extra_runs": extra,
                "extra_type": extra_type,
                "is_legal": is_legal,
                "is_wicket": is_wicket,
                "wicket_type": "bowled" if is_wicket else None,
                "batter": "Y. Jaiswal",
                "bowler": "M. Starc",
                "commentary": "Test delivery",
            },
        )
        if is_legal:
            legal_so_far += 1

    # Verify pure scoreboard helper on wide-only prefix (0 legal balls -> 0.0 overs, 0.0 RR).
    all_balls = await store.get_balls("ind-aus-t20", since=0)
    first_ball_sb = compute_scoreboard(all_balls[:1])
    assert first_ball_sb["overs"] == "0.0"
    assert first_ball_sb["runs"] == 1
    assert first_ball_sb["run_rate"] == 0.0

    # Verify via GET /api/matches.
    matches_res = await client.get("/api/matches")
    assert matches_res.status_code == 200
    matches = matches_res.json()
    match_ids = [m["id"] for m in matches]
    assert "demo" in match_ids
    assert len(matches) >= 2

    ind_aus = next(m for m in matches if m["id"] == "ind-aus-t20")
    sb = ind_aus["scoreboard"]
    assert sb["runs"] == 23
    assert sb["wickets"] == 1
    assert sb["legal_balls"] == 8
    assert sb["overs"] == "1.2"
    assert sb["run_rate"] == round(23 / (8 / 6.0), 2)
    assert ind_aus["last_seq"] == 11


@pytest.mark.asyncio
async def test_balls_since_seq_ordering_and_never_skips_seq_1(
    client: httpx.AsyncClient,
) -> None:
    admin_login = await client.post(
        "/api/auth/login",
        json={
            "email": "referee@krikbuzz.live",
            "password": "super-secret-admin-pass",
        },
    )
    admin_token = admin_login.json()["token"]

    sim_res = await client.post(
        "/api/matches/demo/simulate",
        json={"count": 6},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert sim_res.status_code == 200

    # Default (no since param) returns seq 1..6.
    default_res = await client.get("/api/matches/demo/balls")
    assert default_res.status_code == 200
    default_seqs = [b["seq"] for b in default_res.json()["balls"]]
    assert default_seqs == [1, 2, 3, 4, 5, 6]

    # since=0 and since=-1 both include seq=1.
    since_zero = await client.get("/api/matches/demo/balls?since=0")
    since_neg = await client.get("/api/matches/demo/balls?since=-1")
    assert [b["seq"] for b in since_zero.json()["balls"]] == [1, 2, 3, 4, 5, 6]
    assert [b["seq"] for b in since_neg.json()["balls"]] == [1, 2, 3, 4, 5, 6]

    # since=3 returns strictly seq > 3 in ascending order.
    since_three = await client.get("/api/matches/demo/balls?since=3")
    assert since_three.status_code == 200
    assert [b["seq"] for b in since_three.json()["balls"]] == [4, 5, 6]

    # since=6 returns empty list.
    since_six = await client.get("/api/matches/demo/balls?since=6")
    assert since_six.json() == {"balls": []}


@pytest.mark.asyncio
async def test_demo_background_simulator_emits_deliveries(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from simulator import run_demo_simulator_loop

    db_path = tmp_path / "test-demo-loop.sqlite3"
    monkeypatch.setenv("STORE", "sqlite")
    monkeypatch.setenv("SQLITE_PATH", str(db_path))
    monkeypatch.setenv("DEMO_SIM_INTERVAL_SECONDS", "0.05")
    monkeypatch.setenv("DISABLE_DEMO_LOOP", "0")

    await close_store()
    stop_event = asyncio.Event()
    task = asyncio.create_task(run_demo_simulator_loop(stop_event))
    try:
        await asyncio.sleep(0.22)
    finally:
        stop_event.set()
        await task

    store = await get_store()
    balls = await store.get_balls("demo", since=0)
    assert len(balls) >= 2
    seqs = [b["seq"] for b in balls]
    assert seqs == list(range(1, len(balls) + 1))
    await close_store()


@pytest.mark.asyncio
async def test_simulated_balls_include_additive_telemetry_fields(
    client: httpx.AsyncClient,
) -> None:
    admin_login = await client.post(
        "/api/auth/login",
        json={
            "email": "referee@krikbuzz.live",
            "password": "super-secret-admin-pass",
        },
    )
    admin_token = admin_login.json()["token"]
    sim_res = await client.post(
        "/api/matches/demo/simulate",
        json={"count": 8},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert sim_res.status_code == 200
    emitted = sim_res.json()["emitted"]
    assert len(emitted) == 8

    balls_res = await client.get("/api/matches/demo/balls?since=0")
    assert balls_res.status_code == 200
    fetched = balls_res.json()["balls"]
    assert len(fetched) == 8

    valid_types = {"Yorker", "Bouncer", "Good Length", "Slower One", "Full Toss"}
    for ball in emitted + fetched:
        assert isinstance(ball["speed_kmh"], (int, float))
        assert 118.0 <= float(ball["speed_kmh"]) <= 152.5
        assert ball["delivery_type"] in valid_types
        for coord in ("bounce_x", "bounce_z", "target_x", "target_z"):
            assert isinstance(ball[coord], (int, float))
        assert ball["is_boundary"] is (int(ball["runs_off_bat"]) >= 4)

    # Regression check: ensure no UTF-8 mojibake remains in simulator templates.
    from simulator import DELIVERY_OUTCOMES

    for outcome in DELIVERY_OUTCOMES:
        commentary_tmpl = outcome[-1]
        assert "â" not in commentary_tmpl and "Ã" not in commentary_tmpl
