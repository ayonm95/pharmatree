"use client";

import React, { useState, useEffect } from "react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { UnitRecord, HistoryEntry } from "@/types/pharmatree";
import { formatAddress } from "@/lib/format";
import {
  mergeRecipientsWithHistory,
  saveRecipient,
  type RecipientEntry,
} from "@/lib/recipientBook";
import { medicineName, plural } from "@/lib/sheet";
import { ethers } from "ethers";

interface TransferActionFormProps {
  account?: string;
  history?: HistoryEntry[];
  availableStockUnits: UnitRecord[];
  canTransact: boolean;
  canSell: boolean;
  loading: boolean;
  onInitiateTransfer: (unitId: string, receiver: string, quantity: number) => Promise<boolean | void>;
  onMarkAsSold: (unitId: string, quantity: number) => Promise<unknown>;
}

export function TransferActionForm({
  account,
  history = [],
  availableStockUnits,
  canTransact,
  canSell,
  loading,
  onInitiateTransfer,
  onMarkAsSold,
}: TransferActionFormProps) {
  const [selectedUnitId, setSelectedUnitId] = useState<string>(
    availableStockUnits[0]?.id || ""
  );
  const [receiver, setReceiver] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [recipientRevision, setRecipientRevision] = useState(0);
  const [recipients, setRecipients] = useState<RecipientEntry[]>([]);

  useEffect(() => {
    setRecipients(mergeRecipientsWithHistory({ history, account }));
  }, [history, account, recipientRevision]);

  useEffect(() => {
    if (!availableStockUnits.some((u) => u.id === selectedUnitId)) {
      setSelectedUnitId(availableStockUnits[0]?.id || "");
    }
  }, [availableStockUnits, selectedUnitId]);

  const selectedUnit = availableStockUnits.find((u) => u.id === selectedUnitId);

  const handleInitiate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canTransact || loading || !selectedUnitId) return;
    const qtyNum = Number(quantity);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) return;
    const cleanReceiver = receiver.trim();
    if (!ethers.isAddress(cleanReceiver)) return;
    const result = await onInitiateTransfer(selectedUnitId, cleanReceiver, qtyNum);
    if (result !== false) {
      saveRecipient(cleanReceiver);
      setRecipientRevision((r) => r + 1);
    }
  };

  const handleSell = () => {
    if (!canSell || loading || !selectedUnitId) return;
    const qtyNum = Number(quantity);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) return;
    void onMarkAsSold(selectedUnitId, qtyNum);
  };

  const max = Number(selectedUnit?.quantity ?? 0);
  const qty = Number(quantity);
  const validQty = Number.isInteger(qty) && qty >= 1 && qty <= max;
  const validReceiver = ethers.isAddress(receiver.trim());

  if (availableStockUnits.length === 0) {
    return (
      <Card padding="lg" className="stack">
        <h2>Send packs</h2>
        <p className="muted">
          {canTransact ? "You have no packs to send. Create a batch or accept a delivery first." : "Sending needs a wallet with the Manufacturer or Handler role."}
        </p>
      </Card>
    );
  }

  return (
    <Card padding="lg">
      <form onSubmit={handleInitiate} className="stack" style={{ gap: "var(--space-6)" }}>
        <h2>{canSell ? "Send or sell packs" : "Send packs"}</h2>
        <div className="field-grid">
          <div className="field">
            <label htmlFor="unit-select" className="field-label">From your stock</label>
            <select
              id="unit-select"
              className="input"
              value={selectedUnitId}
              onChange={(e) => {
                setSelectedUnitId(e.target.value);
                const found = availableStockUnits.find((u) => u.id === e.target.value);
                if (found) setQuantity(found.quantity);
              }}
            >
              {availableStockUnits.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {medicineName(unit.metadata)}, batch {unit.rootId === "0" ? unit.id : unit.rootId} ({plural(Number(unit.quantity), "pack")})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="transfer-quantity" className="field-label">Number of packs</label>
            <div className="row" style={{ flexWrap: "nowrap", gap: "var(--space-2)" }}>
              <input id="transfer-quantity" className="input tabular-nums" type="number" min="1" max={max} step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              <Button variant="secondary" style={{ minHeight: 48, whiteSpace: "nowrap" }} onClick={() => setQuantity(String(max))}>All {max}</Button>
            </div>
          </div>
        </div>
        <div className="field">
          <label htmlFor="transfer-receiver" className="field-label">Receiver address</label>
          <input id="transfer-receiver" className="input font-mono" autoComplete="off" spellCheck={false} value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="0x…" />
          {receiver && !validReceiver && <span className="error-text">Enter a valid address.</span>}
          {recipients.length > 0 && (
            <div className="row" style={{ gap: "var(--space-2)", marginTop: "var(--space-1)" }}>
              <span className="field-hint">Sent to before:</span>
              {recipients.slice(0, 6).map((entry) => (
                <button
                  key={entry.address.toLowerCase()}
                  type="button"
                  data-testid="recipient-chip"
                  className="chip"
                  title={entry.address}
                  aria-pressed={receiver.trim().toLowerCase() === entry.address.toLowerCase()}
                  onClick={() => setReceiver(entry.address)}
                >
                  {entry.label ? `${entry.label} (${formatAddress(entry.address)})` : formatAddress(entry.address)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="row">
          <Button type="submit" size="lg" loading={loading} disabled={!canTransact || !validReceiver || !validQty}>
            Send {validQty ? plural(qty, "pack") : "packs"}
          </Button>
          {canSell && (
            <Button variant="secondary" size="lg" disabled={loading || !validQty} onClick={handleSell}>
              Mark {validQty ? plural(qty, "pack") : "packs"} as sold
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
