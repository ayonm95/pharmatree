"use client";

import React, { useState, useMemo, useCallback, useEffect } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Bell, Wallet } from "lucide-react";
import { ViewMode, UnitRecord } from "@/types/pharmatree";
import { useChainData } from "@/hooks/useChainData";
import { useWalletActions } from "@/hooks/useWalletActions";
import { useToast } from "@/hooks/useToast";
import { Button, buttonClass } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Logo } from "@/components/ui/Logo";
import { NetworkSyncBar } from "@/components/ui/NetworkSyncBar";
import { ToastContainer } from "@/components/ui/Toast";
import { formatAddress } from "@/lib/format";
import { plural } from "@/lib/sheet";
import { Sidebar } from "./Sidebar";
import { MobileNavDrawer, TabBar } from "./MobileNav";
import { navItems } from "./nav";
import { OverviewTab } from "./tabs/OverviewTab";
import { AdminTabSkeleton, CreateTabSkeleton, SheetSkeleton, TransfersSkeleton } from "./TabSkeletons";

const CreateTab = dynamic(() => import("./tabs/CreateTab").then((m) => m.CreateTab), { loading: () => <CreateTabSkeleton /> });
const AdminTab = dynamic(() => import("./tabs/AdminTab").then((m) => m.AdminTab), { loading: () => <AdminTabSkeleton /> });
const TransfersTab = dynamic(() => import("./tabs/TransfersTab").then((m) => m.TransfersTab), { loading: () => <TransfersSkeleton /> });
const InventoryTab = dynamic(() => import("./tabs/InventoryTab").then((m) => m.InventoryTab), { loading: () => <SheetSkeleton /> });
const SellTab = dynamic(() => import("./tabs/SellTab").then((m) => m.SellTab), { loading: () => <SheetSkeleton /> });
const QaTab = dynamic(() => import("./tabs/QaTab").then((m) => m.QaTab), { loading: () => <SheetSkeleton /> });
const UnitDetailModal = dynamic(() => import("./modals/UnitDetailModal").then((m) => m.UnitDetailModal));
const QrCodeModal = dynamic(() => import("./modals/QrCodeModal").then((m) => m.QrCodeModal));
const NotificationsModal = dynamic(() => import("./modals/NotificationsModal").then((m) => m.NotificationsModal));

const PAGE_HEADS: Record<Exclude<ViewMode, "overview">, { title: string; text: string }> = {
  create: { title: "Create a batch", text: "Register up to 100 packs in one transaction. Each pack gets its own QR code." },
  inventory: { title: "Stock", text: "Every batch you have handled, pack by pack." },
  transfers: { title: "Transfers", text: "Send packs to another wallet and settle deliveries on their way to you." },
  pos: { title: "Sell a pack", text: "Scan the pack at the counter. It is checked first, and it can only be sold once." },
  qa: { title: "Quality", text: "Hold suspect packs and recall batches." },
  admin: { title: "Roles", text: "Which wallets may make, move, sell and check medicine." },
};

