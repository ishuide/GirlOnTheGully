from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os
from typing import Any

from fastapi import APIRouter, Body, Depends, FastAPI, HTTPException, Query, status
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


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Note: In Vercel preview/production with AuroraStore, get_store() requires a
    # request-scoped Vercel OIDC token, so we only run the local background loop
    # outside serverless preview/production environments.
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
