import React from "react";
import type { Batch } from "@/lib/chain/ledger";
import { formatDate, formatDateOnly } from "@/lib/format";

export function BatchAlert({ batch, now }: { batch: Batch; now: number }) {
  if (batch.recalled) return <p className="board-alert">Recalled. Do not sell or use these packs.</p>;
  if (batch.expiry <= now) return <p className="board-alert">Expired on {formatDateOnly(batch.expiry)}. Do not sell or use these packs.</p>;
  return null;
}

/** What a recalled batch is still waiting for. Releasing held packs never lifts a recall. */
export function RecallNote({ batch, now, isAdmin }: { batch: Batch; now: number; isAdmin: boolean }) {
  if (!batch.recalled) return null;
  let next: string;
  if (batch.recallClearAfter === null) {
    next = "A Quality wallet must propose clearing, then the admin wallet confirms after 24 hours.";
  } else if (now < batch.recallClearAfter) {
    next = `Clearing is proposed. The admin wallet can confirm it from ${formatDate(batch.recallClearAfter)}.`;
  } else if (isAdmin) {
    next = "The 24-hour wait is over. Confirm clear to lift the recall.";
  } else {
    next = "The 24-hour wait is over. Connect the admin wallet and press Confirm clear.";
  }
  return <p className="muted small">Releasing a pack does not lift the recall. {next}</p>;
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
