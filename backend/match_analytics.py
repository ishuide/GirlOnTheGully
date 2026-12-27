from __future__ import annotations

import json
import re
from typing import Any

from llm_client import generate_llm_text, has_llm_credentials
from storage import compute_scoreboard

OUT_OF_SCOPE_REFUSAL = (
    "I cannot answer that from the stored match data. I can only answer questions "
    "grounded in recorded scores, batters, bowlers, overs, and ball-by-ball events "
    "for this match."
)

_OUT_OF_SCOPE_PATTERNS = re.compile(
    r"\b(weather|rain|forecast|temperature|humidity|wind|pitch report|"
    r"next match|future|tomorrow|yesterday|who will win|predict.*winner|"
    r"world cup next|salary|contract|ticket|price|politics|president|"
    r"stock|bitcoin|recipe|movie|biography|age of|born in|height of|"
    r"married|net worth|joke|capital of)\b",
    re.IGNORECASE,
)


def _filter_innings(
    balls: list[dict[str, Any]],
    innings: int | None = None,
) -> list[dict[str, Any]]:
    if innings is None:
        return balls
    return [b for b in balls if int(b["innings"]) == innings]


def get_score(
    balls: list[dict[str, Any]],
    match: dict[str, Any],
    innings: int | None = None,
) -> dict[str, Any]:
    sb = compute_scoreboard(balls, innings=innings)
    active_innings = int(sb["innings"])
    batting_team = (
        match["team_a"] if active_innings % 2 == 1 else match["team_b"]
    )
    bowling_team = (
        match["team_b"] if active_innings % 2 == 1 else match["team_a"]
    )
    return {
        **sb,
        "batting_team": batting_team,
        "bowling_team": bowling_team,
        "total_deliveries": len(_filter_innings(balls, active_innings)),
    }


def get_batter_stats(
    balls: list[dict[str, Any]],
    innings: int | None = None,
) -> list[dict[str, Any]]:
    scoped = _filter_innings(balls, innings)
    stats: dict[str, dict[str, Any]] = {}
    for ball in scoped:
        batter = str(ball["batter"])
        entry = stats.setdefault(
            batter,
            {
                "batter": batter,
                "runs": 0,
                "balls_faced": 0,
                "fours": 0,
                "sixes": 0,
                "dismissed": False,
                "strike_rate": 0.0,
            },
        )
        runs_off_bat = int(ball["runs_off_bat"])
        extra_type = ball.get("extra_type")
        is_legal = bool(ball["is_legal"])

        entry["runs"] += runs_off_bat
        # Wides do not count as balls faced.
        if extra_type != "wide" and (is_legal or extra_type == "no_ball"):
            entry["balls_faced"] += 1
        if runs_off_bat == 4:
            entry["fours"] += 1
        elif runs_off_bat == 6:
            entry["sixes"] += 1
        if bool(ball["is_wicket"]):
            entry["dismissed"] = True

    results: list[dict[str, Any]] = []
    for entry in stats.values():
        bf = entry["balls_faced"]
        entry["strike_rate"] = round((entry["runs"] / bf) * 100.0, 2) if bf > 0 else 0.0
        results.append(entry)

    results.sort(key=lambda r: (-r["runs"], r["balls_faced"], r["batter"]))
    return results


def get_top_scorer(
    balls: list[dict[str, Any]],
    innings: int | None = None,
) -> dict[str, Any] | None:
    batters = get_batter_stats(balls, innings=innings)
    return batters[0] if batters else None


