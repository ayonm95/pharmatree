"use client";

import React from "react";
import { ethers } from "ethers";
import { QrCode } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { CopyableHash } from "@/components/ui/CopyableHash";
import type { Ledger } from "@/lib/chain/ledger";
import { UnitRecord } from "@/types/pharmatree";
import { formatDate, formatDateOnly } from "@/lib/format";
import { medicineName, plural } from "@/lib/sheet";
import { getTransferBadgeState } from "@/lib/statusFormatters";

interface UnitDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  unit: UnitRecord | null;
  account: string;
  ledger: Ledger | null;
  role: { manufacturer: boolean; handler: boolean; qa: boolean };
  loading: boolean;
  onAccept: (unitId: string) => Promise<boolean>;
  onReject: (unitId: string) => Promise<boolean>;
  onReclaim: (unitId: string) => Promise<boolean>;
  onOpenQr: (unit: UnitRecord) => void;
}

export function UnitDetailModal({ isOpen, onClose, unit, account, ledger, role, loading, onAccept, onReject, onReclaim, onOpenQr }: UnitDetailModalProps) {
  if (!unit) return null;

  const batchId = unit.rootId === "0" ? unit.id : unit.rootId;
  const batch = ledger?.batches.get(Number(batchId));
  const incoming = unit.status === 1 && unit.pendingReceiver.toLowerCase() === account.toLowerCase();
  const onHold = unit.status === 3;
  const canAct = Boolean(account) && (role.manufacturer || role.handler);
  const badge = getTransferBadgeState(unit, unit.status === 0 ? unit.currentOwner : account);
  const settle = (action: (id: string) => Promise<boolean>) => void action(unit.id).then((ok) => ok && onClose());

  const facts: [string, React.ReactNode][] = [
    ["Batch", `${batchId}${batch ? `, ${batch.lot}` : ""}`],
    ["Expires", formatDateOnly(unit.expiry)],
    ["Made by", <CopyableHash key="m" hash={unit.manufacturer} />],
    [unit.status === 2 ? "Sold by" : "Held by", <CopyableHash key="h" hash={unit.currentOwner} />],
    ["Created", formatDate(unit.createdAt)],
  ];
  if (unit.pendingReceiver !== ethers.ZeroAddress) facts.push(["On its way to", <CopyableHash key="r" hash={unit.pendingReceiver} />]);
  if (unit.initiatedAt) facts.push(["Sent", formatDate(unit.initiatedAt)]);
  if (unit.soldAt) facts.push(["Sold", formatDate(unit.soldAt)]);
  if (onHold && unit.rejectedBy) facts.push(["Put on hold by", <CopyableHash key="x" hash={unit.rejectedBy} />]);
  if (onHold && unit.rejectedAt) facts.push(["On hold since", formatDate(unit.rejectedAt)]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`${plural(Number(unit.quantity), "pack")} of ${medicineName(unit.metadata)}`}>
      <div className="stack" style={{ gap: "var(--space-6)" }}>
        <div><StatusBadge label={onHold ? "On hold" : badge.label} variant={badge.variant} /></div>
        <dl className="facts">
          {facts.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
        <div className="row">
          {incoming && (
            <>
              <Button loading={loading} disabled={!canAct} onClick={() => settle(onAccept)}>Accept</Button>
              <Button variant="danger" disabled={!canAct || loading} onClick={() => settle(onReject)}>Reject</Button>
            </>
          )}
          {onHold && role.qa && <Button loading={loading} onClick={() => settle(onReclaim)}>Release hold</Button>}
          <Button
            variant="secondary"
            icon={<QrCode size={18} aria-hidden="true" />}
            onClick={() => {
              onClose();
              onOpenQr(unit);
            }}
          >
            Pack labels
          </Button>
        </div>
      </div>
    </Modal>
  );
}
