"use client";

import Link from "next/link";
import { formatBallChip, isLegalDelivery } from "../lib/scoreboard";
import RollingNumber from "./RollingNumber";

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

  const formattedCacheTime = cachedAt
    ? new Date(cachedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";

  function renderConnectionPill() {
    if (connectionState === "live") {
      return (
        <span className="badge badge-live" role="status">
          <span className="pulse-dot" />
          LIVE • #{lastSeq}
        </span>
      );
    }
    if (connectionState === "polling") {
      return (
        <span className="badge badge-amber" role="status">
          <span className="pulse-dot" />
          POLL • #{lastSeq}
        </span>
      );
    }
    if (connectionState === "reconnecting") {
      return (
        <span className="badge badge-amber" role="status">
          RECONNECTING • #{lastSeq}
        </span>
      );
    }
    if (connectionState === "offline") {
      return (
        <span
          className="badge badge-offline-pill"
          role="status"
          title={
            formattedCacheTime
              ? `Offline PWA cache saved at ${formattedCacheTime}. Live updates resume when online.`
              : "Offline PWA cache active. Live updates resume when online."
          }
        >
          <span className="offline-dot" />
          OFFLINE{formattedCacheTime ? ` • ${formattedCacheTime}` : ""}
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
    <section className="scoreboard-sticky" aria-label="Live Match Scoreboard">
      <div className="scoreboard-strip">
        {/* Compact Top Row: Back link, innings, compact connection/offline pill & alerts */}
        <div className="scoreboard-top">
          <div className="scoreboard-meta-left">
            <Link href="/" className="btn btn-ghost btn-sm scoreboard-back-btn">
              ← Matches
            </Link>
            <span className="badge badge-slate">Inn {scoreboard.innings}</span>
            {match?.venue && (
              <span className="scoreboard-venue">{match.venue}</span>
            )}
          </div>

          <div className="scoreboard-meta-right">
            {isReplaying && (
              <span className="badge badge-amber" role="status">
                REPLAY #{lastSeq}
                {liveSeq != null && liveSeq > lastSeq ? ` (LIVE #${liveSeq})` : ""}
              </span>
            )}
            {renderConnectionPill()}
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
              <span className="alerts-label">
                {notificationPermission === "denied"
                  ? "Blocked"
                  : wicketAlertsEnabled
                  ? "Alerts ON"
                  : "Wicket Alerts"}
              </span>
            </button>
          </div>
        </div>

        {/* Main Broadcast Row: Teams + Rolling Scoreline + Rolling Overs/CRR + 6-Ball Chips */}
        <div className="scoreboard-main-bar" aria-live="polite" aria-atomic="true">
          <div className="scoreboard-score-block">
            <div className="team-tag-row">
              <span className="team-tag team-tag-batting">{battingTeam}</span>
              <span className="team-vs">vs</span>
              <span className="team-tag">{bowlingTeam}</span>
              {runsNeeded !== null && (
                <span className="target-inline mono">
                  {runsNeeded === 0
                    ? `Target ${scoreboard.target} reached`
                    : `Need ${runsNeeded} (T:${scoreboard.target})`}
                </span>
              )}
            </div>

            <div className="scoreboard-digits-row">
              <span className="runs-hero">
                <RollingNumber value={`${scoreboard.runs}/${scoreboard.wickets}`} />
              </span>
              <span className="score-overs mono">
                <RollingNumber value={scoreboard.overs} /> / {match?.max_overs || 20} ov
              </span>
              <span className="scoreboard-crr mono">
                CRR <RollingNumber value={Number(scoreboard.run_rate || 0).toFixed(2)} />
              </span>
            </div>
          </div>

          <div className="over-tracker-inline" aria-label={`Over ${currentOver} deliveries`}>
            <span className="over-tracker-label mono">OV {currentOver}</span>
            <div className="over-chips-row">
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
          </div>
        </div>
      </div>
    </section>
  );
}
