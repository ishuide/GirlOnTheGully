from __future__ import annotations

import asyncio
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiosqlite
import asyncpg
import boto3
from vercel.oidc import decode_oidc_payload
from vercel.oidc.aio import get_vercel_oidc_token

from config import get_admin_seed_config

UserRecord = dict[str, Any]
MatchRecord = dict[str, Any]
BallRecord = dict[str, Any]


SEED_MATCHES: list[dict[str, Any]] = [
    {
        "id": "demo",
        "title": "Mumbai Floodlights vs Bengaluru Strikers",
        "team_a": "MUM",
        "team_b": "BLR",
        "venue": "Wankhede Night Arena",
        "status": "live",
        "max_overs": 20,
    },
    {
        "id": "ind-aus-t20",
        "title": "India vs Australia — Night T20",
        "team_a": "IND",
        "team_b": "AUS",
        "venue": "Eden Gardens, Kolkata",
        "status": "live",
        "max_overs": 20,
    },
    {
        "id": "csk-mi-night",
        "title": "Chennai Kings vs Mumbai Titans",
        "team_a": "CSK",
        "team_b": "MI",
        "venue": "MA Chidambaram Stadium",
        "status": "upcoming",
        "max_overs": 20,
    },
]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _new_id() -> str:
    return uuid.uuid4().hex


def _serialize_timestamp(value: Any) -> str:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()

    return str(value)


def _store_kind() -> str:
    store = os.environ.get("STORE", "").lower()

    if store in {"aurora", "sqlite"}:
        return store

    if (
        os.environ.get("VERCEL_ENV") in {"production", "preview"}
        and os.environ.get("PGHOST", "").strip()
    ):
        return "aurora"

    return "sqlite"


def compute_scoreboard(
    balls: list[BallRecord],
    innings: int | None = None,
    target: int | None = None,
) -> dict[str, Any]:
    """Deterministically compute scoreboard metrics from stored balls.

    Only legal deliveries (where ``is_legal`` is True, i.e. excluding wides and
    no-balls) increment the legal ball count and overs display (e.g. ``"1.2"``
    for 1 completed over and 2 legal deliveries).
    """
    if not balls:
        return {
            "innings": innings if innings is not None else 1,
            "runs": 0,
            "wickets": 0,
            "legal_balls": 0,
            "overs": "0.0",
            "run_rate": 0.0,
            "target": target,
        }

    active_innings = innings if innings is not None else int(balls[-1]["innings"])
    innings_balls = [b for b in balls if int(b["innings"]) == active_innings]

    runs = sum(int(b["runs"]) for b in innings_balls)
    wickets = sum(1 for b in innings_balls if bool(b["is_wicket"]))
    legal_balls = sum(
        1
        for b in innings_balls
        if bool(b["is_legal"])
        and b.get("extra_type") not in {"wide", "no_ball"}
    )

    completed_overs, balls_in_over = divmod(legal_balls, 6)
    overs = f"{completed_overs}.{balls_in_over}"
    run_rate = round(runs / (legal_balls / 6.0), 2) if legal_balls > 0 else 0.0

    computed_target = target
    if computed_target is None and active_innings % 2 == 0:
        prev_innings = active_innings - 1
        prev_balls = [b for b in balls if int(b["innings"]) == prev_innings]
        if prev_balls:
            computed_target = sum(int(b["runs"]) for b in prev_balls) + 1

    return {
        "innings": active_innings,
        "runs": runs,
        "wickets": wickets,
        "legal_balls": legal_balls,
        "overs": overs,
        "run_rate": run_rate,
        "target": computed_target,
    }


def _normalize_ball_row(row: Any) -> BallRecord:
    record = dict(row)
    record["seq"] = int(record["seq"])
    record["innings"] = int(record["innings"])
    record["over"] = int(record["over"])
    record["ball_in_over"] = int(record["ball_in_over"])
    record["runs"] = int(record["runs"])
    record["runs_off_bat"] = int(record["runs_off_bat"])
    record["extra_runs"] = int(record["extra_runs"])
    record["is_legal"] = bool(record["is_legal"])
    record["is_wicket"] = bool(record["is_wicket"])
    record["created_at"] = _serialize_timestamp(record["created_at"])

    speed_kmh = record.get("speed_kmh")
    record["speed_kmh"] = float(speed_kmh) if speed_kmh is not None else None
    delivery_type = record.get("delivery_type")
    record["delivery_type"] = str(delivery_type) if delivery_type is not None else None
    bounce_x = record.get("bounce_x")
    record["bounce_x"] = float(bounce_x) if bounce_x is not None else None
    bounce_z = record.get("bounce_z")
    record["bounce_z"] = float(bounce_z) if bounce_z is not None else None
    target_x = record.get("target_x")
    record["target_x"] = float(target_x) if target_x is not None else None
    target_z = record.get("target_z")
    record["target_z"] = float(target_z) if target_z is not None else None
    is_boundary = record.get("is_boundary")
    record["is_boundary"] = bool(is_boundary) if is_boundary is not None else None
    return record


