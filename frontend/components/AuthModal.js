"use client";

import { useEffect, useState } from "react";
import { useAuth } from "./AuthContext";

export default function AuthModal() {
  const { modalState, closeAuthModal, login, signup } = useAuth();
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (modalState.open) {
      setMode(modalState.mode || "login");
      setError("");
    }
  }, [modalState.open, modalState.mode]);

  useEffect(() => {
    if (!modalState.open) return;
    function onKeyDown(event) {
      if (event.key === "Escape") {
        closeAuthModal();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalState.open, closeAuthModal]);

  if (!modalState.open) {
    return null;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      if (mode === "signup") {
        await signup({ email: email.trim(), password, name: name.trim() });
      } else {
        await login({ email: email.trim(), password });
      }
      setName("");
      setEmail("");
      setPassword("");
      closeAuthModal();
    } catch (err) {
      setError(err?.message || "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeAuthModal();
      }}
    >
      <div className="modal-card">
        <div className="card-header">
          <h2 id="auth-modal-title" className="card-title">
            {mode === "signup" ? "Join the Dugout" : "Sign In to Krikbuzz Live"}
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={closeAuthModal}
            aria-label="Close authentication modal"
          >
            ✕
          </button>
        </div>

        <div className="pill-tabs" role="tablist" style={{ marginBottom: "1rem", width: "100%" }}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            className={`pill-tab ${mode === "login" ? "active" : ""}`}
            style={{ flex: 1 }}
            onClick={() => {
              setMode("login");
              setError("");
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "signup"}
            className={`pill-tab ${mode === "signup" ? "active" : ""}`}
            style={{ flex: 1 }}
            onClick={() => {
              setMode("signup");
              setError("");
            }}
          >
            Sign Up (Fan)
          </button>
        </div>

        {error && (
          <div className="alert alert-crimson" role="alert" style={{ marginBottom: "0.85rem" }}>
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="form-stack">
          {mode === "signup" && (
            <div>
              <label htmlFor="auth-name" className="field-label">
                Display Name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={1}
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Aarav"
                className="text-input"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="field-label">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@krikbuzz.live"
              className="text-input"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="field-label">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === "signup" ? 6 : 1}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="text-input"
            />
          </div>

          <button type="submit" className="btn btn-amber" disabled={submitting}>
            {submitting
              ? "Authenticating…"
              : mode === "signup"
              ? "Create Fan Account"
              : "Sign In"}
          </button>
        </form>
      </div>
    </div>
  );
}
