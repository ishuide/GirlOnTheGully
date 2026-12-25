"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  clearStoredAuth,
  getStoredAuth,
  loginUser,
  setStoredAuth,
  signupUser,
} from "../lib/api";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [auth, setAuth] = useState(null);
  const [hydrated, setHydrated] = useState(false);
  const [modalState, setModalState] = useState({ open: false, mode: "login" });

  useEffect(() => {
    const saved = getStoredAuth();
    if (saved) {
      setAuth(saved);
    }
    setHydrated(true);
  }, []);

  const login = useCallback(async ({ email, password }) => {
    const data = await loginUser({ email, password });
    const next = { token: data.token, user: data.user };
    setStoredAuth(next);
    setAuth(next);
    return next;
  }, []);

  const signup = useCallback(async ({ email, password, name }) => {
    const data = await signupUser({ email, password, name });
    const next = { token: data.token, user: data.user };
    setStoredAuth(next);
    setAuth(next);
    return next;
  }, []);

  const logout = useCallback(() => {
    clearStoredAuth();
    setAuth(null);
  }, []);

  const openAuthModal = useCallback((mode = "login") => {
    setModalState({ open: true, mode });
  }, []);

  const closeAuthModal = useCallback(() => {
    setModalState((prev) => ({ ...prev, open: false }));
  }, []);

  return (
    <AuthContext.Provider
      value={{
        token: auth?.token || null,
        user: auth?.user || null,
        hydrated,
        isAuthenticated: Boolean(auth?.token && auth?.user),
        isAdmin: auth?.user?.role === "admin",
        login,
        signup,
        logout,
        modalState,
        openAuthModal,
        closeAuthModal,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
