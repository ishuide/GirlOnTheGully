/**
 * Deterministically compute live scoreboard, current-over deliveries, and
 * prediction lock state from sequenced ball events (legal deliveries only
 * increment overs, matching backend/storage.py and backend/predictions.py).
 */
export function isLegalDelivery(ball) {
  return Boolean(
    ball?.is_legal &&
      ball?.extra_type !== "wide" &&
      ball?.extra_type !== "no_ball"
  );
}

export function computeScoreboardFromBalls(balls, match = null) {
  if (!Array.isArray(balls) || balls.length === 0) {
    const fallbackSb = match?.scoreboard || {
      innings: 1,
      runs: 0,
      wickets: 0,
      legal_balls: 0,
      overs: "0.0",
      run_rate: 0.0,
      target: null,
    };
    return {
      scoreboard: fallbackSb,
      battingTeam: match?.team_a || match?.batting_team || "TBA",
      bowlingTeam: match?.team_b || match?.bowling_team || "TBA",
      currentOver: 1,
      lastStartedOver: 0,
      currentOverBalls: [],
      lastSeq: match?.last_seq || 0,
    };
  }

  const lastBall = balls[balls.length - 1];
  const activeInnings = Number(lastBall.innings || 1);
  const inningsBalls = balls.filter((b) => Number(b.innings) === activeInnings);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let lastStartedOver = 0;

  for (const b of inningsBalls) {
    runs += Number(b.runs || 0);
    if (b.is_wicket) wickets += 1;
    if (isLegalDelivery(b)) legalBalls += 1;
    const ov = Number(b.over || 1);
    if (ov > lastStartedOver) lastStartedOver = ov;
  }

  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  const overs = `${completedOvers}.${ballsInOver}`;
  const runRate =
    legalBalls > 0 ? Number((runs / (legalBalls / 6)).toFixed(2)) : 0.0;

  let target = null;
  if (activeInnings % 2 === 0) {
    const prevBalls = balls.filter(
      (b) => Number(b.innings) === activeInnings - 1
    );
    if (prevBalls.length > 0) {
      const prevRuns = prevBalls.reduce((acc, b) => acc + Number(b.runs || 0), 0);
      target = prevRuns + 1;
    }
  }

  const teamA = match?.team_a || "TEAM A";
  const teamB = match?.team_b || "TEAM B";
  const battingTeam = activeInnings % 2 === 1 ? teamA : teamB;
  const bowlingTeam = activeInnings % 2 === 1 ? teamB : teamA;

  const displayOver = lastStartedOver || 1;
  const currentOverBalls = inningsBalls.filter(
    (b) => Number(b.over) === displayOver
  );

  return {
    scoreboard: {
      innings: activeInnings,
      runs,
      wickets,
      legal_balls: legalBalls,
      overs,
      run_rate: runRate,
      target,
    },
    battingTeam,
    bowlingTeam,
    currentOver: displayOver,
    lastStartedOver,
    currentOverBalls,
    lastSeq: Number(lastBall.seq || 0),
  };
}

export function formatBallChip(ball) {
  if (ball.is_wicket) {
    return { label: "W", variant: "wicket", title: ball.wicket_type || "Wicket" };
  }
  if (ball.extra_type === "wide") {
    const r = Number(ball.runs || 1);
    return {
      label: r > 1 ? `${r}Wd` : "Wd",
      variant: "extra",
      title: `Wide (${r})`,
    };
  }
  if (ball.extra_type === "no_ball") {
    const bat = Number(ball.runs_off_bat || 0);
    return {
      label: bat > 0 ? `Nb+${bat}` : "Nb",
      variant: bat >= 4 ? "boundary" : "extra",
      title: `No ball (${ball.runs} total)`,
    };
  }
  const r = Number(ball.runs || 0);
  if (r === 6) return { label: "6", variant: "six", title: "Six runs" };
  if (r === 4) return { label: "4", variant: "four", title: "Four runs" };
  if (r === 0) return { label: "•", variant: "dot", title: "Dot ball" };
  return { label: String(r), variant: "run", title: `${r} run${r > 1 ? "s" : ""}` };
}
