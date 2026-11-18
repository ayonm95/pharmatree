"use client";

import React from "react";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";

export function PosInspectionSkeleton() {
  return (
    <Card
      padding="none"
      aria-busy="true"
      aria-label="Auditing On-Chain Provenance..."
      style={{
        minHeight: "560px",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--color-bg-surface)",
      }}
      className="fade-in"
    >
      {/* 1. Verdict & Status Header */}
      <div
        style={{
          padding: "var(--space-4) var(--space-6)",
          borderBottom: "1px solid var(--color-border-default)",
          backgroundColor: "var(--color-bg-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "var(--space-3)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <Skeleton width="28px" height="28px" borderRadius="var(--radius-pill)" />
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
            <Skeleton width="130px" height="18px" />
            <Skeleton width="190px" height="13px" />
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <Skeleton width="60px" height="22px" borderRadius="var(--radius-control)" />
          <Skeleton width="70px" height="22px" borderRadius="var(--radius-pill)" />
        </div>
      </div>

      {/* Main Body */}
      <div style={{ padding: "var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-5)", flex: 1 }}>
        {/* 2. Medication Info Grid */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
            <Skeleton width="20px" height="20px" borderRadius="var(--radius-pill)" />
            <Skeleton width="220px" height="18px" />
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
              gap: "var(--space-3)",
              backgroundColor: "var(--color-bg-muted)",
              padding: "var(--space-4)",
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--color-border-default)",
            }}
          >
            {[1, 2, 3, 4].map((i) => (
              <div key={i} style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                <Skeleton width="80px" height="12px" />
                <Skeleton width="110px" height="18px" />
              </div>
            ))}
          </div>
        </div>

        {/* 3. 5-Tier Audit Checklist */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
          <Skeleton width="240px" height="14px" style={{ marginBottom: "var(--space-1)" }} />
          {[
            "Tier 1: On-Chain Genesis Registration",
            "Tier 2: Anti-Replay & Double-Dispensing Lock",
            "Tier 3: Handshake Custody & Anti-Diversion",
            "Tier 4: Transit Integrity & Contamination",
            "Tier 5: Tamper Scratch Seal (Optional Inspection)",
          ].map((tierName, idx) => (
            <div
              key={idx}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "8px 12px",
                borderRadius: "var(--radius-control)",
                backgroundColor: "var(--color-bg-subtle)",
                border: "1px solid var(--color-border-default)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                <Skeleton width="12px" height="12px" borderRadius="var(--radius-pill)" />
                <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>{tierName}</span>
              </div>
              <Skeleton width="80px" height="18px" borderRadius="var(--radius-pill)" />
            </div>
          ))}
        </div>

        {/* 4. Action & Dispensing Section */}
        <div
          style={{
            marginTop: "auto",
            paddingTop: "var(--space-4)",
            borderTop: "1px solid var(--color-border-default)",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-3)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Skeleton width="120px" height="16px" />
            <Skeleton width="80px" height="24px" />
          </div>
          <Skeleton width="100%" height="48px" borderRadius="var(--radius-control)" />
        </div>
      </div>
    </Card>
  );
}