def get_bowler_stats(
    balls: list[dict[str, Any]],
    innings: int | None = None,
) -> list[dict[str, Any]]:
    scoped = _filter_innings(balls, innings)
    stats: dict[str, dict[str, Any]] = {}
    for ball in scoped:
        bowler = str(ball["bowler"])
        entry = stats.setdefault(
            bowler,
            {
                "bowler": bowler,
                "legal_balls": 0,
                "overs": "0.0",
                "runs_conceded": 0,
                "wickets": 0,
                "economy": 0.0,
            },
        )
        entry["runs_conceded"] += int(ball["runs"])
        if bool(ball["is_legal"]) and ball.get("extra_type") not in {"wide", "no_ball"}:
            entry["legal_balls"] += 1
        if bool(ball["is_wicket"]):
            entry["wickets"] += 1

    results: list[dict[str, Any]] = []
    for entry in stats.values():
        lb = entry["legal_balls"]
        completed, rem = divmod(lb, 6)
        entry["overs"] = f"{completed}.{rem}"
        entry["economy"] = round(entry["runs_conceded"] / (lb / 6.0), 2) if lb > 0 else 0.0
        results.append(entry)

    results.sort(key=lambda r: (-r["wickets"], r["runs_conceded"], r["bowler"]))
    return results


def get_top_bowler(
    balls: list[dict[str, Any]],
    innings: int | None = None,
) -> dict[str, Any] | None:
    bowlers = get_bowler_stats(balls, innings=innings)
    return bowlers[0] if bowlers else None


def get_over_summary(
    balls: list[dict[str, Any]],
    over: int,
    innings: int | None = None,
) -> dict[str, Any] | None:
    active_innings = (
        innings
        if innings is not None
        else (int(balls[-1]["innings"]) if balls else 1)
    )
    over_balls = [
        b
        for b in balls
        if int(b["innings"]) == active_innings and int(b["over"]) == over
    ]
    if not over_balls:
        return None
    runs = sum(int(b["runs"]) for b in over_balls)
    wickets = sum(1 for b in over_balls if bool(b["is_wicket"]))
    legal_balls = sum(
        1
        for b in over_balls
        if bool(b["is_legal"]) and b.get("extra_type") not in {"wide", "no_ball"}
    )
    fours = sum(1 for b in over_balls if int(b["runs_off_bat"]) == 4)
    sixes = sum(1 for b in over_balls if int(b["runs_off_bat"]) == 6)
    extras = sum(int(b["extra_runs"]) for b in over_balls)
    return {
        "innings": active_innings,
        "over": over,
        "runs": runs,
        "wickets": wickets,
        "legal_balls": legal_balls,
        "deliveries": len(over_balls),
        "fours": fours,
        "sixes": sixes,
        "extras": extras,
        "bowler": over_balls[0]["bowler"],
    }


def get_last_n_balls(balls: list[dict[str, Any]], n: int = 6) -> list[dict[str, Any]]:
    safe_n = max(1, min(n, 24))
    return [
        {
            "seq": int(b["seq"]),
            "innings": int(b["innings"]),
            "over": int(b["over"]),
            "ball_in_over": int(b["ball_in_over"]),
            "batter": b["batter"],
            "bowler": b["bowler"],
            "runs": int(b["runs"]),
            "extra_type": b.get("extra_type"),
            "is_wicket": bool(b["is_wicket"]),
        }
        for b in balls[-safe_n:]
    ]


