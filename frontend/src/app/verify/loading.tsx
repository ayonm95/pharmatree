import React from "react";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";

export default function VerifyLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading Public Provenance Verification"
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--color-bg-page)",
      }}
    >
      {/* Header Placeholder */}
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
          <Skeleton width="170px" height="20px" />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <Skeleton width="88px" height="32px" borderRadius="var(--radius-control)" />
          <Skeleton width="100px" height="36px" borderRadius="var(--radius-control)" />
        </div>
      </header>

      {/* Main Container */}
      <main
        style={{
          flex: 1,
          maxWidth: "880px",
          margin: "0 auto",
          width: "100%",
          padding: "var(--space-8) var(--space-4)",
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-6)",
        }}
      >
        {/* Search Header Skeleton */}
        <section
          style={{
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "var(--space-3)",
          }}
        >
          <Skeleton width="340px" height="32px" />
          <Skeleton width="520px" height="18px" />
          <div
            style={{
              width: "100%",
              maxWidth: "580px",
              display: "flex",
              gap: "var(--space-2)",
              marginTop: "var(--space-2)",
            }}
          >
            <Skeleton width="100%" height="44px" borderRadius="var(--radius-control)" />
            <Skeleton width="110px" height="44px" borderRadius="var(--radius-control)" />
          </div>
        </section>

        {/* Verdict Alert Skeleton */}
        <Card
          padding="lg"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "var(--space-4)",
            border: "1px solid var(--color-border-default)",
          }}
        >
          <Skeleton width="44px" height="44px" borderRadius="var(--radius-pill)" />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
            <Skeleton width="220px" height="20px" />
            <Skeleton width="100%" height="14px" />
            <Skeleton width="80%" height="14px" />
          </div>
        </Card>

        {/* Product Details & 5-Tier Audit Card Skeleton */}
        <Card padding="none" style={{ overflow: "hidden" }}>
          <div
            style={{
              padding: "var(--space-4) var(--space-6)",
              borderBottom: "1px solid var(--color-border-default)",
              backgroundColor: "var(--color-bg-subtle)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "center" }}>
              <Skeleton width="24px" height="24px" borderRadius="var(--radius-pill)" />
              <Skeleton width="140px" height="18px" />
            </div>
            <Skeleton width="90px" height="24px" borderRadius="var(--radius-pill)" />
          </div>
          <div style={{ padding: "var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                gap: "var(--space-3)",
                backgroundColor: "var(--color-bg-muted)",
                padding: "var(--space-4)",
                borderRadius: "var(--radius-control)",
              }}
            >
              {[1, 2, 3, 4].map((i) => (
                <div key={i} style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                  <Skeleton width="70px" height="12px" />
                  <Skeleton width="120px" height="16px" />
                </div>
              ))}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
              {[1, 2, 3, 4, 5].map((i) => (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "8px 12px",
                    borderRadius: "var(--radius-control)",
                    backgroundColor: "var(--color-bg-subtle)",
                    border: "1px solid var(--color-border-default)",
                  }}
                >
                  <Skeleton width="200px" height="14px" />
                  <Skeleton width="90px" height="18px" borderRadius="var(--radius-pill)" />
                </div>
              ))}
            </div>
          </div>
        </Card>

        {/* Timeline Skeleton */}
        <Card padding="md" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
          <Skeleton width="180px" height="18px" />
          {[1, 2, 3].map((i) => (
            <div key={i} style={{ display: "flex", gap: "var(--space-4)", alignItems: "center" }}>
              <Skeleton width="32px" height="32px" borderRadius="var(--radius-pill)" />
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                <Skeleton width="160px" height="16px" />
                <Skeleton width="280px" height="12px" />
              </div>
              <Skeleton width="80px" height="12px" />
            </div>
          ))}
        </Card>
      </main>
    </div>
  );
}
