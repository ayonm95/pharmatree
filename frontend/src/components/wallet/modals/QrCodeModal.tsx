"use client";

import React, { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { generateQrDataUrl } from "@/lib/qr";
import { packVerifyUrl } from "@/lib/chain/ids";
import { UnitRecord } from "@/types/pharmatree";
import { plural } from "@/lib/sheet";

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
    <Modal isOpen={isOpen} onClose={onClose} title={`${name} pack labels`} subtitle={codes.length ? `${plural(codes.length, "pack")}, page ${page + 1} of ${pages}` : undefined} maxWidth="680px">
      <div className="stack" style={{ gap: "var(--space-6)" }}>
        {codes.length === 0 && <p className="muted">There are no packs here to label.</p>}
        <div className="pack-labels">
          {shown.map((code) => (
            <figure key={code} data-pack-code={code}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {images[code] && <img src={images[code]} alt={`QR code for pack ${code}`} width={140} height={140} />}
              <figcaption>
                {name}, batch {unit.rootId === "0" ? unit.id : unit.rootId}
                <br />
                <a href={`/verify?code=${code}`} target="_blank" rel="noreferrer" className="font-mono">
                  {code.slice(0, 8)}…{code.slice(-6)}
                </a>
              </figcaption>
            </figure>
          ))}
        </div>
        {codes.length > 0 && (
          <div className="row-between">
            <Button onClick={() => window.print()}>Print this page</Button>
            {pages > 1 && (
              <div className="row">
                <Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
                <Button variant="secondary" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
