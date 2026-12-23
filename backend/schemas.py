from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


class UserPublic(BaseModel):
    id: str
    email: str
    name: str
    role: Literal["fan", "admin"]


class SignupRequest(BaseModel):
    # Ignore any client-supplied extra fields such as `role`.
    model_config = ConfigDict(extra="ignore")

    email: str
    password: str = Field(min_length=6, max_length=128)
    name: str = Field(min_length=1, max_length=80)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        normalized = value.strip().lower()
        if "@" not in normalized or "." not in normalized.split("@", 1)[-1]:
            raise ValueError("Invalid email address")
        return normalized

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Name cannot be blank")
        return cleaned


class LoginRequest(BaseModel):
    email: str
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return value.strip().lower()


class AuthResponse(BaseModel):
    token: str
    user: UserPublic


class Scoreboard(BaseModel):
    innings: int
    runs: int
    wickets: int
    legal_balls: int
    overs: str
    run_rate: float
    target: int | None = None


class MatchSummary(BaseModel):
    id: str
    title: str
    team_a: str
    team_b: str
    batting_team: str
    bowling_team: str
    venue: str
    status: str
    max_overs: int
    last_seq: int
    scoreboard: Scoreboard
    created_at: str
    updated_at: str


class BallEvent(BaseModel):
    id: str
    match_id: str
    seq: int
    innings: int
    over: int
    ball_in_over: int
    runs: int
    runs_off_bat: int
    extra_runs: int
    extra_type: str | None = None
    is_legal: bool
    is_wicket: bool
    wicket_type: str | None = None
    batter: str
    bowler: str
    commentary: str
    created_at: str
    speed_kmh: float | None = None
    delivery_type: str | None = None
    bounce_x: float | None = None
    bounce_z: float | None = None
    target_x: float | None = None
    target_z: float | None = None
    is_boundary: bool | None = None


class BallsResponse(BaseModel):
    balls: list[BallEvent]


class SimulateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    count: int | None = Field(default=None, ge=1, le=60)
    balls: int | None = Field(default=None, ge=1, le=60)

    def resolved_count(self) -> int:
        if self.count is not None:
            return self.count
        if self.balls is not None:
            return self.balls
        return 1


class SimulateResponse(BaseModel):
    match_id: str
    emitted: list[BallEvent]
    scoreboard: Scoreboard
    last_seq: int


PredictionBucket = Literal["0-5", "6-10", "11+"]


class PredictionRequest(BaseModel):
    innings: int = Field(ge=1)
    over: int = Field(ge=1)
    bucket: PredictionBucket


class PredictionResponse(BaseModel):
    id: str
    match_id: str
    user_id: str
    innings: int
    over: int
    bucket: PredictionBucket
    actual_runs: int | None = None
    points: int | None = None
    scored_at: str | None = None
    created_at: str


class LeaderboardEntry(BaseModel):
    rank: int
    user_id: str
    name: str
    total_points: int
    exact_hits: int
    adjacent_hits: int
    predictions_count: int
    scored_count: int


class LeaderboardResponse(BaseModel):
    match_id: str
    leaderboard: list[LeaderboardEntry]


class ChatPostRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)

    @field_validator("text")
    @classmethod
    def validate_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Message text cannot be blank")
        return cleaned


class ChatMessageOut(BaseModel):
    id: str
    match_id: str
    user_id: str
    user_name: str
    text: str
    created_at: str


class ChatHistoryResponse(BaseModel):
    messages: list[ChatMessageOut]


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=500)

    @field_validator("question")
    @classmethod
    def validate_question(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Question cannot be blank")
        return cleaned


class AskResponse(BaseModel):
    answer: str
