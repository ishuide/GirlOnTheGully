from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import random
from typing import Any

from ai_commentary import schedule_commentary_update
from config import get_demo_sim_interval
from match_analytics import generate_innings_summary
from predictions import bucket_for_runs
from storage import BallRecord, Store, compute_scoreboard, get_store
from ws_hub import WebSocketHub, get_ws_hub

logger = logging.getLogger(__name__)

TEAM_ROSTERS: dict[str, dict[str, list[str]]] = {
    "MUM": {
        "batters": [
            "R. Sharma",
            "I. Kishan",
            "S. Yadav",
            "T. Varma",
            "H. Pandya",
            "T. David",
            "N. Wadhera",
        ],
        "bowlers": [
            "J. Bumrah",
            "G. Coetzee",
            "P. Chawla",
            "H. Pandya",
            "A. Madhwal",
        ],
    },
    "BLR": {
        "batters": [
            "V. Kohli",
            "F. du Plessis",
            "R. Patidar",
            "G. Maxwell",
            "C. Green",
            "D. Karthik",
            "M. Lomror",
        ],
        "bowlers": [
            "M. Siraj",
            "Y. Dayal",
            "K. Sharma",
            "L. Ferguson",
            "G. Maxwell",
        ],
    },
    "IND": {
        "batters": [
            "Y. Jaiswal",
            "S. Gill",
            "S. Yadav",
            "R. Pant",
            "R. Singh",
            "H. Pandya",
            "A. Patel",
        ],
        "bowlers": [
            "J. Bumrah",
            "A. Singh",
            "K. Yadav",
            "A. Patel",
            "M. Siraj",
        ],
    },
    "AUS": {
        "batters": [
            "T. Head",
            "M. Marsh",
            "G. Maxwell",
            "M. Stoinis",
            "T. David",
            "J. Inglis",
            "P. Cummins",
        ],
        "bowlers": [
            "M. Starc",
            "P. Cummins",
            "J. Hazlewood",
            "A. Zampa",
            "M. Stoinis",
        ],
    },
    "CSK": {
        "batters": [
            "R. Gaikwad",
            "R. Ravindra",
            "A. Rahane",
            "S. Dube",
            "R. Jadeja",
            "M. Dhoni",
            "D. Mitchell",
        ],
        "bowlers": [
            "M. Pathirana",
            "D. Chahar",
            "R. Jadeja",
            "M. Theekshana",
            "T. Deshpande",
        ],
    },
    "MI": {
        "batters": [
            "R. Sharma",
            "I. Kishan",
            "S. Yadav",
            "T. Varma",
            "H. Pandya",
            "T. David",
            "R. Shepherd",
        ],
        "bowlers": [
            "J. Bumrah",
            "N. Thushara",
            "P. Chawla",
            "H. Pandya",
            "A. Kamboj",
        ],
    },
}

DEFAULT_ROSTER = {
    "batters": ["A. Opener", "B. Striker", "C. Anchor", "D. Finisher"],
    "bowlers": ["X. Pacer", "Y. Spinner", "Z. Seamer"],
}

# Realistic T20 delivery distribution:
# (weight, runs_off_bat, extra_runs, extra_type, is_legal, is_wicket, wicket_type, commentary_template)
DELIVERY_OUTCOMES: list[
    tuple[int, int, int, str | None, bool, bool, str | None, str]
] = [
    (26, 0, 0, None, True, False, None, "{bowler} hits a hard length; {batter} defends solidly — dot ball."),
    (28, 1, 0, None, True, False, None, "{batter} works it into the leg side for a brisk single."),
    (10, 2, 0, None, True, False, None, "Driven into the deep gap by {batter}; they race back for two!"),
    (2, 3, 0, None, True, False, None, "Timed past mid-off! Brilliant running yields three runs."),
    (13, 4, 0, None, True, False, None, "FOUR! {batter} crunches {bowler} through extra cover under the floodlights!"),
    (7, 6, 0, None, True, False, None, "SIX! Massive strike by {batter} — sails deep into the night stands!"),
    (5, 0, 1, "wide", False, False, None, "Wide called! {bowler} drifts down leg — 1 extra, ball to be re-bowled."),
    (2, 1, 1, "no_ball", False, False, None, "NO BALL! {bowler} oversteps; {batter} sneaks a single plus the free-hit extra."),
    (2, 4, 1, "no_ball", False, False, None, "NO BALL & FOUR! {batter} punishes the overstep to the boundary!"),
    (2, 0, 0, None, True, True, "caught", "WICKET! {batter} skies it off {bowler} and is safely caught at deep mid-wicket!"),
    (2, 0, 0, None, True, True, "bowled", "WICKET! Timber! {bowler} rattles {batter}'s off stump with a searing yorker!"),
    (1, 0, 0, None, True, True, "lbw", "WICKET! Trapped plumb in front by {bowler} — umpire raises the finger!"),
]

