"use client";

import { useEffect, useRef, useState } from "react";
import { postChatMessage } from "../lib/api";
import { useAuth } from "./AuthContext";

export default function FanChatPanel({ matchId, messages, loading, onMessagePosted }) {
  const { isAuthenticated, openAuthModal } = useAuth();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [moderationAlert, setModerationAlert] = useState("");
  const [cooldownSec, setCooldownSec] = useState(0);
  const streamRef = useRef(null);

  useEffect(() => {
    if (streamRef.current) {
      streamRef.current.scrollTop = streamRef.current.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSec]);

  async function handleSend(event) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending || cooldownSec > 0) return;

    if (!isAuthenticated) {
      openAuthModal("login");
      return;
    }

    setModerationAlert("");
    setSending(true);
    try {
      const created = await postChatMessage(matchId, trimmed);
      setText("");
      onMessagePosted?.(created);
    } catch (err) {
      if (err?.status === 429) {
        const wait = err.retryAfter || 5;
        setCooldownSec(wait);
      } else if (err?.status === 422) {
        setModerationAlert(
          err.message || "Message rejected by AI Umpire moderation (HTTP 422)."
        );
      } else {
        setModerationAlert(err?.message || "Unable to send chat message.");
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card" aria-label="Live Fan Dugout Chat">
      <div className="card-header">
        <h2 className="card-title">Tapri Pe Charcha • Live Chat</h2>
        <span className="badge badge-slate">5 msgs / 10s • AI Moderated</span>
      </div>

      {loading ? (
        <div className="skeleton" style={{ height: "12rem", marginBottom: "0.75rem" }} />
      ) : (
        <div
          ref={streamRef}
          className="chat-stream"
          role="log"
          aria-live="polite"
          aria-label="Fan chat messages"
        >
          {(!messages || messages.length === 0) ? (
            <div className="empty-state" style={{ border: 0 }}>
              No banter in the dugout yet — drop the first cheer!
            </div>
          ) : (
            messages.map((msg) => (
              <div key={msg.id} className="chat-bubble">
                <span className="chat-author">{msg.user_name}</span>
                <span>{msg.text}</span>
              </div>
            ))
          )}
        </div>
      )}

      {cooldownSec > 0 && (
        <div className="alert alert-amber" role="alert" style={{ marginBottom: "0.65rem" }}>
          <span>
            Rate limit active (5 msgs / 10s). Slow down — try again in{" "}
            <strong className="mono">{cooldownSec}s</strong>.
          </span>
        </div>
      )}

      {moderationAlert && (
        <div className="alert alert-crimson" role="alert" style={{ marginBottom: "0.65rem" }}>
          <span>{moderationAlert}</span>
        </div>
      )}

      {!isAuthenticated ? (
        <button
          type="button"
          className="btn btn-ghost"
          style={{ width: "100%" }}
          onClick={() => openAuthModal("login")}
        >
          Sign In to Join Live Chat
        </button>
      ) : (
        <form onSubmit={handleSend} className="input-row">
          <label htmlFor="fan-chat-input" style={{ position: "absolute", left: "-9999px" }}>
            Chat message
          </label>
          <input
            id="fan-chat-input"
            type="text"
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Cheer your team (clean cricket banter)…"
            className="text-input"
            disabled={sending || cooldownSec > 0}
          />
          <button
            type="submit"
            className="btn btn-amber"
            disabled={!text.trim() || sending || cooldownSec > 0}
          >
            {sending ? "…" : "Send"}
          </button>
        </form>
      )}
    </section>
  );
}
