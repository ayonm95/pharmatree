"use client";

import React, { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, QrCode } from "lucide-react";
import { PackSheet } from "@/components/PackSheet";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { Batch, Ledger } from "@/lib/chain/ledger";
import { holderName, plural } from "@/lib/sheet";
import { getTransferBadgeState } from "@/lib/statusFormatters";
import type { UnitRecord } from "@/types/pharmatree";
import { ActivityList } from "../ActivityList";
import { BatchAlert, BatchHead, batchTone } from "../BatchHead";

interface InventoryTabProps {
  account: string;
  units: UnitRecord[];
  ledger: Ledger | null;
  role: { manufacturer: boolean; handler: boolean };
  isAdmin: boolean;
  loading: boolean;
  onOpenQr: (unit: UnitRecord) => void;
  onSelectUnitDetail: (unit: UnitRecord) => void;
  onReclaim?: (unitId: string) => Promise<unknown>;
  onConnectWallet: () => void;
}

type Group = { batch: Batch; root: UnitRecord; holdings: UnitRecord[]; full: boolean };

export function InventoryTab(props: InventoryTabProps) {
  const { account, units, ledger, role, isAdmin } = props;
  const router = useRouter();
  const [now] = useState(() => Math.floor(Date.now() / 1000));

  /** Makers and the admin see every holding of a batch; others see the ones they are part of. */
  const groups = useMemo<Group[]>(() => {
    if (!ledger || !account) return [];
    const me = account.toLowerCase();
    return [...ledger.batches.values()].reverse().flatMap((batch) => {
      const all = units.filter((u) => u.id === String(batch.id) || u.rootId === String(batch.id));
      const root = all.find((u) => u.id === String(batch.id));
      if (!root) return [];
      const full = isAdmin || batch.manufacturer.toLowerCase() === me;
      const holdings = all.filter(
        (u) => u.quantity !== "0" && (full || u.currentOwner.toLowerCase() === me || (u.status === 1 && u.pendingReceiver.toLowerCase() === me))
      );
      return full || holdings.length ? [{ batch, root, holdings, full }] : [];
    });
  }, [ledger, account, units, isAdmin]);

  if (!ledger) return null;
  if (!account) {
    return (
      <Card padding="lg">
        <EmptyState title="Connect a wallet to see its stock" description="Your batches and packs are read from the ledger. You can check single packs without a wallet." actionLabel="Connect wallet" onAction={props.onConnectWallet} />
      </Card>
    );
  }
  if (groups.length === 0) {
    return (
      <Card padding="lg">
        {role.manufacturer ? (
          <EmptyState title="No batches yet" description="Create a batch and its packs appear here, one mark per pack." actionLabel="Create a batch" onAction={() => router.push("/create")} />
        ) : (
          <EmptyState title="Nothing in stock" description={role.handler ? "Packs appear here once you accept a delivery." : "This wallet has never held a pack."} actionLabel={role.handler ? "Open transfers" : undefined} onAction={() => router.push("/transfers")} />
        )}
      </Card>
    );
  }

  return (
    <div className="stack">
      {groups.map((group) => <BatchCard key={group.batch.id} {...props} {...group} ledger={ledger} now={now} />)}
    </div>
  );
}

function BatchCard({ batch, root, holdings, full, ledger, account, now, loading, onOpenQr, onSelectUnitDetail, onReclaim }: InventoryTabProps & Group & { ledger: Ledger; now: number }) {
  const history = ledger.history.filter((h) => h.batchId === String(batch.id));

  return (
    <Card as="article" className={`stack ${batchTone(batch, now)}`}>
      <BatchAlert batch={batch} now={now} />
      <BatchHead batch={batch}>
        <Button variant="secondary" size="sm" icon={<QrCode size={18} aria-hidden="true" />} onClick={() => onOpenQr(root)}>Pack labels</Button>
      </BatchHead>
      <PackSheet ledger={ledger} batch={batch} account={account} focusMine={!full} />
      {!full && <p className="muted small">Faded packs belong to someone else.</p>}

      <details className="disclosure">
        <summary>Who holds them ({holdings.length}) <ChevronDown size={16} aria-hidden="true" /></summary>
        <ul className="rows">
          {holdings.map((unit) => {
            const badge = getTransferBadgeState(unit, unit.status === 0 ? unit.currentOwner : account);
            return (
              <li key={unit.id} className="holding">
                <div>
                  <strong>{plural(Number(unit.quantity), "pack")}</strong>{" "}
                  <span className="muted">with {holderName(ledger, unit.currentOwner, account).replace(/^You$/, "you")}</span>
                </div>
                <StatusBadge variant={badge.variant} label={unit.status === 3 ? "On hold" : badge.label} />
                <div className="row">
                  {unit.status === 3 && onReclaim && <Button size="sm" loading={loading} onClick={() => void onReclaim(unit.id)}>Release</Button>}
                  <Button variant="ghost" size="sm" onClick={() => onOpenQr(unit)}>Labels</Button>
                  <Button variant="ghost" size="sm" onClick={() => onSelectUnitDetail(unit)}>Details</Button>
                </div>
              </li>
            );
          })}
        </ul>
      </details>

      {history.length > 0 && (
        <details className="disclosure" style={{ marginTop: "calc(var(--space-4) * -1)" }}>
          <summary>History ({history.length}) <ChevronDown size={16} aria-hidden="true" /></summary>
          <div><ActivityList entries={history} ledger={ledger} account={account} /></div>
        </details>
      )}
    </Card>
  );
}
