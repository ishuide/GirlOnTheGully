"use client";

import { useState } from "react";
import { formatBallChip } from "../lib/scoreboard";

function getBanterCallout(ball) {
  if (ball.is_wicket) return "TIMBER IN THE GULLY!";
  if (ball.extra_type === "no_ball" && Number(ball.runs_off_bat) >= 4)
    return "FREE-HIT FEAST!";
  if (ball.extra_type === "wide" || ball.extra_type === "no_ball")
    return "BONUS CHAI EXTRA";
  if (Number(ball.runs_off_bat) === 6) return "OUT OF THE COLONY ROOF!";
  if (Number(ball.runs_off_bat) === 4) return "GULLY GAP THREADED!";
  if (Number(ball.runs) === 0) return "DOT BALL PRESSURE";
  return "TAP & RUN HUSTLE";
}

export default function BallFeed({ balls, loading, activeSeq = null, onSelectBall = null }) {
  const [tone, setTone] = useState("broadcast"); // "broadcast" | "banter"

  const reversed = Array.isArray(balls) ? [...balls].reverse() : [];

  return (
    <section className="card" aria-label="Live Ball-by-Ball Commentary">
      <div className="card-header">
        <h2 className="card-title">
          <span>Ball-by-Ball Stream</span>
          <span className="badge badge-slate mono">{reversed.length}</span>
        </h2>

        <div className="pill-tabs" role="group" aria-label="Commentary style toggle">
          <button
            type="button"
            className={`pill-tab ${tone === "broadcast" ? "active" : ""}`}
            onClick={() => setTone("broadcast")}
            aria-pressed={tone === "broadcast"}
          >
            Broadcast
          </button>
          <button
            type="button"
            className={`pill-tab ${tone === "banter" ? "active" : ""}`}
            onClick={() => setTone("banter")}
            aria-pressed={tone === "banter"}
          >
            Chai Banter
          </button>
        </div>
      </div>

      {loading ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
          <div className="skeleton" style={{ height: "4.2rem" }} />
          <div className="skeleton" style={{ height: "4.2rem" }} />
          <div className="skeleton" style={{ height: "4.2rem" }} />
        </div>
      ) : reversed.length === 0 ? (
        <div className="empty-state">
          Waiting for the opening delivery under the floodlights…
        </div>
      ) : (
        <div className="feed-list" role="log" aria-live="polite" aria-relevant="additions text">
          {reversed.map((ball) => {
            const chip = formatBallChip(ball);
            const isBoundary = Number(ball.runs_off_bat) >= 4;
            const overLabel = `${Math.max(0, Number(ball.over) - 1)}.${ball.ball_in_over}`;
            const isSelected = activeSeq != null && Number(ball.seq) === Number(activeSeq);
            const hasTelemetry =
              typeof ball.speed_kmh === "number" && Number.isFinite(ball.speed_kmh);
            return (
              <article
                key={ball.seq}
                className={`feed-item ${
                  ball.is_wicket ? "is-wicket" : isBoundary ? "is-boundary" : ""
                } ${isSelected ? "is-selected" : ""} ${onSelectBall ? "is-clickable" : ""}`}
                onClick={onSelectBall ? () => onSelectBall(Number(ball.seq)) : undefined}
                role={onSelectBall ? "button" : undefined}
                tabIndex={onSelectBall ? 0 : undefined}
                onKeyDown={
                  onSelectBall
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onSelectBall(Number(ball.seq));
                        }
                      }
                    : undefined
                }
                title={onSelectBall ? `Click to replay seq #${ball.seq} in 3D` : undefined}
              >
                <span className={`ball-chip ${chip.variant}`} aria-label={chip.title}>
                  {chip.label}
                </span>

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="feed-meta">
                    <span className="mono" style={{ color: "var(--text-secondary)", fontWeight: 700 }}>
                      Ov {overLabel}
                    </span>
                    <span>•</span>
                    <span>
                      {ball.bowler} to <strong>{ball.batter}</strong>
                    </span>
                    <span>•</span>
                    <span className="mono">seq #{ball.seq}</span>
                    {hasTelemetry && (
                      <span
                        className="badge badge-slate mono"
                        style={{ fontSize: "0.63rem", padding: "0.08rem 0.42rem" }}
                      >
                        {ball.speed_kmh.toFixed(1)} km/h
                        {ball.delivery_type ? ` • ${ball.delivery_type}` : ""}
                      </span>
                    )}
                    {ball.ai_enriched && (
                      <span
                        className="badge badge-emerald"
                        style={{
                          background: "var(--emerald-soft)",
                          color: "#34d399",
                          fontSize: "0.63rem",
                          padding: "0.08rem 0.42rem",
                        }}
                      >
                        AI Grounded
                      </span>
                    )}
                    {tone === "banter" && (
                      <span
                        className={`badge ${
                          ball.is_wicket ? "badge-crimson" : "badge-amber"
                        }`}
                        style={{ fontSize: "0.63rem", padding: "0.08rem 0.45rem" }}
                      >
                        {getBanterCallout(ball)}
                      </span>
                    )}
                  </div>

                  <p className="feed-text">{ball.commentary}</p>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
