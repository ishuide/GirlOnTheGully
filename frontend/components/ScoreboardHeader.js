"use client";

import Link from "next/link";
import { formatBallChip, isLegalDelivery } from "../lib/scoreboard";

export default function ScoreboardHeader({
  match,
  scoreboard,
  battingTeam,
  bowlingTeam,
  currentOver,
  currentOverBalls,
  lastSeq,
  liveSeq = null,
  isReplaying = false,
  connectionState,
  cachedAt,
  wicketAlertsEnabled,
  notificationPermission,
  onToggleWicketAlerts,
}) {
  const legalCountInOver = currentOverBalls.filter(isLegalDelivery).length;
  const remainingLegalSlots = Math.max(0, 6 - legalCountInOver);

  const runsNeeded =
    scoreboard.target != null
      ? Math.max(0, Number(scoreboard.target) - Number(scoreboard.runs))
      : null;

  function renderConnectionBadge() {
    if (connectionState === "live") {
      return (
        <span className="badge badge-live" role="status">
          <span className="pulse-dot" />
          LIVE WS • seq #{lastSeq}
        </span>
      );
    }
    if (connectionState === "polling") {
      return (
        <span className="badge badge-amber" role="status">
          <span className="pulse-dot" />
          LIVE POLL • seq #{lastSeq}
        </span>
      );
    }
    if (connectionState === "reconnecting") {
      return (
        <span className="badge badge-amber" role="status">
          RECONNECTING… • seq #{lastSeq}
        </span>
      );
    }
    if (connectionState === "offline") {
      return (
        <span className="badge badge-crimson" role="status">
          OFFLINE CACHE • seq #{lastSeq}
        </span>
      );
    }
    return (
      <span className="badge badge-slate" role="status">
        CONNECTING…
      </span>
    );
  }

  return (
    <section className="scoreboard-banner" aria-label="Live Match Scoreboard">
      <div className="scoreboard-top">
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem", flexWrap: "wrap" }}>
          <Link href="/" className="btn btn-ghost btn-sm">
            ← Lobby
          </Link>
          <span className="badge badge-slate">Innings {scoreboard.innings}</span>
          {match?.venue && (
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
              {match.venue}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
          {isReplaying && (
            <span className="badge badge-amber" role="status">
              REPLAY seq #{lastSeq}
              {liveSeq != null && liveSeq > lastSeq ? ` (LIVE #${liveSeq})` : ""}
            </span>
          )}
          {renderConnectionBadge()}
          <button
            type="button"
            onClick={onToggleWicketAlerts}
            className={`btn btn-sm ${wicketAlertsEnabled ? "btn-amber" : "btn-ghost"}`}
            aria-pressed={wicketAlertsEnabled}
            title={
              notificationPermission === "denied"
                ? "Browser notifications are blocked in site settings"
                : "Get browser push alerts when a live wicket falls"
            }
          >
            <span aria-hidden="true">🔔</span>
            {notificationPermission === "denied"
              ? "Alerts Blocked"
              : wicketAlertsEnabled
              ? "Wicket Alerts ON"
              : "Wicket Alerts"}
          </button>
        </div>
      </div>

      {connectionState === "offline" && cachedAt && (
        <div className="alert alert-amber" style={{ marginBottom: "0.85rem" }} role="status">
          <span>
            Viewing offline cached PWA scorecard (saved{" "}
            {new Date(cachedAt).toLocaleTimeString()}). Live updates will resume when online.
          </span>
        </div>
      )}

      <div className="scoreboard-main" aria-live="polite" aria-atomic="true">
        <div>
          <div className="scoreboard-team-line">
            <span className="team-pill">{battingTeam}</span>
            <span className="vs-muted">batting vs {bowlingTeam}</span>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: "0.85rem", flexWrap: "wrap", marginTop: "0.2rem" }}>
            <span className="runs-hero tabular-nums">
              {scoreboard.runs}/{scoreboard.wickets}
            </span>
            <span className="score-overs mono">
              ({scoreboard.overs} / {match?.max_overs || 20} ov)
            </span>
          </div>
          {runsNeeded !== null && (
            <p style={{ margin: "0.35rem 0 0", fontSize: "0.86rem", color: "#fde68a" }}>
              {runsNeeded === 0
                ? `${battingTeam} reached target ${scoreboard.target}!`
                : `Target ${scoreboard.target} • Need ${runsNeeded} more run${
                    runsNeeded === 1 ? "" : "s"
                  }`}
            </p>
          )}
        </div>

        <div className="stats-strip">
          <div className="stat-box">
            <span className="stat-label">CRR</span>
            <span className="stat-value">{Number(scoreboard.run_rate || 0).toFixed(2)}</span>
          </div>
          <div className="stat-box">
            <span className="stat-label">Legal Balls</span>
            <span className="stat-value">{scoreboard.legal_balls}</span>
          </div>
          {scoreboard.target != null && (
            <div className="stat-box">
              <span className="stat-label">Target</span>
              <span className="stat-value">{scoreboard.target}</span>
            </div>
          )}
        </div>
      </div>

      <div className="over-tracker" aria-label={`Over ${currentOver} deliveries`}>
        <span
          className="mono"
          style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginRight: "0.25rem" }}
        >
          OVER {currentOver}:
        </span>
        {currentOverBalls.map((ball) => {
          const chip = formatBallChip(ball);
          return (
            <span
              key={ball.seq}
              className={`ball-chip ${chip.variant}`}
              title={`#${ball.seq}: ${chip.title} — ${ball.batter} vs ${ball.bowler}`}
            >
              {chip.label}
            </span>
          );
        })}
        {Array.from({ length: remainingLegalSlots }).map((_, idx) => (
          <span
            key={`empty-${idx}`}
            className="ball-slot-empty"
            aria-hidden="true"
          />
        ))}
      </div>
    </section>
  );
}