export function PharmaWalletView({ mode }: { mode: ViewMode }) {
  const { account, connected, role, isAdmin, adminResolved, roleResolved, ledger, units, rows, history, loadError, loading: chainLoading, isDataLoading, connectWallet, reload } = useChainData();
  const { toasts, addToast, removeToast } = useToast();
  const notify = useCallback((msg: string, tone: "success" | "error" = "success") => addToast(msg, tone), [addToast]);
  const actions = useWalletActions({ account, reload, notify });

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [modalUnit, setModalUnit] = useState<UnitRecord | null>(null);
  const [qrUnit, setQrUnit] = useState<UnitRecord | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);

  const lowerAccount = account.toLowerCase();
  const pendingIncoming = useMemo(() => units.filter((u) => u.pendingReceiver.toLowerCase() === lowerAccount && u.status === 1), [lowerAccount, units]);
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

  const handleConnectWallet = useCallback(async () => {
    const res = await connectWallet();
    if (!res.success && res.error) {
      addToast(res.error, "error");
    } else if (res.success && res.account) {
      addToast(`Connected as ${formatAddress(res.account)}.`, "success");
    }
  }, [connectWallet, addToast]);

  const roleNames = [isAdmin && "Admin", role.manufacturer && "Manufacturer", role.handler && "Handler", role.dispenser && "Pharmacy", role.qa && "Quality"].filter(Boolean).join(", ");
  const pending = pendingIncoming.length;
  const items = navItems(mode, effectiveCanCreate, showQa, isAdmin);
  const waiting = isDataLoading && !ledger;
  const closeMenu = useCallback(() => setMobileNavOpen(false), []);

  return (
    <div className="app">
      <NetworkSyncBar active={Boolean(isDataLoading || chainLoading)} />
      <Sidebar items={items} active={mode} pending={pending} />

      <div className="main-col">
        <div className="main-inner">
          <header className="topbar topbar-app">
            <Logo />
            <div className="topbar-actions">
              {connected && <span className="wallet-roles">{roleNames || "No role yet"}</span>}
              <Button
                variant={connected || mode === "overview" ? "secondary" : "primary"}
                size="sm"
                onClick={() => void handleConnectWallet()}
                loading={chainLoading}
                icon={<Wallet size={18} aria-hidden="true" />}
              >
                {connected ? formatAddress(account) : "Connect wallet"}
              </Button>
              {connected && (
                <button type="button" className="icon-btn" onClick={() => setNotifOpen(true)} aria-label={`Deliveries to accept: ${pending}`}>
                  <Bell size={20} aria-hidden="true" />
                  {pending > 0 && <span className="nav-count" aria-hidden="true">{pending}</span>}
                </button>
              )}
            </div>
          </header>

          <main id="main-content" className="stack-lg" style={{ gap: "var(--space-6)" }}>
            {mode !== "overview" && (
              <div className="page-head">
                <h1>{PAGE_HEADS[mode].title}</h1>
                <p>{PAGE_HEADS[mode].text}</p>
              </div>
            )}

            {loadError && (
              <div role="alert" className="notice notice-danger">
                <span>{loadError}</span>
                <Button size="sm" variant="secondary" onClick={() => void reload()}>Try again</Button>
              </div>
            )}

            {pending > 0 && mode !== "overview" && mode !== "transfers" && (
              <div role="alert" className="notice notice-warning">
                <span>{plural(pending, "delivery", "deliveries")} waiting for you to accept.</span>
                <Link href="/transfers" className={buttonClass("secondary", "sm")}>Review</Link>
              </div>
            )}

            {mode === "overview" && <OverviewTab account={account} units={units} ledger={ledger} loading={isDataLoading} role={role} isAdmin={isAdmin} pendingIncoming={pendingIncoming} actions={actions} onConnectWallet={handleConnectWallet} onSelectUnitDetail={setModalUnit} />}
            {mode === "create" && (waiting && !account ? <CreateTabSkeleton /> : <CreateTab account={account} role={role} loading={actions.loading} onCreateMedicine={actions.createMedicine} onConnectWallet={handleConnectWallet} />)}
            {mode === "admin" && (isAdmin && !waiting ? <AdminTab ledger={ledger} loading={actions.loading} onAssignRole={actions.assignRole} /> : (account ? !adminResolved && !loadError : chainLoading) || waiting ? <AdminTabSkeleton /> : (
              <EmptyState
                title="Only the admin can open this page"
                description={account ? "This wallet is not the admin. Switch to the admin wallet to manage roles." : "Connect the admin wallet to manage roles."}
                {...(account ? {} : { actionLabel: "Connect wallet", onAction: () => void handleConnectWallet() })}
              />
            ))}
            {mode === "transfers" && (waiting ? <TransfersSkeleton /> : <TransfersTab account={account} role={role} isAdmin={isAdmin} canSell={role.dispenser} ledger={ledger} availableStockUnits={availableStockUnits} pendingTransferUnits={pendingTransferUnits} history={history} units={units} loading={actions.loading} onInitiateTransfer={actions.initiateTransfer} onMarkAsSold={actions.markAsSold} onAcceptTransfer={actions.acceptTransfer} onRejectTransfer={actions.rejectTransfer} onCancelTransfer={actions.cancelTransfer} onSelectUnitDetail={setModalUnit} onConnectWallet={handleConnectWallet} />)}
            {mode === "inventory" && (waiting ? <SheetSkeleton /> : <InventoryTab account={account} units={units} ledger={ledger} role={role} isAdmin={isAdmin} loading={actions.loading} onOpenQr={setQrUnit} onSelectUnitDetail={setModalUnit} onReclaim={role.qa ? actions.reclaimUnit : undefined} onConnectWallet={handleConnectWallet} />)}
            {mode === "pos" && <SellTab account={account} canSell={role.dispenser} ledger={isDataLoading || loadError ? null : ledger} loading={actions.loading} onSellPack={actions.sellPack} />}
            {mode === "qa" && <QaTab isQa={role.qa} isAdmin={isAdmin} ledger={ledger} units={units} actions={actions} />}
          </main>
        </div>
      </div>

      <TabBar items={items} active={mode} pending={pending} onOpenMenu={() => setMobileNavOpen(true)} />
      <MobileNavDrawer isOpen={mobileNavOpen} onClose={closeMenu} items={items} active={mode} pending={pending} />
      {modalUnit && <UnitDetailModal isOpen onClose={() => setModalUnit(null)} unit={modalUnit} account={account} ledger={ledger} role={role} loading={actions.loading} onAccept={actions.acceptTransfer} onReject={actions.rejectTransfer} onReclaim={actions.reclaimUnit} onOpenQr={setQrUnit} />}
      {qrUnit && <QrCodeModal isOpen onClose={() => setQrUnit(null)} unit={qrUnit} codes={qrCodes} />}
      {notifOpen && <NotificationsModal isOpen onClose={() => setNotifOpen(false)} units={pendingIncoming} ledger={ledger} account={account} canAct={role.manufacturer || role.handler} loading={actions.loading} onAccept={actions.acceptTransfer} onReject={actions.rejectTransfer} onSelect={setModalUnit} />}
      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  );
}
