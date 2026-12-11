"use client";

import React, { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { parsePackCode } from "@/lib/chain/ids";
import type { Ledger } from "@/lib/chain/ledger";
import type { WalletActions } from "@/hooks/useWalletActions";
import type { UnitRecord } from "@/types/pharmatree";
import { headingStyle, inputStyle, labelStyle, listRowStyle, mutedStyle } from "../fields";

interface QaTabProps {
  isQa: boolean;
  isAdmin: boolean;
  ledger: Ledger | null;
  units: UnitRecord[];
  actions: WalletActions;
}

export function QaTab({ isQa, isAdmin, ledger, units, actions }: QaTabProps) {
  const [input, setInput] = useState("");
  const code = parsePackCode(input);
  const pack = code ? ledger?.packs.get(code) : undefined;
  const held = units.filter((u) => u.status === 3);
  const batches = ledger ? [...ledger.batches.values()].reverse() : [];
  const [now] = useState(() => Math.floor(Date.now() / 1000));

  return (
    <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
      {!isQa && !isAdmin && <p style={mutedStyle}>View only. Changes need a wallet with the Quality (QA) role.</p>}

      <Card padding="lg">
        <h2 style={headingStyle}>Packs on hold</h2>
        {held.length === 0 && <p style={mutedStyle}>Nothing is on hold.</p>}
        {held.map((u) => (
          <div key={u.id} style={listRowStyle}>
            <span>#{u.displayId} · {u.metadata.split(",")[0]} · {u.quantity} packs</span>
            <Button size="sm" variant="primary" disabled={!isQa || actions.loading} onClick={() => void actions.reclaimUnit(u.id)}>
              Release hold
            </Button>
          </div>
        ))}

        <div style={{ marginTop: "var(--space-5)" }}>
          <label htmlFor="hold-code" style={labelStyle}>Put one pack on hold (or release it)</label>
          <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
            <input
              id="hold-code"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Pack code"
              style={{ ...inputStyle, flex: 1, minWidth: "220px", fontFamily: "var(--font-mono)" }}
            />
            <Button
              variant="danger"
              disabled={!isQa || actions.loading || pack?.status !== "active"}
              onClick={() => void actions.quarantinePack(code!).then((ok) => ok && setInput(""))}
            >
              Hold
            </Button>
            <Button
              variant="secondary"
              disabled={!isQa || actions.loading || pack?.status !== "quarantined"}
              onClick={() => void actions.releasePack(code!).then((ok) => ok && setInput(""))}
            >
              Release
            </Button>
          </div>
        </div>
      </Card>

      <Card padding="lg">
        <h2 style={headingStyle}>Batches and recalls</h2>
        {batches.length === 0 && <p style={mutedStyle}>No batches yet.</p>}
        {batches.map((b) => (
          <div key={b.id} style={listRowStyle}>
            <span>
              #{b.id} · {b.name} · {b.lot}
              {b.recalled ? " · RECALLED" : ""}
            </span>
            {!b.recalled && (
              <Button size="sm" variant="danger" disabled={(!isQa && !isAdmin) || actions.loading} onClick={() => void actions.recallBatch(b.id)}>
                Recall
              </Button>
            )}
            {b.recalled && b.recallClearAfter === null && (
              <Button size="sm" variant="secondary" disabled={!isQa || actions.loading} onClick={() => void actions.proposeClearRecall(b.id)}>
                Propose clearing
              </Button>
            )}
            {b.recalled && b.recallClearAfter !== null && (
              <Button
                size="sm"
                variant="secondary"
                disabled={!isAdmin || actions.loading || now < b.recallClearAfter}
                onClick={() => void actions.clearRecall(b.id)}
              >
                {now < b.recallClearAfter ? "Admin can confirm after 24h" : "Confirm clear"}
              </Button>
            )}
          </div>
        ))}
      </Card>
    </div>
  );
}
