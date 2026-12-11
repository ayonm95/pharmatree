"use client";

import { useCallback, useState } from "react";
import { ethers } from "ethers";
import { CONTRACT_ADDRESS, iface, MAX_PACKS, ROLES, ROLE_LABELS, type RoleName } from "@/lib/chain/config";
import { describeError } from "@/lib/chain/errors";
import { newBoxId, newLotNumber, newPackCode, textToBytes32 } from "@/lib/chain/ids";
import { loadLedger } from "@/lib/chain/load";
import { buildRows, type Row, type RowSet } from "@/lib/chain/rows";
import type { Ledger } from "@/lib/chain/ledger";
import { cancelCalls, receiveCalls, sellCalls, sendCalls, takeFromRow } from "@/lib/chain/plan";
import { getSigner } from "@/lib/chain/wallet";
import { getReadonlyProvider } from "@/lib/rpc";

interface Options {
  account: string;
  reload: (minBlock?: number) => Promise<void>;
  notify: (message: string, tone?: "success" | "error") => void;
}

type Build = (ledger: Ledger, set: RowSet) => string[];

const call = (fn: string, args: unknown[]) => iface.encodeFunctionData(fn, args);

function rowOf(set: RowSet, id: string): Row {
  const row = set.rows.get(id);
  if (!row) throw new Error("That entry has changed. Refresh and try again.");
  return row;
}

export function useWalletActions({ account, reload, notify }: Options) {
  const [loading, setLoading] = useState(false);

  /** Every action is one transaction, built from the latest chain state. */
  const run = useCallback(
    async (done: string, build: Build): Promise<boolean> => {
      if (!account) {
        notify("Connect your wallet first.", "error");
        return false;
      }
      setLoading(true);
      try {
        const provider = getReadonlyProvider();
        const ledger = await loadLedger(provider);
        const calls = build(ledger, buildRows(ledger));
        const data = calls.length === 1 ? calls[0] : call("multicall", [calls]);
        const signer = await getSigner(account);
        // Simulate first so a refusal is explained instead of opening the wallet.
        await signer.provider!.call({ from: account, to: CONTRACT_ADDRESS, data });
        const tx = await signer.sendTransaction({ to: CONTRACT_ADDRESS, data });
        const receipt = await tx.wait();
        await reload(receipt!.blockNumber);
        notify(done);
        return true;
      } catch (error) {
        console.warn("Action refused or failed", error);
        notify(describeError(error), "error");
        return false;
      } finally {
        setLoading(false);
      }
    },
    [account, notify, reload]
  );

  const createMedicine = useCallback(
    (name: string, quantity: string, expiryDate: string) =>
      run(`${name.trim()}: ${quantity} packs created.`, () => {
        const count = Number(quantity);
        if (!Number.isInteger(count) || count < 1 || count > MAX_PACKS) {
          throw new Error(`Quantity must be from 1 to ${MAX_PACKS}.`);
        }
        const expiry = Math.floor(new Date(`${expiryDate}T23:59:59Z`).getTime() / 1000);
        if (!expiry) throw new Error("Choose an expiry date.");
        const codes = Array.from({ length: count }, () => newPackCode());
        return [call("createBatchWithUnits", [textToBytes32(name), textToBytes32(newLotNumber()), expiry, codes])];
      }),
    [run]
  );

  const initiateTransfer = useCallback(
    (unitId: string, receiver: string, quantity: number) =>
      run("Sent. Waiting for the receiver to accept.", (ledger, set) => {
        if (!ethers.isAddress(receiver)) throw new Error("Enter a valid receiver address.");
        return sendCalls(ledger, takeFromRow(rowOf(set, unitId), quantity), ethers.getAddress(receiver), newBoxId());
      }),
    [run]
  );

  const markAsSold = useCallback(
    (unitId: string, quantity: number) =>
      run("Sale recorded.", (ledger, set) => sellCalls(ledger, takeFromRow(rowOf(set, unitId), quantity))),
    [run]
  );

  const sellPack = useCallback(
    (code: string) => run("Sale recorded.", (ledger) => sellCalls(ledger, [code])),
    [run]
  );

  const acceptTransfer = useCallback(
    (unitId: string) =>
      run("Delivery accepted.", (ledger, set) => receiveCalls(ledger, rowOf(set, unitId).boxId!)),
    [run]
  );

  const rejectTransfer = useCallback(
    (unitId: string) =>
      run("Delivery rejected. The packs are on hold with the sender.", (ledger, set) =>
        receiveCalls(ledger, rowOf(set, unitId).boxId!, "Rejected by receiver")
      ),
    [run]
  );

  const cancelTransfer = useCallback(
    (unitId: string) => run("Shipment cancelled.", (_, set) => cancelCalls(rowOf(set, unitId).boxId!)),
    [run]
  );

  const reclaimUnit = useCallback(
    (unitId: string) =>
      run("Hold released. The packs are back in stock.", (_, set) => [
        call("releaseQuarantine", [rowOf(set, unitId).packs.slice(0, MAX_PACKS), ethers.id("released")]),
      ]),
    [run]
  );

  const assignRole = useCallback(
    (target: string, role: RoleName, revoke = false) =>
      run(`${ROLE_LABELS[role]} role ${revoke ? "removed" : "granted"}.`, () => [
        call(revoke ? "revokeRole" : "grantRole", [ROLES[role], ethers.getAddress(target)]),
      ]),
    [run]
  );

  const quarantinePack = useCallback(
    (code: string) => run("Pack put on hold.", () => [call("quarantine", [[code], ethers.id("qa-hold")])]),
    [run]
  );

  const releasePack = useCallback(
    (code: string) => run("Hold released.", () => [call("releaseQuarantine", [[code], ethers.id("released")])]),
    [run]
  );

  const recallBatch = useCallback(
    (batchId: number) => run(`Batch #${batchId} recalled.`, () => [call("recallBatch", [batchId, ethers.id("recall")])]),
    [run]
  );

  const proposeClearRecall = useCallback(
    (batchId: number) =>
      run("Clear proposed. The admin can confirm after 24 hours.", () => [
        call("proposeClearRecall", [batchId, ethers.id("cleared")]),
      ]),
    [run]
  );

  const clearRecall = useCallback(
    (batchId: number) => run(`Recall on batch #${batchId} cleared.`, () => [call("clearRecall", [batchId])]),
    [run]
  );

  return {
    loading,
    createMedicine,
    initiateTransfer,
    markAsSold,
    sellPack,
    acceptTransfer,
    rejectTransfer,
    cancelTransfer,
    reclaimUnit,
    assignRole,
    quarantinePack,
    releasePack,
    recallBatch,
    proposeClearRecall,
    clearRecall,
  };
}

export type WalletActions = ReturnType<typeof useWalletActions>;
