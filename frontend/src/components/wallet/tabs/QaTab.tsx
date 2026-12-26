"use client";

import React, { useState } from "react";
import { PackSheet } from "@/components/PackSheet";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { parsePackCode } from "@/lib/chain/ids";
import type { Batch, Ledger } from "@/lib/chain/ledger";
import { holderName, medicineName, plural } from "@/lib/sheet";
import type { WalletActions } from "@/hooks/useWalletActions";
import type { UnitRecord } from "@/types/pharmatree";
import { BatchAlert, BatchHead, RecallNote, batchTone } from "../BatchHead";

interface QaTabProps {
  isQa: boolean;
  isAdmin: boolean;
  ledger: Ledger | null;
  units: UnitRecord[];
  actions: WalletActions;
}

export function QaTab({ isQa, isAdmin, ledger, units, actions }: QaTabProps) {
  const [input, setInput] = useState("");
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const code = parsePackCode(input);
  const pack = code ? ledger?.packs.get(code) : undefined;
  const held = units.filter((u) => u.status === 3);
  const batches = ledger ? [...ledger.batches.values()].reverse() : [];

  const recallAction = (b: Batch) => {
    if (!b.recalled) {
      return <Button size="sm" variant="danger" disabled={(!isQa && !isAdmin) || actions.loading} onClick={() => void actions.recallBatch(b.id)}>Recall batch</Button>;
    }
    if (b.recallClearAfter === null) {
      return <Button size="sm" variant="secondary" disabled={!isQa || actions.loading} onClick={() => void actions.proposeClearRecall(b.id)}>Propose clearing</Button>;
    }
    const early = now < b.recallClearAfter;
    return (
      <Button size="sm" variant="secondary" disabled={!isAdmin || actions.loading || early} onClick={() => void actions.clearRecall(b.id)}>
        {early ? "Admin can confirm after 24h" : "Confirm clear"}
      </Button>
    );
  };

  return (
    <>
      {!isQa && !isAdmin && <p className="notice notice-info">View only. Changes need a wallet with the Quality role.</p>}

      <Card padding="lg" className="stack" style={{ gap: "var(--space-6)" }}>
        <div className="field">
          <label htmlFor="hold-code" className="field-label">Hold or release one pack</label>
          <div className="inline-form">
            <input id="hold-code" className="input font-mono" autoComplete="off" spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} placeholder="0x…" />
            <Button variant="danger" disabled={!isQa || actions.loading || pack?.status !== "active"} onClick={() => void actions.quarantinePack(code!).then((ok) => ok && setInput(""))}>Hold</Button>
            <Button variant="secondary" disabled={!isQa || actions.loading || pack?.status !== "quarantined"} onClick={() => void actions.releasePack(code!).then((ok) => ok && setInput(""))}>Release</Button>
          </div>
          {input && !code && <p className="error-text">That is not a pack code.</p>}
          {code && ledger && !pack && <p className="error-text">This code was never registered.</p>}
        </div>

        <div className="stack">
          <h2>On hold</h2>
          {held.length === 0 ? (
            <p className="muted">Nothing is on hold.</p>
          ) : (
            <ul className="rows">
              {held.map((u) => (
                <li key={u.id} className="row-between">
                  <span>
                    <strong>{plural(Number(u.quantity), "pack")} of {medicineName(u.metadata)}</strong>{" "}
                    <span className="muted">with {holderName(ledger, u.currentOwner)}, batch {u.rootId}</span>
                  </span>
                  <Button size="sm" disabled={!isQa || actions.loading} onClick={() => void actions.reclaimUnit(u.id)}>Release hold</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <section className="stack">
        <h2>Batches</h2>
        {ledger && batches.length === 0 && <p className="muted">No batches yet.</p>}
        <div className="batch-grid">
          {ledger && batches.map((b) => (
            <Card key={b.id} className={`stack ${batchTone(b, now)}`}>
              <BatchAlert batch={b} now={now} />
              <BatchHead batch={b}>{recallAction(b)}</BatchHead>
              <RecallNote batch={b} now={now} isAdmin={isAdmin} />
              <PackSheet ledger={ledger} batch={b} />
            </Card>
          ))}
        </div>
      </section>
    </>
  );
}
