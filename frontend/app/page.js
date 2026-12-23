"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { fetchMatches } from "../lib/api";

const LOBBY_CACHE_KEY = "krikbuzz:matches-lobby";

export default function MatchLobbyPage() {
  const [matches, setMatches] = useState([]);
  const [filter, setFilter] = useState("all"); // "all" | "live" | "upcoming"
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [usingCache, setUsingCache] = useState(false);
  const [cachedAt, setCachedAt] = useState(null);

  const loadMatches = useCallback(async (isBackground = false) => {
    if (!isBackground) {
      setError("");
    }
    try {
      const data = await fetchMatches();
      const list = Array.isArray(data) ? data : [];
      setMatches(list);
      setUsingCache(false);
      const nowIso = new Date().toISOString();
      setCachedAt(nowIso);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(
            LOBBY_CACHE_KEY,
            JSON.stringify({ matches: list, cachedAt: nowIso })
          );
        } catch {
          // Ignore storage quota errors.
        }
      }
    } catch (err) {
      let restored = false;
      if (typeof window !== "undefined") {
        try {
          const raw = window.localStorage.getItem(LOBBY_CACHE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed?.matches)) {
              setMatches(parsed.matches);
              setCachedAt(parsed.cachedAt || null);
              setUsingCache(true);
              restored = true;
            }
          }
        } catch {
          // Ignore malformed cache.
        }
      }
      if (!restored) {
        setError(err?.message || "Unable to load matches from the server.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMatches(false);
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        loadMatches(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [loadMatches]);

  const filteredMatches = matches.filter((m) => {
    if (filter === "live") return m.status === "live";
    if (filter === "upcoming") return m.status !== "live";
    return true;
  });

  return (
    <div>
      <section className="lobby-hero" aria-label="Krikbuzz Live Welcome Banner">
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
          <span className="badge badge-live">
            <span className="pulse-dot" />
            Night-Match Floodlight Edition
          </span>
          <span className="badge badge-amber">Sub-Second WebSocket Stream</span>
        </div>
        <h1>Gully Heart. Stadium Floodlights. Every Ball Live.</h1>
        <p>
          Follow real-time ball-by-ball T20 action, lock over-run predictions before the bowler runs in, banter in AI-moderated dugout chat, and ask zero-hallucination stats questions by text or voice.
        </p>
      </section>

      {usingCache && (
        <div className="alert alert-amber" role="status" style={{ marginBottom: "1rem" }}>
          <span>
            Offline PWA Mode — showing last cached match lobby
            {cachedAt ? ` (saved ${new Date(cachedAt).toLocaleTimeString()})` : ""}.
          </span>
          <button
            type="button"
            className="btn btn-amber btn-sm"
            onClick={() => loadMatches(false)}
          >
            Retry Live
          </button>
        </div>
      )}

      {error && (
        <div className="alert alert-crimson" role="alert" style={{ marginBottom: "1rem" }}>
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setLoading(true);
              loadMatches(false);
            }}
          >
            Retry
          </button>
        </div>
      )}

      <div className="filter-bar">
        <div className="pill-tabs" role="tablist" aria-label="Filter matches by status">
          {[
            { id: "all", label: `All (${matches.length})` },
            {
              id: "live",
              label: `Live (${matches.filter((m) => m.status === "live").length})`,
            },
            {
              id: "upcoming",
              label: `Upcoming (${matches.filter((m) => m.status !== "live").length})`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              className={`pill-tab ${filter === tab.id ? "active" : ""}`}
              onClick={() => setFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => loadMatches(false)}
        >
          Refresh Scores
        </button>
      </div>

      {loading ? (
        <div className="match-grid" aria-label="Loading matches">
          {[1, 2, 3].map((n) => (
            <div key={n} className="skeleton" style={{ height: "14.5rem" }} />
          ))}
        </div>
      ) : filteredMatches.length === 0 ? (
        <div className="empty-state">
          No matches found in this view. Switch filter tabs or refresh scores.
        </div>
      ) : (
        <div className="match-grid">
          {filteredMatches.map((match) => {
            const sb = match.scoreboard || {
              innings: 1,
              runs: 0,
              wickets: 0,
              overs: "0.0",
              run_rate: 0,
            };
            const isLive = match.status === "live";
            return (
              <article key={match.id} className="match-card">
                <div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "0.5rem",
                      marginBottom: "0.6rem",
                    }}
                  >
                    <span className={`badge ${isLive ? "badge-live" : "badge-slate"}`}>
                      {isLive && <span className="pulse-dot" />}
                      {match.id === "demo" ? "ALWAYS LIVE DEMO" : match.status}
                    </span>
                    <span className="mono" style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                      seq #{match.last_seq || 0}
                    </span>
                  </div>

                  <h2
                    style={{
                      margin: "0 0 0.25rem",
                      fontFamily: "var(--font-display)",
                      fontSize: "1.12rem",
                      fontWeight: 700,
                    }}
                  >
                    {match.title}
                  </h2>
                  <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--text-muted)" }}>
                    {match.venue} • T{match.max_overs}
                  </p>
                </div>

                <div className="match-card-score" aria-label={`${match.batting_team} score`}>
                  <div>
                    <div
                      style={{
                        fontSize: "0.76rem",
                        fontWeight: 700,
                        color: "var(--amber)",
                        letterSpacing: "0.04em",
                      }}
                    >
                      {match.batting_team} (Inn {sb.innings})
                    </div>
                    <div className="score-big">
                      {sb.runs}/{sb.wickets}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div className="score-overs mono">
                      {sb.overs} / {match.max_overs} ov
                    </div>
                    <div className="mono" style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                      CRR {Number(sb.run_rate || 0).toFixed(2)}
                    </div>
                  </div>
                </div>

                <Link
                  href={`/matches/${encodeURIComponent(match.id)}`}
                  className={`btn ${isLive ? "btn-amber" : ""}`}
                  style={{ width: "100%" }}
                >
                  {isLive ? "Enter 3D Dugout →" : "Enter 3D Dugout →"}
                </Link>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
