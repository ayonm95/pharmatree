"use client";

import React from "react";
import { CircleCheck, OctagonX, TriangleAlert, Truck } from "lucide-react";
import { PackSheet } from "@/components/PackSheet";
import { Card } from "@/components/ui/Card";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { formatDate, formatDateOnly } from "@/lib/format";
import { ownerOf, type Ledger } from "@/lib/chain/ledger";
import { holderName } from "@/lib/sheet";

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

const ICONS = { success: CircleCheck, warning: TriangleAlert, danger: OctagonX, info: Truck };

export function PackSummary({ ledger, code, account = "", heading: Heading = "h2" }: { ledger: Ledger; code: string; account?: string; heading?: "h1" | "h2" }) {
  const pack = ledger.packs.get(code);
  const batch = pack ? ledger.batches.get(pack.batchId)! : null;
  const verdict = packVerdict(ledger, code);
  const Icon = ICONS[verdict.variant];
  const inner = (address: string) => holderName(ledger, address, account).replace(/^You$/, "you");

  return (
    <div data-testid="pack-summary" className="pack-view">
      <section className={`verdict verdict-${verdict.variant}`} role="status">
        <Heading className="verdict-label"><Icon aria-hidden="true" strokeWidth={2.4} />{verdict.label}</Heading>
        <p className="verdict-note">{verdict.note}</p>
      </section>
      {pack && batch && (
        <div className="pack-view-body">
          <Card className="stack">
            <h2 className="preview-name">{batch.name}</h2>
            <dl className="facts">
              <div><dt>Batch</dt><dd>{batch.id}, {batch.lot}</dd></div>
              <div><dt>Expires</dt><dd>{formatDateOnly(batch.expiry)}</dd></div>
              <div><dt>Made by</dt><dd><CopyableHash hash={batch.manufacturer} /></dd></div>
              <div><dt>{pack.status === "sold" ? "Sold by" : "Held by"}</dt><dd><CopyableHash hash={ownerOf(ledger, pack)} /></dd></div>
            </dl>
            <div className={verdict.label === "Recalled" || verdict.label === "Expired" ? "is-void" : undefined}>
              <h3 style={{ marginBottom: "var(--space-3)" }}>This pack in its batch</h3>
              <PackSheet key={code} ledger={ledger} batch={batch} account={account} selected={code} />
            </div>
          </Card>
          <Card className="stack">
            <h2>Journey</h2>
            <ol className="journey">
              {pack.trail.map((step, index) => (
                <li key={`${step.txHash}-${index}`}>
                  <strong>{step.label}</strong> by {inner(step.by)}{step.to ? `, to ${inner(step.to)}` : ""}
                  <div className="muted small tabular-nums">{formatDate(step.time)}</div>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      )}
    </div>
  );
}
