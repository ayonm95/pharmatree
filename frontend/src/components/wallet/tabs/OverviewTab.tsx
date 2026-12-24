"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { BlankSheet, PackSheet, SheetLegend } from "@/components/PackSheet";
import { PackLookup } from "@/components/PackLookup";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { WalletActions } from "@/hooks/useWalletActions";
import type { WalletRoles } from "@/hooks/useChainData";
import { CHAIN_NAME } from "@/lib/chain/config";
import type { Ledger } from "@/lib/chain/ledger";
import { countStates, featuredBatch, isInvolved, PACK_STATES, plural, repeatState, type PackState } from "@/lib/sheet";
import type { UnitRecord } from "@/types/pharmatree";
import { ActivityList } from "../ActivityList";
import { BatchAlert, BatchHead, batchTone } from "../BatchHead";
import { DeliveryList } from "../DeliveryList";

/** Past this many packs the total is given in numbers only. */
const MAX_DRAWN = 200;

interface OverviewTabProps {
  account: string;
  units: UnitRecord[];
  ledger: Ledger | null;
  loading: boolean;
  role: WalletRoles;
  isAdmin: boolean;
  pendingIncoming: UnitRecord[];
  actions: WalletActions;
  onConnectWallet: () => void;
  onSelectUnitDetail: (unit: UnitRecord) => void;
}

export function OverviewTab(props: OverviewTabProps) {
  const { account, ledger, pendingIncoming, role, actions } = props;
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const me = account.toLowerCase();

  const batches = useMemo(() => {
    if (!ledger) return [];
    const all = [...ledger.batches.values()].filter((b) => b.packs.length > 0).reverse();
    const mine = all.filter((b) => b.manufacturer.toLowerCase() === me || b.packs.some((code) => isInvolved(ledger, code, account)));
    return account && mine.length ? mine : all;
  }, [ledger, account, me]);

  const activity = useMemo(() => {
    const history = ledger?.history ?? [];
    const mine = history.filter((e) => [e.from, e.to, e.rejectedBy].some((a) => a?.toLowerCase() === me));
    return (account && mine.length ? mine : history).slice(0, 8);
  }, [ledger, account, me]);

  return (
    <>
      {account && ledger ? <HoldingsHero {...props} ledger={ledger} /> : <PublicHero ledger={ledger} loading={props.loading} />}

      {pendingIncoming.length > 0 && (
        <Card className="stack">
          <h2>Deliveries to accept</h2>
          <DeliveryList
            units={pendingIncoming}
            ledger={ledger}
            account={account}
            canAct={role.manufacturer || role.handler}
            loading={actions.loading}
            onAccept={actions.acceptTransfer}
            onReject={actions.rejectTransfer}
            onSelect={props.onSelectUnitDetail}
          />
        </Card>
      )}

      {ledger && batches.length > 0 && (
        <section className="stack">
          <div className="row-between">
            <h2>{account ? "Batches" : "Batches on the ledger"}</h2>
            {account && <Link href="/inventory" className="link small">Open stock</Link>}
          </div>
          <div className="batch-grid">
            {batches.slice(0, 6).map((batch) => (
              <Card key={batch.id} className={`stack ${batchTone(batch, now)}`}>
                <BatchAlert batch={batch} now={now} />
                <BatchHead batch={batch} />
                <PackSheet ledger={ledger} batch={batch} account={account} />
              </Card>
            ))}
          </div>
          {batches.length > 6 && <p className="muted small">Showing the newest 6 of {batches.length} batches.</p>}
        </section>
      )}

      {ledger && activity.length > 0 && (
        <Card className="stack">
          <h2>Latest activity</h2>
          <ActivityList entries={activity} ledger={ledger} account={account} />
        </Card>
      )}
    </>
  );
}

