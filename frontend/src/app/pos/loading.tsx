import React from "react";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { PosInspectionSkeleton } from "@/components/pos/PosInspectionSkeleton";

export default function PosLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading POS Terminal"
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--color-bg-page)",
      }}
    >
      {/* POS Top Header Placeholder */}
      <header
        style={{
          height: "64px",
          borderBottom: "1px solid var(--color-border-default)",
          backgroundColor: "var(--color-bg-surface)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 var(--space-4)",
          position: "sticky",
          top: 0,
          zIndex: "var(--z-sticky)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <Skeleton width="32px" height="32px" borderRadius="var(--radius-control)" />
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
            <Skeleton width="180px" height="18px" />
            <Skeleton width="120px" height="12px" />
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <Skeleton width="80px" height="32px" borderRadius="var(--radius-control)" />
          <Skeleton width="90px" height="32px" borderRadius="var(--radius-control)" />
          <Skeleton width="100px" height="32px" borderRadius="var(--radius-control)" />
        </div>
      </header>

      {/* Main 2-Column POS Workspace */}
      <main
        style={{
          flex: 1,
          maxWidth: "1400px",
          margin: "0 auto",
          width: "100%",
          padding: "var(--space-6) var(--space-4)",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
          gap: "var(--space-6)",
          alignItems: "start",
        }}
      >
        {/* Left Column: Camera / Scanner & Cart */}
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
          {/* Viewfinder Card with fixed 4:3 aspect ratio */}
          <Card padding="none" style={{ overflow: "hidden" }}>
            <div
              style={{
                width: "100%",
                aspectRatio: "4 / 3",
                backgroundColor: "var(--color-bg-muted)",
                position: "relative",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
              className="skeleton-pulse"
            >
              <Skeleton width="160px" height="16px" />
            </div>
            <div style={{ padding: "var(--space-4)", display: "flex", justifyContent: "space-between" }}>
              <Skeleton width="120px" height="32px" borderRadius="var(--radius-control)" />
              <Skeleton width="80px" height="32px" borderRadius="var(--radius-control)" />
            </div>
          </Card>

          {/* Barcode Input Card */}
          <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
            <Skeleton width="140px" height="14px" />
            <div style={{ display: "flex", gap: "var(--space-2)" }}>
              <Skeleton width="100%" height="44px" borderRadius="var(--radius-control)" />
              <Skeleton width="90px" height="44px" borderRadius="var(--radius-control)" />
            </div>
          </Card>

          {/* Cart Container */}
          <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)", minHeight: "140px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <Skeleton width="100px" height="16px" />
              <Skeleton width="50px" height="14px" />
            </div>
            <Skeleton width="100%" height="40px" borderRadius="var(--radius-control)" />
          </Card>
        </div>

        {/* Right Column: Pre-Inspection Skeleton */}
        <PosInspectionSkeleton />
      </main>
    </div>
  );
}