def _numbers_in_text(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", text))


async def _maybe_phrase_with_llm(
    question: str,
    facts: dict[str, Any],
    deterministic_answer: str,
) -> str:
    if not has_llm_credentials():
        return deterministic_answer

    system_prompt = (
        "You are a factual cricket stats assistant. Rephrase the provided JSON facts "
        "into a concise 1-2 sentence answer. Use ONLY numbers that appear in the JSON "
        "facts; never calculate or invent new numbers."
    )
    user_prompt = f"Question: {question}\nFacts: {json.dumps(facts)}"
    reply = await generate_llm_text(system_prompt, user_prompt, timeout=3.5)
    if not reply:
        return deterministic_answer

    # Guardrail: reject any LLM phrasing that introduces numbers absent from facts.
    allowed_numbers = _numbers_in_text(json.dumps(facts)) | _numbers_in_text(
        deterministic_answer
    )
    reply_numbers = _numbers_in_text(reply)
    if not reply_numbers.issubset(allowed_numbers):
        return deterministic_answer
    return reply


def _find_named_player(question_lower: str, names: list[str]) -> str | None:
    for name in names:
        name_lower = name.lower()
        if name_lower in question_lower:
            return name
        surname = name_lower.split()[-1]
        if len(surname) >= 3 and re.search(rf"\b{re.escape(surname)}\b", question_lower):
            return name
    return None


async def answer_match_question(
    question: str,
    match: dict[str, Any],
    balls: list[dict[str, Any]],
) -> str:
    """Answer match questions strictly from stored ball records or refuse explicitly."""
    q = question.strip()
    if not q:
        return OUT_OF_SCOPE_REFUSAL
    q_lower = q.lower()

    if _OUT_OF_SCOPE_PATTERNS.search(q_lower):
        return OUT_OF_SCOPE_REFUSAL

    if not balls:
        if any(
            kw in q_lower
            for kw in (
                "score",
                "top scorer",
                "top bowler",
                "best bowler",
                "over",
                "ball",
                "wicket",
                "boundary",
                "four",
                "six",
                "run",
            )
        ):
            return (
                f"No deliveries have been recorded yet for {match['title']} "
                f"({match['team_a']} vs {match['team_b']}). Score is 0/0 in 0.0 overs."
            )
        if any(kw in q_lower for kw in ("venue", "where", "stadium", "teams", "playing")):
            return (
                f"{match['title']} ({match['team_a']} vs {match['team_b']}) "
                f"is scheduled at {match['venue']}."
            )
        return OUT_OF_SCOPE_REFUSAL

    # 1. Specific over summary (e.g. "over 1 summary", "what happened in over 2")
    over_match = re.search(r"\bover\s+(\d+)\b", q_lower)
    if over_match:
        over_num = int(over_match.group(1))
        summary = get_over_summary(balls, over=over_num)
        if summary is None:
            return (
                f"Over {over_num} has no recorded deliveries yet in {match['title']}."
            )
        det = (
            f"Over {summary['over']} (innings {summary['innings']}, bowler {summary['bowler']}): "
            f"{summary['runs']} runs, {summary['wickets']} wicket(s), "
            f"{summary['legal_balls']} legal ball(s), "
            f"{summary['fours']} four(s), {summary['sixes']} six(es), "
            f"{summary['extras']} extra(s)."
        )
        return await _maybe_phrase_with_llm(q, summary, det)

    # 2. Top scorer / highest run getter
    if any(
        kw in q_lower
        for kw in ("top scorer", "highest scorer", "leading scorer", "most runs", "top batter", "best batter")
    ):
        top = get_top_scorer(balls)
        if top is None:
            return OUT_OF_SCOPE_REFUSAL
        det = (
            f"Top scorer is {top['batter']} with {top['runs']} run(s) "
            f"off {top['balls_faced']} ball(s) "
            f"(4s: {top['fours']}, 6s: {top['sixes']}, SR: {top['strike_rate']})."
        )
        return await _maybe_phrase_with_llm(q, top, det)

    # 3. Top bowler / best bowler / most wickets
    if any(
        kw in q_lower
        for kw in ("top bowler", "best bowler", "most wickets", "leading bowler", "wicket taker")
    ):
        top_b = get_top_bowler(balls)
        if top_b is None:
            return OUT_OF_SCOPE_REFUSAL
        det = (
            f"Top bowler is {top_b['bowler']} with {top_b['wickets']} wicket(s) "
            f"for {top_b['runs_conceded']} run(s) in {top_b['overs']} overs "
            f"(economy: {top_b['economy']})."
        )
        return await _maybe_phrase_with_llm(q, top_b, det)

    # 4. Last N balls / recent deliveries
    if any(kw in q_lower for kw in ("last ", "recent ball", "recent deliver", "latest ball")):
        n_match = re.search(r"\blast\s+(\d+)\s*(?:ball|deliver)", q_lower)
        n = int(n_match.group(1)) if n_match else 6
        recent = get_last_n_balls(balls, n=n)
        parts = []
        for b in recent:
            extra_suffix = f" ({b['extra_type']})" if b.get("extra_type") else ""
            wicket_suffix = " W" if b["is_wicket"] else ""
            parts.append(
                f"#{b['seq']} ({b['over'] - 1}.{b['ball_in_over']}): "
                f"{b['batter']} {b['runs']}r{wicket_suffix}{extra_suffix}"
            )
        det = f"Last {len(recent)} ball(s): " + "; ".join(parts) + "."
        return await _maybe_phrase_with_llm(q, {"balls": recent}, det)

    # 5. Boundaries / fours / sixes / extras / wickets summary
    if any(kw in q_lower for kw in ("boundar", "sixes", "fours", "extras", "wide", "no ball", "no-ball")):
        fours = sum(1 for b in balls if int(b["runs_off_bat"]) == 4)
        sixes = sum(1 for b in balls if int(b["runs_off_bat"]) == 6)
        wides = sum(1 for b in balls if b.get("extra_type") == "wide")
        no_balls = sum(1 for b in balls if b.get("extra_type") == "no_ball")
        extras = sum(int(b["extra_runs"]) for b in balls)
        facts = {
            "fours": fours,
            "sixes": sixes,
            "wides": wides,
            "no_balls": no_balls,
            "extras": extras,
        }
        det = (
            f"Match totals so far: {fours} four(s), {sixes} six(es), "
            f"and {extras} extra(s) ({wides} wide(s), {no_balls} no-ball(s))."
        )
        return await _maybe_phrase_with_llm(q, facts, det)

    # 6. Current score / runs / wickets / overs / run rate / target
    if any(
        kw in q_lower
        for kw in ("score", "run rate", "overs", "target", "how many runs", "how many wickets", "wickets")
    ):
        sc = get_score(balls, match)
        target_part = f", target {sc['target']}" if sc.get("target") is not None else ""
        det = (
            f"{sc['batting_team']} are {sc['runs']}/{sc['wickets']} "
            f"in {sc['overs']} overs (innings {sc['innings']}, "
            f"run rate {sc['run_rate']}{target_part})."
        )
        return await _maybe_phrase_with_llm(q, sc, det)

    # 7. Named batter or bowler lookup
    batters = get_batter_stats(balls)
    matched_batter = _find_named_player(q_lower, [b["batter"] for b in batters])
    if matched_batter is not None:
        b = next(item for item in batters if item["batter"] == matched_batter)
        det = (
            f"{b['batter']} has scored {b['runs']} run(s) off {b['balls_faced']} ball(s) "
            f"(4s: {b['fours']}, 6s: {b['sixes']}, SR: {b['strike_rate']})."
        )
        return await _maybe_phrase_with_llm(q, b, det)

    bowlers = get_bowler_stats(balls)
    matched_bowler = _find_named_player(q_lower, [b["bowler"] for b in bowlers])
    if matched_bowler is not None:
        bw = next(item for item in bowlers if item["bowler"] == matched_bowler)
        det = (
            f"{bw['bowler']} has taken {bw['wickets']} wicket(s) for "
            f"{bw['runs_conceded']} run(s) in {bw['overs']} overs "
            f"(economy: {bw['economy']})."
        )
        return await _maybe_phrase_with_llm(q, bw, det)

    # 8. Match metadata (venue / teams)
    if any(kw in q_lower for kw in ("venue", "where", "stadium", "teams", "playing")):
        det = (
            f"{match['title']} ({match['team_a']} vs {match['team_b']}) "
            f"is being played at {match['venue']}."
        )
        return det

    return OUT_OF_SCOPE_REFUSAL


async def generate_innings_summary(
    match: dict[str, Any],
    balls: list[dict[str, Any]],
    innings: int,
) -> dict[str, Any]:
    """Generate an innings summary event with exactly 3 grounded highlights."""
    innings_balls = _filter_innings(balls, innings)
    sc = get_score(balls, match, innings=innings)
    top_batter = get_top_scorer(balls, innings=innings)
    top_bowler = get_top_bowler(balls, innings=innings)

    fours = sum(1 for b in innings_balls if int(b["runs_off_bat"]) == 4)
    sixes = sum(1 for b in innings_balls if int(b["runs_off_bat"]) == 6)

    over_totals: dict[int, int] = {}
    for b in innings_balls:
        ov = int(b["over"])
        over_totals[ov] = over_totals.get(ov, 0) + int(b["runs"])
    biggest_over = (
        max(over_totals.items(), key=lambda kv: kv[1]) if over_totals else (1, 0)
    )

    h1 = (
        f"{sc['batting_team']} finished innings {innings} at "
        f"{sc['runs']}/{sc['wickets']} in {sc['overs']} overs "
        f"(run rate {sc['run_rate']}, {fours} fours, {sixes} sixes)."
    )
    if top_batter is not None:
        h2 = (
            f"Top batter: {top_batter['batter']} scored {top_batter['runs']} "
            f"off {top_batter['balls_faced']} balls (SR {top_batter['strike_rate']})."
        )
    else:
        h2 = f"Biggest over: Over {biggest_over[0]} produced {biggest_over[1]} runs."

    if top_bowler is not None and top_bowler["wickets"] > 0:
        h3 = (
            f"Top bowler: {top_bowler['bowler']} took {top_bowler['wickets']} "
            f"for {top_bowler['runs_conceded']} in {top_bowler['overs']} overs "
            f"(econ {top_bowler['economy']})."
        )
    else:
        h3 = (
            f"Biggest over: Over {biggest_over[0]} yielded {biggest_over[1]} runs "
            f"for {sc['batting_team']}."
        )

    highlights = [h1, h2, h3]

    if has_llm_credentials():
        facts = {
            "innings": innings,
            "batting_team": sc["batting_team"],
            "runs": sc["runs"],
            "wickets": sc["wickets"],
            "overs": sc["overs"],
            "run_rate": sc["run_rate"],
            "fours": fours,
            "sixes": sixes,
            "top_batter": top_batter,
            "top_bowler": top_bowler,
            "biggest_over": {"over": biggest_over[0], "runs": biggest_over[1]},
        }
        system_prompt = (
            "You are a crisp cricket analyst. Rewrite the 3 provided innings highlights "
            "as a JSON array of EXACTLY 3 concise strings. Use ONLY numbers that appear "
            "in the JSON facts; never invent or calculate new numbers."
        )
        raw = await generate_llm_text(
            system_prompt,
            json.dumps({"facts": facts, "highlights": highlights}),
            timeout=3.5,
        )
        if raw:
            try:
                match_arr = re.search(r"\[.*\]", raw, re.DOTALL)
                parsed = json.loads(match_arr.group(0) if match_arr else raw)
                if (
                    isinstance(parsed, list)
                    and len(parsed) == 3
                    and all(isinstance(item, str) and item.strip() for item in parsed)
                ):
                    allowed_numbers = _numbers_in_text(json.dumps(facts)) | _numbers_in_text(
                        " ".join(highlights)
                    )
                    candidate = [item.strip() for item in parsed]
                    if _numbers_in_text(" ".join(candidate)).issubset(allowed_numbers):
                        highlights = candidate
            except Exception:
                pass

    return {
        "type": "innings_summary",
        "match_id": match["id"],
        "innings": innings,
        "batting_team": sc["batting_team"],
        "total_runs": sc["runs"],
        "wickets": sc["wickets"],
        "overs": sc["overs"],
        "run_rate": sc["run_rate"],
        "highlights": highlights,
    }
