"use client";

import React from "react";

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * Smooth vertical odometer digit reel for broadcast score, overs, CRR, and Speed Gun.
 * Hydration-safe (deterministic initial markup) and respects prefers-reduced-motion via CSS.
 */
export default function RollingNumber({ value, className = "" }) {
  const str = String(value ?? "");

  return (
    <span className={`rolling-num tabular-nums ${className}`} aria-label={str}>
      {str.split("").map((ch, idx) => {
        const digit = ch >= "0" && ch <= "9" ? Number(ch) : null;
        if (digit === null) {
          return (
            <span key={`sep-${idx}-${ch}`} className="rolling-sep" aria-hidden="true">
              {ch}
            </span>
          );
        }
        return (
          <span key={`col-${idx}`} className="rolling-digit-window" aria-hidden="true">
            <span
              className="rolling-digit-reel"
              style={{ transform: `translate3d(0, -${digit * 10}%, 0)` }}
            >
              {DIGITS.map((d) => (
                <span key={d} className="rolling-digit-cell">
                  {d}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}