_OUTCOME_WEIGHTS = [item[0] for item in DELIVERY_OUTCOMES]


_DELIVERY_TYPES = ("Yorker", "Bouncer", "Good Length", "Slower One", "Full Toss")
_SPEED_RANGES: dict[str, tuple[float, float]] = {
    "Slower One": (118.0, 126.5),
    "Good Length": (131.0, 143.5),
    "Full Toss": (130.0, 144.0),
    "Bouncer": (138.0, 150.5),
    "Yorker": (140.0, 152.5),
}


def _generate_ball_telemetry(
    *,
    match_id: str,
    innings: int,
    over: int,
    ball_in_over: int,
    seq_hint: int,
    bowler: str,
    batter: str,
    runs_off_bat: int,
    extra_type: str | None,
    is_wicket: bool,
    wicket_type: str | None,
) -> dict[str, Any]:
    """Deterministically generate realistic 3D pitch telemetry without touching caller RNG."""
    seed_src = (
        f"{match_id}|{innings}|{over}|{ball_in_over}|{seq_hint}|"
        f"{bowler}|{batter}|{runs_off_bat}|{extra_type}|{is_wicket}|{wicket_type}"
    )
    seed = int(hashlib.sha256(seed_src.encode("utf-8")).hexdigest()[:16], 16)
    local_rng = random.Random(seed)

    if is_wicket and wicket_type == "bowled":
        delivery_type = local_rng.choice(["Yorker", "Good Length"])
    elif is_wicket and wicket_type == "lbw":
        delivery_type = local_rng.choice(["Good Length", "Yorker", "Slower One"])
    elif extra_type == "no_ball":
        delivery_type = local_rng.choice(["Full Toss", "Bouncer"])
    elif runs_off_bat == 6:
        delivery_type = local_rng.choice(["Full Toss", "Good Length", "Slower One"])
    elif runs_off_bat == 4:
        delivery_type = local_rng.choice(["Good Length", "Full Toss", "Bouncer", "Yorker"])
    else:
        delivery_type = local_rng.choice(_DELIVERY_TYPES)

    lo_spd, hi_spd = _SPEED_RANGES[delivery_type]
    speed_kmh = round(max(118.0, min(152.5, local_rng.uniform(lo_spd, hi_spd))), 1)

    if delivery_type == "Yorker":
        bounce_z = local_rng.uniform(7.2, 8.7)
    elif delivery_type == "Full Toss":
        bounce_z = local_rng.uniform(8.9, 9.6)
    elif delivery_type == "Good Length":
        bounce_z = local_rng.uniform(2.5, 5.5)
    elif delivery_type == "Bouncer":
        bounce_z = local_rng.uniform(-3.5, 0.5)
    else:  # Slower One
        bounce_z = local_rng.uniform(3.0, 6.2)

    if extra_type == "wide":
        side = local_rng.choice([-1.0, 1.0])
        bounce_x = side * local_rng.uniform(1.15, 1.65)
    elif is_wicket and wicket_type in {"bowled", "lbw"}:
        bounce_x = local_rng.uniform(-0.18, 0.18)
    else:
        bounce_x = local_rng.uniform(-0.65, 0.65)

    # Batter contact origin sits near (0, 8.8) along Z (pitch runs -10 bowler -> +10 batter).
    if is_wicket and wicket_type == "bowled":
        target_x = local_rng.uniform(-0.12, 0.12)
        target_z = 10.0
    elif is_wicket and wicket_type == "lbw":
        target_x = local_rng.uniform(-0.15, 0.15)
        target_z = 9.0
    elif is_wicket and wicket_type == "caught":
        side = local_rng.choice([-1.0, 1.0])
        target_x = side * local_rng.uniform(5.5, 11.5)
        target_z = local_rng.uniform(-6.0, 2.5)
    elif runs_off_bat == 6:
        angle = local_rng.uniform(-math.pi * 0.85, math.pi * 0.85)
        radius = local_rng.uniform(19.5, 23.5)
        target_x = radius * math.sin(angle)
        target_z = 8.8 - radius * math.cos(angle)
    elif runs_off_bat == 4:
        angle = local_rng.uniform(-math.pi * 0.88, math.pi * 0.88)
        radius = local_rng.uniform(15.5, 18.0)
        target_x = radius * math.sin(angle)
        target_z = 8.8 - radius * math.cos(angle)
    elif runs_off_bat in (1, 2, 3):
        side = local_rng.choice([-1.0, 1.0])
        target_x = side * local_rng.uniform(4.0, 10.5)
        target_z = local_rng.uniform(-3.5, 11.0)
    elif extra_type == "wide":
        target_x = bounce_x * 1.05
        target_z = 13.4
    else:
        target_x = bounce_x * local_rng.uniform(0.7, 1.15)
        target_z = local_rng.uniform(8.6, 13.2)

    return {
        "speed_kmh": speed_kmh,
        "delivery_type": delivery_type,
        "bounce_x": round(bounce_x, 2),
        "bounce_z": round(bounce_z, 2),
        "target_x": round(target_x, 2),
        "target_z": round(target_z, 2),
        "is_boundary": bool(runs_off_bat >= 4),
    }


