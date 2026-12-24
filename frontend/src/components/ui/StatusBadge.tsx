import React from "react";

type Variant = "success" | "warning" | "danger" | "info";

const PIP: Record<Variant, string> = { success: "is-stock", warning: "is-transit", danger: "is-hold", info: "is-sold" };

/** A status in words, led by the same mark the pack sheet uses. */
export function StatusBadge({ label, variant }: { label: string; variant: Variant }) {
  return (
    <span className={`status status-${variant}`}>
      <span className={`pip ${PIP[variant]}`} aria-hidden="true" />
      {label}
    </span>
  );
}
