"use client";

import React from "react";
import { Modal } from "@/components/ui/Modal";
import { QrCard } from "@/components/ui/QrCard";
import { UnitRecord } from "@/types/pharmatree";
import { getKnownSerial, getKnownUnitData } from "@/lib/clientUnits";

interface QrCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
  unit: UnitRecord | null;
}

export function QrCodeModal({ isOpen, onClose, unit }: QrCodeModalProps) {
  if (!unit) return null;

  const medicineName = (unit.metadata || "").split(",")[0]?.trim() || "Medicine";
  const known = getKnownUnitData(unit.id);
  const resolvedSerial = unit.serial || known?.serial || getKnownSerial(unit.id);
  const resolvedGtin = (unit as any).gtin || known?.gtin || "00300123456785";
  const resolvedLot = (unit as any).lot || known?.lot || "BATCH-2026";

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Public Verification QR"
      maxWidth="440px"
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
        <QrCard
          unitId={unit.id}
          serial={resolvedSerial}
          gtin={resolvedGtin}
          lot={resolvedLot}
          displayId={unit.displayId}
          medicineName={medicineName}
          quantity={unit.quantity}
        />
      </div>
    </Modal>
  );
}
