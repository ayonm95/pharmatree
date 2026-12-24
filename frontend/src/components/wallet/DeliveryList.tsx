import React from "react";
import { Button } from "@/components/ui/Button";
import type { Ledger } from "@/lib/chain/ledger";
import type { UnitRecord } from "@/types/pharmatree";
import { formatDate } from "@/lib/format";
import { holderName, medicineName, plural } from "@/lib/sheet";

interface DeliveryListProps {
  units: UnitRecord[];
  ledger: Ledger | null;
  account: string;
  canAct: boolean;
  loading: boolean;
  onAccept: (unitId: string) => Promise<unknown>;
  onReject: (unitId: string) => Promise<unknown>;
  onCancel?: (unitId: string) => Promise<unknown>;
  onSelect: (unit: UnitRecord) => void;
}

/** Shipments waiting for an answer, with the action that settles each one. */
export function DeliveryList({ units, ledger, account, canAct, loading, onAccept, onReject, onCancel, onSelect }: DeliveryListProps) {
  return (
    <ul className="rows">
      {units.map((unit) => {
        const incoming = unit.pendingReceiver.toLowerCase() === account.toLowerCase();
        return (
          <li key={unit.id} className="delivery">
            <div>
              <p className="delivery-title">{plural(Number(unit.quantity), "pack")} of {medicineName(unit.metadata)}</p>
              <p className="delivery-meta">
                {incoming
                  ? `From ${holderName(ledger, unit.currentOwner)}`
                  : `To ${holderName(ledger, unit.pendingReceiver)}, waiting for them to accept`}
                {unit.initiatedAt ? `. Sent ${formatDate(unit.initiatedAt)}` : ""}
              </p>
            </div>
            <div className="row">
              {incoming ? (
                <>
                  <Button size="sm" loading={loading} disabled={!canAct} onClick={() => void onAccept(unit.id)}>Accept</Button>
                  <Button size="sm" variant="danger" disabled={!canAct || loading} onClick={() => void onReject(unit.id)}>Reject</Button>
                </>
              ) : (
                onCancel && <Button size="sm" variant="secondary" disabled={!canAct || loading} onClick={() => void onCancel(unit.id)}>Cancel shipment</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onSelect(unit)}>Details</Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
