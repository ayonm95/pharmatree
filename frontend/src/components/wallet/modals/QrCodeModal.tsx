"use client";

import React, { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { generateQrDataUrl } from "@/lib/qr";
import { packVerifyUrl } from "@/lib/chain/ids";
import { UnitRecord } from "@/types/pharmatree";
import { mutedStyle } from "../fields";

const PAGE = 12;

interface QrCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
  unit: UnitRecord | null;
  /** Pack codes to label. */
  codes: string[];
}

export function QrCodeModal({ isOpen, onClose, unit, codes }: QrCodeModalProps) {
  const [page, setPage] = useState(0);
  const [images, setImages] = useState<Record<string, string>>({});
  const shown = codes.slice(page * PAGE, (page + 1) * PAGE);
  const key = shown.join(",");

  useEffect(() => setPage(0), [unit?.id]);

  useEffect(() => {
    if (!isOpen || !key) return;
    let live = true;
    void Promise.all(
      key.split(",").map(async (code) => [code, await generateQrDataUrl(packVerifyUrl(window.location.origin, code))] as const)
    ).then((entries) => {
      if (live) setImages((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      live = false;
    };
  }, [isOpen, key]);

  if (!unit) return null;
  const name = unit.metadata.split(",")[0] || "Medicine";
  const pages = Math.max(1, Math.ceil(codes.length / PAGE));

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Pack labels · ${name}`} maxWidth="640px">
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        {codes.length === 0 && <p style={mutedStyle}>No packs here.</p>}
        <div className="pack-labels" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "var(--space-3)" }}>
          {shown.map((code) => (
            <figure key={code} data-pack-code={code} style={{ margin: 0, textAlign: "center", fontSize: "11px", color: "var(--color-text-muted)" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {images[code] && <img src={images[code]} alt={`QR code for pack ${code}`} width={140} height={140} />}
              <figcaption>
                {name} #{unit.rootId === "0" ? unit.id : unit.rootId}
                <br />
                <a href={`/verify?code=${code}`} target="_blank" rel="noreferrer" style={{ fontFamily: "var(--font-mono)" }}>
                  {code.slice(0, 10)}…{code.slice(-6)}
                </a>
              </figcaption>
            </figure>
          ))}
        </div>
        {codes.length > 0 && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-2)" }}>
            <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
            <span style={mutedStyle}>Page {page + 1} of {pages} · {codes.length} packs</span>
            <Button size="sm" variant="outline" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
        <Button variant="secondary" onClick={() => window.print()}>Print this page of labels</Button>
      </div>
    </Modal>
  );
}
