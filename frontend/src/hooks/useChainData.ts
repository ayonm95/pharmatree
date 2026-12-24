"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ethers } from "ethers";
import { ABI, CONTRACT_ADDRESS, type RoleName } from "@/lib/chain/config";
import { loadLedger } from "@/lib/chain/load";
import { buildRows } from "@/lib/chain/rows";
import type { Ledger } from "@/lib/chain/ledger";
import { ensureChain, getEthereum } from "@/lib/chain/wallet";
import { describeError } from "@/lib/chain/errors";
import { getReadonlyProvider } from "@/lib/rpc";

export type WalletRoles = Record<RoleName, boolean>;

const NO_ROLES: WalletRoles = { manufacturer: false, handler: false, dispenser: false, qa: false };

export function useChainData() {
  const [account, setAccount] = useState("");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [admin, setAdmin] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [isDataLoading, setIsDataLoading] = useState(true);
  const connecting = useRef(false);

  const reload = useCallback(async (minBlock = 0) => {
    try {
      const provider = getReadonlyProvider();
      const contract = new ethers.Contract(CONTRACT_ADDRESS, ABI, provider);
      const [next, defaultAdmin] = await Promise.all([loadLedger(provider, minBlock), contract.defaultAdmin()]);
      setLedger(next);
      setAdmin(String(defaultAdmin));
      setLoadError("");
    } catch (error) {
      console.error("Could not read the chain", error);
      setLoadError("Could not read the blockchain. Check your connection and try again.");
    } finally {
      setIsDataLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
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
        if (!accounts?.length) return { success: false, error: silent ? undefined : "No account selected." };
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
    []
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
  }, [connectWallet, reload]);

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
