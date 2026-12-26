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
        <div className="nav-brand-group">
          <Link href="/" className="brand-link" aria-label="Krikbuzz Live Match Lobby">
            <span className="brand-crest" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="9" stroke="#FBBF24" strokeWidth="2.1" />
                <path
                  d="M8.5 6.8C10.8 9.8 10.8 14.2 8.5 17.2M15.5 6.8C13.2 9.8 13.2 14.2 15.5 17.2"
                  stroke="#D9F99D"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeDasharray="2 2"
                />
              </svg>
            </span>
            <span className="brand-title">
              KRIKBUZZ <span className="brand-accent">GULLY LIVE</span>
            </span>
          </Link>

          <Link href="/matches/demo" className="nav-live-pill" aria-label="Watch live demo match">
            <span className="pulse-dot" />
            <span>MOHALLA LIVE • MUM vs BLR</span>
          </Link>
        </div>

        <nav className="nav-actions" aria-label="Account and connection controls">
          {!isOnline && (
            <span className="badge badge-crimson" role="status">
              Offline
            </span>
          )}

          {installPrompt && (
            <button
              type="button"
              className="btn btn-emerald btn-sm"
              onClick={handleInstallClick}
            >
              Install
            </button>
          )}

          {isAuthenticated ? (
            <div className="nav-profile-group">
              <span className="nav-user-chip" title={user.email}>
                <span className="nav-avatar" aria-hidden="true">
                  {(user.name || "U").slice(0, 1).toUpperCase()}
                </span>
                <span className="nav-user-name">{user.name}</span>
                {isAdmin && <span className="nav-role-tag">ADMIN</span>}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={logout}
              >
                Sign Out
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-amber btn-sm"
              onClick={() => openAuthModal("login")}
            >
              Sign In
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}
