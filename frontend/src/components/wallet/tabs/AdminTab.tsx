"use client";

import React, { useState } from "react";
import { ethers } from "ethers";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { ShieldAlert, UserCheck, Wallet } from "lucide-react";
import { ROLE_LABELS, type RoleName } from "@/lib/chain/config";
import type { Ledger } from "@/lib/chain/ledger";
import { headingStyle, inputStyle, labelStyle, listRowStyle, mutedStyle } from "../fields";

interface AdminTabProps {
  account: string;
  isAdmin: boolean;
  loading: boolean;
  ledger: Ledger | null;
  onAssignRole: (target: string, role: RoleName, revoke?: boolean) => Promise<boolean>;
  onConnectWallet: () => void;
}

const ROLE_NAMES = Object.keys(ROLE_LABELS) as RoleName[];

export function AdminTab({ account, isAdmin, loading, ledger, onAssignRole, onConnectWallet }: AdminTabProps) {
  const [target, setTarget] = useState("");
  const [role, setRole] = useState<RoleName>("manufacturer");
  const valid = ethers.isAddress(target.trim());

  if (!account) {
    return (
      <Card padding="lg">
        <EmptyState
          icon={<Wallet size={28} />}
          title="Wallet Not Connected"
          description="Connect the admin wallet to manage roles."
          actionLabel="Connect Wallet"
          onAction={onConnectWallet}
        />
      </Card>
    );
  }

  return (
    <div className="fade-in" style={{ maxWidth: "720px", display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
      {isAdmin ? (
        <Card padding="lg">
          <h2 style={headingStyle}>Give a wallet a role</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !loading) void onAssignRole(target.trim(), role).then((ok) => ok && setTarget(""));
            }}
            style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}
          >
            <div>
              <label htmlFor="target-address" style={labelStyle}>Wallet address</label>
              <input
                id="target-address"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder="0x..."
                style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
              />
              {target && !valid && <span style={mutedStyle}>Enter a valid address.</span>}
            </div>
            <div>
              <label htmlFor="role-select" style={labelStyle}>Role</label>
              <select id="role-select" value={role} onChange={(e) => setRole(e.target.value as RoleName)} style={inputStyle}>
                {ROLE_NAMES.map((name) => (
                  <option key={name} value={name}>{ROLE_LABELS[name]}</option>
                ))}
              </select>
              <span style={mutedStyle}>A pharmacy needs Handler (to receive) and Pharmacy (to sell).</span>
            </div>
            <div>
              <Button type="submit" variant="primary" loading={loading} disabled={!valid || loading} icon={<UserCheck size={18} />}>
                Grant role
              </Button>
            </div>
          </form>
        </Card>
      ) : (
        <Card padding="lg">
          <EmptyState
            icon={<ShieldAlert size={28} />}
            title="Administrator Privileges Required"
            description="Only the contract administrator can grant or remove roles. Current role holders are listed below."
          />
        </Card>
      )}

      <Card padding="lg">
        <h2 style={headingStyle}>Who has which role</h2>
        {ROLE_NAMES.map((name) => (
          <div key={name} data-testid={`role-${name}`} style={{ marginBottom: "var(--space-3)" }}>
            <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>{ROLE_LABELS[name]}</strong>
            {!ledger?.roles[name].size && <p style={mutedStyle}>Nobody yet.</p>}
            {[...(ledger?.roles[name] ?? [])].map((holder) => (
              <div key={holder} style={listRowStyle}>
                <CopyableHash hash={holder} />
                {isAdmin && (
                  <Button size="sm" variant="outline" disabled={loading} onClick={() => void onAssignRole(holder, name, true)}>
                    Remove
                  </Button>
                )}
              </div>
            ))}
          </div>
        ))}
      </Card>
    </div>
  );
}
