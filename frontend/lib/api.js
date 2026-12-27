const AUTH_STORAGE_KEY = "krikbuzz:auth";

export class ApiError extends Error {
  constructor(message, status, retryAfter = null, payload = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = retryAfter;
    this.payload = payload;
  }
}

export function getApiBase() {
  const configured = (process.env.NEXT_PUBLIC_API_BASE || "").trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return "/api";
}

export function buildMatchWsUrl(matchId, since = -1) {
  const qs = `matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(since)}`;
  const configuredWs = (process.env.NEXT_PUBLIC_WS_URL || "").trim();
  if (configuredWs) {
    const clean = configuredWs.replace(/\/+$/, "");
    const base = clean.endsWith("/ws") ? clean : `${clean}/ws`;
    return `${base}?${qs}`;
  }

  const configuredApi = (process.env.NEXT_PUBLIC_API_BASE || "").trim();
  if (/^https?:\/\//i.test(configuredApi)) {
    const parsed = new URL(configuredApi);
    const wsProto = parsed.protocol === "https:" ? "wss:" : "ws:";
    return `${wsProto}//${parsed.host}/ws?${qs}`;
  }

  if (typeof window !== "undefined") {
    const { protocol, hostname, port, host } = window.location;
    const wsProto = protocol === "https:" ? "wss:" : "ws:";
    // In local standalone `next dev` on port 3000, connect WS directly to FastAPI on port 8000.
    if ((hostname === "localhost" || hostname === "127.0.0.1") && port === "3000") {
      return `ws://127.0.0.1:8000/ws?${qs}`;
    }
    return `${wsProto}//${host}/ws?${qs}`;
  }

  return `ws://127.0.0.1:8000/ws?${qs}`;
}

export function getStoredAuth() {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.token === "string" && parsed.user) {
      return parsed;
    }
  } catch {
    // Ignore malformed storage entries.
  }
  return null;
}

export function setStoredAuth(authPayload) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authPayload));
  } catch {
    // Ignore storage quota errors.
  }
}

export function clearStoredAuth() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export async function apiFetch(path, options = {}) {
  const { method = "GET", body, token, headers = {}, signal } = options;
  const auth = token ? { token } : getStoredAuth();
  const reqHeaders = { ...headers };

  if (body !== undefined) {
    reqHeaders["Content-Type"] = "application/json";
  }
  if (auth?.token) {
    reqHeaders.Authorization = `Bearer ${auth.token}`;
  }

  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${getApiBase()}${normalizedPath}`;

  let response;
  try {
    response = await fetch(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    throw new ApiError(
      "Network unavailable — check your connection or server status.",
      0,
      null,
      err
    );
  }

  const retryAfterHeader = response.headers.get("Retry-After");
  const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) || null : null;

  let data = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  } else {
    const text = await response.text().catch(() => "");
    const trimmed = text.trim();
    const isHtml = /^<!doctype\s+html|^<html/i.test(trimmed);
    const isProxyDown =
      (response.status === 500 || response.status === 502 || response.status === 503) &&
      (isHtml || trimmed === "Internal Server Error" || trimmed === "Bad Gateway" || trimmed === "");
    const isLocalHost =
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1");
    data = trimmed || isProxyDown
      ? {
          detail: isProxyDown
            ? isLocalHost
              ? "Live FastAPI backend (127.0.0.1:8000) is offline — start the backend server to stream live deliveries."
              : `Backend API returned HTTP ${response.status}. Please try again shortly or check the server logs.`
            : isHtml
            ? isLocalHost
              ? `Backend API returned HTTP ${response.status}. Ensure the FastAPI server is running on port 8000.`
              : `Backend API returned HTTP ${response.status}.`
            : trimmed.slice(0, 240),
        }
      : null;
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    if (data?.detail) {
      if (typeof data.detail === "string") {
        message = data.detail;
      } else if (Array.isArray(data.detail)) {
        message = data.detail.map((item) => item.msg || JSON.stringify(item)).join("; ");
      }
    }
    throw new ApiError(message, response.status, retryAfter, data);
  }

  return data;
}

export function signupUser({ email, password, name }) {
  return apiFetch("/auth/signup", {
    method: "POST",
    body: { email, password, name },
  });
}

export function loginUser({ email, password }) {
  return apiFetch("/auth/login", {
    method: "POST",
    body: { email, password },
  });
}

export function fetchMatches(options = {}) {
  return apiFetch("/matches", options);
}

export function fetchMatchBalls(matchId, since = -1, options = {}) {
  return apiFetch(
    `/matches/${encodeURIComponent(matchId)}/balls?since=${encodeURIComponent(since)}`,
    options
  );
}

export function submitPrediction(matchId, { innings, over, bucket }) {
  return apiFetch(`/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: "POST",
    body: { innings, over, bucket },
  });
}

export function fetchLeaderboard(matchId) {
  return apiFetch(`/matches/${encodeURIComponent(matchId)}/leaderboard`);
}

export function fetchChatMessages(matchId, limit = 50) {
  return apiFetch(
    `/matches/${encodeURIComponent(matchId)}/chat?limit=${encodeURIComponent(limit)}`
  );
}

export function postChatMessage(matchId, text) {
  return apiFetch(`/matches/${encodeURIComponent(matchId)}/chat`, {
    method: "POST",
    body: { text },
  });
}

export function askTheMatch(matchId, question) {
  return apiFetch(`/matches/${encodeURIComponent(matchId)}/ask`, {
    method: "POST",
    body: { question },
  });
}

export function simulateMatch(matchId, count = 1) {
  return apiFetch(`/matches/${encodeURIComponent(matchId)}/simulate`, {
    method: "POST",
    body: { count },
  });
}
