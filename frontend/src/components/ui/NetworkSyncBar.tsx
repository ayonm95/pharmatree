"use client";

import React from "react";

export interface NetworkSyncBarProps {
  active: boolean;
  label?: string;
}

export function NetworkSyncBar({
  active,
  label = "Reading the blockchain",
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
        height: "3px",
        zIndex: 9999,
        pointerEvents: "none",
        opacity: active ? 1 : 0,
        transition: "opacity 200ms ease-out",
        overflow: "hidden",
        backgroundColor: "transparent",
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
              background: "var(--color-primary)",
              transform: "translate3d(0, 0, 0)",
            }}
            className="sync-shimmer"
          />
          <span className="sr-only">
            {label}
          </span>
        </>
      )}
    </div>
  );
}