function PublicHero({ ledger, loading }: { ledger: Ledger | null; loading: boolean }) {
  const batch = useMemo(() => (ledger ? featuredBatch(ledger) : undefined), [ledger]);
  return (
    <section className="carton hero">
      <div>
        <h1>Check your medicine is genuine</h1>
        <p className="carton-lede">
          Every pack here has its own code and a public record, from the maker to the pharmacy counter. No account needed.
        </p>
        <div className="hero-actions"><PackLookup /></div>
      </div>
      {batch && ledger ? (
        <div className="board pad-md stack">
          <BatchHead batch={batch} />
          <PackSheet ledger={ledger} batch={batch} animate />
          <p className="muted small">{loading ? `Checking ${CHAIN_NAME} for newer records.` : `Read from ${CHAIN_NAME}.`} Each mark is a real pack; select one to see its record.</p>
        </div>
      ) : (
        loading && (
          <div className="board pad-md stack" aria-busy="true">
            <p className="muted small">Reading the ledger from {CHAIN_NAME}</p>
            <BlankSheet states={repeatState("empty", 100)} />
          </div>
        )
      )}
    </section>
  );
}

function HoldingsHero({ account, units, ledger, role, isAdmin, pendingIncoming }: OverviewTabProps & { ledger: Ledger }) {
  const me = account.toLowerCase();
  const held = units.filter((u) => u.currentOwner.toLowerCase() === me);
  const sum = (status: number) => held.filter((u) => u.status === status).reduce((n, u) => n + Number(u.quantity), 0);
  const mine: Record<PackState, number> = { stock: sum(0), transit: sum(1), sold: sum(2), hold: sum(3) };
  const unusable = held.filter((u) => u.status === 0 && (u.isRecalled || u.isExpired)).reduce((n, u) => n + Number(u.quantity), 0);
  const hasRole = role.manufacturer || role.handler || role.dispenser || role.qa;
  const managesOnly = mine.stock === 0 && (isAdmin || role.qa);

  const counts = managesOnly ? countStates(ledger, ledger.packs.keys()) : mine;
  const voided = managesOnly ? 0 : unusable;
  const drawn = { ...counts, stock: counts.stock - voided };
  const states = [...PACK_STATES.flatMap((state) => repeatState(state, drawn[state])), ...repeatState("void", voided)];

  const title = managesOnly
    ? `${plural(ledger.packs.size, "pack")} in ${plural(ledger.batches.size, "batch", "batches")}`
    : counts.stock > 0
      ? `You hold ${plural(counts.stock, "pack")}`
      : "You hold no packs yet";
  const text = managesOnly
    ? "This wallet oversees the ledger."
    : pendingIncoming.length > 0
      ? `${plural(pendingIncoming.length, "delivery", "deliveries")} waiting for you to accept below.`
      : counts.stock > 0
        ? unusable > 0
          ? `${unusable === mine.stock ? "All" : unusable} of them ${unusable === 1 ? "is" : "are"} recalled or expired and must not be sold.`
          : role.dispenser ? "Ready to send on or sell." : "Ready to send on."
        : hasRole
          ? role.manufacturer ? "Create a batch to register your first packs." : "Packs appear here once you accept a delivery."
          : "This wallet has no role yet. Ask the admin to grant one. You can still check any pack.";

  const links = [
    role.manufacturer && { href: "/create", label: "Create a batch" },
    counts.stock > 0 && (role.manufacturer || role.handler) && { href: "/transfers", label: "Send packs" },
    role.dispenser && { href: "/pos", label: "Sell a pack" },
    role.qa && { href: "/qa", label: "Open quality" },
    isAdmin && { href: "/admin", label: "Manage roles" },
  ].filter((link) => link !== false);

  return (
    <section className="carton hero">
      <div>
        <h1>{title}</h1>
        <p className="carton-lede">{text}</p>
        <div className="row hero-actions">
          {links.length === 0 && <Link href="/verify" className={buttonClass("primary", "lg")}>Check a pack</Link>}
          {links.map((link, i) => (
            <Link key={link.href} href={link.href} className={buttonClass(i === 0 ? "primary" : "secondary", "lg")}>{link.label}</Link>
          ))}
        </div>
      </div>
      {states.length > 0 && (
        <div className="board pad-md stack">
          <h2>{managesOnly ? "Every pack on the ledger" : "Packs in your name"}</h2>
          {states.length <= MAX_DRAWN && <BlankSheet states={states} />}
          <SheetLegend counts={drawn} voided={voided} />
        </div>
      )}
    </section>
  );
}
