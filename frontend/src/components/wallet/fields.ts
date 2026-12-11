import type { CSSProperties } from "react";

export const inputStyle: CSSProperties = {
  height: "44px",
  padding: "0 var(--space-3)",
  borderRadius: "var(--radius-control)",
  border: "1px solid var(--color-border-default)",
  backgroundColor: "var(--color-bg-surface)",
  fontSize: "var(--text-sm)",
  color: "var(--color-text-main)",
  width: "100%",
};

export const labelStyle: CSSProperties = {
  display: "block",
  marginBottom: "var(--space-1)",
  fontSize: "var(--text-xs)",
  fontWeight: 600,
  color: "var(--color-text-main)",
  textTransform: "uppercase",
  letterSpacing: "0.05em",
};

export const headingStyle: CSSProperties = {
  margin: "0 0 var(--space-4) 0",
  fontSize: "var(--text-lg)",
  fontWeight: 700,
  color: "var(--color-text-main)",
};

export const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--color-text-muted)" };

export const listRowStyle: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "var(--space-2)",
  padding: "var(--space-3) 0",
  borderBottom: "1px solid var(--color-border-subtle)",
  fontSize: "var(--text-sm)",
  color: "var(--color-text-main)",
};
