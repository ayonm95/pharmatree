"use client";

import React, { useEffect, useState } from "react";
import bwipjs from "bwip-js";
import { Printer, Download, ExternalLink, PackageCheck } from "lucide-react";
import { generateQrDataUrl } from "@/lib/qr";
import { generateSscc18 } from "@/lib/gs1";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

export interface BoxLabelPrintProps {
  boxId: string;
  sscc?: string | null;
  unitCount: number;
  batchId?: number | string;
  lot?: string;
  expiry?: number | string;
  baseUrl?: string;
}

export function BoxLabelPrint({
  boxId,
  sscc,
  unitCount,
  batchId,
  lot,
  expiry,
  baseUrl,
}: BoxLabelPrintProps) {
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [ssccBarcodeUrl, setSsccBarcodeUrl] = useState("");
  const [ssccDmUrl, setSsccDmUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const effectiveSscc = sscc && /^\d{18}$/.test(sscc) ? sscc : generateSscc18(boxId);
  const ssccElementString = `(00)${effectiveSscc}`;
  const origin =
    baseUrl ||
    (typeof window !== "undefined" ? window.location.origin : "https://pharmatree.io");
  const boxQrPayload = `${origin.replace(/\/$/, "")}/box/${encodeURIComponent(boxId)}`;

  const expiryDisplay = (() => {
    if (!expiry) return "N/A";
    if (typeof expiry === "number" || /^\d{9,}$/.test(String(expiry))) {
      const ts = Number(expiry);
      if (ts > 0) {
        return new Date(ts * 1000).toISOString().split("T")[0];
      }
    }
    return String(expiry);
  })();

  useEffect(() => {
    let cancelled = false;
    async function renderCodes() {
      try {
        setError(null);
        const qr = await generateQrDataUrl(boxQrPayload);

        const canvas128 = document.createElement("canvas");
        bwipjs.toCanvas(canvas128, {
          bcid: "gs1-128",
          text: ssccElementString,
          scale: 2,
          height: 12,
          includetext: true,
          textxalign: "center",
        });

        const canvasDm = document.createElement("canvas");
        bwipjs.toCanvas(canvasDm, {
          bcid: "datamatrix",
          text: ssccElementString,
          scale: 3,
          includetext: false,
        });

        if (!cancelled) {
          setQrDataUrl(qr);
          setSsccBarcodeUrl(canvas128.toDataURL("image/png"));
          setSsccDmUrl(canvasDm.toDataURL("image/png"));
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || "Failed to render GS1 SSCC-18 box label.");
        }
      }
    }
    void renderCodes();
    return () => {
      cancelled = true;
    };
  }, [boxQrPayload, ssccElementString]);

  return (
    <Card
      padding="md"
      data-testid="box-label-print"
      style={{
        border: "2px solid var(--color-border-strong)",
        backgroundColor: "var(--color-bg-surface)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-3)",
          flexWrap: "wrap",
          borderBottom: "1px solid var(--color-border-default)",
          paddingBottom: "var(--space-3)",
          marginBottom: "var(--space-4)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <PackageCheck size={20} color="var(--color-primary)" />
          <div>
            <h3 style={{ margin: 0, fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
              GS1 SSCC-18 Sealed Box Label
            </h3>
            <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
              Public Resolver QR + GS1-128 &amp; DataMatrix Shipping Container Label
            </span>
          </div>
        </div>
        <div style={{ display: "flex", gap: "var(--space-2)" }}>
          {qrDataUrl && (
            <a
              href={qrDataUrl}
              download={`pharmatree-box-${boxId}-qr.png`}
              style={{ textDecoration: "none" }}
            >
              <Button type="button" variant="outline" size="sm" icon={<Download size={14} />}>
                Download QR
              </Button>
            </a>
          )}
          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={<Printer size={14} />}
            onClick={() => {
              if (typeof window !== "undefined") window.print();
            }}
          >
            Print Box Label
          </Button>
        </div>
      </div>

      {error && (
        <div role="alert" style={{ color: "var(--color-danger-fg)", fontSize: "var(--text-xs)", marginBottom: "var(--space-3)" }}>
          {error}
        </div>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: "var(--space-4)",
          alignItems: "center",
          backgroundColor: "#ffffff",
          color: "#0f172a",
          padding: "var(--space-4)",
          borderRadius: "var(--radius-control)",
          border: "1px solid #cbd5e1",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", justifyContent: "center" }}>
          {qrDataUrl && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={qrDataUrl}
              alt={`Box QR code for ${boxId}`}
              width={132}
              height={132}
              style={{ display: "block", border: "1px solid #e2e8f0", padding: "4px" }}
            />
          )}
          {ssccDmUrl && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={ssccDmUrl}
              alt={`GS1 DataMatrix for SSCC ${effectiveSscc}`}
              width={96}
              height={96}
              style={{ display: "block", border: "1px solid #e2e8f0", padding: "4px" }}
            />
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "13px" }}>
          <div>
            <strong>Box ID:</strong>{" "}
            <span style={{ fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>{boxId}</span>
          </div>
          <div>
            <strong>SSCC-18:</strong>{" "}
            <span data-testid="box-label-sscc" style={{ fontFamily: "var(--font-mono)", fontWeight: 700 }}>
              {ssccElementString}
            </span>
          </div>
          <div style={{ display: "flex", gap: "16px", flexWrap: "wrap" }}>
            <span>
              <strong>Unit Count:</strong> <span data-testid="box-label-count">{unitCount}</span>
            </span>
            {batchId !== undefined && (
              <span>
                <strong>Batch:</strong> #{String(batchId)}
              </span>
            )}
            <span>
              <strong>Lot:</strong> {lot || "N/A"}
            </span>
            <span>
              <strong>Expiry:</strong> {expiryDisplay}
            </span>
          </div>
          <div style={{ fontSize: "11px", color: "#475569", wordBreak: "break-all" }}>
            QR URI:{" "}
            <a
              href={`/box/${encodeURIComponent(boxId)}`}
              target="_blank"
              rel="noreferrer"
              style={{ color: "#0f766e", fontWeight: 600 }}
            >
              {boxQrPayload} <ExternalLink size={11} style={{ display: "inline" }} />
            </a>
          </div>
        </div>
      </div>

      {ssccBarcodeUrl && (
        <div
          style={{
            marginTop: "var(--space-3)",
            backgroundColor: "#ffffff",
            padding: "var(--space-3)",
            borderRadius: "var(--radius-control)",
            border: "1px solid #cbd5e1",
            display: "flex",
            justifyContent: "center",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={ssccBarcodeUrl}
            alt={`GS1-128 SSCC Barcode ${ssccElementString}`}
            style={{ maxWidth: "100%", height: "auto" }}
          />
        </div>
      )}
    </Card>
  );
}
