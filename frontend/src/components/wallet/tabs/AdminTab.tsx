"use client";

import React, { useState } from "react";
import { ethers } from "ethers";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { ROLE_LABELS, type RoleName } from "@/lib/chain/config";
import type { Ledger } from "@/lib/chain/ledger";

interface AdminTabProps {
  isAdmin: boolean;
  loading: boolean;
  ledger: Ledger | null;
  onAssignRole: (target: string, role: RoleName, revoke?: boolean) => Promise<boolean>;
}

const ROLE_NAMES = Object.keys(ROLE_LABELS) as RoleName[];
const ROLE_POWERS: Record<RoleName, string> = {
  manufacturer: "Creates batches and sends packs.",
  handler: "Receives packs and sends them on.",
  dispenser: "Sells packs to patients.",
  qa: "Holds and releases packs, and recalls batches.",
};

export function AdminTab({ isAdmin, loading, ledger, onAssignRole }: AdminTabProps) {
  const [target, setTarget] = useState("");
  const [role, setRole] = useState<RoleName>("manufacturer");
  const valid = ethers.isAddress(target.trim());

  return (
    <>
      {isAdmin ? (
        <Card padding="lg">
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !loading) void onAssignRole(target.trim(), role).then((ok) => ok && setTarget(""));
            }}
          >
            <h2>Give a wallet a role</h2>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="target-address" className="field-label">Wallet address</label>
                <input id="target-address" className="input font-mono" autoComplete="off" spellCheck={false} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="0x…" />
                {target && !valid && <span className="error-text">Enter a valid address.</span>}
              </div>
              <div className="field">
                <label htmlFor="role-select" className="field-label">Role</label>
                <select id="role-select" className="input" value={role} onChange={(e) => setRole(e.target.value as RoleName)}>
                  {ROLE_NAMES.map((name) => <option key={name} value={name}>{ROLE_LABELS[name]}</option>)}
                </select>
              </div>
            </div>
            <p className="field-hint">A pharmacy needs two roles: Handler to receive packs, and Pharmacy to sell them.</p>
            <div><Button type="submit" loading={loading} disabled={!valid}>Grant role</Button></div>
          </form>
        </Card>
      ) : (
        <p className="notice notice-info">View only. Roles are granted and removed by the admin wallet.</p>
      )}

      <div className="batch-grid">
        {ROLE_NAMES.map((name) => {
          const holders = [...(ledger?.roles[name] ?? [])];
          return (
            <Card key={name} data-testid={`role-${name}`} className="stack">
              <div>
                <h2>{ROLE_LABELS[name]}</h2>
                <p className="muted small">{ROLE_POWERS[name]}</p>
              </div>
              {holders.length === 0 ? (
                <p className="muted small">Nobody has this role yet.</p>
              ) : (
                <ul className="rows">
                  {holders.map((holder) => (
                    <li key={holder} className="row-between">
                      <CopyableHash hash={holder} truncateLength={6} />
                      {isAdmin && <Button size="sm" variant="ghost" disabled={loading} onClick={() => void onAssignRole(holder, name, true)}>Remove</Button>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          );
        })}
      </div>
    </>
  );
}
