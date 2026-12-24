"use client";

import React from "react";
import { Modal } from "@/components/ui/Modal";
import type { Ledger } from "@/lib/chain/ledger";
import type { UnitRecord } from "@/types/pharmatree";
import { DeliveryList } from "../DeliveryList";

interface NotificationsModalProps {
  isOpen: boolean;
  onClose: () => void;
  units: UnitRecord[];
  ledger: Ledger | null;
  account: string;
  canAct: boolean;
  loading: boolean;
  onAccept: (unitId: string) => Promise<unknown>;
  onReject: (unitId: string) => Promise<unknown>;
  onSelect: (unit: UnitRecord) => void;
}

export function NotificationsModal({ isOpen, onClose, units, onSelect, ...list }: NotificationsModalProps) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Deliveries to accept" maxWidth="600px">
      {units.length === 0 ? (
        <p className="muted">No deliveries are waiting for you.</p>
      ) : (
        <DeliveryList
          units={units}
          onSelect={(unit) => {
            onClose();
            onSelect(unit);
          }}
          {...list}
        />
      )}
    </Modal>
  );
}
