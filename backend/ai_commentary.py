from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from llm_client import generate_llm_text, has_llm_credentials
from storage import Store
from ws_hub import WebSocketHub

logger = logging.getLogger(__name__)

_background_tasks: set[asyncio.Task[Any]] = set()


def build_deterministic_commentary(
    ball: dict[str, Any],
    match: dict[str, Any],
) -> str:
    """Build a vivid 1-line broadcast commentary strictly from ball fields."""
    over = int(ball["over"])
    ball_in_over = int(ball["ball_in_over"])
    batter = ball["batter"]
    bowler = ball["bowler"]
    runs = int(ball["runs"])
    runs_off_bat = int(ball["runs_off_bat"])
    extra_type = ball.get("extra_type")
    is_wicket = bool(ball["is_wicket"])
    wicket_type = ball.get("wicket_type") or "out"
    venue = match.get("venue", "the ground")
    label = f"{over - 1}.{ball_in_over}"

    if is_wicket:
        return (
            f"[{label}] WICKET at {venue}! {bowler} dismisses {batter} ({wicket_type}) "
            f"— big roar under the floodlights!"
        )
    if extra_type == "wide":
        return (
            f"[{label}] Wide delivery from {bowler} to {batter} ({runs} extra run"
            f"{'s' if runs != 1 else ''}); ball to be re-bowled."
        )
    if extra_type == "no_ball":
        return (
            f"[{label}] NO BALL by {bowler}! {batter} takes {runs_off_bat} off the bat "
            f"for {runs} total runs — free hit coming up."
        )
    if runs_off_bat == 6:
        return (
            f"[{label}] SIX! {batter} launches {bowler} clean over the ropes at {venue}!"
        )
    if runs_off_bat == 4:
        return (
            f"[{label}] FOUR! Crisp strike by {batter} off {bowler} races to the boundary."
        )
    if runs == 0:
        return (
            f"[{label}] Dot ball — tight line from {bowler}, solidly met by {batter}."
        )
    return (
        f"[{label}] {batter} picks up {runs} run{'s' if runs != 1 else ''} "
        f"off {bowler} to keep the scoreboard ticking."
    )


async def enrich_ball_commentary(
    store: Store,
    hub: WebSocketHub,
    match: dict[str, Any],
    ball: dict[str, Any],
) -> None:
    """Generate grounded 1-line commentary, persist it, and broadcast commentary_update."""
    try:
        commentary: str | None = None
        if has_llm_credentials():
            system_prompt = (
                "You are a crisp T20 cricket commentator. Write EXACTLY ONE lively line "
                "describing this single delivery using ONLY the provided JSON fields. "
                "Do NOT invent totals, partnerships, or external stats."
            )
            facts = {
                "venue": match.get("venue"),
                "innings": ball["innings"],
                "over": ball["over"],
                "ball_in_over": ball["ball_in_over"],
                "batter": ball["batter"],
                "bowler": ball["bowler"],
                "runs": ball["runs"],
                "runs_off_bat": ball["runs_off_bat"],
                "extra_runs": ball["extra_runs"],
                "extra_type": ball.get("extra_type"),
                "is_wicket": ball["is_wicket"],
                "wicket_type": ball.get("wicket_type"),
            }
            commentary = await generate_llm_text(
                system_prompt,
                json.dumps(facts),
                timeout=3.5,
            )

        if not commentary:
            commentary = build_deterministic_commentary(ball, match)

        await store.update_ball_commentary(match["id"], int(ball["seq"]), commentary)
        await hub.publish_event(
            match["id"],
            {
                "type": "commentary_update",
                "match_id": match["id"],
                "seq": int(ball["seq"]),
                "commentary": commentary,
            },
        )
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.debug(
            "Background commentary enrichment failed for match=%s seq=%s",
            match.get("id"),
            ball.get("seq"),
            exc_info=True,
        )


def schedule_commentary_update(
    store: Store,
    hub: WebSocketHub,
    match: dict[str, Any],
    ball: dict[str, Any],
) -> asyncio.Task[None]:
    """Schedule non-blocking background commentary enrichment after ball broadcast."""
    task = asyncio.create_task(enrich_ball_commentary(store, hub, match, ball))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    return task


async def drain_background_tasks(timeout: float = 2.0) -> None:
    """Await or cancel any pending background commentary tasks during shutdown."""
    if not _background_tasks:
        return
    pending = list(_background_tasks)
    try:
        await asyncio.wait_for(
            asyncio.gather(*pending, return_exceptions=True),
            timeout=timeout,
        )
    except asyncio.TimeoutError:
        for task in pending:
            if not task.done():
                task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
