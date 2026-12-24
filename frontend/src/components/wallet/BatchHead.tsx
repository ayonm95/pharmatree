import React from "react";
import type { Batch } from "@/lib/chain/ledger";
import { formatDateOnly } from "@/lib/format";

export function BatchAlert({ batch, now }: { batch: Batch; now: number }) {
  if (batch.recalled) return <p className="board-alert">Recalled. Do not sell or use these packs.</p>;
  if (batch.expiry <= now) return <p className="board-alert">Expired on {formatDateOnly(batch.expiry)}. Do not sell or use these packs.</p>;
  return null;
}

/** Class for the board around a batch nobody should use. */
export const batchTone = (batch: Batch, now: number) => (batch.recalled || batch.expiry <= now ? "is-void" : "");

export function BatchHead({ batch, children }: { batch: Batch; children?: React.ReactNode }) {
  return (
    <div className="batch-head">
      <div>
        <h3>{batch.name}</h3>
        <p className="muted small">Batch {batch.id}, {batch.lot}, expires {formatDateOnly(batch.expiry)}</p>
      </div>
      {children}
    </div>
  );
}