def _build_match_summary(
    match_row: dict[str, Any],
    balls: list[BallRecord],
) -> MatchRecord:
    scoreboard = compute_scoreboard(balls)
    active_innings = scoreboard["innings"]
    if active_innings % 2 == 1:
        batting_team = match_row["team_a"]
        bowling_team = match_row["team_b"]
    else:
        batting_team = match_row["team_b"]
        bowling_team = match_row["team_a"]

    last_seq = int(balls[-1]["seq"]) if balls else 0

    return {
        "id": match_row["id"],
        "title": match_row["title"],
        "team_a": match_row["team_a"],
        "team_b": match_row["team_b"],
        "batting_team": batting_team,
        "bowling_team": bowling_team,
        "venue": match_row["venue"],
        "status": match_row["status"],
        "max_overs": int(match_row["max_overs"]),
        "last_seq": last_seq,
        "scoreboard": scoreboard,
        "created_at": _serialize_timestamp(match_row["created_at"]),
        "updated_at": _serialize_timestamp(match_row["updated_at"]),
    }


class DuplicateEmailError(Exception):
    pass


class DuplicatePredictionError(Exception):
    pass


class SQLiteStore:
    def __init__(self) -> None:
        if os.environ.get("VERCEL"):
            default_path = Path("/tmp") / "krikbuzz-live.sqlite3"
        else:
            default_path = Path(__file__).resolve().parent / ".data" / "krikbuzz-live.sqlite3"
        env_path = os.environ.get("SQLITE_PATH", "").strip()
        self.path = Path(env_path) if env_path else default_path
        self.connection: aiosqlite.Connection | None = None
        self._write_lock = asyncio.Lock()

    async def init(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = await aiosqlite.connect(self.path)
        self.connection.row_factory = aiosqlite.Row

        await self.connection.execute("PRAGMA journal_mode=WAL")
        await self.connection.execute("PRAGMA foreign_keys=ON")

        await self.connection.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'fan',
                created_at TEXT NOT NULL
            )
            """
        )
        await self.connection.execute(
            """
            CREATE TABLE IF NOT EXISTS matches (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                team_a TEXT NOT NULL,
                team_b TEXT NOT NULL,
                venue TEXT NOT NULL,
                status TEXT NOT NULL,
                max_overs INTEGER NOT NULL DEFAULT 20,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        await self.connection.execute(
            """
            CREATE TABLE IF NOT EXISTS balls (
                id TEXT PRIMARY KEY,
                match_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                innings INTEGER NOT NULL,
                over INTEGER NOT NULL,
                ball_in_over INTEGER NOT NULL,
                runs INTEGER NOT NULL,
                runs_off_bat INTEGER NOT NULL,
                extra_runs INTEGER NOT NULL,
                extra_type TEXT,
                is_legal INTEGER NOT NULL,
                is_wicket INTEGER NOT NULL,
                wicket_type TEXT,
                batter TEXT NOT NULL,
                bowler TEXT NOT NULL,
                commentary TEXT NOT NULL,
                created_at TEXT NOT NULL,
                speed_kmh REAL,
                delivery_type TEXT,
                bounce_x REAL,
                bounce_z REAL,
                target_x REAL,
                target_z REAL,
                is_boundary INTEGER,
                UNIQUE(match_id, seq)
            )
            """
        )
        # Idempotent migration for existing SQLite databases created before telemetry fields.
        pragma_cursor = await self.connection.execute("PRAGMA table_info(balls)")
        existing_cols = {str(col["name"]) for col in await pragma_cursor.fetchall()}
        sqlite_telemetry_cols = [
            ("speed_kmh", "REAL"),
            ("delivery_type", "TEXT"),
            ("bounce_x", "REAL"),
            ("bounce_z", "REAL"),
            ("target_x", "REAL"),
            ("target_z", "REAL"),
            ("is_boundary", "INTEGER"),
        ]
        for col_name, col_type in sqlite_telemetry_cols:
            if col_name not in existing_cols:
                await self.connection.execute(
                    f"ALTER TABLE balls ADD COLUMN {col_name} {col_type}"
                )
        await self.connection.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_balls_match_seq
            ON balls (match_id, seq)
            """
        )
        await self.connection.execute(
            """
            CREATE TABLE IF NOT EXISTS predictions (
                id TEXT PRIMARY KEY,
                match_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                innings INTEGER NOT NULL,
                over INTEGER NOT NULL,
                bucket TEXT NOT NULL,
                actual_runs INTEGER,
                points INTEGER,
                scored_at TEXT,
                created_at TEXT NOT NULL,
                UNIQUE(match_id, user_id, innings, over)
            )
            """
        )
        await self.connection.execute(
            """
            CREATE TABLE IF NOT EXISTS chat_messages (
                id TEXT PRIMARY KEY,
                match_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                user_name TEXT NOT NULL,
                text TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        await self.connection.commit()
        await self._seed_defaults()

    def _db(self) -> aiosqlite.Connection:
        if self.connection is None:
            raise RuntimeError("SQLite store has not been initialized")
        return self.connection

    async def close(self) -> None:
        if self.connection is not None:
            await self.connection.close()
            self.connection = None

    async def _seed_defaults(self) -> None:
        now = _now()
        db = self._db()
        for match in SEED_MATCHES:
            await db.execute(
                """
                INSERT OR IGNORE INTO matches (
                    id, title, team_a, team_b, venue, status, max_overs, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    match["id"],
                    match["title"],
                    match["team_a"],
                    match["team_b"],
                    match["venue"],
                    match["status"],
                    match["max_overs"],
                    now,
                    now,
                ),
            )
        await db.commit()

        admin_cfg = get_admin_seed_config()
        if admin_cfg is not None:
            from auth import hash_password

            email, password, name = admin_cfg
            await self.ensure_seeded_admin(email, hash_password(password), name)

    async def create_user(
        self,
        email: str,
        name: str,
        password_hash: str,
        role: str = "fan",
    ) -> UserRecord:
        user_id = _new_id()
        now = _now()
        normalized_email = email.strip().lower()
        async with self._write_lock:
            try:
                await self._db().execute(
                    """
                    INSERT INTO users (id, email, name, password_hash, role, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (user_id, normalized_email, name, password_hash, role, now),
                )
                await self._db().commit()
            except sqlite3.IntegrityError as exc:
                raise DuplicateEmailError("Email already registered") from exc

        return {
            "id": user_id,
            "email": normalized_email,
            "name": name,
            "password_hash": password_hash,
            "role": role,
            "created_at": now,
        }

    async def ensure_seeded_admin(
        self,
        email: str,
        password_hash: str,
        name: str,
    ) -> UserRecord:
        normalized_email = email.strip().lower()
        existing = await self.get_user_by_email(normalized_email)
        if existing is not None:
            async with self._write_lock:
                await self._db().execute(
                    """
                    UPDATE users
                    SET role = 'admin', name = ?, password_hash = ?
                    WHERE id = ?
                    """,
                    (name, password_hash, existing["id"]),
                )
                await self._db().commit()
            updated = await self.get_user_by_id(existing["id"])
            assert updated is not None
            return updated

        return await self.create_user(
            email=normalized_email,
            name=name,
            password_hash=password_hash,
            role="admin",
        )

    async def get_user_by_email(self, email: str) -> UserRecord | None:
        cursor = await self._db().execute(
            """
            SELECT id, email, name, password_hash, role, created_at
            FROM users
            WHERE email = ?
            """,
            (email.strip().lower(),),
        )
        row = await cursor.fetchone()
        return dict(row) if row is not None else None

    async def get_user_by_id(self, user_id: str) -> UserRecord | None:
        cursor = await self._db().execute(
            """
            SELECT id, email, name, password_hash, role, created_at
            FROM users
            WHERE id = ?
            """,
            (user_id,),
        )
        row = await cursor.fetchone()
        return dict(row) if row is not None else None

    async def list_matches(self) -> list[MatchRecord]:
        cursor = await self._db().execute(
            """
            SELECT id, title, team_a, team_b, venue, status, max_overs, created_at, updated_at
            FROM matches
            ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at ASC
            """
        )
        rows = await cursor.fetchall()
        results: list[MatchRecord] = []
        for row in rows:
            match_dict = dict(row)
            balls = await self.get_balls(match_dict["id"], since=0)
            results.append(_build_match_summary(match_dict, balls))
        return results

    async def get_match(self, match_id: str) -> MatchRecord | None:
        cursor = await self._db().execute(
            """
            SELECT id, title, team_a, team_b, venue, status, max_overs, created_at, updated_at
            FROM matches
            WHERE id = ?
            """,
            (match_id,),
        )
        row = await cursor.fetchone()
        if row is None:
            return None
        balls = await self.get_balls(match_id, since=0)
        return _build_match_summary(dict(row), balls)

    async def update_match_status(self, match_id: str, status_value: str) -> None:
        async with self._write_lock:
            await self._db().execute(
                "UPDATE matches SET status = ?, updated_at = ? WHERE id = ?",
                (status_value, _now(), match_id),
            )
            await self._db().commit()

    async def get_balls(self, match_id: str, since: int = 0) -> list[BallRecord]:
        cursor = await self._db().execute(
            """
            SELECT id, match_id, seq, innings, over, ball_in_over,
                   runs, runs_off_bat, extra_runs, extra_type,
                   is_legal, is_wicket, wicket_type,
                   batter, bowler, commentary, created_at,
                   speed_kmh, delivery_type, bounce_x, bounce_z,
                   target_x, target_z, is_boundary
            FROM balls
            WHERE match_id = ? AND seq > ?
            ORDER BY seq ASC
            """,
            (match_id, since),
        )
        rows = await cursor.fetchall()
        return [_normalize_ball_row(row) for row in rows]

    async def append_ball(
        self,
        match_id: str,
        ball_data: dict[str, Any],
    ) -> BallRecord:
        ball_id = _new_id()
        now = _now()
        speed_kmh = (
            float(ball_data["speed_kmh"])
            if ball_data.get("speed_kmh") is not None
            else None
        )
        delivery_type = (
            str(ball_data["delivery_type"])
            if ball_data.get("delivery_type") is not None
            else None
        )
        bounce_x = (
            float(ball_data["bounce_x"])
            if ball_data.get("bounce_x") is not None
            else None
        )
        bounce_z = (
            float(ball_data["bounce_z"])
            if ball_data.get("bounce_z") is not None
            else None
        )
        target_x = (
            float(ball_data["target_x"])
            if ball_data.get("target_x") is not None
            else None
        )
        target_z = (
            float(ball_data["target_z"])
            if ball_data.get("target_z") is not None
            else None
        )
        is_boundary_raw = ball_data.get("is_boundary")
        is_boundary_bool = bool(is_boundary_raw) if is_boundary_raw is not None else None
        is_boundary_int = None if is_boundary_bool is None else (1 if is_boundary_bool else 0)

        async with self._write_lock:
            db = self._db()
            cursor = await db.execute(
                "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM balls WHERE match_id = ?",
                (match_id,),
            )
            row = await cursor.fetchone()
            next_seq = int(row["max_seq"]) + 1 if row is not None else 1

            await db.execute(
                """
                INSERT INTO balls (
                    id, match_id, seq, innings, over, ball_in_over,
                    runs, runs_off_bat, extra_runs, extra_type,
                    is_legal, is_wicket, wicket_type,
                    batter, bowler, commentary, created_at,
                    speed_kmh, delivery_type, bounce_x, bounce_z,
                    target_x, target_z, is_boundary
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ball_id,
                    match_id,
                    next_seq,
                    int(ball_data["innings"]),
                    int(ball_data["over"]),
                    int(ball_data["ball_in_over"]),
                    int(ball_data["runs"]),
                    int(ball_data["runs_off_bat"]),
                    int(ball_data["extra_runs"]),
                    ball_data.get("extra_type"),
                    1 if ball_data["is_legal"] else 0,
                    1 if ball_data["is_wicket"] else 0,
                    ball_data.get("wicket_type"),
                    ball_data["batter"],
                    ball_data["bowler"],
                    ball_data["commentary"],
                    now,
                    speed_kmh,
                    delivery_type,
                    bounce_x,
                    bounce_z,
                    target_x,
                    target_z,
                    is_boundary_int,
                ),
            )
            await db.execute(
                "UPDATE matches SET status = 'live', updated_at = ? WHERE id = ?",
                (now, match_id),
            )
            await db.commit()

        return {
            "id": ball_id,
            "match_id": match_id,
            "seq": next_seq,
            "innings": int(ball_data["innings"]),
            "over": int(ball_data["over"]),
            "ball_in_over": int(ball_data["ball_in_over"]),
            "runs": int(ball_data["runs"]),
            "runs_off_bat": int(ball_data["runs_off_bat"]),
            "extra_runs": int(ball_data["extra_runs"]),
            "extra_type": ball_data.get("extra_type"),
            "is_legal": bool(ball_data["is_legal"]),
            "is_wicket": bool(ball_data["is_wicket"]),
            "wicket_type": ball_data.get("wicket_type"),
            "batter": ball_data["batter"],
            "bowler": ball_data["bowler"],
            "commentary": ball_data["commentary"],
            "created_at": now,
            "speed_kmh": speed_kmh,
            "delivery_type": delivery_type,
            "bounce_x": bounce_x,
            "bounce_z": bounce_z,
            "target_x": target_x,
            "target_z": target_z,
            "is_boundary": is_boundary_bool,
        }

    async def update_ball_commentary(
        self,
        match_id: str,
        seq: int,
        commentary: str,
    ) -> None:
        async with self._write_lock:
            await self._db().execute(
                "UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?",
                (commentary, match_id, seq),
            )
            await self._db().commit()

    async def create_prediction(
        self,
        match_id: str,
        user_id: str,
        innings: int,
        over: int,
        bucket: str,
    ) -> dict[str, Any]:
        prediction_id = _new_id()
        now = _now()
        async with self._write_lock:
            try:
                await self._db().execute(
                    """
                    INSERT INTO predictions (
                        id, match_id, user_id, innings, over, bucket,
                        actual_runs, points, scored_at, created_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)
                    """,
                    (prediction_id, match_id, user_id, innings, over, bucket, now),
                )
                await self._db().commit()
            except sqlite3.IntegrityError as exc:
                raise DuplicatePredictionError(
                    "You have already predicted this over"
                ) from exc

        return {
            "id": prediction_id,
            "match_id": match_id,
            "user_id": user_id,
            "innings": innings,
            "over": over,
            "bucket": bucket,
            "actual_runs": None,
            "points": None,
            "scored_at": None,
            "created_at": now,
        }

    async def score_predictions_for_over(
        self,
        match_id: str,
        innings: int,
        over: int,
        actual_runs: int,
    ) -> list[dict[str, Any]]:
        from predictions import bucket_for_runs, score_prediction_bucket

        actual_bucket = bucket_for_runs(actual_runs)
        now = _now()
        scored: list[dict[str, Any]] = []

        async with self._write_lock:
            db = self._db()
            cursor = await db.execute(
                """
                SELECT id, match_id, user_id, innings, over, bucket, created_at
                FROM predictions
                WHERE match_id = ? AND innings = ? AND over = ? AND scored_at IS NULL
                """,
                (match_id, innings, over),
            )
            rows = await cursor.fetchall()
            for row in rows:
                pred = dict(row)
                points = score_prediction_bucket(pred["bucket"], actual_bucket)
                await db.execute(
                    """
                    UPDATE predictions
                    SET actual_runs = ?, points = ?, scored_at = ?
                    WHERE id = ?
                    """,
                    (actual_runs, points, now, pred["id"]),
                )
                pred["actual_runs"] = actual_runs
                pred["points"] = points
                pred["scored_at"] = now
                scored.append(pred)
            if rows:
                await db.commit()

        return scored

    async def get_leaderboard(self, match_id: str) -> list[dict[str, Any]]:
        cursor = await self._db().execute(
            """
            SELECT
                p.user_id,
                u.name,
                COALESCE(SUM(p.points), 0) AS total_points,
                COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exact_hits,
                COALESCE(SUM(CASE WHEN p.points = 3 THEN 1 ELSE 0 END), 0) AS adjacent_hits,
                COUNT(p.id) AS predictions_count,
                COUNT(p.scored_at) AS scored_count
            FROM predictions p
            JOIN users u ON u.id = p.user_id
            WHERE p.match_id = ?
            GROUP BY p.user_id, u.name
            ORDER BY total_points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC
            """,
            (match_id,),
        )
        rows = await cursor.fetchall()
        results: list[dict[str, Any]] = []
        for rank, row in enumerate(rows, start=1):
            results.append(
                {
                    "rank": rank,
                    "user_id": row["user_id"],
                    "name": row["name"],
                    "total_points": int(row["total_points"]),
                    "exact_hits": int(row["exact_hits"]),
                    "adjacent_hits": int(row["adjacent_hits"]),
                    "predictions_count": int(row["predictions_count"]),
                    "scored_count": int(row["scored_count"]),
                }
            )
        return results

    async def create_chat_message(
        self,
        match_id: str,
        user_id: str,
        user_name: str,
        text: str,
    ) -> dict[str, Any]:
        msg_id = _new_id()
        now = _now()
        async with self._write_lock:
            await self._db().execute(
                """
                INSERT INTO chat_messages (id, match_id, user_id, user_name, text, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (msg_id, match_id, user_id, user_name, text, now),
            )
            await self._db().commit()
        return {
            "id": msg_id,
            "match_id": match_id,
            "user_id": user_id,
            "user_name": user_name,
            "text": text,
            "created_at": now,
        }

    async def list_chat_messages(
        self,
        match_id: str,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        cursor = await self._db().execute(
            """
            SELECT id, match_id, user_id, user_name, text, created_at
            FROM chat_messages
            WHERE match_id = ?
            ORDER BY created_at DESC, rowid DESC
            LIMIT ?
            """,
            (match_id, limit),
        )
        rows = await cursor.fetchall()
        messages = [dict(row) for row in rows]
        messages.reverse()
        return messages


class AuroraStore:
    def __init__(self) -> None:
        self.pool: asyncpg.Pool | None = None
        self._write_lock = asyncio.Lock()

    async def init(self) -> None:
        self.pool = await asyncpg.create_pool(
            host=os.environ["PGHOST"],
            port=5432,
            user=os.environ.get("PGUSER", "postgres"),
            password=await self._generate_auth_token(),
            database=os.environ.get("PGDATABASE", "postgres"),
            ssl="require",
            min_size=0,
            max_size=int(os.environ.get("PGPOOL_MAX_SIZE", "4")),
        )

        async with self._pool().acquire() as connection:
            await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id VARCHAR(64) PRIMARY KEY,
                    email VARCHAR(255) UNIQUE NOT NULL,
                    name VARCHAR(128) NOT NULL,
                    password_hash TEXT NOT NULL,
                    role VARCHAR(32) NOT NULL DEFAULT 'fan',
                    created_at TIMESTAMPTZ NOT NULL
                )
                """
            )
            await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS matches (
                    id VARCHAR(64) PRIMARY KEY,
                    title TEXT NOT NULL,
                    team_a VARCHAR(32) NOT NULL,
                    team_b VARCHAR(32) NOT NULL,
                    venue TEXT NOT NULL,
                    status VARCHAR(32) NOT NULL,
                    max_overs INTEGER NOT NULL DEFAULT 20,
                    created_at TIMESTAMPTZ NOT NULL,
                    updated_at TIMESTAMPTZ NOT NULL
                )
                """
            )
            await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS balls (
                    id VARCHAR(64) PRIMARY KEY,
                    match_id VARCHAR(64) NOT NULL,
                    seq INTEGER NOT NULL,
                    innings INTEGER NOT NULL,
                    over INTEGER NOT NULL,
                    ball_in_over INTEGER NOT NULL,
                    runs INTEGER NOT NULL,
                    runs_off_bat INTEGER NOT NULL,
                    extra_runs INTEGER NOT NULL,
                    extra_type VARCHAR(32),
                    is_legal BOOLEAN NOT NULL,
                    is_wicket BOOLEAN NOT NULL,
                    wicket_type VARCHAR(32),
                    batter VARCHAR(128) NOT NULL,
                    bowler VARCHAR(128) NOT NULL,
                    commentary TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL,
                    speed_kmh DOUBLE PRECISION,
                    delivery_type VARCHAR(64),
                    bounce_x DOUBLE PRECISION,
                    bounce_z DOUBLE PRECISION,
                    target_x DOUBLE PRECISION,
                    target_z DOUBLE PRECISION,
                    is_boundary BOOLEAN,
                    UNIQUE(match_id, seq)
                )
                """
            )
            for col_name, col_type in [
                ("speed_kmh", "DOUBLE PRECISION"),
                ("delivery_type", "VARCHAR(64)"),
                ("bounce_x", "DOUBLE PRECISION"),
                ("bounce_z", "DOUBLE PRECISION"),
                ("target_x", "DOUBLE PRECISION"),
                ("target_z", "DOUBLE PRECISION"),
                ("is_boundary", "BOOLEAN"),
            ]:
                await connection.execute(
                    f"ALTER TABLE balls ADD COLUMN IF NOT EXISTS {col_name} {col_type}"
                )
            await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS predictions (
                    id VARCHAR(64) PRIMARY KEY,
                    match_id VARCHAR(64) NOT NULL,
                    user_id VARCHAR(64) NOT NULL,
                    innings INTEGER NOT NULL,
                    over INTEGER NOT NULL,
                    bucket VARCHAR(16) NOT NULL,
                    actual_runs INTEGER,
                    points INTEGER,
                    scored_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL,
                    UNIQUE(match_id, user_id, innings, over)
                )
                """
            )
            await connection.execute(
                """
                CREATE TABLE IF NOT EXISTS chat_messages (
                    id VARCHAR(64) PRIMARY KEY,
                    match_id VARCHAR(64) NOT NULL,
                    user_id VARCHAR(64) NOT NULL,
                    user_name VARCHAR(128) NOT NULL,
                    text TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL
                )
                """
            )

        await self._seed_defaults()

    def _pool(self) -> asyncpg.Pool:
        if self.pool is None:
            raise RuntimeError("Aurora store has not been initialized")
        return self.pool

    async def close(self) -> None:
        if self.pool is not None:
            await self.pool.close()
            self.pool = None

    async def _get_aws_credentials(self) -> dict[str, Any]:
        token = await get_vercel_oidc_token()
        payload = decode_oidc_payload(token)
        project_id = payload.get("project_id")

        def assume_role() -> dict[str, Any]:
            sts = boto3.client("sts", region_name=os.environ["AWS_REGION"])
            response = sts.assume_role_with_web_identity(
                RoleArn=os.environ["AWS_ROLE_ARN"],
                RoleSessionName=f"aurora-fastapi-{project_id or 'session'}",
                WebIdentityToken=token,
            )
            return response["Credentials"]

        return await asyncio.to_thread(assume_role)

    async def _generate_auth_token(self) -> str:
        credentials = await self._get_aws_credentials()

        def generate_token() -> str:
            client = boto3.client(
                "rds",
                region_name=os.environ["AWS_REGION"],
                aws_access_key_id=credentials["AccessKeyId"],
                aws_secret_access_key=credentials["SecretAccessKey"],
                aws_session_token=credentials["SessionToken"],
            )
            return client.generate_db_auth_token(
                DBHostname=os.environ["PGHOST"],
                Port=5432,
                DBUsername=os.environ.get("PGUSER", "postgres"),
            )

        return await asyncio.to_thread(generate_token)

    async def _seed_defaults(self) -> None:
        now = datetime.now(timezone.utc)
        async with self._pool().acquire() as connection:
            for match in SEED_MATCHES:
                await connection.execute(
                    """
                    INSERT INTO matches (
                        id, title, team_a, team_b, venue, status, max_overs, created_at, updated_at
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    match["id"],
                    match["title"],
                    match["team_a"],
                    match["team_b"],
                    match["venue"],
                    match["status"],
                    match["max_overs"],
                    now,
                    now,
                )

        admin_cfg = get_admin_seed_config()
        if admin_cfg is not None:
            from auth import hash_password

            email, password, name = admin_cfg
            await self.ensure_seeded_admin(email, hash_password(password), name)

    async def create_user(
        self,
        email: str,
        name: str,
        password_hash: str,
        role: str = "fan",
    ) -> UserRecord:
        user_id = _new_id()
        now = datetime.now(timezone.utc)
        normalized_email = email.strip().lower()
        async with self._pool().acquire() as connection:
            try:
                await connection.execute(
                    """
                    INSERT INTO users (id, email, name, password_hash, role, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6)
                    """,
                    user_id,
                    normalized_email,
                    name,
                    password_hash,
                    role,
                    now,
                )
            except asyncpg.UniqueViolationError as exc:
                raise DuplicateEmailError("Email already registered") from exc

        return {
            "id": user_id,
            "email": normalized_email,
            "name": name,
            "password_hash": password_hash,
            "role": role,
            "created_at": _serialize_timestamp(now),
        }

    async def ensure_seeded_admin(
        self,
        email: str,
        password_hash: str,
        name: str,
    ) -> UserRecord:
        normalized_email = email.strip().lower()
        existing = await self.get_user_by_email(normalized_email)
        if existing is not None:
            async with self._pool().acquire() as connection:
                await connection.execute(
                    """
                    UPDATE users
                    SET role = 'admin', name = $1, password_hash = $2
                    WHERE id = $3
                    """,
                    name,
                    password_hash,
                    existing["id"],
                )
            updated = await self.get_user_by_id(existing["id"])
            assert updated is not None
            return updated

        return await self.create_user(
            email=normalized_email,
            name=name,
            password_hash=password_hash,
            role="admin",
        )

    async def get_user_by_email(self, email: str) -> UserRecord | None:
        async with self._pool().acquire() as connection:
            row = await connection.fetchrow(
                """
                SELECT id, email, name, password_hash, role, created_at
                FROM users
                WHERE email = $1
                """,
                email.strip().lower(),
            )
        if row is None:
            return None
        record = dict(row)
        record["created_at"] = _serialize_timestamp(record["created_at"])
        return record

    async def get_user_by_id(self, user_id: str) -> UserRecord | None:
        async with self._pool().acquire() as connection:
            row = await connection.fetchrow(
                """
                SELECT id, email, name, password_hash, role, created_at
                FROM users
                WHERE id = $1
                """,
                user_id,
            )
        if row is None:
            return None
        record = dict(row)
        record["created_at"] = _serialize_timestamp(record["created_at"])
        return record

    async def list_matches(self) -> list[MatchRecord]:
        async with self._pool().acquire() as connection:
            rows = await connection.fetch(
                """
                SELECT id, title, team_a, team_b, venue, status, max_overs, created_at, updated_at
                FROM matches
                ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at ASC
                """
            )
        results: list[MatchRecord] = []
        for row in rows:
            match_dict = dict(row)
            balls = await self.get_balls(match_dict["id"], since=0)
            results.append(_build_match_summary(match_dict, balls))
        return results

    async def get_match(self, match_id: str) -> MatchRecord | None:
        async with self._pool().acquire() as connection:
            row = await connection.fetchrow(
                """
                SELECT id, title, team_a, team_b, venue, status, max_overs, created_at, updated_at
                FROM matches
                WHERE id = $1
                """,
                match_id,
            )
        if row is None:
            return None
        balls = await self.get_balls(match_id, since=0)
        return _build_match_summary(dict(row), balls)

    async def update_match_status(self, match_id: str, status_value: str) -> None:
        async with self._pool().acquire() as connection:
            await connection.execute(
                "UPDATE matches SET status = $1, updated_at = $2 WHERE id = $3",
                status_value,
                datetime.now(timezone.utc),
                match_id,
            )

    async def get_balls(self, match_id: str, since: int = 0) -> list[BallRecord]:
        async with self._pool().acquire() as connection:
            rows = await connection.fetch(
                """
                SELECT id, match_id, seq, innings, over, ball_in_over,
                       runs, runs_off_bat, extra_runs, extra_type,
                       is_legal, is_wicket, wicket_type,
                       batter, bowler, commentary, created_at,
                       speed_kmh, delivery_type, bounce_x, bounce_z,
                       target_x, target_z, is_boundary
                FROM balls
                WHERE match_id = $1 AND seq > $2
                ORDER BY seq ASC
                """,
                match_id,
                since,
            )
        return [_normalize_ball_row(row) for row in rows]

    async def append_ball(
        self,
        match_id: str,
        ball_data: dict[str, Any],
    ) -> BallRecord:
        ball_id = _new_id()
        now = datetime.now(timezone.utc)
        speed_kmh = (
            float(ball_data["speed_kmh"])
            if ball_data.get("speed_kmh") is not None
            else None
        )
        delivery_type = (
            str(ball_data["delivery_type"])
            if ball_data.get("delivery_type") is not None
            else None
        )
        bounce_x = (
            float(ball_data["bounce_x"])
            if ball_data.get("bounce_x") is not None
            else None
        )
        bounce_z = (
            float(ball_data["bounce_z"])
            if ball_data.get("bounce_z") is not None
            else None
        )
        target_x = (
            float(ball_data["target_x"])
            if ball_data.get("target_x") is not None
            else None
        )
        target_z = (
            float(ball_data["target_z"])
            if ball_data.get("target_z") is not None
            else None
        )
        is_boundary_raw = ball_data.get("is_boundary")
        is_boundary_bool = bool(is_boundary_raw) if is_boundary_raw is not None else None

        async with self._write_lock:
            async with self._pool().acquire() as connection:
                async with connection.transaction():
                    max_seq = await connection.fetchval(
                        "SELECT COALESCE(MAX(seq), 0) FROM balls WHERE match_id = $1",
                        match_id,
                    )
                    next_seq = int(max_seq or 0) + 1
                    await connection.execute(
                        """
                        INSERT INTO balls (
                            id, match_id, seq, innings, over, ball_in_over,
                            runs, runs_off_bat, extra_runs, extra_type,
                            is_legal, is_wicket, wicket_type,
                            batter, bowler, commentary, created_at,
                            speed_kmh, delivery_type, bounce_x, bounce_z,
                            target_x, target_z, is_boundary
                        )
                        VALUES (
                            $1, $2, $3, $4, $5, $6,
                            $7, $8, $9, $10,
                            $11, $12, $13,
                            $14, $15, $16, $17,
                            $18, $19, $20, $21,
                            $22, $23, $24
                        )
                        """,
                        ball_id,
                        match_id,
                        next_seq,
                        int(ball_data["innings"]),
                        int(ball_data["over"]),
                        int(ball_data["ball_in_over"]),
                        int(ball_data["runs"]),
                        int(ball_data["runs_off_bat"]),
                        int(ball_data["extra_runs"]),
                        ball_data.get("extra_type"),
                        bool(ball_data["is_legal"]),
                        bool(ball_data["is_wicket"]),
                        ball_data.get("wicket_type"),
                        ball_data["batter"],
                        ball_data["bowler"],
                        ball_data["commentary"],
                        now,
                        speed_kmh,
                        delivery_type,
                        bounce_x,
                        bounce_z,
                        target_x,
                        target_z,
                        is_boundary_bool,
                    )
                    await connection.execute(
                        "UPDATE matches SET status = 'live', updated_at = $1 WHERE id = $2",
                        now,
                        match_id,
                    )

        return {
            "id": ball_id,
            "match_id": match_id,
            "seq": next_seq,
            "innings": int(ball_data["innings"]),
            "over": int(ball_data["over"]),
            "ball_in_over": int(ball_data["ball_in_over"]),
            "runs": int(ball_data["runs"]),
            "runs_off_bat": int(ball_data["runs_off_bat"]),
            "extra_runs": int(ball_data["extra_runs"]),
            "extra_type": ball_data.get("extra_type"),
            "is_legal": bool(ball_data["is_legal"]),
            "is_wicket": bool(ball_data["is_wicket"]),
            "wicket_type": ball_data.get("wicket_type"),
            "batter": ball_data["batter"],
            "bowler": ball_data["bowler"],
            "commentary": ball_data["commentary"],
            "created_at": _serialize_timestamp(now),
            "speed_kmh": speed_kmh,
            "delivery_type": delivery_type,
            "bounce_x": bounce_x,
            "bounce_z": bounce_z,
            "target_x": target_x,
            "target_z": target_z,
            "is_boundary": is_boundary_bool,
        }

    async def update_ball_commentary(
        self,
        match_id: str,
        seq: int,
        commentary: str,
    ) -> None:
        async with self._pool().acquire() as connection:
            await connection.execute(
                "UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3",
                commentary,
                match_id,
                seq,
            )

    async def create_prediction(
        self,
        match_id: str,
        user_id: str,
        innings: int,
        over: int,
        bucket: str,
    ) -> dict[str, Any]:
        prediction_id = _new_id()
        now = datetime.now(timezone.utc)
        async with self._pool().acquire() as connection:
            try:
                await connection.execute(
                    """
                    INSERT INTO predictions (
                        id, match_id, user_id, innings, over, bucket,
                        actual_runs, points, scored_at, created_at
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, NULL, $7)
                    """,
                    prediction_id,
                    match_id,
                    user_id,
                    innings,
                    over,
                    bucket,
                    now,
                )
            except asyncpg.UniqueViolationError as exc:
                raise DuplicatePredictionError(
                    "You have already predicted this over"
                ) from exc

        return {
            "id": prediction_id,
            "match_id": match_id,
            "user_id": user_id,
            "innings": innings,
            "over": over,
            "bucket": bucket,
            "actual_runs": None,
            "points": None,
            "scored_at": None,
            "created_at": _serialize_timestamp(now),
        }

    async def score_predictions_for_over(
        self,
        match_id: str,
        innings: int,
        over: int,
        actual_runs: int,
    ) -> list[dict[str, Any]]:
        from predictions import bucket_for_runs, score_prediction_bucket

        actual_bucket = bucket_for_runs(actual_runs)
        now = datetime.now(timezone.utc)
        scored: list[dict[str, Any]] = []

        async with self._pool().acquire() as connection:
            async with connection.transaction():
                rows = await connection.fetch(
                    """
                    SELECT id, match_id, user_id, innings, over, bucket, created_at
                    FROM predictions
                    WHERE match_id = $1 AND innings = $2 AND over = $3 AND scored_at IS NULL
                    """,
                    match_id,
                    innings,
                    over,
                )
                for row in rows:
                    pred = dict(row)
                    pred["created_at"] = _serialize_timestamp(pred["created_at"])
                    points = score_prediction_bucket(pred["bucket"], actual_bucket)
                    await connection.execute(
                        """
                        UPDATE predictions
                        SET actual_runs = $1, points = $2, scored_at = $3
                        WHERE id = $4
                        """,
                        actual_runs,
                        points,
                        now,
                        pred["id"],
                    )
                    pred["actual_runs"] = actual_runs
                    pred["points"] = points
                    pred["scored_at"] = _serialize_timestamp(now)
                    scored.append(pred)

        return scored

    async def get_leaderboard(self, match_id: str) -> list[dict[str, Any]]:
        async with self._pool().acquire() as connection:
            rows = await connection.fetch(
                """
                SELECT
                    p.user_id,
                    u.name,
                    COALESCE(SUM(p.points), 0) AS total_points,
                    COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exact_hits,
                    COALESCE(SUM(CASE WHEN p.points = 3 THEN 1 ELSE 0 END), 0) AS adjacent_hits,
                    COUNT(p.id) AS predictions_count,
                    COUNT(p.scored_at) AS scored_count
                FROM predictions p
                JOIN users u ON u.id = p.user_id
                WHERE p.match_id = $1
                GROUP BY p.user_id, u.name
                ORDER BY total_points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC
                """,
                match_id,
            )
        results: list[dict[str, Any]] = []
        for rank, row in enumerate(rows, start=1):
            results.append(
                {
                    "rank": rank,
                    "user_id": row["user_id"],
                    "name": row["name"],
                    "total_points": int(row["total_points"]),
                    "exact_hits": int(row["exact_hits"]),
                    "adjacent_hits": int(row["adjacent_hits"]),
                    "predictions_count": int(row["predictions_count"]),
                    "scored_count": int(row["scored_count"]),
                }
            )
        return results

    async def create_chat_message(
        self,
        match_id: str,
        user_id: str,
        user_name: str,
        text: str,
    ) -> dict[str, Any]:
        msg_id = _new_id()
        now = datetime.now(timezone.utc)
        async with self._pool().acquire() as connection:
            await connection.execute(
                """
                INSERT INTO chat_messages (id, match_id, user_id, user_name, text, created_at)
                VALUES ($1, $2, $3, $4, $5, $6)
                """,
                msg_id,
                match_id,
                user_id,
                user_name,
                text,
                now,
            )
        return {
            "id": msg_id,
            "match_id": match_id,
            "user_id": user_id,
            "user_name": user_name,
            "text": text,
            "created_at": _serialize_timestamp(now),
        }

    async def list_chat_messages(
        self,
        match_id: str,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        async with self._pool().acquire() as connection:
            rows = await connection.fetch(
                """
                SELECT id, match_id, user_id, user_name, text, created_at
                FROM chat_messages
                WHERE match_id = $1
                ORDER BY created_at DESC
                LIMIT $2
                """,
                match_id,
                limit,
            )
        messages = []
        for row in rows:
            item = dict(row)
            item["created_at"] = _serialize_timestamp(item["created_at"])
            messages.append(item)
        messages.reverse()
        return messages


Store = SQLiteStore | AuroraStore
_store: Store | None = None
_store_lock = asyncio.Lock()


async def get_store() -> Store:
    global _store

    if _store is not None:
        return _store

    async with _store_lock:
        if _store is None:
            store_kind = _store_kind()
            if store_kind == "aurora":
                candidate: Store = AuroraStore()
            else:
                candidate = SQLiteStore()
            await candidate.init()
            _store = candidate

    return _store


async def close_store() -> None:
    global _store

    async with _store_lock:
        if _store is not None:
            await _store.close()
            _store = None
