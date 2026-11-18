"use client";

import React from "react";

export interface NetworkSyncBarProps {
  active: boolean;
  label?: string;
}

export function NetworkSyncBar({
  active,
  label = "Synchronizing blockchain data...",
}: NetworkSyncBarProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: "2px",
        zIndex: 9999,
        pointerEvents: "none",
        opacity: active ? 1 : 0,
        transition: "opacity 200ms ease-out",
        overflow: "hidden",
        backgroundColor: active ? "var(--color-bg-muted)" : "transparent",
      }}
    >
      {active && (
        <>
          <div
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              width: "100%",
              background: "linear-gradient(90deg, transparent 0%, var(--color-primary) 50%, #2dd4bf 80%, transparent 100%)",
              transform: "translate3d(0, 0, 0)",
            }}
            className="sync-shimmer"
          />
          <span
            style={{
              position: "absolute",
              width: "1px",
              height: "1px",
              padding: 0,
              margin: "-1px",
              overflow: "hidden",
              clip: "rect(0, 0, 0, 0)",
              whiteSpace: "nowrap",
              border: 0,
            }}
          >
            {label}
          </span>
        </>
      )}
    </div>
  );
}
