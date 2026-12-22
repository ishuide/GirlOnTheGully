from __future__ import annotations

import asyncio
import logging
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
    (5, 0, 1, "wide", False, False, None, "Wide called! {bowler} drifts down leg â 1 extra, ball to be re-bowled."),
    (2, 1, 1, "no_ball", False, False, None, "NO BALL! {bowler} oversteps; {batter} sneaks a single plus the free-hit extra."),
    (2, 4, 1, "no_ball", False, False, None, "NO BALL & FOUR! {batter} punishes the overstep to the boundary!"),
    (2, 0, 0, None, True, True, "caught", "WICKET! {batter} skies it off {bowler} and is safely caught at deep mid-wicket!"),
    (2, 0, 0, None, True, True, "bowled", "WICKET! Timber! {bowler} rattles {batter}'s off stump with a searing yorker!"),
    (1, 0, 0, None, True, True, "lbw", "WICKET! Trapped plumb in front by {bowler} — umpire raises the finger!"),
]

_OUTCOME_WEIGHTS = [item[0] for item in DELIVERY_OUTCOMES]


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
