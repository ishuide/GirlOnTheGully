"use client";

import { useEffect, useState } from "react";
import { submitPrediction } from "../lib/api";
import { useAuth } from "./AuthContext";

const BUCKET_OPTIONS = [
  { id: "0-5", label: "0–5 Runs", hint: "Tight gully over" },
  { id: "6-10", label: "6–10 Runs", hint: "Tap & run rotation" },
  { id: "11+", label: "11+ Runs", hint: "Chhakka over!" },
];

export default function OverPredictor({
  matchId,
  maxOvers = 20,
  currentInnings = 1,
  lastStartedOver = 0,
  onPredictionSubmitted,
}) {
  const { isAuthenticated, openAuthModal, user } = useAuth();
  const nextOpenOver = lastStartedOver + 1;
  const [selectedOver, setSelectedOver] = useState(nextOpenOver);
  const [selectedBucket, setSelectedBucket] = useState("6-10");
  const [picks, setPicks] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: "ok" | "err", text }

  // Load locally remembered picks for this user + match so UI shows existing pick immediately.
  useEffect(() => {
    if (typeof window === "undefined" || !user?.id) {
      setPicks({});
      return;
    }
    try {
      const raw = window.localStorage.getItem(
        `krikbuzz:picks:${matchId}:${user.id}`
      );
      if (raw) {
        setPicks(JSON.parse(raw));
      } else {
        setPicks({});
      }
    } catch {
      setPicks({});
    }
  }, [matchId, user?.id]);

  // Advance selectedOver when the previous over locks, or reset on innings rollover.
  useEffect(() => {
    if (selectedOver <= lastStartedOver && nextOpenOver <= maxOvers) {
      setSelectedOver(nextOpenOver);
    } else if (lastStartedOver === 0 && selectedOver > nextOpenOver) {
      setSelectedOver(nextOpenOver);
    }
  }, [currentInnings, lastStartedOver, nextOpenOver, maxOvers, selectedOver]);

  const pickKey = `${currentInnings}:${selectedOver}`;
  const existingPick = picks[pickKey] || null;
  const isLocked = selectedOver <= lastStartedOver || selectedOver > maxOvers;
  const allOversLocked = nextOpenOver > maxOvers;

  function saveLocalPick(key, bucket) {
    setPicks((prev) => {
      const next = { ...prev, [key]: bucket };
      if (typeof window !== "undefined" && user?.id) {
        try {
          window.localStorage.setItem(
            `krikbuzz:picks:${matchId}:${user.id}`,
            JSON.stringify(next)
          );
        } catch {
          // Ignore quota errors.
        }
      }
      return next;
    });
  }

  async function handlePredict(event) {
    event.preventDefault();
    if (!isAuthenticated) {
      openAuthModal("login");
      return;
    }
    setFeedback(null);
    setSubmitting(true);
    try {
      await submitPrediction(matchId, {
        innings: currentInnings,
        over: selectedOver,
        bucket: selectedBucket,
      });
      saveLocalPick(pickKey, selectedBucket);
      setFeedback({
        type: "ok",
        text: `Locked in "${selectedBucket} runs" for Innings ${currentInnings}, Over ${selectedOver}!`,
      });
      onPredictionSubmitted?.();
    } catch (err) {
      if (err?.status === 409) {
        setFeedback({
          type: "err",
          text: err.message || "Over is already locked or you already picked this over (HTTP 409).",
        });
      } else {
        setFeedback({
          type: "err",
          text: err?.message || "Could not submit prediction.",
        });
      }
    } finally {
      setSubmitting(false);
    }
  }

  const upcomingOvers = [];
  const startOver = Math.max(1, lastStartedOver);
  for (let ov = startOver; ov <= Math.min(maxOvers, nextOpenOver + 3); ov += 1) {
    upcomingOvers.push(ov);
  }

  return (
    <section className="card" aria-label="Over Runs Predictor">
      <div className="card-header">
        <h2 className="card-title">Over Predictor</h2>
        <span className={`badge ${isLocked ? "badge-crimson" : "badge-live"}`}>
          {allOversLocked
            ? "Innings Overs Complete"
            : isLocked
            ? `Over ${selectedOver} Locked`
            : `Over ${selectedOver} Open`}
        </span>
      </div>

      <p style={{ margin: "0 0 0.65rem", fontSize: "0.84rem", color: "var(--text-secondary)" }}>
        Pick total runs before the over starts. Exact hit: <strong style={{ color: "var(--forest)" }}>+10 pts</strong> • Adjacent bucket: <strong style={{ color: "var(--brass-dark)" }}>+3 pts</strong>.
      </p>

      {upcomingOvers.length > 0 && (
        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.6rem" }}>
          {upcomingOvers.map((ov) => {
            const ovLocked = ov <= lastStartedOver;
            const ovPicked = picks[`${currentInnings}:${ov}`];
            return (
              <button
                key={ov}
                type="button"
                onClick={() => {
                  setSelectedOver(ov);
                  setFeedback(null);
                }}
                className={`btn btn-sm ${
                  selectedOver === ov ? "btn-amber" : "btn-ghost"
                }`}
              >
                <span>Ov {ov}</span>
                {ovLocked ? (
                  <span aria-label="Locked">🔒</span>
                ) : ovPicked ? (
                  <span className="mono">({ovPicked})</span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <form onSubmit={handlePredict}>
        <div className="bucket-grid" role="radiogroup" aria-label="Run bucket options">
          {BUCKET_OPTIONS.map((opt) => {
            const active = (existingPick || selectedBucket) === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isLocked || Boolean(existingPick) || submitting}
                className={`bucket-btn ${active ? "selected" : ""}`}
                onClick={() => setSelectedBucket(opt.id)}
              >
                <span className="mono" style={{ fontWeight: 800, fontSize: "0.92rem" }}>
                  {opt.label}
                </span>
                <span style={{ fontSize: "0.7rem", color: "var(--text-muted)" }}>
                  {opt.hint}
                </span>
              </button>
            );
          })}
        </div>

        {existingPick ? (
          <div className="alert alert-emerald" role="status">
            <span>
              Your pick for Innings {currentInnings}, Over {selectedOver}:{" "}
              <strong className="mono">{existingPick} runs</strong> (scored automatically after 6 legal balls).
            </span>
          </div>
        ) : !isAuthenticated ? (
          <button
            type="button"
            className="btn btn-amber"
            style={{ width: "100%" }}
            onClick={() => openAuthModal("login")}
          >
            Sign In to Lock Prediction
          </button>
        ) : (
          <button
            type="submit"
            className="btn btn-amber"
            style={{ width: "100%" }}
            disabled={isLocked || submitting}
          >
            {submitting
              ? "Locking Pick…"
              : isLocked
              ? `Over ${selectedOver} Locked`
              : `Lock "${selectedBucket}" for Over ${selectedOver}`}
          </button>
        )}
      </form>

      {feedback && (
        <div
          className={`alert ${feedback.type === "ok" ? "alert-emerald" : "alert-crimson"}`}
          role={feedback.type === "err" ? "alert" : "status"}
          style={{ marginTop: "0.65rem" }}
        >
          <span>{feedback.text}</span>
        </div>
      )}
    </section>
  );
}
