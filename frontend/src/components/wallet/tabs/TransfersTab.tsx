"use client";

import React, { useMemo } from "react";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import type { Ledger } from "@/lib/chain/ledger";
import { UnitRecord, HistoryEntry } from "@/types/pharmatree";
import { ActivityList } from "../ActivityList";
import { DeliveryList } from "../DeliveryList";
import { TransferActionForm } from "./TransferActionForm";

interface TransfersTabProps {
  account: string;
  role: { manufacturer: boolean; handler: boolean };
  isAdmin?: boolean;
  availableStockUnits: UnitRecord[];
  pendingTransferUnits: UnitRecord[];
  history: HistoryEntry[];
  units: UnitRecord[];
  loading: boolean;
  onInitiateTransfer: (unitId: string, receiver: string, quantity: number) => Promise<boolean | void>;
  canSell: boolean;
  onMarkAsSold: (unitId: string, quantity: number) => Promise<unknown>;
  onAcceptTransfer: (unitId: string) => Promise<unknown>;
  onRejectTransfer: (unitId: string) => Promise<unknown>;
  onCancelTransfer: (unitId: string) => Promise<unknown>;
  onSelectUnitDetail: (unit: UnitRecord) => void;
  ledger: Ledger | null;
  onConnectWallet: () => void;
}

export function TransfersTab({
  account,
  role,
  isAdmin = false,
  availableStockUnits,
  pendingTransferUnits,
  history,
  units,
  loading,
  onInitiateTransfer,
  onMarkAsSold,
  onAcceptTransfer,
  onRejectTransfer,
  onCancelTransfer,
  canSell,
  onSelectUnitDetail,
  ledger,
  onConnectWallet,
}: TransfersTabProps) {
  const lowerAccount = account.toLowerCase();
  const isManufacturer = role.manufacturer;
  const canTransact = Boolean(account) && (isManufacturer || role.handler);

  const visibleHistory = useMemo(() => {
    // Collect all units that reached a resolved transfer state
    const resolvedUnits = new Set<string>();
    for (const entry of history) {
      if (entry.type === "TransferCompleted" || entry.type === "TransferRejected" || entry.type === "TransferCancelled" || entry.type === "UnitSold") {
        resolvedUnits.add(entry.id);
      }
    }

    return history.filter((entry) => {
      if (!entry.txHash || entry.type === "CurrentState" || entry.type === "UnitCreated") return false;

      // Omit preliminary TransferInitiated events if the transfer was already accepted, rejected, or sold
      if (entry.type === "TransferInitiated" && resolvedUnits.has(entry.id)) {
        return false;
      }

      // System admin can inspect all activity
      if (isAdmin) return true;

      const fromAddr = entry.from?.toLowerCase();
      const toAddr = entry.to?.toLowerCase();
      const rejectAddr = entry.rejectedBy?.toLowerCase();

      // Check direct involvement
      const isDirectlyInvolved =
        fromAddr === lowerAccount ||
        toAddr === lowerAccount ||
        rejectAddr === lowerAccount;

      if (isDirectlyInvolved) return true;

      // Manufacturer can inspect activity for their manufactured batches
      if (isManufacturer) {
        const unit = units.find((u) => u.id === (entry.batchId ?? entry.id));
        if (unit && unit.manufacturer.toLowerCase() === lowerAccount) {
          return true;
        }
      }

      return false;
    });
  }, [history, isAdmin, lowerAccount, isManufacturer, units]);

  if (!account) {
    return (
      <Card padding="lg">
        <EmptyState title="Connect a wallet to move packs" description="Each send, accept or reject is one transaction signed by your wallet." actionLabel="Connect wallet" onAction={onConnectWallet} />
      </Card>
    );
  }

  return (
    <>
      {pendingTransferUnits.length > 0 && (
        <Card className="stack">
          <h2>In transit</h2>
          <DeliveryList
            units={pendingTransferUnits}
            ledger={ledger}
            account={account}
            canAct={canTransact}
            loading={loading}
            onAccept={onAcceptTransfer}
            onReject={onRejectTransfer}
            onCancel={onCancelTransfer}
            onSelect={onSelectUnitDetail}
          />
        </Card>
      )}

      <TransferActionForm
        account={account}
        history={history}
        availableStockUnits={availableStockUnits}
        canSell={canSell}
        canTransact={canTransact}
        loading={loading}
        onInitiateTransfer={onInitiateTransfer}
        onMarkAsSold={onMarkAsSold}
      />

      <Card className="stack">
        <h2>Transfer history</h2>
        {ledger && visibleHistory.length > 0 ? (
          <ActivityList entries={visibleHistory} ledger={ledger} account={account} />
        ) : (
          <p className="muted">Nothing sent, received or sold yet.</p>
        )}
      </Card>
    </>
  );
}
