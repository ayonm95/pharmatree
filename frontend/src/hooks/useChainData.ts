"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ethers } from "ethers";
import { ABI, CONTRACT_ADDRESS, type RoleName } from "@/lib/chain/config";
import { loadLedger, loadSavedLedger } from "@/lib/chain/load";
import { buildRows } from "@/lib/chain/rows";
import type { Ledger } from "@/lib/chain/ledger";
import { ensureChain, getEthereum } from "@/lib/chain/wallet";
import { describeError } from "@/lib/chain/errors";
import { getReadonlyProvider } from "@/lib/rpc";

export type WalletRoles = Record<RoleName, boolean>;

const NO_ROLES: WalletRoles = { manufacturer: false, handler: false, dispenser: false, qa: false };

/** Kept between pages, so moving around the app does not read the chain again. */
const last: { account: string; admin: string; ledger: Ledger | null; readAt: number } = { account: "", admin: "", ledger: null, readAt: 0 };
/** A read this recent is not repeated when another page opens. */
const FRESH_MS = 15_000;
const isFresh = () => last.ledger !== null && Date.now() - last.readAt < FRESH_MS;

export function useChainData() {
  const [account, setAccountState] = useState(last.account);
  const [ledger, setLedger] = useState<Ledger | null>(last.ledger);
  const [admin, setAdmin] = useState(last.admin);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [isDataLoading, setIsDataLoading] = useState(() => !isFresh());
  const connecting = useRef(false);

  const setAccount = useCallback((next: string) => {
    last.account = next;
    setAccountState(next);
  }, []);

  const reload = useCallback(async (minBlock = 0) => {
    try {
      const provider = getReadonlyProvider();
      const contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, provider);
      const readAdmin = contract.defaultAdmin().then((value: unknown) => {
        last.admin = String(value);
        setAdmin(last.admin);
      });
      const [next] = await Promise.all([loadLedger(provider, minBlock), readAdmin]);
      last.ledger = next;
      last.readAt = Date.now();
      setLedger(next);
      setLoadError("");
    } catch (error) {
      console.error("Could not read the chain", error);
      last.readAt = 0;
      setLoadError(
        last.ledger
          ? "Could not reach the blockchain. These are saved records and may be out of date."
          : "Could not read the blockchain. Check your connection and try again."
      );
    } finally {
      setIsDataLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isFresh()) return;
    void reload();
    if (last.ledger) return;
    // Draw what is already saved while the newest blocks are read.
    void loadSavedLedger().then(
      (saved) => {
        if (!saved || last.ledger) return;
        last.ledger = saved;
        setLedger(saved);
      },
      () => undefined
    );
  }, [reload]);

  const connectWallet = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}): Promise<{
      success: boolean;
      account?: string;
      error?: string;
    }> => {
      const eth = getEthereum();
      if (!eth) return { success: false, error: "No wallet found. Install MetaMask and refresh." };
      if (connecting.current) return { success: false, error: "A connection request is already open." };
      connecting.current = true;
      setLoading(true);
      try {
        const accounts: string[] = await eth.request({ method: silent ? "eth_accounts" : "eth_requestAccounts" });
        if (!accounts?.length) {
          setAccount("");
          return { success: false, error: silent ? undefined : "No account selected." };
        }
        if (!silent) await ensureChain(eth);
        const address = ethers.getAddress(accounts[0]);
        setAccount(address);
        return { success: true, account: address };
      } catch (error: any) {
        const message = error?.code === -32002 ? "Open your wallet to finish connecting." : describeError(error);
        return { success: false, error: message };
      } finally {
        connecting.current = false;
        setLoading(false);
      }
    },
    [setAccount]
  );

  useEffect(() => {
    const eth = getEthereum();
    if (!eth) return;
    void connectWallet({ silent: true });
    const onAccounts = (accounts: string[]) => {
      setAccount(accounts?.length ? ethers.getAddress(accounts[0]) : "");
      void reload();
    };
    const onChain = () => window.location.reload();
    eth.on?.("accountsChanged", onAccounts);
    eth.on?.("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, [connectWallet, reload, setAccount]);

  const set = useMemo(() => (ledger ? buildRows(ledger) : { units: [], rows: new Map() }), [ledger]);

  const role: WalletRoles = useMemo(
    () =>
      ledger && account
        ? {
            manufacturer: ledger.roles.manufacturer.has(account),
            handler: ledger.roles.handler.has(account),
            dispenser: ledger.roles.dispenser.has(account),
            qa: ledger.roles.qa.has(account),
          }
        : NO_ROLES,
    [ledger, account]
  );

  const pendingApprovalCount = useMemo(
    () => set.units.filter((u) => u.status === 1 && u.pendingReceiver === account).length,
    [set, account]
  );

  return {
    account,
    connected: Boolean(account),
    role,
    isAdmin: Boolean(account) && admin === account,
    adminResolved: Boolean(admin),
    roleResolved: Boolean(account) && ledger !== null,
    ledger,
    units: set.units,
    rows: set.rows,
    history: ledger?.history ?? [],
    loadError,
    loading,
    isDataLoading,
    pendingApprovalCount,
    connectWallet,
    reload,
  };
}
