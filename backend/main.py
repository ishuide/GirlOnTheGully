from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os
from typing import Any

from fastapi import (
    APIRouter,
    Body,
    Depends,
    FastAPI,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from vercel.oidc.aio import get_vercel_oidc_token

from auth import create_access_token, hash_password, require_admin, verify_password
from config import is_demo_loop_disabled
from schemas import (
    AuthResponse,
    BallEvent,
    BallsResponse,
    HealthResponse,
    LoginRequest,
    MatchSummary,
    Scoreboard,
    SignupRequest,
    SimulateRequest,
    SimulateResponse,
    UserPublic,
)
from simulator import run_demo_simulator_loop, simulate_deliveries
from storage import DuplicateEmailError, close_store, get_store
from ws_hub import format_ball_ws_message, get_ws_hub, start_ws_hub, stop_ws_hub


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Note: In Vercel preview/production with AuroraStore, get_store() requires a
    # request-scoped Vercel OIDC token, so we only run the local background loop
    # outside serverless preview/production environments.
    await start_ws_hub()
    stop_event = asyncio.Event()
    demo_task: asyncio.Task[None] | None = None

    is_vercel_serverless = os.environ.get("VERCEL_ENV") in {"production", "preview"}
    if not is_vercel_serverless and not is_demo_loop_disabled():
        demo_task = asyncio.create_task(run_demo_simulator_loop(stop_event))

    try:
        yield
    finally:
        stop_event.set()
        if demo_task is not None:
            demo_task.cancel()
            try:
                await demo_task
            except asyncio.CancelledError:
                pass
        await stop_ws_hub()
        await close_store()


app = FastAPI(
    title="Krikbuzz Live API",
    description="FastAPI backend for Krikbuzz Live (GirlOnTheGully).",
    version="0.2.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_model_name() -> str:
    return os.environ.get("AI_SDK_DEFAULT_MODEL", "gateway:anthropic/claude-haiku-4.5")


def get_gateway_params() -> dict[str, Any]:
    return {"providerOptions": {"gateway": {"order": ["bedrock"]}}}


async def ensure_ai_gateway_auth() -> bool:
    if os.environ.get("AI_GATEWAY_API_KEY"):
        return True

    token = await get_vercel_oidc_token()
    if not token:
        return False

    os.environ["AI_GATEWAY_API_KEY"] = token
    return True


def _to_public_user(user: dict[str, Any]) -> UserPublic:
    return UserPublic(
        id=user["id"],
        email=user["email"],
        name=user["name"],
        role=user["role"],
    )


api_router = APIRouter()


@api_router.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    return HealthResponse(status="ok")


@api_router.post(
    "/auth/signup",
    response_model=AuthResponse,
    status_code=status.HTTP_201_CREATED,
)
async def signup(request: SignupRequest) -> AuthResponse:
    store = await get_store()
    password_hash = hash_password(request.password)
    try:
        # Server-enforced role: signup ALWAYS creates a "fan" account.
        user = await store.create_user(
            email=request.email,
            name=request.name,
            password_hash=password_hash,
            role="fan",
        )
    except DuplicateEmailError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        ) from exc

    token = create_access_token(user)
    return AuthResponse(token=token, user=_to_public_user(user))


@api_router.post("/auth/login", response_model=AuthResponse)
async def login(request: LoginRequest) -> AuthResponse:
    store = await get_store()
    user = await store.get_user_by_email(request.email)
    if user is None or not verify_password(request.password, user["password_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    token = create_access_token(user)
    return AuthResponse(token=token, user=_to_public_user(user))


@api_router.get("/matches", response_model=list[MatchSummary])
async def list_matches() -> list[MatchSummary]:
    store = await get_store()
    matches = await store.list_matches()
    return [MatchSummary(**match) for match in matches]


@api_router.get("/matches/{match_id}/balls", response_model=BallsResponse)
async def get_match_balls(
    match_id: str,
    since: int = Query(default=0, ge=-1),
) -> BallsResponse:
    store = await get_store()
    match = await store.get_match(match_id)
    if match is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found",
        )

    balls = await store.get_balls(match_id, since=since)
    return BallsResponse(balls=[BallEvent(**ball) for ball in balls])


@api_router.post("/matches/{match_id}/simulate", response_model=SimulateResponse)
async def simulate_match(
    match_id: str,
    request: SimulateRequest | None = Body(default=None),
    _admin: dict[str, Any] = Depends(require_admin),
) -> SimulateResponse:
    store = await get_store()
    count = request.resolved_count() if request is not None else 1
    try:
        emitted, scoreboard = await simulate_deliveries(store, match_id, count=count)
    except KeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Match '{match_id}' not found",
        ) from exc

    last_seq = emitted[-1]["seq"] if emitted else 0
    return SimulateResponse(
        match_id=match_id,
        emitted=[BallEvent(**ball) for ball in emitted],
        scoreboard=Scoreboard(**scoreboard),
        last_seq=last_seq,
    )


# Canonical `/api/*` mount for direct Uvicorn, reverse proxy, and test clients.
app.include_router(api_router, prefix="/api")
# Prefix-stripped alias for Vercel Services where `/api/*` is rewritten to `/*`.
app.include_router(api_router, include_in_schema=False)


async def _handle_match_websocket(
    websocket: WebSocket,
    match_id: str,
    since: int,
) -> None:
    await websocket.accept()
    store = await get_store()
    match = await store.get_match(match_id)
    if match is None:
        await websocket.close(code=1008, reason=f"Match '{match_id}' not found")
        return

    hub = get_ws_hub()
    await hub.start()

    # Subscribe BEFORE reading persisted balls so any ball published during the
    # replay query is buffered in `queue` rather than lost.
    sub_id, queue = hub.subscribe(match_id)
    try:
        highest_seq_sent = since
        historical_balls = await store.get_balls(match_id, since=since)
        for ball in historical_balls:
            ball_seq = int(ball["seq"])
            if ball_seq > highest_seq_sent:
                await websocket.send_json(format_ball_ws_message(ball))
                highest_seq_sent = ball_seq

        async def send_if_newer(msg: dict[str, Any]) -> None:
            nonlocal highest_seq_sent
            msg_seq = int(msg["seq"])
            if msg_seq <= highest_seq_sent:
                return

            # Gap guard: if a live message jumps ahead of expected next seq,
            # fill any missing balls from persistent storage in ascending order.
            expected_next = max(highest_seq_sent, 0) + 1
            if msg_seq > expected_next:
                query_since = max(highest_seq_sent, 0)
                missing_balls = await store.get_balls(match_id, since=query_since)
                for missing in missing_balls:
                    m_seq = int(missing["seq"])
                    if highest_seq_sent < m_seq < msg_seq:
                        await websocket.send_json(format_ball_ws_message(missing))
                        highest_seq_sent = m_seq

            if msg_seq > highest_seq_sent:
                await websocket.send_json(msg)
                highest_seq_sent = msg_seq

        async def sender_loop() -> None:
            while True:
                msg = await queue.get()
                await send_if_newer(msg)

        async def receiver_loop() -> None:
            while True:
                event = await websocket.receive()
                if event.get("type") == "websocket.disconnect":
                    return

        sender_task = asyncio.create_task(sender_loop())
        receiver_task = asyncio.create_task(receiver_loop())
        try:
            _done, pending = await asyncio.wait(
                {sender_task, receiver_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in pending:
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        except WebSocketDisconnect:
            pass
    except WebSocketDisconnect:
        pass
    finally:
        hub.unsubscribe(match_id, sub_id)


@app.websocket("/ws")
async def match_websocket(
    websocket: WebSocket,
    match_id: str = Query(..., alias="matchId"),
    since: int = Query(default=0, ge=-1),
) -> None:
    await _handle_match_websocket(websocket, match_id=match_id, since=since)


@app.websocket("/api/ws")
async def match_websocket_api_alias(
    websocket: WebSocket,
    match_id: str = Query(..., alias="matchId"),
    since: int = Query(default=0, ge=-1),
) -> None:
    await _handle_match_websocket(websocket, match_id=match_id, since=since)