def _pick_players(
    team_code: str,
    wickets: int,
    over: int,
    is_bowler: bool,
) -> str:
    roster = TEAM_ROSTERS.get(team_code, DEFAULT_ROSTER)
    if is_bowler:
        bowlers = roster["bowlers"]
        return bowlers[(over - 1) % len(bowlers)]
    batters = roster["batters"]
    return batters[min(wickets, len(batters) - 1)]


async def simulate_deliveries(
    store: Store,
    match_id: str,
    count: int = 1,
    rng: random.Random | None = None,
    hub: WebSocketHub | None = None,
) -> tuple[list[BallRecord], dict[str, Any]]:
    """Generate and persist ``count`` realistic T20 deliveries for ``match_id``.

    Automatically rolls over innings when 10 wickets fall, max_overs are bowled,
    or a chase target is reached, so the always-live ``demo`` match loops
    continuously with strictly increasing integer ``seq``.
    """
    match = await store.get_match(match_id)
    if match is None:
        raise KeyError(f"Match '{match_id}' not found")

    generator = rng or random
    balls = await store.get_balls(match_id, since=0)
    emitted: list[BallRecord] = []
    max_legal_balls = int(match["max_overs"]) * 6

    for _ in range(count):
        scoreboard = compute_scoreboard(balls)
        innings = int(scoreboard["innings"])
        legal_balls = int(scoreboard["legal_balls"])
        wickets = int(scoreboard["wickets"])
        runs = int(scoreboard["runs"])
        target = scoreboard["target"]

        innings_finished = (
            wickets >= 10
            or legal_balls >= max_legal_balls
            or (target is not None and runs >= target)
        )
        if innings_finished:
            innings += 1
            legal_balls = 0
            wickets = 0

        batting_team = match["team_a"] if innings % 2 == 1 else match["team_b"]
        bowling_team = match["team_b"] if innings % 2 == 1 else match["team_a"]

        over = (legal_balls // 6) + 1
        outcome = generator.choices(DELIVERY_OUTCOMES, weights=_OUTCOME_WEIGHTS, k=1)[0]
        (
            _weight,
            runs_off_bat,
            extra_runs,
            extra_type,
            is_legal,
            is_wicket,
            wicket_type,
            template,
        ) = outcome

        total_runs = runs_off_bat + extra_runs
        ball_in_over = (legal_balls % 6) + 1 if is_legal else (legal_balls % 6)

        batter = _pick_players(batting_team, wickets, over, is_bowler=False)
        bowler = _pick_players(bowling_team, wickets, over, is_bowler=True)
        commentary = template.format(batter=batter, bowler=bowler)
        seq_hint = (int(balls[-1]["seq"]) + 1) if balls else 1
        telemetry = _generate_ball_telemetry(
            match_id=match_id,
            innings=innings,
            over=over,
            ball_in_over=ball_in_over,
            seq_hint=seq_hint,
            bowler=bowler,
            batter=batter,
            runs_off_bat=runs_off_bat,
            extra_type=extra_type,
            is_wicket=is_wicket,
            wicket_type=wicket_type,
        )

        stored_ball = await store.append_ball(
            match_id,
            {
                "innings": innings,
                "over": over,
                "ball_in_over": ball_in_over,
                "runs": total_runs,
                "runs_off_bat": runs_off_bat,
                "extra_runs": extra_runs,
                "extra_type": extra_type,
                "is_legal": is_legal,
                "is_wicket": is_wicket,
                "wicket_type": wicket_type,
                "batter": batter,
                "bowler": bowler,
                "commentary": commentary,
                **telemetry,
            },
        )
        balls.append(stored_ball)
        emitted.append(stored_ball)
        active_hub = hub if hub is not None else get_ws_hub()
        await active_hub.publish_ball(match_id, stored_ball)

        # M6a: Non-blocking background commentary enrichment linked by seq.
        schedule_commentary_update(store, active_hub, match, stored_ball)

        # Check over completion (6 legal balls) and innings completion.
        updated_sb = compute_scoreboard(balls, innings=innings)
        over_balls = [
            b
            for b in balls
            if int(b["innings"]) == innings and int(b["over"]) == over
        ]
        over_legal_balls = sum(
            1
            for b in over_balls
            if bool(b["is_legal"]) and b.get("extra_type") not in {"wide", "no_ball"}
        )
        innings_just_ended = (
            int(updated_sb["wickets"]) >= 10
            or int(updated_sb["legal_balls"]) >= max_legal_balls
            or (
                updated_sb["target"] is not None
                and int(updated_sb["runs"]) >= int(updated_sb["target"])
            )
        )
        over_just_completed = (
            bool(stored_ball["is_legal"]) and over_legal_balls == 6
        ) or innings_just_ended

        # M4: Auto-score predictions when the over completes and broadcast update.
        if over_just_completed:
            actual_runs = sum(int(b["runs"]) for b in over_balls)
            scored = await store.score_predictions_for_over(
                match_id,
                innings,
                over,
                actual_runs,
            )
            leaderboard = await store.get_leaderboard(match_id)
            await active_hub.publish_event(
                match_id,
                {
                    "type": "leaderboard_update",
                    "match_id": match_id,
                    "innings": innings,
                    "over": over,
                    "actual_runs": actual_runs,
                    "actual_bucket": bucket_for_runs(actual_runs),
                    "scored_count": len(scored),
                    "leaderboard": leaderboard,
                },
            )

        # G2: Emit grounded innings summary (3 highlights) when an innings ends.
        if innings_just_ended:
            summary_event = await generate_innings_summary(match, balls, innings)
            await active_hub.publish_event(match_id, summary_event)

    final_scoreboard = compute_scoreboard(balls)
    return emitted, final_scoreboard


async def run_demo_simulator_loop(stop_event: asyncio.Event) -> None:
    """Continuously emit deliveries for match ``demo`` at <= 3s intervals."""
    interval = get_demo_sim_interval()
    logger.info("Starting always-live demo simulator loop (interval=%.2fs)", interval)
    while not stop_event.is_set():
        try:
            store = await get_store()
            await simulate_deliveries(store, "demo", count=1)
        except asyncio.CancelledError:
            break
        except Exception:
            logger.exception("Error during demo simulator step")

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            continue
    logger.info("Stopped always-live demo simulator loop")
