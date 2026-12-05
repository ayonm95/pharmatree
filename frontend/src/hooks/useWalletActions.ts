"use client";

import { useState, useCallback } from "react";
import { ethers } from "ethers";
import { generateClientSerial, computeSerialHash } from "@/lib/serial";
import { formatGtin14 } from "@/lib/gs1";
import { saveKnownSerial, getKnownUnitData } from "@/lib/clientUnits";

/**
 * Generates a PT1 domain-separated serial & hash for a split child unit,
 * inheriting GTIN/lot from parent metadata or local storage when available.
 */
function buildChildPt1Identity(unitId: string | number, metadata?: string) {
  const known = typeof window !== "undefined" ? getKnownUnitData(unitId) : null;
  const effectiveGtin = known?.gtin || "00300123456785";
  const childSerial = generateClientSerial(20);
  const effectiveLot = known?.lot || `BATCH-${new Date().getFullYear()}-${String(unitId).padStart(4, "0")}`;
  const childSerialHash = computeSerialHash(effectiveGtin, effectiveLot, childSerial);
  const medName = (known?.name || metadata || "Medicine").split(",")[0]?.trim() || "Medicine";
  return { childSerial, childSerialHash, effectiveGtin, effectiveLot, medName };
}

function extractCreatedChildId(receipt: any, iface: any): number | null {
  if (!receipt?.logs || !iface) return null;
  for (const log of receipt.logs) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed && (parsed.name === "UnitCreated" || parsed.name === "RootUnitCreated")) {
        return Number(parsed.args.unitId ?? parsed.args.id ?? parsed.args[0]);
      }
    } catch {}
  }
  return null;
}

interface UseWalletActionsProps {
  contract: ethers.Contract | null;
  readonlyContract: ethers.Contract;
  account: string;
  role: { manufacturer: boolean; handler: boolean };
  isAdmin: boolean;
  refreshData: (account: string, contractToUse?: ethers.Contract) => Promise<void>;
  notify: (message: string, tone?: "success" | "error" | "info") => void;
}

