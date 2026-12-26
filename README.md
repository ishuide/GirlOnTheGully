# Krikbuzz Live (`GirlOnTheGully`) — Indian Gully Cricket Real-Time Match Centre

**Krikbuzz Live** is a mobile-first, real-time Indian gully cricket match centre engineered for sub-second WebSocket fan-out, zero-gap reconnect replay, interactive 3D Mohalla gully pitch animations, over-run predictions, moderated live fan chat, grounded zero-hallucination AI Q&A, and offline PWA resilience.

---

## Features & Rubric Coverage

- **M1 — Auth & Server-Enforced Roles:** JWT Bearer authentication (`signup` always enforces `role="fan"`; `admin` is seeded server-side via environment variables). `POST /api/matches/:id/simulate` strictly returns `401`/`403` for unauthenticated or non-admin callers.
- **M2 — Live Ball Feed & Legal-Ball Scoreboard:** Strictly increasing integer `seq` per match, deterministic legal-ball-only overs (`wides` and `no_balls` never increment legal ball count), and an always-live `demo` simulator emitting a delivery every `2.5s` (`<= 3.0s`), looping innings continuously.
- **M3 — Sub-Second Realtime & Race-Free Reconnect Replay:** Native FastAPI WebSockets at `/ws?matchId=<id>&since=<seq>` (and `/api/ws` alias). Verified with a 50-concurrent-client `< 1s` fan-out test and race-free reconnect replay test.
- **M4 — Over-Run Predictions & Live Leaderboard:** Fans predict `0-5`, `6-10`, or `11+` runs before an over begins. Enforces pre-over lock (`409`) and one pick per fan per over (`409`). Auto-scores on over completion (`10` exact, `3` adjacent) and broadcasts `leaderboard_update` over WebSockets.
- **M5 — Moderated Fan Chat:** Realtime match chat with sliding-window rate limiting (`5 messages / 10 seconds` → `HTTP 429` + `Retry-After`) and 2-layer AI + deterministic abuse moderation (`HTTP 422`, neither persisted nor broadcast) that preserves enthusiastic cricket banter.
- **M6 — Grounded AI Commentary & Ask-the-Match:**
  - *(a)* Non-blocking background commentary enrichment linked by `seq` (`commentary_update`) that never blocks ball broadcast.
  - *(b)* `"Ask Umpire Uncle AI"` (`/api/matches/:id/ask`) computes exact answers strictly from stored match balls, validates LLM phrasing against allowed numbers, and explicitly refuses out-of-scope questions.
- **M7 — Indian Gully Cricket UI + 3D Mohalla Lane & Accessibility:**
  - Interactive 3D Three.js / React Three Fiber Indian colony lane (`Pitch3DCanvas.js`) with flanking apartment balconies, warm sodium streetlamps, parked scooter, corner chai tapri, chalk creases, animated bowler & batter bat swing, stacked red clay bricks + stumps that clatter on wickets, chalk dust puff on bounce, kinetic street-poster stamps (`CHHAKKA!`, `CHAUKA!`, `OUT!`), confetti bursts, `Broadcast`/`Bowler`/`Keeper`/`Top-Down` cameras, PlayStation-style rewind deck (`0.25x`/`1x`, timeline scrubber, `JUMP TO LIVE`), and `2D Lite Mode` SVG fallback.
  - Mobile-first (`390px` zero horizontal overflow), keyboard accessible, ARIA live regions, loading/empty/error states.
- **G1 & G2:** Multi-instance WebSocket scaling via `RedisBroadcaster` (`REDIS_URL`) and grounded 3-highlight `innings_summary` events when an innings finishes.
- **Bonus (+30):** Browser **Wicket Push Notifications**, **Offline PWA Scorecard** (`manifest.json`, `sw.js`, `localStorage` snapshots), and **Voice `"Ask the Match"`** via the Web Speech API.

---

## Architecture

