# Krikbuzz Live (`GirlOnTheGully`)

A mobile-first, real-time **Indian Gully Cricket** live match centre built with **Next.js 16**, **React 19**, **Three.js / React Three Fiber**, and **FastAPI**. Designed for sub-second WebSocket fan-out, zero-gap reconnect replay, interactive 3D pitch replays, over-run predictions, moderated live fan chat, grounded zero-hallucination AI Q&A, and offline PWA scorecard resilience.

---

## Live Deployment & Repository Links

- **Frontend (Vercel):** `<YOUR_VERCEL_URL>` *(set `NEXT_PUBLIC_API_BASE` and `NEXT_PUBLIC_WS_URL` in Vercel Project Settings — see [Deployment](#deployment) below)*
- **Backend API & WebSockets (Render / Railway / Fly.io):** `<YOUR_BACKEND_URL>` *(deploy using [`backend/Dockerfile`](backend/Dockerfile) or [`render.yaml`](render.yaml))*
- **Repository:** [github.com/ishuide/GirlOnTheGully](https://github.com/ishuide/GirlOnTheGully)
- **Active Branch / PR:** `feat/krikbuzz-base` ([PR #1](https://github.com/ishuide/GirlOnTheGully/pull/1))

> **Note:** No Vercel project metadata (`.vercel/project.json`) or Vercel CLI session was found locally, so replace `<YOUR_VERCEL_URL>` and `<YOUR_BACKEND_URL>` once deployed.

---

## Highlights & Feature Coverage

### Mandatory Requirements (M1–M7)
- **M1 — Auth & Server-Enforced Roles:** `scrypt` password hashing + `HS256` JWT Bearer auth (`POST /api/auth/signup`, `POST /api/auth/login`). Public signup always enforces `role="fan"`. An admin account is seeded server-side via `ADMIN_EMAIL` / `ADMIN_PASSWORD`. `POST /api/matches/:id/simulate` strictly enforces `401` / `403` for non-admin callers.
- **M2 — Live Ball Feed & Legal-Ball Scoreboard:** Strictly increasing integer `seq` per match, deterministic legal-ball-only overs (`wide` and `no_ball` deliveries never increment legal balls), and an always-live `demo` simulator emitting a delivery every `2.5s` (`<= 3.0s`), looping continuously across innings.
- **M3 — Sub-Second Realtime & Race-Free Reconnect Replay:** Native FastAPI WebSockets at `/ws?matchId=<id>&since=<seq>` (plus `/api/ws` alias). Clients subscribe **before** reading persisted missed balls, deduplicate by `seq`, and run a DB gap-guard query if a live event ever jumps ahead. Verified with a 50-concurrent-client `< 1s` fan-out test.
- **M4 — Over-Run Predictions & Live Leaderboard:** Fans predict `0-5`, `6-10`, or `11+` runs before an over starts. Server enforces pre-over lock (`409`) and one prediction per fan per over (`409`). Completing an over auto-scores picks (`10` exact, `3` adjacent) and broadcasts `leaderboard_update` over WebSockets. UI automatically resets to Over 1 on innings rollover.
- **M5 — Moderated Fan Chat:** Realtime match chat with a sliding-window rate limit (`5 messages / 10 seconds` → `HTTP 429` + `Retry-After`, Redis-backed when `REDIS_URL` is configured) and 2-layer deterministic + LLM abuse moderation (`HTTP 422`, neither persisted nor broadcast) that blocks obfuscated profanity/threats while allowing cricket banter.
- **M6 — Grounded AI Commentary & Ask-the-Match:**
  - *(a) Non-blocking commentary:* Background task generates one line of commentary from the single delivery fields only, persists it, and broadcasts `commentary_update` linked by `seq` without blocking ball delivery.
  - *(b) Zero-hallucination Q&A:* `POST /api/matches/:id/ask` computes exact stats deterministically from stored balls (`score`, `top scorer`, `top bowler`, `over summary`, `last N balls`, boundaries, extras, named players), verifies any LLM-phrased response contains no invented numbers, and refuses out-of-scope questions.
- **M7 — Product Quality & Daylight Pavilion UI:**
  - Bright **Daylight Pavilion & Street-Cricket** palette (`#FAF7F0` parchment canvas, `#F2ECE1` surface, `#FFFFFF` panels, `#D8CEBE` sand borders, `#183526` forest ink, `#B84A27` terracotta live/wickets, `#C48318` brass boundaries) with **Syne** display + **Work Sans** body typography and `tabular-nums` reserved for numeric stats.
  - Responsive mobile-first layout (`390px` zero horizontal overflow), loading/empty/error states, compact offline status pill, and WAI-ARIA `tablist`/`tabpanel` keyboard navigation (`ArrowLeft` / `ArrowRight`).

### Interactive 3D Gully Viewport & Replay Deck
- Built with **Three.js** + **React Three Fiber** (`frontend/components/Pitch3DCanvas.js`).
- Sunlit gully cricket pitch with articulated multi-part player rigs (`idle`, `bowl_runup`, `bowl_release`, `bat_swing`, `keeper_catch`), trajectory trails, bounce ripples, stump scatter on wickets, and confetti bursts on boundaries/wickets.
- Dedicated, non-overlapping 3-row control strip below the canvas:
  1. Matchup (`Ov X.Y • bowler to batter`) & **Speed Gun** (`km/h • delivery_type`).
  2. Camera presets (`Broadcast`, `Bowler`, `Keeper`, `Top-Down`) with smooth damped transitions + delivery counter.
  3. Transport controls (`Rewind`, `Pause`/`Play`, `0.25x`/`1x`), `seq` timeline scrubber, and **Jump to Live** (live WS ingestion keeps running while rewound).
- Clean **2D Lite Mode** SVG fallback when WebGL is unavailable or reduced motion is preferred.

### Good-to-Have & Bonus Features
- **G1 — Multi-Instance Redis Pub/Sub:** `RedisBroadcaster` in `backend/ws_hub.py` fans out balls, chat, commentary updates, and leaderboard updates across multiple instances when `REDIS_URL` is set.
- **G2 — Grounded Innings Summary (3 Highlights):** Automatically emitted as `innings_summary` when an innings ends (optionally phrased by the LLM with the same strict number-subset guardrail).
- **Bonus — Wicket Push Notifications:** Browser `Notification` API toggle (with Service Worker fallback) alerting on live wickets.
- **Bonus — Offline PWA Scorecard:** `manifest.json`, `icon.svg`, network-first `sw.js` (unregistered in local dev to prevent stale HMR chunks), and `localStorage` scorecard snapshots.

---

## Architecture

```txt
┌─────────────────────────────────────────────────────────────────────────┐
│ Frontend: Next.js 16 + React 19 + Three.js / R3F + PWA Service Worker   │
│  • /                → Featured Live Stage + Compact Fixture Rows        │
│  • /matches/[id]    → Sticky Scoreboard, 3D Pitch & Rewind Deck,        │
│                       Commentary, Over Predictor, Dugout Chat, Ask AI   │
└──────────────────────────┬────────────────────────────┬─────────────────┘
                           │ REST (/api/*)              │ WS (/ws?matchId&since)
                           ▼                            ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Backend: FastAPI + Uvicorn (websockets-sansio) + WebSocketHub           │
│  • Auth (scrypt + PyJWT) • Simulator (always-live `demo` <= 3s)         │
│  • Predictions & Auto-Scoring • Rate Limiter (5/10s) & 2-Layer Mod      │
│  • Non-Blocking AI Commentary • Grounded Match Analytics & Guardrail    │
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
| `POST` | `/api/matches/:id/simulate` | **Admin only** (`401`/`403` otherwise); emits `{count}` deliveries |

---

## Environment Variables & AI API Keys

Copy [`.env.example`](.env.example) to `backend/.env` (gitignored — **never commit real secrets**).

| Variable | Required | Default / Notes |
| :--- | :---: | :--- |
| `JWT_SECRET` | Prod | Long random secret for signing JWTs |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Optional | Seeds server-side `admin` account on startup |
| `STORE` | Optional | `sqlite` (local default) or `aurora` (prod Postgres) |
| `DEMO_SIM_INTERVAL_SECONDS` | Optional | `2.5` (clamped `<= 3.0s`) |
| `REDIS_URL` | Optional | Enables multi-instance WS Pub/Sub & Redis chat rate limits |
| `GROQ_API_KEY` | Optional | Checked 1st (`GROQ_MODEL=llama-3.1-8b-instant`) |
| `GEMINI_API_KEY` | Optional | Checked 2nd (`GEMINI_MODEL=gemini-2.0-flash`; also accepts `GOOGLE_API_KEY`) |
| `AI_GATEWAY_API_KEY` | Optional | Checked 3rd (`AI_SDK_DEFAULT_MODEL=gateway:anthropic/claude-haiku-4.5`) |
| `NEXT_PUBLIC_API_BASE` | Frontend prod | e.g. `https://<backend-host>/api` (leave blank locally to use Next.js proxy) |
| `NEXT_PUBLIC_WS_URL` | Frontend prod | e.g. `wss://<backend-host>/ws` (leave blank locally to use port `8000`) |

---

## Local Development Quickstart (Windows PowerShell)

```powershell
# Terminal 1 — Backend (FastAPI + always-live demo simulator)
Set-Location e:\GirlOnTheGully\backend
uv run uvicorn main:app --env-file .env --ws websockets-sansio --host 127.0.0.1 --port 8000 --reload

# Terminal 2 — Frontend (Next.js 16)
Set-Location e:\GirlOnTheGully\frontend
npm install
npm run dev
```

> Using `--ws websockets-sansio` avoids a `websockets.legacy` keepalive-ping `AssertionError` race when live frames overlap with ping frames.

---

## Verification & Automated Tests

```powershell
# Backend tests (18 passed: auth, roles, telemetry, 50-client WS fan-out,
# Redis Pub/Sub, predictions, chat 429/422 + obfuscation, AI guardrail, G2 summary)
Set-Location e:\GirlOnTheGully\backend
uv run pytest -v

# Frontend production build (Next.js 16 Turbopack)
Set-Location e:\GirlOnTheGully\frontend
npm run build
```

---

## Deployment

### 1. Backend (Persistent Container on Render / Railway / Fly.io)
Deploy [`backend/`](backend/) using [`backend/Dockerfile`](backend/Dockerfile) and [`render.yaml`](render.yaml) so WebSocket connections and the `demo` simulator loop stay persistently alive. Configure `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `STORE=sqlite` (or `aurora`), `DEMO_SIM_INTERVAL_SECONDS=2.5`, and optionally `REDIS_URL`, `GROQ_API_KEY`, or `GEMINI_API_KEY`.

### 2. Frontend (Vercel)
Deploy [`frontend/`](frontend/) on Vercel with:
- `NEXT_PUBLIC_API_BASE=https://<your-backend>/api`
- `NEXT_PUBLIC_WS_URL=wss://<your-backend>/ws`

Then update the live links at the top of this README.

---

## Walkthrough Architecture Notes

1. **How a reconnecting fan gets missed balls (zero gaps, zero duplicates):**
   When a client connects to `/ws?matchId=<id>&since=<last_seq>`, `_handle_match_websocket` in [`backend/main.py`](backend/main.py) subscribes the client's `asyncio.Queue` to `WebSocketHub` **before** querying storage for `seq > since`. It replays missed balls in ascending `seq` order while tracking `highest_seq_sent`, drops any buffered event with `seq <= highest_seq_sent`, and runs a DB gap-guard query if a live event ever jumps past `highest_seq_sent + 1`. The frontend also deduplicates by `seq`.
2. **How we stop the AI from inventing stats:**
   [`backend/match_analytics.py`](backend/match_analytics.py) computes every stat deterministically from stored ball rows. Whenever an LLM rephrases an answer or the 3 innings highlights, `_numbers_in_text(reply)` verifies every number is a subset of the numbers in the deterministic facts; any mismatch falls back to the deterministic text. Out-of-scope questions return an explicit refusal.
3. **What breaks first at 100,000 concurrent fans:**
   Single-process WebSocket JSON serialization/writes (~10k–25k sockets/process) and reconnect thundering-herd DB reads. Solved by scaling WS gateway nodes horizontally behind a load balancer using `RedisBroadcaster` (`G1`), pre-serializing each ball payload once per match per node, and serving reconnect replays from a hot Redis ring buffer / stream backed by Postgres read replicas.
