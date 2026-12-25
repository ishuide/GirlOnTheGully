"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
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

  const featuredMatch = useMemo(() => {
    if (matches.length === 0) return null;
    return (
      matches.find((m) => m.id === "demo") ||
      matches.find((m) => m.status === "live") ||
      matches[0]
    );
  }, [matches]);

  const fixtureRows = useMemo(() => {
    if (matches.length === 0) return [];
    if (filter === "live") {
      return matches.filter((m) => m.status === "live");
    }
    if (filter === "upcoming") {
      return matches.filter((m) => m.status !== "live");
    }
    // In "all" view, show the remaining fixtures cleanly below the featured live stage.
    const rest = featuredMatch
      ? matches.filter((m) => m.id !== featuredMatch.id)
      : matches;
    return rest.length > 0 ? rest : matches;
  }, [matches, filter, featuredMatch]);

  const liveCount = matches.filter((m) => m.status === "live").length;
  const upcomingCount = matches.filter((m) => m.status !== "live").length;

  const featuredSb = featuredMatch?.scoreboard || {
    innings: 1,
    runs: 0,
    wickets: 0,
    overs: "0.0",
    run_rate: 0,
    target: null,
  };
  const featuredBatting = featuredMatch?.batting_team || featuredMatch?.team_a || "TBA";
  const featuredBowling = featuredMatch?.bowling_team || featuredMatch?.team_b || "TBA";
  const featuredStarted =
    Number(featuredMatch?.last_seq || 0) > 0 ||
    Number(featuredSb.runs || 0) > 0 ||
    featuredSb.overs !== "0.0";

  return (
    <div className="lobby-shell">
      {usingCache && (
        <div className="alert alert-amber" role="status">
          <span>
            Offline PWA Mode — showing cached match centre
            {cachedAt ? ` (${new Date(cachedAt).toLocaleTimeString()})` : ""}.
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
        <div className="alert alert-crimson" role="alert">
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

      {/* Featured Live Match Stage */}
      {loading ? (
        <div className="skeleton" style={{ height: "13.5rem" }} aria-label="Loading featured match" />
      ) : (
        featuredMatch && (
          <section className="featured-stage" aria-label="Featured Live Match">
            <div className="featured-stage-top">
              <div className="featured-badges">
                <span className="badge badge-live">
                  <span className="pulse-dot" />
                  {featuredMatch.status === "live" ? "FEATURED LIVE T20" : "FEATURED MATCH"}
                </span>
                <span className="featured-venue">
                  {featuredMatch.venue} • {featuredMatch.max_overs} Overs
                </span>
              </div>
              <span className="featured-innings mono">
                Innings {featuredSb.innings}
                {featuredSb.target != null ? ` • Target ${featuredSb.target}` : ""}
              </span>
            </div>

            <div className="featured-stage-body">
              <div className="featured-teams-col">
                <div className="team-tag-row">
                  <span className="team-tag team-tag-batting">{featuredBatting}</span>
                  <span className="team-vs">batting vs</span>
                  <span className="team-tag">{featuredBowling}</span>
                </div>
                <h1 className="featured-match-title">{featuredMatch.title}</h1>
              </div>

              <div className="featured-score-col" aria-live="polite">
                <div className="featured-score-digits tabular-nums">
                  {featuredStarted ? `${featuredSb.runs}/${featuredSb.wickets}` : "0/0"}
                </div>
                <div className="featured-score-sub mono">
                  <span>{featuredSb.overs} / {featuredMatch.max_overs} ov</span>
                  <span className="featured-dot">•</span>
                  <span>CRR {Number(featuredSb.run_rate || 0).toFixed(2)}</span>
                </div>
              </div>

              <div className="featured-cta-col">
                <Link
                  href={`/matches/${encodeURIComponent(featuredMatch.id)}`}
                  className="btn btn-amber featured-cta-btn"
                >
                  Enter Live Match Centre →
                </Link>
              </div>
            </div>
          </section>
        )
      )}

      {/* Compact Fixture Rows Section */}
      <section className="fixtures-section" aria-label="Match Fixtures">
        <div className="lobby-toolbar">
          <div className="lobby-heading">
            <h2 className="lobby-title">Fixtures &amp; Live Schedule</h2>
            <span className="lobby-count mono">{liveCount} LIVE</span>
          </div>

          <div className="lobby-controls">
            <div className="underline-tabs" role="tablist" aria-label="Filter matches by status">
              {[
                { id: "all", label: `Other Fixtures` },
                { id: "live", label: `All Live (${liveCount})` },
                { id: "upcoming", label: `Upcoming (${upcomingCount})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  className={`underline-tab ${filter === tab.id ? "active" : ""}`}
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
              Refresh
            </button>
          </div>
        </div>

        {loading ? (
          <div className="fixture-list" aria-label="Loading fixture rows">
            {[1, 2].map((n) => (
              <div key={n} className="skeleton" style={{ height: "4.8rem" }} />
            ))}
          </div>
        ) : fixtureRows.length === 0 ? (
          <div className="empty-state">
            No fixtures in this filter. Switch tabs above or refresh scores.
          </div>
        ) : (
          <div className="fixture-list">
            {fixtureRows.map((match) => {
              const sb = match.scoreboard || {
                innings: 1,
                runs: 0,
                wickets: 0,
                overs: "0.0",
                run_rate: 0,
              };
              const isLive = match.status === "live";
              const battingTeam = match.batting_team || match.team_a;
              const bowlingTeam = match.bowling_team || match.team_b;
              const hasStarted =
                Number(match.last_seq || 0) > 0 ||
                Number(sb.runs || 0) > 0 ||
                sb.overs !== "0.0";

              return (
                <article
                  key={match.id}
                  className={`fixture-row ${isLive ? "fixture-row-live" : ""}`}
                >
                  <div className="fixture-row-main">
                    <span className={`badge ${isLive ? "badge-live" : "badge-slate"}`}>
                      {isLive && <span className="pulse-dot" />}
                      {isLive ? "LIVE" : "UPCOMING"}
                    </span>

                    <div className="fixture-teams-meta">
                      <div className="fixture-title-line">
                        <span className="team-tag team-tag-batting">{battingTeam}</span>
                        <span className="team-vs">vs</span>
                        <span className="team-tag">{bowlingTeam}</span>
                        <span className="fixture-title">{match.title}</span>
                      </div>
                      <span className="fixture-venue">
                        {match.venue} • T{match.max_overs}
                      </span>
                    </div>
                  </div>

                  <div className="fixture-row-right">
                    <div className="fixture-score-box" aria-label={`${battingTeam} score`}>
                      {hasStarted ? (
                        <>
                          <span className="fixture-score-num tabular-nums">
                            {sb.runs}/{sb.wickets}
                          </span>
                          <span className="fixture-score-overs mono">
                            ({sb.overs} ov • CRR {Number(sb.run_rate || 0).toFixed(2)})
                          </span>
                        </>
                      ) : (
                        <span className="fixture-score-upcoming mono">
                          Awaiting First Ball
                        </span>
                      )}
                    </div>

                    <Link
                      href={`/matches/${encodeURIComponent(match.id)}`}
                      className={`btn btn-sm ${isLive ? "btn-amber" : "btn-outline-amber"}`}
                    >
                      {isLive ? "Watch Live →" : "Match Centre →"}
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
