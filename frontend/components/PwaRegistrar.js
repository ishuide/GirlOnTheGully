"use client";

import { useEffect } from "react";

export default function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    // In `next dev`, unregister any active SW and clear old chunk caches so
    // unhashed Turbopack dev chunks never mismatch fresh SSR HTML.
    if (process.env.NODE_ENV === "development") {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((reg) => reg.unregister())))
        .catch(() => undefined);
      if ("caches" in window) {
        window.caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys
                .filter((k) => k.startsWith("krikbuzz-live-"))
                .map((k) => window.caches.delete(k))
            )
          )
          .catch(() => undefined);
      }
      return;
    }

    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => reg.update().catch(() => undefined))
      .catch(() => {
        // Service worker registration is progressive enhancement; ignore errors in unsupported contexts.
      });
  }, []);

  return null;
}