export function useWalletActions({
  contract,
  readonlyContract,
  account,
  role,
  isAdmin,
  refreshData,
  notify,
}: UseWalletActionsProps) {
  const [loading, setLoading] = useState(false);

  const createMedicine = useCallback(
    async (
      name: string,
      quantity: string,
      gtin?: string,
      lot?: string,
      verificationPolicy: "standard" | "high_risk" = "standard"
    ) => {
      if (!contract || !account) {
        notify("Connect a wallet before creating a medicine batch.", "error");
        return;
      }
      if (!role.manufacturer && !isAdmin) {
        notify("Only manufacturers or admins can register medicine units.", "error");
        return;
      }
      const qtyNum = Number(quantity.trim());
      if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
        notify("Quantity must be a positive whole number.", "error");
        return;
      }

      try {
        setLoading(true);
        const baseName = name.trim();
        const metadata =
          verificationPolicy === "high_risk"
            ? `${baseName.slice(0, 116)} [HIGH-RISK]`
            : baseName.slice(0, 128);
        const autoSerial = generateClientSerial(20);
        const autoExpiry = Math.floor(Date.now() / 1000) + 730 * 86400; // 2 years default shelf life

        // PT1 Domain Separation: keccak256(abi.encode("PT1", gtin, lot, normalizedSerial))
        const effectiveGtin = gtin && gtin.trim() ? formatGtin14(gtin) : "00300123456785";
        const currentYear = new Date().getFullYear();
        const effectiveLot = lot && lot.trim() ? lot.trim() : `BATCH-${currentYear}-${autoSerial.slice(0, 4)}`;
        const serialHash = computeSerialHash(effectiveGtin, effectiveLot, autoSerial);

        const tx = await contract.createRootUnit(0, metadata, qtyNum, serialHash, autoExpiry);
        const receipt = await tx.wait();

        let createdId: number | null = null;
        if (receipt && receipt.logs) {
          for (const log of receipt.logs) {
            try {
              const parsed = contract.interface.parseLog(log);
              if (parsed && (parsed.name === "UnitCreated" || parsed.name === "RootUnitCreated")) {
                createdId = Number(parsed.args.unitId ?? parsed.args[0]);
                break;
              }
            } catch {}
          }
        }
        if (!createdId) {
          try {
            const count = await contract.unitCounter();
            createdId = Number(count);
          } catch {}
        }

        if (createdId) {
          saveKnownSerial(createdId, autoSerial, name, serialHash, effectiveGtin, effectiveLot);

          // Issue durable server-side seal in PostgreSQL Neon authorized by manufacturer EIP-712 signature
          try {
            const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (tenantKey) headers["X-Tenant-Key"] = tenantKey;

            const targetChainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? "11155111");
            const targetContract = (process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase();
            const nonce = ethers.hexlify(ethers.randomBytes(32));
            const deadline = Math.floor(Date.now() / 1000) + 300; // 5 min deadline

            const domain = {
              name: "PharmaTree",
              version: "2",
              chainId: targetChainId,
              verifyingContract: targetContract,
            };
            const types = {
              IssueSeal: [
                { name: "unitId", type: "uint256" },
                { name: "serialHash", type: "bytes32" },
                { name: "nonce", type: "bytes32" },
                { name: "deadline", type: "uint256" },
              ],
            };
            const value = {
              unitId: createdId,
              serialHash,
              nonce,
              deadline,
            };

            let signature = "";
            if (contract && contract.runner && typeof (contract.runner as any).signTypedData === "function") {
              signature = await (contract.runner as any).signTypedData(domain, types, value);
            }

            if (signature) {
              const issueRes = await fetch("/api/units/issue-seal", {
                method: "POST",
                headers,
                body: JSON.stringify({
                  unitId: String(createdId),
                  serialHash,
                  gtin: effectiveGtin,
                  lot: effectiveLot,
                  serial: autoSerial,
                  chainId: targetChainId,
                  contractAddress: targetContract,
                  callerAddress: account,
                  signature,
                  nonce,
                  deadline,
                }),
              });

              if (issueRes.ok) {
                const resData = await issueRes.json();
                console.info(`[Mint] Durable seal issued for Unit #${createdId} (Secret: ${resData.secret ? resData.secret.slice(0, 4) : ""}****)`);
              } else {
                const err = await issueRes.json().catch(() => ({}));
                console.warn(`[Mint] Seal issuance failed for Unit #${createdId}:`, err?.error);
              }
            }
          } catch (sealErr) {
            console.warn("[Mint] Seal issuance network or signature error:", sealErr);
          }
        }

        notify(
          createdId
            ? `Medicine batch registered: ${name} (Unit #${createdId}). Serial saved for QR verification.`
            : `Medicine batch registered: ${name} (${qtyNum} units).`,
          "success"
        );
        await refreshData(account, contract);
      } catch (err: any) {
        console.error("createMedicine error:", err);
        notify("Failed to create medicine batch. Verify network connection and gas.", "error");
      } finally {
        setLoading(false);
      }
    },
    [account, contract, isAdmin, notify, refreshData, role.manufacturer]
  );

  const assignRole = useCallback(
    async (target: string, type: "manufacturer" | "handler") => {
      if (!contract || !account) {
        notify("Connect an authorized wallet before assigning roles.", "error");
        return;
      }
      if (!ethers.isAddress(target)) {
        notify("Enter a valid target wallet address.", "error");
        return;
      }

      // Check permissions: only contract admin has AccessControl DEFAULT_ADMIN_ROLE to grant roles
      if (!isAdmin) {
        notify("Only the System Administrator can authorize new manufacturers or handlers.", "error");
        return;
      }

      const cleanTarget = target.trim();
      const roleLabel = type === "manufacturer" ? "Manufacturer" : "Handler";

      try {
        setLoading(true);

        // Pre-check if target already has roles assigned
        const [targetIsMfr, targetIsHnd] = await Promise.all([
          readonlyContract.isManufacturer(cleanTarget),
          readonlyContract.isHandler(cleanTarget),
        ]);

        if (type === "manufacturer" && targetIsMfr) {
          notify(`Role already assigned: ${cleanTarget} is already an authorized Manufacturer.`, "error");
          setLoading(false);
          return;
        }

        if (type === "handler" && targetIsHnd) {
          notify(`Role already assigned: ${cleanTarget} is already an authorized Handler.`, "error");
          setLoading(false);
          return;
        }

        if (targetIsMfr || targetIsHnd) {
          const currentRole = targetIsMfr && targetIsHnd ? "Manufacturer & Handler" : targetIsMfr ? "Manufacturer" : "Handler";
          notify(`Role already assigned: Address already holds role '${currentRole}'.`, "info");
        }

        const tx =
          type === "manufacturer"
            ? await contract.addManufacturer(cleanTarget)
            : await contract.addHandler(cleanTarget);
        await tx.wait();
        notify(`${roleLabel} role granted to ${cleanTarget}.`, "success");
        await refreshData(account, contract);
      } catch (err: any) {
        console.error("assignRole error:", err);
        const errMessage = err?.reason || err?.message || "";
        if (errMessage.includes("Not admin")) {
          notify("Transaction reverted: Only the contract Administrator can grant roles.", "error");
        } else {
          notify(`Could not grant the ${type} role: ${errMessage.slice(0, 80)}`, "error");
        }
      } finally {
        setLoading(false);
      }
    },
    [account, contract, isAdmin, notify, readonlyContract, refreshData]
  );

  const initiateTransfer = useCallback(
    async (unitId: string, receiver: string, quantity: number): Promise<boolean> => {
      if (!contract || !account) {
        notify("Connect a wallet before initiating a transfer.", "error");
        return false;
      }
      if (!ethers.isAddress(receiver)) {
        notify("Enter a valid receiver wallet address.", "error");
        return false;
      }

      try {
        setLoading(true);
        const [isMfr, isHnd] = await Promise.all([
          readonlyContract.isManufacturer(receiver),
          readonlyContract.isHandler(receiver),
        ]);
        if (!isMfr && !isHnd) {
          notify("Transfer blocked: receiver is not an authorized manufacturer or handler.", "error");
          setLoading(false);
          return false;
        }

        const details = await readonlyContract.getUnitDetails(Number(unitId));
        const totalQty = Number(details[7]);
        const unitMeta = String(details[8] || "");

        let tx;
        let splitIdentity: ReturnType<typeof buildChildPt1Identity> | null = null;

        if (quantity >= totalQty && typeof contract.initiateTransfer === "function") {
          tx = await contract.initiateTransfer(Number(unitId), receiver);
        } else if (typeof contract.initiatePartialTransferWithSerialHash === "function") {
          splitIdentity = buildChildPt1Identity(unitId, unitMeta);
          tx = await contract.initiatePartialTransferWithSerialHash(
            Number(unitId),
            receiver,
            quantity,
            splitIdentity.childSerialHash
          );
        } else {
          tx = await contract.initiatePartialTransfer(Number(unitId), receiver, quantity);
        }

        const receipt = await tx.wait();
        const childUnitId = splitIdentity ? extractCreatedChildId(receipt, contract.interface) : null;
        if (splitIdentity && childUnitId) {
          saveKnownSerial(
            childUnitId,
            splitIdentity.childSerial,
            splitIdentity.medName,
            splitIdentity.childSerialHash,
            splitIdentity.effectiveGtin,
            splitIdentity.effectiveLot
          );
          notify(
            `Custody transfer initiated. Awaiting receiver approval. Child Unit #${childUnitId} (Serial: ${splitIdentity.childSerial})`,
            "success"
          );
        } else {
          notify("Custody transfer initiated. Awaiting receiver approval.", "success");
        }
        await refreshData(account, contract);
        return true;
      } catch (err: any) {
        console.error("initiateTransfer error:", err);
        const reason = err?.message || "Failed to initiate custody transfer.";
        notify(reason.slice(0, 120), "error");
        return false;
      } finally {
        setLoading(false);
      }
    },
    [account, contract, notify, readonlyContract, refreshData]
  );

  const markAsSold = useCallback(
    async (unitId: string, quantity: number) => {
      if (!contract || !account) {
        notify("Connect a wallet before marking medicine as sold.", "error");
        return;
      }

      try {
        setLoading(true);
        let tx;
        const details = await readonlyContract.getUnitDetails(Number(unitId));
        const totalQty = Number(details[7]);
        const unitMeta = String(details[8] || "");
        let splitIdentity: ReturnType<typeof buildChildPt1Identity> | null = null;

        if (quantity < totalQty) {
          splitIdentity = buildChildPt1Identity(unitId, unitMeta);
          tx = await contract.sellQuantityWithSerialHash(
            Number(unitId),
            quantity,
            splitIdentity.childSerialHash
          );
        } else {
          tx = await contract.markAsSold(Number(unitId));
        }
        const receipt = await tx.wait();
        const childUnitId = splitIdentity ? extractCreatedChildId(receipt, contract.interface) : null;
        if (splitIdentity && childUnitId) {
          saveKnownSerial(
            childUnitId,
            splitIdentity.childSerial,
            splitIdentity.medName,
            splitIdentity.childSerialHash,
            splitIdentity.effectiveGtin,
            splitIdentity.effectiveLot
          );
          notify(
            `Medicine marked as sold / dispensed. Child Unit #${childUnitId} (Serial: ${splitIdentity.childSerial})`,
            "success"
          );
        } else {
          notify("Medicine marked as sold / dispensed.", "success");
        }
        await refreshData(account, contract);
      } catch (err: any) {
        console.error("markAsSold error:", err);
        notify("Failed to record dispensing sale.", "error");
      } finally {
        setLoading(false);
      }
    },
    [account, contract, notify, readonlyContract, refreshData]
  );

  const acceptTransfer = useCallback(
    async (unitId: string) => {
      if (!contract || !account || !readonlyContract) return;
      try {
        setLoading(true);
        // Pre-flight: verify on-chain state to prevent "No transfer pending" revert
        const detail = await readonlyContract.getUnitDetails(Number(unitId));
        const onChainStatus = Number(detail[6]);
        const onChainReceiver = String(detail[5]);
        if (onChainStatus !== 1) {
          notify(`Unit #${unitId} is not awaiting transfer (status: ${onChainStatus}). Refresh and try again.`, "error");
          return;
        }
        if (onChainReceiver.toLowerCase() !== account.toLowerCase()) {
          notify(`Your wallet is not the pending receiver for Unit #${unitId}.`, "error");
          return;
        }
        const tx = await contract.acceptTransfer(Number(unitId));
        await tx.wait();
        notify("Custody transfer accepted. Medicine added to inventory.", "success");
        await refreshData(account, contract);
      } catch (err: any) {
        console.error("acceptTransfer error:", err);
        notify(err.reason || "Failed to accept custody transfer.", "error");
      } finally {
        setLoading(false);
      }
    },
    [account, contract, notify, readonlyContract, refreshData]
  );

  const rejectTransfer = useCallback(
    async (unitId: string) => {
      if (!contract || !account || !readonlyContract) return;
      try {
        setLoading(true);
        // Pre-flight: verify on-chain state to prevent "No transfer pending" revert
        const detail = await readonlyContract.getUnitDetails(Number(unitId));
        const onChainStatus = Number(detail[6]);
        const onChainReceiver = String(detail[5]);
        if (onChainStatus !== 1) {
          notify(`Unit #${unitId} is not awaiting transfer (status: ${onChainStatus}). Refresh and try again.`, "error");
          return;
        }
        if (onChainReceiver.toLowerCase() !== account.toLowerCase()) {
          notify(`Your wallet is not the pending receiver for Unit #${unitId}.`, "error");
          return;
        }
        const tx = await contract.rejectTransfer(Number(unitId));
        await tx.wait();
        notify("Custody transfer rejected.", "info");
        await refreshData(account, contract);
      } catch (err: any) {
        console.error("rejectTransfer error:", err);
        notify("Failed to reject custody transfer.", "error");
      } finally {
        setLoading(false);
      }
    },
    [account, contract, notify, readonlyContract, refreshData]
  );

  const reclaimUnit = useCallback(
    async (unitId: string) => {
      if (!contract || !account) return;
      try {
        setLoading(true);
        if (typeof contract.clearRejected === "function") {
          const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes(`qa-release-audit-${unitId}-${Date.now()}`));
          const tx = await contract.clearRejected(Number(unitId), evidenceHash);
          await tx.wait();
          notify("Quarantined unit cleared by QA audit and restored to Active stock.", "success");
        } else if (typeof contract.reclaimRejectedUnit === "function") {
          const tx = await contract.reclaimRejectedUnit(Number(unitId));
          await tx.wait();
          notify("Rejected unit reclaimed and restored to Active stock.", "success");
        } else {
          notify("Quarantine clearance not supported by connected contract.", "error");
        }
        await refreshData(account, contract);
      } catch (err: any) {
        console.error("reclaimUnit error:", err);
        const reason = err?.reason || err?.message || "";
        if (reason.includes("Only authorized QA") || reason.includes("onlyQA")) {
          notify("Authorization Error: Only an authorized QA auditor (QA_ROLE) can clear quarantined units.", "error");
        } else if (reason.includes("missing revert data") || reason.includes("CALL_EXCEPTION") || reason.includes("reclaimRejectedUnit")) {
          notify(
            "Contract Notice: Quarantined units require QA role authorization to clear on-chain.",
            "error"
          );
        } else {
          notify("Failed to clear quarantined unit: " + (err?.shortMessage || err?.message || "Transaction reverted"), "error");
        }
      } finally {
        setLoading(false);
      }
    },
    [account, contract, notify, refreshData]
  );

  return {
    loading,
    createMedicine,
    assignRole,
    initiateTransfer,
    markAsSold,
    acceptTransfer,
    rejectTransfer,
    reclaimUnit,
  };
}
