"use client";

import React, { useEffect, useState } from "react";
import bwipjs from "bwip-js";
import { Printer, Eye, EyeOff, ShieldCheck } from "lucide-react";
import { generateQrDataUrl } from "@/lib/qr";
import {
  buildGs1DigitalLink,
  formatGs1ElementDataMatrixString,
  formatGtin14,
} from "@/lib/gs1";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

export interface UnitLabelPrintProps {
  gtin: string;
  lot: string;
  serial: string;
  expiryYYMMDD?: string;
  scratchSecret?: string;
  unitHash?: string;
  baseUrl?: string;
}

function formatScratchCode(secret: string): string {
  const clean = secret.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  if (clean.length === 12) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}`;
  }
  return clean;
}

export function UnitLabelPrint({
  gtin,
  lot,
  serial,
  expiryYYMMDD,
  scratchSecret,
  unitHash,
  baseUrl,
}: UnitLabelPrintProps) {
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [dataMatrixUrl, setDataMatrixUrl] = useState("");
  const [showSecret, setShowSecret] = useState(false);

  const gtin14 = formatGtin14(gtin);
  const origin =
    baseUrl ||
    (typeof window !== "undefined" ? window.location.origin : "https://pharmatree.io");
  const digitalLink = buildGs1DigitalLink({
    gtin: gtin14,
    lot,
    serial,
    expiry: expiryYYMMDD,
    baseUrl: origin,
  });
  const dmString = formatGs1ElementDataMatrixString({
    gtin: gtin14,
    lot,
    serial,
    expiry: expiryYYMMDD,
  });

  useEffect(() => {
    let cancelled = false;
    async function render() {
      try {
        const qr = await generateQrDataUrl(digitalLink);
        const canvas = document.createElement("canvas");
        bwipjs.toCanvas(canvas, {
          bcid: "datamatrix",
          text: dmString,
          scale: 3,
          includetext: false,
        });
        if (!cancelled) {
          setQrDataUrl(qr);
          setDataMatrixUrl(canvas.toDataURL("image/png"));
        }
      } catch {
        // ignore rendering errors in SSR/non-canvas contexts
      }
    }
    void render();
    return () => {
      cancelled = true;
    };
  }, [digitalLink, dmString]);

  return (
    <Card padding="md" data-testid="unit-label-print">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-2)",
          flexWrap: "wrap",
          marginBottom: "var(--space-3)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <ShieldCheck size={18} color="var(--color-primary)" />
          <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>
            GS1 Unit Label (Digital Link QR + DataMatrix + Scratch Seal)
          </strong>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          icon={<Printer size={14} />}
          onClick={() => {
            if (typeof window !== "undefined") window.print();
          }}
        >
          Print Unit Label
        </Button>
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "var(--space-4)",
          alignItems: "center",
          backgroundColor: "#ffffff",
          color: "#0f172a",
          padding: "var(--space-3)",
          borderRadius: "var(--radius-control)",
          border: "1px solid #cbd5e1",
        }}
      >
        {qrDataUrl && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={qrDataUrl} alt={`GS1 Digital Link QR for ${serial}`} width={110} height={110} />
        )}
        {dataMatrixUrl && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={dataMatrixUrl} alt={`GS1 DataMatrix for ${serial}`} width={96} height={96} />
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
          <div><strong>GTIN (01):</strong> <span style={{ fontFamily: "var(--font-mono)" }}>{gtin14}</span></div>
          <div><strong>Lot (10):</strong> <span style={{ fontFamily: "var(--font-mono)" }}>{lot}</span></div>
          <div><strong>Serial (21):</strong> <span style={{ fontFamily: "var(--font-mono)" }}>{serial}</span></div>
          {expiryYYMMDD && <div><strong>Expiry (17):</strong> {expiryYYMMDD}</div>}
          {unitHash && (
            <div style={{ wordBreak: "break-all" }}>
              <strong>Unit Hash:</strong> <span style={{ fontFamily: "var(--font-mono)" }}>{unitHash}</span>
            </div>
          )}
          {scratchSecret && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "4px" }}>
              <strong>Scratch Seal (12-char Base32):</strong>
              <span
                data-testid="unit-label-scratch-seal"
                style={{
                  fontFamily: "var(--font-mono)",
                  fontWeight: 700,
                  padding: "2px 6px",
                  backgroundColor: "#f1f5f9",
                  borderRadius: "4px",
                }}
              >
                {showSecret ? formatScratchCode(scratchSecret) : "••••-••••-••••"}
              </span>
              <button
                type="button"
                onClick={() => setShowSecret((s) => !s)}
                aria-label={showSecret ? "Hide scratch seal" : "Reveal scratch seal"}
                style={{
                  border: "1px solid #cbd5e1",
                  background: "#ffffff",
                  borderRadius: "4px",
                  padding: "2px 6px",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  fontSize: "11px",
                }}
              >
                {showSecret ? <EyeOff size={12} /> : <Eye size={12} />}
                <span>{showSecret ? "Hide" : "Reveal"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
