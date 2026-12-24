"use client";

import React, { useState } from "react";
import { BlankSheet } from "@/components/PackSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { MAX_PACKS } from "@/lib/chain/config";
import { formatDateOnly } from "@/lib/format";
import { plural, repeatState } from "@/lib/sheet";

interface CreateTabProps {
  account: string;
  role: { manufacturer: boolean };
  loading: boolean;
  onCreateMedicine: (name: string, quantity: string, expiryDate: string) => Promise<boolean>;
  onConnectWallet: () => void;
}

const SAMPLE_MEDICINES = [
  { name: "Paracetamol", quantity: "100" },
  { name: "Amoxicillin", quantity: "50" },
  { name: "Ibuprofen", quantity: "75" },
  { name: "Vitamin D", quantity: "60" },
];

export function CreateTab({ account, role, loading, onCreateMedicine, onConnectWallet }: CreateTabProps) {
  const [name, setName] = useState("Paracetamol");
  const [quantity, setQuantity] = useState("100");
  const [expiry, setExpiry] = useState(() => new Date(Date.now() + 730 * 86400_000).toISOString().slice(0, 10));

  if (!account) {
    return (
      <Card padding="lg">
        <EmptyState title="Connect a manufacturer wallet" description="Batches are signed by the wallet that makes them." actionLabel="Connect wallet" onAction={onConnectWallet} />
      </Card>
    );
  }
  if (!role.manufacturer) {
    return (
      <Card padding="lg">
        <EmptyState title="This wallet cannot create batches" description="It needs the Manufacturer role, which the admin grants on the Roles page." />
      </Card>
    );
  }

  const count = Number(quantity);
  const validCount = Number.isInteger(count) && count >= 1 && count <= MAX_PACKS;
  const expiryTime = new Date(`${expiry}T12:00:00`).getTime() / 1000;

  return (
    <div className="create-layout">
      <Card padding="lg">
        <form
          className="stack"
          style={{ gap: "var(--space-6)" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (validCount && !loading) void onCreateMedicine(name, quantity, expiry);
          }}
        >
          <div className="field">
            <label htmlFor="med-name" className="field-label">Medicine name</label>
            <input id="med-name" className="input" required value={name} onChange={(e) => setName(e.target.value)} />
            <div className="row" style={{ gap: "var(--space-2)", marginTop: "var(--space-1)" }}>
              {SAMPLE_MEDICINES.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  className="chip"
                  aria-pressed={name === item.name}
                  onClick={() => {
                    setName(item.name);
                    setQuantity(item.quantity);
                  }}
                >
                  {item.name}
                </button>
              ))}
            </div>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="med-quantity" className="field-label">Number of packs</label>
              <input id="med-quantity" className="input tabular-nums" type="number" min="1" max={MAX_PACKS} step="1" required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              <span className="field-hint">1 to {MAX_PACKS} per batch</span>
            </div>
            <div className="field">
              <label htmlFor="med-expiry" className="field-label">Expiry date</label>
              <input id="med-expiry" className="input tabular-nums" type="date" required value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            </div>
          </div>
          <div>
            <Button type="submit" size="lg" loading={loading} disabled={!name.trim() || !validCount}>Create batch</Button>
          </div>
        </form>
      </Card>

      <div className="carton stack" aria-hidden="true" style={{ gap: "var(--space-6)" }}>
        <div>
          <p className="preview-name">{name.trim() || "Medicine name"}</p>
          <p style={{ color: "var(--color-carton-text)" }}>
            {validCount ? plural(count, "pack") : "Choose a number of packs"}
            {expiryTime ? `, expires ${formatDateOnly(expiryTime)}` : ""}
          </p>
        </div>
        <div className="board pad-sm"><BlankSheet states={repeatState("stock", validCount ? count : 0)} /></div>
        <p className="small" style={{ color: "var(--color-carton-text)" }}>The lot number is assigned when you create the batch.</p>
      </div>
    </div>
  );
}
