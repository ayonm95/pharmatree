import React from "react";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { OverviewSkeleton } from "@/components/wallet/TabSkeletons";

export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading PharmaTree Dashboard"
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--color-bg-page)",
      }}
    >
      {/* Sticky Navigation Header Placeholder */}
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
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <Skeleton width="32px" height="32px" borderRadius="var(--radius-control)" />
          <Skeleton width="130px" height="20px" />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <Skeleton width="130px" height="36px" borderRadius="var(--radius-control)" />
          <Skeleton width="44px" height="44px" borderRadius="var(--radius-control)" />
        </div>
      </header>

      {/* Main Content Area */}
      <div style={{ display: "flex", flex: 1 }}>
        {/* Desktop Sidebar Placeholder */}
        <div
          className="desktop-sidebar"
          style={{
            width: "240px",
            borderRight: "1px solid var(--color-border-default)",
            backgroundColor: "var(--color-bg-surface)",
            padding: "var(--space-4)",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-3)",
          }}
        >
          <Skeleton width="100%" height="40px" borderRadius="var(--radius-control)" />
          <Skeleton width="100%" height="40px" borderRadius="var(--radius-control)" />
          <Skeleton width="100%" height="40px" borderRadius="var(--radius-control)" />
          <Skeleton width="100%" height="40px" borderRadius="var(--radius-control)" />
          <Skeleton width="100%" height="40px" borderRadius="var(--radius-control)" />
        </div>

        {/* Content Container */}
        <main
          style={{
            flex: 1,
            padding: "var(--space-6) var(--space-4)",
            maxWidth: "1280px",
            margin: "0 auto",
            width: "100%",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-6)",
          }}
        >
          {/* Top 4 Stat Cards */}
          <section
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "var(--space-4)",
            }}
          >
            {[1, 2, 3, 4].map((i) => (
              <Card
                key={i}
                padding="sm"
                style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
              >
                <Skeleton width="90px" height="12px" />
                <Skeleton width="160px" height="18px" />
              </Card>
            ))}
          </section>

          {/* Overview Tab Content Skeleton */}
          <OverviewSkeleton />
        </main>
      </div>
    </div>
  );
}
