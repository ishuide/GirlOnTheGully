"use client";

import { useState } from "react";
import { simulateMatch } from "../lib/api";
import { useAuth } from "./AuthContext";

export default function AdminSimulatorBar({ matchId, onSimulated }) {
  const { isAdmin } = useAuth();
  const [busyCount, setBusyCount] = useState(null);
  const [error, setError] = useState("");

  if (!isAdmin) {
    return null;
  }

  async function handleStep(count) {
    setError("");
    setBusyCount(count);
    try {
      const res = await simulateMatch(matchId, count);
      onSimulated?.(res);
    } catch (err) {
      setError(err?.message || "Simulation failed.");
    } finally {
      setBusyCount(null);
    }
  }

  return (
    <section
      className="card"
      aria-label="Admin Match Referee Simulator"
      style={{
        marginBottom: "1rem",
        padding: "0.85rem 1.05rem",
        borderColor: "var(--amber-border)",
        background: "linear-gradient(90deg, rgba(245, 158, 11, 0.12), var(--bg-card))",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.75rem",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          <span className="badge badge-amber">Referee Control</span>
          <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            Step live deliveries on <strong className="mono">{matchId}</strong>
          </span>
        </div>

        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-amber btn-sm"
            disabled={busyCount !== null}
            onClick={() => handleStep(1)}
          >
            {busyCount === 1 ? "Bowling…" : "+1 Ball"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyCount !== null}
            onClick={() => handleStep(3)}
          >
            {busyCount === 3 ? "Bowling…" : "+3 Balls"}
          </button>
          <button
            type="button"
            className="btn btn-emerald btn-sm"
            disabled={busyCount !== null}
            onClick={() => handleStep(6)}
          >
            {busyCount === 6 ? "Completing Over…" : "+1 Over (6)"}
          </button>
        </div>
      </div>

      {error && (
        <div className="alert alert-crimson" role="alert" style={{ marginTop: "0.65rem" }}>
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
