"use client";

import React from "react";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { formatDate, formatDateOnly } from "@/lib/format";
import { ownerOf, type Ledger } from "@/lib/chain/ledger";
import { listRowStyle, mutedStyle } from "./fields";

type Verdict = { label: string; variant: "success" | "warning" | "danger" | "info"; note: string };

export function packVerdict(ledger: Ledger, code: string, now = Math.floor(Date.now() / 1000)): Verdict {
  const pack = ledger.packs.get(code);
  if (!pack) return { label: "Not found", variant: "danger", note: "This code was never registered. Do not use the pack." };
  const batch = ledger.batches.get(pack.batchId)!;
  if (batch.recalled) return { label: "Recalled", variant: "danger", note: "This batch has been recalled. Do not use it." };
  if (pack.status === "quarantined") return { label: "On hold", variant: "danger", note: "Quality has not cleared this pack." };
  if (batch.expiry <= now) return { label: "Expired", variant: "danger", note: "This pack is past its expiry date." };
  if (pack.status === "sold") {
    return { label: "Already sold", variant: "warning", note: "Genuine code, already sold. Be wary if you are being sold it again." };
  }
  if (pack.boxId && ledger.boxes.get(pack.boxId)!.status === "shipped") {
    return { label: "In transit", variant: "info", note: "Genuine pack on its way between two holders." };
  }
  return { label: "Genuine", variant: "success", note: "Registered pack, in stock and not sold." };
}

export function PackSummary({ ledger, code }: { ledger: Ledger; code: string }) {
  const pack = ledger.packs.get(code);
  const batch = pack ? ledger.batches.get(pack.batchId)! : null;
  const verdict = packVerdict(ledger, code);

  return (
    <div data-testid="pack-summary" style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
      <div>
        <StatusBadge label={verdict.label} variant={verdict.variant} />
        <p style={{ ...mutedStyle, margin: "var(--space-2) 0 0 0" }}>{verdict.note}</p>
      </div>
      {pack && batch && (
        <>
          <div>
            <div style={listRowStyle}><span>Medicine</span><strong>{batch.name}</strong></div>
            <div style={listRowStyle}><span>Batch</span><strong>#{batch.id} · {batch.lot}</strong></div>
            <div style={listRowStyle}><span>Expiry</span><strong>{formatDateOnly(batch.expiry)}</strong></div>
            <div style={listRowStyle}><span>Made by</span><CopyableHash hash={batch.manufacturer} /></div>
            <div style={listRowStyle}><span>Held by</span><CopyableHash hash={ownerOf(ledger, pack)} /></div>
          </div>
          <div>
            <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>Journey</strong>
            {pack.trail.map((step, index) => (
              <div key={`${step.txHash}-${index}`} style={listRowStyle}>
                <span>
                  <strong>{step.label}</strong> by {step.by.slice(0, 6)}…{step.by.slice(-4)}
                  {step.to ? ` → ${step.to.slice(0, 6)}…${step.to.slice(-4)}` : ""}
                </span>
                <span style={mutedStyle}>{formatDate(step.time)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
