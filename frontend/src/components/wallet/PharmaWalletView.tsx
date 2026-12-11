"use client";

import React, { useState, useMemo, useCallback, useEffect } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ViewMode, UnitRecord } from "@/types/pharmatree";
import { useChainData } from "@/hooks/useChainData";
import { useWalletActions } from "@/hooks/useWalletActions";
import { useToast } from "@/hooks/useToast";
import { Sidebar } from "./Sidebar";
import { MobileNavDrawer } from "./MobileNavDrawer";
import { ToastContainer } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { UnitDetailModal } from "./modals/UnitDetailModal";
import { QrCodeModal } from "./modals/QrCodeModal";
import { NotificationsModal } from "./modals/NotificationsModal";
import { formatAddress } from "@/lib/format";
import { CONTRACT_ADDRESS } from "@/lib/chain/config";
import { SellTab } from "./tabs/SellTab";
import { QaTab } from "./tabs/QaTab";
import { Bell, Menu, Wallet, AlertTriangle, Clock, Plus } from "lucide-react";

import { OverviewSkeleton, InventorySkeleton, TransfersSkeleton, CreateTabSkeleton, AdminTabSkeleton } from "./TabSkeletons";
import { NetworkSyncBar } from "@/components/ui/NetworkSyncBar";

const OverviewTab = dynamic(() => import("./tabs/OverviewTab").then((m) => m.OverviewTab), {
  loading: () => <OverviewSkeleton />,
});
const CreateTab = dynamic(() => import("./tabs/CreateTab").then((m) => m.CreateTab), {
  loading: () => <CreateTabSkeleton />,
});
const AdminTab = dynamic(() => import("./tabs/AdminTab").then((m) => m.AdminTab), {
  loading: () => <AdminTabSkeleton />,
});
const TransfersTab = dynamic(() => import("./tabs/TransfersTab").then((m) => m.TransfersTab), {
  loading: () => <TransfersSkeleton />,
});
const InventoryTab = dynamic(() => import("./tabs/InventoryTab").then((m) => m.InventoryTab), {
  loading: () => <InventorySkeleton />,
});

