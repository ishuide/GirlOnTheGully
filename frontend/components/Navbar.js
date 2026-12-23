"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "./AuthContext";

export default function Navbar() {
  const { user, isAuthenticated, isAdmin, logout, openAuthModal } = useAuth();
  const [isOnline, setIsOnline] = useState(true);
  const [installPrompt, setInstallPrompt] = useState(null);

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onBeforeInstall = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
    };
  }, []);

  async function handleInstallClick() {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    setInstallPrompt(null);
  }

  return (
    <header className="navbar">
      <div className="navbar-inner">
        <Link href="/" className="brand-link" aria-label="Krikbuzz Live Match Lobby">
          <span className="brand-crest" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="9" stroke="#F59E0B" strokeWidth="2" />
              <path
                d="M8.5 6.8C10.8 9.8 10.8 14.2 8.5 17.2M15.5 6.8C13.2 9.8 13.2 14.2 15.5 17.2"
                stroke="#EF4444"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeDasharray="2 2"
              />
            </svg>
          </span>
          <span>
            <span className="brand-title">
              KRIKBUZZ <span className="brand-accent">LIVE</span>
            </span>
            <span className="brand-sub">Gully to Stadium • Chai &amp; Dugout</span>
          </span>
        </Link>

        <nav className="nav-actions" aria-label="Account and connection controls">
          {!isOnline && (
            <span className="badge badge-crimson" role="status">
              Offline PWA Mode
            </span>
          )}

          {installPrompt && (
            <button
              type="button"
              className="btn btn-emerald btn-sm"
              onClick={handleInstallClick}
            >
              Install App
            </button>
          )}

          <Link href="/matches/demo" className="btn btn-ghost btn-sm">
            <span className="pulse-dot" style={{ color: "var(--emerald)" }} />
            Demo Live
          </Link>

          {isAuthenticated ? (
            <>
              <span className="badge badge-slate" title={user.email}>
                <span>{user.name}</span>
                <span
                  className={`badge ${isAdmin ? "badge-amber" : "badge-live"}`}
                  style={{ padding: "0.08rem 0.42rem", fontSize: "0.66rem" }}
                >
                  {isAdmin ? "ADMIN" : "FAN"}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={logout}
              >
                Logout
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => openAuthModal("login")}
              >
                Sign In
              </button>
              <button
                type="button"
                className="btn btn-amber btn-sm"
                onClick={() => openAuthModal("signup")}
              >
                Join Dugout
              </button>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
