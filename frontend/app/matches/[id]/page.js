"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AdminSimulatorBar from "../../../components/AdminSimulatorBar";
import AskAnalystPanel from "../../../components/AskAnalystPanel";
import BallFeed from "../../../components/BallFeed";
import FanChatPanel from "../../../components/FanChatPanel";
import InningsSummaryBanner from "../../../components/InningsSummaryBanner";
import LeaderboardPanel from "../../../components/LeaderboardPanel";
import OverPredictor from "../../../components/OverPredictor";
import ScoreboardHeader from "../../../components/ScoreboardHeader";
import {
  buildMatchWsUrl,
  fetchChatMessages,
  fetchLeaderboard,
  fetchMatchBalls,
  fetchMatches,
} from "../../../lib/api";
import { computeScoreboardFromBalls } from "../../../lib/scoreboard";

const Pitch3DCanvas = dynamic(
  () => import("../../../components/Pitch3DCanvas"),
  {
    ssr: false,
    loading: () => (
      <div className="pitch-stage-card">
        <div
          className="pitch-viewport skeleton"
          aria-label="Loading 3D stadium pitch"
        />
      </div>
    ),
  }
);

function snapshotKey(matchId) {
  return `krikbuzz:match-snapshot:${matchId}`;
}

function mergeBallsDeduped(existing, incoming) {
  const bySeq = new Map();
  for (const ball of existing) {
    bySeq.set(Number(ball.seq), ball);
  }
  for (const ball of incoming) {
    const seq = Number(ball.seq);
    const prev = bySeq.get(seq);
    bySeq.set(seq, prev ? { ...prev, ...ball, seq } : { ...ball, seq });
  }
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

const DUGOUT_TABS = [
  { id: "commentary", label: "Commentary" },
  { id: "predict", label: "Predict Over" },
  { id: "chat", label: "Dugout Chat" },
  { id: "ask", label: "Ask AI" },
];

export default function LiveMatchCentrePage() {
  const params = useParams();
  const matchId = typeof params?.id === "string" ? decodeURIComponent(params.id) : "demo";

  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [inningsSummaries, setInningsSummaries] = useState([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [errorBanner, setErrorBanner] = useState("");
  const [connectionState, setConnectionState] = useState("connecting");
  const [cachedAt, setCachedAt] = useState(null);
  const [wsEpoch, setWsEpoch] = useState(0);
  const [activeTab, setActiveTab] = useState("commentary"); // "commentary" | "predict" | "chat" | "ask"

  // PlayStation 3D Replay & Camera Deck State
  const [followLive, setFollowLive] = useState(true);
  const [selectedSeq, setSelectedSeq] = useState(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [cameraPreset, setCameraPreset] = useState("Broadcast");
  const [replayTrigger, setReplayTrigger] = useState(0);

  // Bonus: Wicket Push Notifications
  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState("default");

  const lastSeqRef = useRef(-1);
  const hydratedSeqCutoffRef = useRef(0);
  const wicketAlertsRef = useRef(false);

  useEffect(() => {
    wicketAlertsRef.current = wicketAlertsEnabled;
  }, [wicketAlertsEnabled]);

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotificationPermission(window.Notification.permission);
    }
  }, []);

  const triggerWicketNotification = useCallback((ball) => {
    if (
      !wicketAlertsRef.current ||
      typeof window === "undefined" ||
      !("Notification" in window) ||
      window.Notification.permission !== "granted"
    ) {
      return;
    }
    try {
      const overLabel = `${Math.max(0, Number(ball.over) - 1)}.${ball.ball_in_over}`;
      // eslint-disable-next-line no-new
      new window.Notification(`WICKET! (${overLabel} ov) • Krikbuzz Live`, {
        body: `${ball.batter} dismissed by ${ball.bowler} (${ball.wicket_type || "out"})!`,
        icon: "/icon.svg",
        tag: `wicket-${ball.match_id}-${ball.seq}`,
      });
    } catch {
      if (navigator.serviceWorker?.ready) {
        navigator.serviceWorker.ready
          .then((reg) =>
            reg.showNotification(`WICKET! • Krikbuzz Live`, {
              body: `${ball.batter} dismissed by ${ball.bowler}!`,
              icon: "/icon.svg",
            })
          )
          .catch(() => undefined);
      }
    }
  }, []);

  async function handleToggleWicketAlerts() {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setErrorBanner("Browser notifications are not supported on this device.");
      return;
    }
    if (wicketAlertsEnabled) {
      setWicketAlertsEnabled(false);
      return;
    }
    let perm = window.Notification.permission;
    if (perm === "default") {
      perm = await window.Notification.requestPermission();
      setNotificationPermission(perm);
    }
    if (perm === "granted") {
      setWicketAlertsEnabled(true);
    } else if (perm === "denied") {
      setErrorBanner(
        "Notifications are blocked in browser site settings. Allow notifications to receive wicket alerts."
      );
    }
  }

  // Persist snapshot to localStorage whenever match/balls/leaderboard update for Offline PWA Scorecard.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!match && balls.length === 0) return;
    const nowIso = new Date().toISOString();
    try {
      window.localStorage.setItem(
        snapshotKey(matchId),
        JSON.stringify({
          match,
          balls: balls.slice(-150),
          leaderboard,
          cachedAt: nowIso,
        })
      );
    } catch {
      // Ignore storage quota errors.
    }
  }, [matchId, match, balls, leaderboard]);

  // Step 1: Hydrate cached snapshot (for instant/offline PWA render) and fetch initial REST data.
  useEffect(() => {
    let cancelled = false;
    let hadCachedSnapshot = false;
    let cachedMaxSeq = -1;
    lastSeqRef.current = -1;
    hydratedSeqCutoffRef.current = 0;

    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(snapshotKey(matchId));
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached?.match) {
            setMatch(cached.match);
            hadCachedSnapshot = true;
          }
          if (Array.isArray(cached?.balls) && cached.balls.length > 0) {
            const sorted = mergeBallsDeduped([], cached.balls);
            setBalls(sorted);
            const maxCached = Number(sorted[sorted.length - 1].seq);
            cachedMaxSeq = maxCached;
            lastSeqRef.current = maxCached;
            hydratedSeqCutoffRef.current = maxCached;
            hadCachedSnapshot = true;
          }
          if (Array.isArray(cached?.leaderboard)) {
            setLeaderboard(cached.leaderboard);
          }
          if (cached?.cachedAt) setCachedAt(cached.cachedAt);
        }
      } catch {
        // Ignore corrupted cache.
      }
    }

    async function hydrateFromApi() {
      setLoadingInitial(true);
      setErrorBanner("");
      try {
        const [matchesList, ballsRes, lbRes, chatRes] = await Promise.all([
          fetchMatches(),
          fetchMatchBalls(matchId, -1),
          fetchLeaderboard(matchId).catch(() => ({ leaderboard: [] })),
          fetchChatMessages(matchId, 50).catch(() => ({ messages: [] })),
        ]);
        if (cancelled) return;

        const foundMatch = Array.isArray(matchesList)
          ? matchesList.find((m) => m.id === matchId) || null
          : null;
        if (!foundMatch) {
          setErrorBanner(`Match "${matchId}" was not found.`);
          setLoadingInitial(false);
          return;
        }

        const initialBalls = mergeBallsDeduped([], ballsRes?.balls || []);
        const maxSeq =
          initialBalls.length > 0
            ? Number(initialBalls[initialBalls.length - 1].seq)
            : -1;

        // If backend DB was reset to a lower seq than localStorage cache, replace stale cache cleanly.
        if (cachedMaxSeq > 0 && maxSeq < cachedMaxSeq) {
          lastSeqRef.current = maxSeq;
          hydratedSeqCutoffRef.current = maxSeq > 0 ? maxSeq : 0;
          setBalls(initialBalls);
          setWsEpoch((n) => n + 1);
        } else {
          lastSeqRef.current = Math.max(lastSeqRef.current, maxSeq);
          hydratedSeqCutoffRef.current = Math.max(
            hydratedSeqCutoffRef.current,
            maxSeq > 0 ? maxSeq : 0
          );
          setBalls((prev) => mergeBallsDeduped(prev, initialBalls));
        }

        setMatch(foundMatch);
        setLeaderboard(lbRes?.leaderboard || []);
        setChatMessages(chatRes?.messages || []);
      } catch (err) {
        if (cancelled) return;
        setConnectionState("offline");
        // When offline cache is available, ScoreboardHeader already shows the compact OFFLINE pill.
        if (!hadCachedSnapshot && (typeof navigator === "undefined" || navigator.onLine)) {
          setErrorBanner(
            err?.message || "Live server unreachable — displaying offline cached scorecard."
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingInitial(false);
        }
      }
    }

    hydrateFromApi();
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  // Step 2: Continuous WebSocket `/ws?matchId=<id>&since=<last_seq>` ingestion (stays live while scrubbed back!)
  useEffect(() => {
    let disposed = false;
    let ws = null;
    let reconnectTimer = null;
    let pollTimer = null;
    let attempt = 0;

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function startFallbackPolling() {
      if (pollTimer || disposed) return;
      pollTimer = setInterval(async () => {
        if (disposed) return;
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          setConnectionState("offline");
          return;
        }
        try {
          const sinceArg = lastSeqRef.current >= 0 ? lastSeqRef.current : -1;
          const res = await fetchMatchBalls(matchId, sinceArg);
          const incoming = res?.balls || [];
          if (incoming.length > 0) {
            for (const b of incoming) {
              const s = Number(b.seq);
              if (s > lastSeqRef.current) {
                lastSeqRef.current = s;
              }
              if (b.is_wicket && s > hydratedSeqCutoffRef.current) {
                hydratedSeqCutoffRef.current = s;
                triggerWicketNotification(b);
              }
            }
            setBalls((prev) => mergeBallsDeduped(prev, incoming));
          }
          setConnectionState((prev) => (prev === "live" ? "live" : "polling"));
        } catch {
          setConnectionState("offline");
        }
      }, 3000);
    }

    function connectWs() {
      if (disposed) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setConnectionState("offline");
        return;
      }

      const sinceArg = lastSeqRef.current >= 0 ? lastSeqRef.current : -1;
      const wsUrl = buildMatchWsUrl(matchId, sinceArg);

      try {
        ws = new WebSocket(wsUrl);
      } catch {
        startFallbackPolling();
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        stopPolling();
        setConnectionState("live");
        setErrorBanner("");
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        let payload;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!payload || typeof payload !== "object") return;

        if (payload.type === "ball") {
          const seq = Number(payload.seq);
          if (Number.isFinite(seq)) {
            const isFreshLiveDelivery =
              seq > lastSeqRef.current && seq > hydratedSeqCutoffRef.current;
            if (seq > lastSeqRef.current) {
              lastSeqRef.current = seq;
            }
            setBalls((prev) => mergeBallsDeduped(prev, [payload]));
            if (isFreshLiveDelivery && payload.is_wicket) {
              hydratedSeqCutoffRef.current = seq;
              triggerWicketNotification(payload);
            }
          }
          return;
        }

        if (payload.type === "commentary_update") {
          const targetSeq = Number(payload.seq);
          setBalls((prev) =>
            prev.map((b) =>
              Number(b.seq) === targetSeq
                ? { ...b, commentary: payload.commentary, ai_enriched: true }
                : b
            )
          );
          return;
        }

        if (payload.type === "chat") {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === payload.id)) return prev;
            return [...prev, payload];
          });
          return;
        }

        if (payload.type === "leaderboard_update") {
          if (Array.isArray(payload.leaderboard)) {
            setLeaderboard(payload.leaderboard);
          } else {
            fetchLeaderboard(matchId)
              .then((res) => setLeaderboard(res?.leaderboard || []))
              .catch(() => undefined);
          }
          return;
        }

        if (payload.type === "innings_summary") {
          setInningsSummaries((prev) => [payload, ...prev.slice(0, 2)]);
        }
      };

      ws.onerror = () => {
        // Handled cleanly in onclose to avoid duplicate reconnect timers.
      };

      ws.onclose = () => {
        if (disposed) return;
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          setConnectionState("offline");
          return;
        }
        attempt += 1;
        setConnectionState(attempt > 1 ? "polling" : "reconnecting");
        if (attempt >= 2) {
          startFallbackPolling();
        }
        const delayMs = Math.min(1000 * 2 ** (attempt - 1), 15000);
        reconnectTimer = setTimeout(connectWs, delayMs);
      };
    }

    connectWs();

    function handleOnline() {
      if (disposed) return;
      attempt = 0;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws && ws.readyState === WebSocket.OPEN) return;
      connectWs();
    }

    function handleOffline() {
      setConnectionState("offline");
      stopPolling();
    }

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      disposed = true;
      stopPolling();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore close errors.
        }
      }
    };
  }, [matchId, wsEpoch, triggerWicketNotification]);

  // Always compute live scoreboard for OverPredictor locking and JUMP TO LIVE target.
  const liveDerived = useMemo(
    () => computeScoreboardFromBalls(balls, match),
    [balls, match]
  );

  // When scrubbed back in replay mode, display scoreboard & active ball as of selectedSeq.
  const isReplaying = !followLive && selectedSeq != null;
  const displayedBalls = useMemo(() => {
    if (!isReplaying) return balls;
    return balls.filter((b) => Number(b.seq) <= Number(selectedSeq));
  }, [balls, isReplaying, selectedSeq]);

  const displayDerived = useMemo(
    () => computeScoreboardFromBalls(displayedBalls, match),
    [displayedBalls, match]
  );

  const activeBall = useMemo(() => {
    if (balls.length === 0) return null;
    if (!isReplaying) return balls[balls.length - 1];
    return (
      balls.find((b) => Number(b.seq) === Number(selectedSeq)) ||
      displayedBalls[displayedBalls.length - 1] ||
      balls[balls.length - 1]
    );
  }, [balls, isReplaying, selectedSeq, displayedBalls]);

  const activeSeq = activeBall ? Number(activeBall.seq) : null;

  const handleSelectSeq = useCallback(
    (seq) => {
      const targetSeq = Number(seq);
      if (!Number.isFinite(targetSeq) || balls.length === 0) return;
      const latestSeq = Number(balls[balls.length - 1].seq);
      if (targetSeq >= latestSeq) {
        setFollowLive(true);
        setSelectedSeq(null);
      } else {
        setFollowLive(false);
        setSelectedSeq(targetSeq);
      }
      setIsPlaying(true);
      setReplayTrigger((n) => n + 1);
    },
    [balls]
  );

  const handleRewind = useCallback(() => {
    if (balls.length === 0) return;
    const currentIdx =
      activeSeq != null
        ? balls.findIndex((b) => Number(b.seq) === Number(activeSeq))
        : balls.length - 1;
    const prevIdx = Math.max(0, (currentIdx >= 0 ? currentIdx : balls.length - 1) - 1);
    const prevBall = balls[prevIdx];
    if (!prevBall) return;
    setFollowLive(false);
    setSelectedSeq(Number(prevBall.seq));
    setIsPlaying(true);
    setReplayTrigger((n) => n + 1);
  }, [balls, activeSeq]);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (prev) {
        // Pin current delivery when pausing from live mode so incoming WS balls don't yank the paused frame.
        if (followLive && activeSeq != null) {
          setFollowLive(false);
          setSelectedSeq(activeSeq);
        }
        return false;
      }
      return true;
    });
  }, [followLive, activeSeq]);

  const handleJumpToLive = useCallback(() => {
    setFollowLive(true);
    setSelectedSeq(null);
    setIsPlaying(true);
    setReplayTrigger((n) => n + 1);
  }, []);

  const refreshLeaderboard = useCallback(() => {
    fetchLeaderboard(matchId)
      .then((res) => setLeaderboard(res?.leaderboard || []))
      .catch(() => undefined);
  }, [matchId]);

  const handleChatPosted = useCallback((msg) => {
    if (!msg?.id) return;
    setChatMessages((prev) =>
      prev.some((item) => item.id === msg.id) ? prev : [...prev, msg]
    );
  }, []);

  const handleSimulated = useCallback((simRes) => {
    if (Array.isArray(simRes?.emitted) && simRes.emitted.length > 0) {
      for (const b of simRes.emitted) {
        if (Number(b.seq) > lastSeqRef.current) {
          lastSeqRef.current = Number(b.seq);
        }
      }
      setBalls((prev) => mergeBallsDeduped(prev, simRes.emitted));
    }
  }, []);

  return (
    <div>
      {errorBanner && (
        <div className="alert alert-crimson" role="alert" style={{ marginBottom: "0.9rem" }}>
          <span>{errorBanner}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setErrorBanner("")}
          >
            Dismiss
          </button>
        </div>
      )}

      <ScoreboardHeader
        match={match}
        scoreboard={displayDerived.scoreboard}
        battingTeam={displayDerived.battingTeam}
        bowlingTeam={displayDerived.bowlingTeam}
        currentOver={displayDerived.currentOver}
        currentOverBalls={displayDerived.currentOverBalls}
        lastSeq={displayDerived.lastSeq}
        liveSeq={liveDerived.lastSeq}
        isReplaying={isReplaying}
        connectionState={connectionState}
        cachedAt={cachedAt}
        wicketAlertsEnabled={wicketAlertsEnabled}
        notificationPermission={notificationPermission}
        onToggleWicketAlerts={handleToggleWicketAlerts}
      />

      <AdminSimulatorBar matchId={matchId} onSimulated={handleSimulated} />

      <InningsSummaryBanner
        summaries={inningsSummaries}
        onDismiss={() => setInningsSummaries([])}
      />

      {/* UX Pilot 2-Column Broadcast Layout: Left 3D Pitch + Replay Deck, Right Tabbed Dugout */}
      <div className="match-broadcast-grid">
        <div className="broadcast-stage-col">
          <Pitch3DCanvas
            balls={balls}
            activeBall={activeBall}
            activeSeq={activeSeq}
            liveSeq={liveDerived.lastSeq}
            followLive={followLive}
            isPlaying={isPlaying}
            playbackSpeed={playbackSpeed}
            cameraPreset={cameraPreset}
            replayTrigger={replayTrigger}
            onSelectSeq={handleSelectSeq}
            onRewind={handleRewind}
            onTogglePlay={handleTogglePlay}
            onChangeSpeed={setPlaybackSpeed}
            onChangeCameraPreset={setCameraPreset}
            onJumpToLive={handleJumpToLive}
          />
        </div>

        <aside className="broadcast-sidebar-col" aria-label="Match Dugout Panels">
          <div
            className="dugout-tabs"
            role="tablist"
            aria-label="Dugout panel tabs"
            onKeyDown={(e) => {
              const idx = DUGOUT_TABS.findIndex((t) => t.id === activeTab);
              if (e.key === "ArrowRight") {
                e.preventDefault();
                setActiveTab(DUGOUT_TABS[(idx + 1) % DUGOUT_TABS.length].id);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                setActiveTab(
                  DUGOUT_TABS[(idx - 1 + DUGOUT_TABS.length) % DUGOUT_TABS.length].id
                );
              }
            }}
          >
            {DUGOUT_TABS.map((tab) => (
              <button
                key={tab.id}
                id={`tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`tabpanel-${tab.id}`}
                tabIndex={activeTab === tab.id ? 0 : -1}
                className={`dugout-tab ${activeTab === tab.id ? "active" : ""}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            id={`tabpanel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`tab-${activeTab}`}
          >
            {activeTab === "commentary" && (
              <BallFeed
                balls={balls}
                loading={loadingInitial && balls.length === 0}
                activeSeq={activeSeq}
                onSelectBall={handleSelectSeq}
              />
            )}

            {activeTab === "predict" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                <OverPredictor
                  matchId={matchId}
                  maxOvers={match?.max_overs || 20}
                  currentInnings={liveDerived.scoreboard.innings}
                  lastStartedOver={liveDerived.lastStartedOver}
                  onPredictionSubmitted={refreshLeaderboard}
                />
                <LeaderboardPanel leaderboard={leaderboard} loading={loadingInitial} />
              </div>
            )}

            {activeTab === "chat" && (
              <FanChatPanel
                matchId={matchId}
                messages={chatMessages}
                loading={loadingInitial}
                onMessagePosted={handleChatPosted}
              />
            )}

            {activeTab === "ask" && <AskAnalystPanel matchId={matchId} />}
          </div>
        </aside>
      </div>
    </div>
  );
}