export function PharmaWalletView({ mode }: { mode: ViewMode }) {
  const { account, connected, role, isAdmin, roleResolved, ledger, units, rows, history, loadError, loading: chainLoading, isDataLoading, pendingApprovalCount, connectWallet, reload } = useChainData();
  const { toasts, addToast, removeToast } = useToast();
  const notify = useCallback((msg: string, tone: "success" | "error" = "success") => addToast(msg, tone), [addToast]);
  const actions = useWalletActions({ account, reload, notify });

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [modalUnit, setModalUnit] = useState<UnitRecord | null>(null);
  const [qrUnit, setQrUnit] = useState<UnitRecord | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);

  const lowerAccount = account.toLowerCase();
  const pendingIncoming = useMemo(() => units.filter((u) => u.pendingReceiver.toLowerCase() === lowerAccount && u.status === 1), [lowerAccount, units]);
  const pendingOutbound = useMemo(() => units.filter((u) => u.status === 1 && u.currentOwner.toLowerCase() === lowerAccount && u.pendingReceiver.toLowerCase() !== lowerAccount), [lowerAccount, units]);
  const pendingTransferUnits = useMemo(() => units.filter((u) => u.status === 1 && (u.currentOwner.toLowerCase() === lowerAccount || u.pendingReceiver.toLowerCase() === lowerAccount)), [lowerAccount, units]);
  const availableStockUnits = useMemo(() => units.filter((u) => u.status === 0 && u.quantity !== "0" && u.currentOwner.toLowerCase() === lowerAccount), [lowerAccount, units]);
  const canCreate = Boolean(account) && role.manufacturer;
  const showQa = role.qa || isAdmin;
  const qrCodes = useMemo(() => {
    if (!qrUnit) return [];
    // The batch row labels the whole batch, wherever the packs are now.
    if (qrUnit.rootId === "0") return ledger?.batches.get(Number(qrUnit.id))?.packs ?? [];
    return rows.get(qrUnit.id)?.packs ?? [];
  }, [qrUnit, ledger, rows]);
  const [cachedCanCreate, setCachedCanCreate] = useState<boolean>(false);

  useEffect(() => {
    try {
      const cacheKey = account ? `pharma_can_create_cache_${lowerAccount}` : "pharma_can_create_cache";
      if (account && roleResolved) {
        const nextVal = role.manufacturer;
        setCachedCanCreate(nextVal);
        sessionStorage.setItem(cacheKey, nextVal ? "1" : "0");
        sessionStorage.setItem("pharma_can_create_cache", nextVal ? "1" : "0");
      } else if (isDataLoading || chainLoading || (account && !roleResolved)) {
        const stored = sessionStorage.getItem(cacheKey) ?? (account ? null : sessionStorage.getItem("pharma_can_create_cache"));
        setCachedCanCreate(stored === "1");
      } else {
        setCachedCanCreate(false);
        sessionStorage.removeItem("pharma_can_create_cache");
      }
    } catch {
      setCachedCanCreate(false);
    }
  }, [account, lowerAccount, role.manufacturer, roleResolved, isDataLoading, chainLoading]);

  const effectiveCanCreate = roleResolved ? canCreate : cachedCanCreate;
  const isRoleLoading = Boolean(!roleResolved && (account || isDataLoading || chainLoading));
  const isTabSkeleton =
    (mode === "overview" && isDataLoading && units.length === 0) ||
    (mode === "create" && isDataLoading && !account) ||
    (mode === "admin" && isDataLoading && !account) ||
    (mode === "transfers" && isDataLoading && units.length === 0) ||
    (mode === "inventory" && isDataLoading && units.length === 0);

  const handleConnectWallet = useCallback(async () => {
    const res = await connectWallet();
    if (!res.success && res.error) {
      addToast(res.error, "error");
    } else if (res.success && res.account) {
      addToast(`Connected to MetaMask (${formatAddress(res.account)})`, "success");
    }
  }, [connectWallet, addToast]);

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", backgroundColor: "var(--color-bg-page)" }}>
      <NetworkSyncBar active={Boolean(isDataLoading || chainLoading)} />
      <header style={{ height: "64px", borderBottom: "1px solid var(--color-border-default)", backgroundColor: "var(--color-bg-surface)", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 var(--space-4)", position: "sticky", top: 0, zIndex: "var(--z-sticky)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <button type="button" className="mobile-nav-toggle" onClick={() => setMobileNavOpen(true)} aria-label="Open menu" style={{ minWidth: "44px", minHeight: "44px", display: "flex", alignItems: "center", justifyContent: "center", background: "none", border: "1px solid var(--color-border-default)", borderRadius: "var(--radius-control)", cursor: "pointer", color: "var(--color-text-main)" }}>
            <Menu size={20} />
          </button>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
            <div style={{ width: "32px", height: "32px", borderRadius: "var(--radius-control)", backgroundColor: "var(--color-primary)", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }} aria-hidden="true">
              <Plus size={18} strokeWidth={3} />
            </div>
            <span style={{ fontSize: "var(--text-base)", fontWeight: 800, letterSpacing: "-0.02em", color: "var(--color-text-main)" }}>PHARMATREE</span>
          </Link>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <Button variant={connected ? "outline" : "primary"} size="sm" onClick={() => void handleConnectWallet()} loading={chainLoading} icon={<Wallet size={16} />}>
            {connected ? formatAddress(account) : "Connect Wallet"}
          </Button>
          <button type="button" onClick={() => setNotifOpen(true)} aria-label={`Pending approvals: ${pendingIncoming.length}`} style={{ minWidth: "44px", minHeight: "44px", position: "relative", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "var(--radius-control)", border: "1px solid var(--color-border-default)", background: "var(--color-bg-surface)", cursor: "pointer", color: "var(--color-text-muted)" }}>
            <Bell size={18} />
            {pendingIncoming.length > 0 && <span style={{ position: "absolute", top: "6px", right: "6px", width: "18px", height: "18px", borderRadius: "var(--radius-pill)", backgroundColor: "var(--color-danger)", color: "#fff", fontSize: "11px", fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{pendingIncoming.length}</span>}
          </button>
        </div>
      </header>

      <div style={{ display: "flex", flex: 1 }}>
        <Sidebar activeMode={mode} canCreateUnit={effectiveCanCreate} showQaLink={showQa} isRoleLoading={isRoleLoading} />
        <MobileNavDrawer isOpen={mobileNavOpen} onClose={() => setMobileNavOpen(false)} activeMode={mode} canCreateUnit={effectiveCanCreate} showQaLink={showQa} />

        <main id="main-content" style={{ flex: 1, padding: "var(--space-6) var(--space-4)", maxWidth: "1280px", margin: "0 auto", width: "100%", display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
          <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-4)" }}>
            <Card padding="sm" className="stagger-item" style={{ "--stagger-index": 0, display: "flex", flexDirection: "column", gap: "var(--space-1)" } as React.CSSProperties}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>Wallet Account</span>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>{connected ? <CopyableHash hash={account} /> : "Not Connected"}</strong>
            </Card>
            <Card padding="sm" className="stagger-item" style={{ "--stagger-index": 1, display: "flex", flexDirection: "column", gap: "var(--space-1)" } as React.CSSProperties}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>Role Authorization</span>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>{[isAdmin && "Admin", role.manufacturer && "Manufacturer", role.handler && "Handler", role.dispenser && "Pharmacy", role.qa && "QA"].filter(Boolean).join(" + ") || "Standard Account"}</strong>
            </Card>
            <Card padding="sm" className="stagger-item" style={{ "--stagger-index": 2, display: "flex", flexDirection: "column", gap: "var(--space-1)" } as React.CSSProperties}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>Smart Contract</span>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}><CopyableHash hash={CONTRACT_ADDRESS} /></strong>
            </Card>
            <Card padding="sm" className="stagger-item" style={{ "--stagger-index": 3, display: "flex", flexDirection: "column", gap: "var(--space-1)", cursor: "pointer" } as React.CSSProperties} onClick={() => setNotifOpen(true)}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>Pending Inbound</span>
              <strong style={{ fontSize: "var(--text-lg)", color: pendingIncoming.length > 0 ? "var(--color-warning)" : "var(--color-text-main)", fontVariantNumeric: "tabular-nums" }}>{pendingApprovalCount} shipments</strong>
            </Card>
          </section>

          {pendingIncoming.length > 0 && (
            <div
              role="alert"
              className="panel-reveal"
              style={{
                padding: "var(--space-3) var(--space-4)",
                borderRadius: "var(--radius-control)",
                backgroundColor: "var(--color-warning-subtle)",
                border: "1px solid var(--color-warning-border)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-3)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "var(--space-2)",
                  color: "var(--color-warning-fg)",
                  fontSize: "var(--text-sm)",
                }}
              >
                <AlertTriangle size={18} style={{ color: "var(--color-warning)", flexShrink: 0 }} aria-hidden="true" />
                <strong style={{ color: "var(--color-warning-fg)" }}>Action Required:</strong>
                <span style={{ color: "var(--color-warning-fg)" }}>
                  {pendingIncoming.length} transfer{pendingIncoming.length === 1 ? "" : "s"} awaiting your confirmation.
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setNotifOpen(true)}
                style={{ borderColor: "var(--color-warning-border)" }}
              >
                Review Batches
              </Button>
            </div>
          )}

          {pendingOutbound.length > 0 && mode !== "transfers" && (
            <div
              role="status"
              className="panel-reveal"
              style={{
                padding: "var(--space-3) var(--space-4)",
                borderRadius: "var(--radius-control)",
                backgroundColor: "var(--color-info-bg, var(--color-bg-subtle))",
                border: "1px solid var(--color-info-border, var(--color-border-default))",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-3)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "var(--space-2)",
                  color: "var(--color-text-main)",
                  fontSize: "var(--text-sm)",
                }}
              >
                <Clock size={18} style={{ color: "var(--color-warning)", flexShrink: 0 }} aria-hidden="true" />
                <strong>Pending Acceptance:</strong>
                <span style={{ color: "var(--color-text-muted)" }}>
                  {pendingOutbound.length} outbound transfer{pendingOutbound.length === 1 ? "" : "s"} ({pendingOutbound.map((u) => `#${u.displayId}`).join(", ")}) waiting for recipient acceptance.
                </span>
              </div>
              <Link href="/transfers">
                <Button variant="outline" size="sm">
                  View Transfers
                </Button>
              </Link>
            </div>
          )}

          {loadError && <p role="alert" style={{ color: "var(--color-danger)", fontSize: "var(--text-sm)", margin: 0 }}>{loadError}</p>}

          <div key={`${mode}-${isTabSkeleton ? "loading" : "ready"}`} className="tab-stage-enter">
            {mode === "overview" && (isDataLoading && units.length === 0 ? <OverviewSkeleton /> : <OverviewTab account={account} units={units} role={role} isAdmin={isAdmin} canCreateUnit={effectiveCanCreate} />)}
            {mode === "create" && (isDataLoading && !account ? <CreateTabSkeleton /> : <CreateTab account={account} role={role} loading={actions.loading} onCreateMedicine={actions.createMedicine} onConnectWallet={handleConnectWallet} />)}
            {mode === "admin" && (isDataLoading && !account ? <AdminTabSkeleton /> : <AdminTab account={account} isAdmin={isAdmin} ledger={ledger} loading={actions.loading} onAssignRole={actions.assignRole} onConnectWallet={handleConnectWallet} />)}
            {mode === "transfers" && (isDataLoading && units.length === 0 ? <TransfersSkeleton /> : <TransfersTab account={account} role={role} isAdmin={isAdmin} canSell={role.dispenser} availableStockUnits={availableStockUnits} pendingTransferUnits={pendingTransferUnits} history={history} units={units} loading={actions.loading} onInitiateTransfer={actions.initiateTransfer} onMarkAsSold={actions.markAsSold} onAcceptTransfer={actions.acceptTransfer} onRejectTransfer={actions.rejectTransfer} onCancelTransfer={actions.cancelTransfer} onSelectUnitDetail={setModalUnit} />)}
            {mode === "inventory" && (isDataLoading && units.length === 0 ? <InventorySkeleton /> : <InventoryTab account={account} units={units} history={history} role={role} isAdmin={isAdmin} onOpenQr={setQrUnit} onSelectUnitDetail={setModalUnit} onReclaim={role.qa ? actions.reclaimUnit : undefined} />)}
            {mode === "pos" && <SellTab account={account} canSell={role.dispenser} ledger={ledger} loading={actions.loading} onSellPack={actions.sellPack} />}
            {mode === "qa" && <QaTab isQa={role.qa} isAdmin={isAdmin} ledger={ledger} units={units} actions={actions} />}
          </div>
        </main>
      </div>

      <UnitDetailModal isOpen={Boolean(modalUnit)} onClose={() => setModalUnit(null)} unit={modalUnit} account={account} role={role} loading={actions.loading} onAccept={actions.acceptTransfer} onReject={actions.rejectTransfer} onReclaim={actions.reclaimUnit} onOpenQr={setQrUnit} />
      <QrCodeModal isOpen={Boolean(qrUnit)} onClose={() => setQrUnit(null)} unit={qrUnit} codes={qrCodes} />
      <NotificationsModal isOpen={notifOpen} onClose={() => setNotifOpen(false)} pendingIncoming={pendingIncoming} loading={actions.loading} onAcceptTransfer={actions.acceptTransfer} onRejectTransfer={actions.rejectTransfer} onSelectUnitDetail={setModalUnit} />
      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  );
}
