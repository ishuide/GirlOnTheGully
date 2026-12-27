from __future__ import annotations

from typing import Any

BUCKETS: tuple[str, str, str] = ("0-5", "6-10", "11+")


def bucket_for_runs(runs: int) -> str:
    """Map total runs scored in an over to its prediction bucket."""
    if runs <= 5:
        return "0-5"
    if runs <= 10:
        return "6-10"
    return "11+"


def score_prediction_bucket(predicted_bucket: str, actual_bucket: str) -> int:
    """Score a prediction: 10 exact, 3 adjacent, 0 otherwise."""
    if predicted_bucket == actual_bucket:
        return 10
    try:
        idx_p = BUCKETS.index(predicted_bucket)
        idx_a = BUCKETS.index(actual_bucket)
    except ValueError:
        return 0
    return 3 if abs(idx_p - idx_a) == 1 else 0


def get_over_lock_state(balls: list[dict[str, Any]]) -> tuple[int, int]:
    """Return ``(current_innings, last_started_over)`` from stored balls.

    When no balls exist yet, returns ``(1, 0)`` so over 1 of innings 1 is open.
    """
    if not balls:
        return 1, 0
    current_innings = max(int(b["innings"]) for b in balls)
    last_started_over = max(
        (int(b["over"]) for b in balls if int(b["innings"]) == current_innings),
        default=0,
    )
    return current_innings, last_started_over


def is_over_locked(balls: list[dict[str, Any]], innings: int, over: int) -> bool:
    """Return True if the requested ``(innings, over)`` has already started or finished."""
    current_innings, last_started_over = get_over_lock_state(balls)
    if innings < current_innings:
        return True
    if innings == current_innings and over <= last_started_over:
        return True
    return False