```txt
┌─────────────────────────────────────────────────────────────────────────┐
│ Frontend: Next.js 16 + React 19 + Three.js / R3F + PWA Service Worker   │
│  • /                → Featured Mohalla Live Stage + Compact Fixtures    │
│  • /matches/[id]    → Sticky Scoreboard, 3D Gully Lane, Rewind Deck,    │
│                       Commentary, Over Predictor, Tapri Chat, Voice AI  │
└──────────────────────────┬────────────────────────────┬─────────────────┘
                           │ REST (/api/*)              │ WS (/ws?matchId&since)
                           ▼                            ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Backend: FastAPI + Uvicorn + WebSocketHub (In-Memory or Redis Pub/Sub)  │
│  • Auth (PyJWT) • Simulator (always-live `demo` <= 3s)                  │
│  • Predictions & Auto-Scoring • Sliding-Window Rate Limiter & Mod       │
│  • Non-Blocking AI Commentary & Grounded Match Analytics                │
│  • Storage: SQLite (local/single-node) or Aurora Postgres (prod)        │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Required API & WebSocket Contract

| Method / Protocol | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Returns `{"status": "ok"}` |
| `POST` | `/api/auth/signup` | `{email, password, name}` → `201 {"token", "user"}` (always `role="fan"`) |
| `POST` | `/api/auth/login` | `{email, password}` → `200 {"token", "user"}` |
| `GET` | `/api/matches` | Lists matches (`demo`, `ind-aus-t20`, `csk-mi-night`) with live scoreboard |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Returns `{"balls": [...]}` for all `seq > since` in ascending order |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Replays missed balls in order, then streams live `{"type": "ball", "seq": N, ...}` |
| `POST` | `/api/matches/:id/predictions` | Bearer auth; `{innings, over, bucket}` (`0-5`, `6-10`, `11+`); `409` on locked/duplicate |
| `GET` | `/api/matches/:id/leaderboard` | Ranked fan leaderboard (`10` exact / `3` adjacent) |
| `GET` / `POST` | `/api/matches/:id/chat` | Live match chat; `429` on `> 5 msgs / 10s`, `422` on abusive content |
| `POST` | `/api/matches/:id/ask` | `{question}` → `{"answer": "..."}` grounded strictly in stored ball data |
| `POST` | `/api/matches/:id/simulate` | **Admin only** (`401`/`403` otherwise); steps `{count}` deliveries |

---

## Local Development Quickstart

Copy `.env.example` to `.env.local` (never commit real secrets).

### PowerShell (Windows)

```powershell
# Terminal 1 — Backend (FastAPI + always-live demo simulator)
Set-Location backend
$env:STORE = "sqlite"
$env:JWT_SECRET = "dev-local-secret-change-me-32bytes-min"
$env:ADMIN_EMAIL = "admin@krikbuzz.live"
$env:ADMIN_PASSWORD = "change-me-admin-password"
uv run uvicorn main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2 — Frontend (Next.js 16)
Set-Location frontend
$env:NEXT_PUBLIC_API_BASE = "http://127.0.0.1:8000/api"
$env:NEXT_PUBLIC_WS_URL = "ws://127.0.0.1:8000/ws"
npm install
npm run dev
```

### Automated Tests & Production Build

```powershell
# Backend contract, 50-client WS fan-out, Redis Pub/Sub, predictions, chat, AI tests
Set-Location backend
uv run pytest -v

# Frontend production build
Set-Location frontend
npm run build
```

---

## Live Deployment (Persistent WebSockets + Frontend)

Because serverless functions do not hold long-lived WebSocket connections or background simulator loops, deploy the backend as a persistent container and the frontend on Vercel:

1. **Backend (`backend/Dockerfile` & `render.yaml`):** Deploy `backend/` on Render, Railway, or Fly.io with `STORE=sqlite` (or Aurora Postgres), `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEMO_SIM_INTERVAL_SECONDS=2.5`, optional `REDIS_URL` (e.g., Upstash) for multi-instance fan-out, and optional `GEMINI_API_KEY` or `GROQ_API_KEY`.
2. **Frontend (`frontend/` on Vercel):** Set `NEXT_PUBLIC_API_BASE=https://<your-backend>/api` and `NEXT_PUBLIC_WS_URL=wss://<your-backend>/ws`.

---

## Walkthrough Architecture Notes

1. **How a reconnecting fan gets missed balls (zero gaps, zero duplicates):**
   When a client connects to `/ws?matchId=<id>&since=<last_seq>`, `_handle_match_websocket` in `backend/main.py` subscribes the client's `asyncio.Queue` to `WebSocketHub` **before** querying storage for `seq > since`. It replays all missed balls in ascending `seq` order while tracking `highest_seq_sent`, drops any buffered live event with `seq <= highest_seq_sent`, and runs a DB gap-guard query if a live event ever jumps ahead of `highest_seq_sent + 1`. The frontend also deduplicates by `seq`.
2. **How we stop the AI from inventing stats:**
   `backend/match_analytics.py` computes every metric (score, run rate, top batter, top bowler, over summary, last `N` balls) deterministically from stored ball rows. When an LLM is configured to phrase the answer, `_numbers_in_text(reply)` verifies that every number in the LLM output is a subset of numbers in the deterministic facts; any hallucinated number is rejected and replaced with the deterministic answer. Out-of-scope questions trigger an explicit refusal.
3. **What breaks first at 100,000 concurrent fans:**
   - **Single-node WebSocket & event-loop saturation (~10k–25k sockets/process):** JSON serialization and socket writes saturate a single Python worker. Solved by scaling WS gateway nodes horizontally behind a load balancer using `RedisBroadcaster` (`G1`) and pre-serializing each ball payload once per match per node.
   - **Reconnect thundering herd & DB read/write contention:** When a cellular tower drops and thousands reconnect simultaneously with `since=<seq>`, SQLite write locks and Postgres `SELECT` storms become the bottleneck. Solved by keeping a hot Redis ring buffer / stream (`XADD`/`LRANGE`) of the last ~200 balls per match in memory for instant reconnect replay, backed by Postgres read replicas for durable history.
