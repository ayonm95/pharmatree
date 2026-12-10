"use client";

import { ethers } from "ethers";
import {
  formatGtin14,
  parseGs1DigitalLink,
  parseGs1ElementString,
  parseSscc18,
} from "@/lib/gs1";
import { computeSerialHash } from "@/lib/serial";
import {
  getChainId,
  getForwarderAddress,
  getV3ContractAddress,
  getV3RoleActors,
} from "@/lib/v3/contractConfig";
import type { OperationAction, OperationKind } from "@/lib/v3/operationMachine";

export const V3_FORWARDER_ABI_MIN = [
  "function nonces(address owner) view returns (uint256)",
] as const;

export const V3_CONTRACT_ABI_MIN = [
  "function createBox(uint128 boxId)",
  "function addUnits(uint128 boxId, bytes32[] unitHashes)",
  "function removeUnits(uint128 boxId, bytes32[] unitHashes)",
  "function sealBox(uint128 boxId)",
  "function shipBox(uint128 boxId, address receiver)",
  "function cancelShipment(uint128 boxId)",
  "function sellUnit(bytes32 unitHash)",
  "function quarantine(bytes32[] unitHashes, bytes32 reasonHash)",
  "function releaseQuarantine(bytes32[] unitHashes, bytes32 evidenceHash)",
  "function boxInfo(uint128 boxId) view returns (address owner, address intendedReceiver, uint32 batchId, uint32 memberCount, uint8 status, uint8 preShipStatus, uint64 receiveNonce, uint128 parentBoxId)",
] as const;

export const V3_RECEIVE_BOX_TYPES = {
  ReceiveBox: [
    { name: "boxId", type: "uint128" },
    { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
};

export const V3_FORWARD_REQUEST_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

export const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;

export function isBytes32Hex(val: string): boolean {
  return BYTES32_HEX_RE.test(String(val || "").trim());
}

export function createV3IdempotencyKey(prefix = "v3op"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function generateCsprngBoxId128(): string {
  if (typeof crypto === "undefined" || typeof crypto.getRandomValues !== "function") {
    throw new Error("CSPRNG unavailable: crypto.getRandomValues is required for boxId generation.");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  const val = BigInt(`0x${hex}`);
  return (val === BigInt(0) ? BigInt(1) : val).toString();
}

export function getStoredTenantKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem("pharma_tenant_key") || "";
  } catch {
    return "";
  }
}

export function setStoredTenantKey(key: string): void {
  if (typeof window === "undefined") return;
  try {
    const cleaned = key.trim();
    if (cleaned) {
      window.sessionStorage.setItem("pharma_tenant_key", cleaned);
    } else {
      window.sessionStorage.removeItem("pharma_tenant_key");
    }
  } catch {
    // ignore storage failures
  }
}

export function buildV3Headers(idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const tenantKey = getStoredTenantKey();
  if (tenantKey) {
    headers["X-Tenant-Key"] = tenantKey;
  }
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  return headers;
}

export function getDefaultRoleActors() {
  const configured = getV3RoleActors();
  return {
    manufacturer: configured.manufacturer || "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
    handler: configured.handler || "0xe88a5608B536BCc9d557823234BacA9a00F2540B",
    dispenser: configured.dispenser || "0xe88a5608B536BCc9d557823234BacA9a00F2540B",
    qa: configured.qa || "0x1589df48e9F04926E260Bf813c42dFb4a71893A3",
  };
}

export interface ParsedUnitScan {
  unitHash: string | null;
  gtin?: string;
  lot?: string;
  serial?: string;
  expiry?: string;
  scratchSecret?: string;
  gs1Payload?: string;
}

export function parseScannedUnitInput(rawInput: string): ParsedUnitScan {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) return { unitHash: null };

  if (isBytes32Hex(trimmed)) {
    return { unitHash: trimmed.toLowerCase() };
  }

  // URL with query params (e.g. /verify?unitHash=0x...&serial=...)
  if (trimmed.includes("?") || trimmed.includes("&")) {
    try {
      const url = new URL(trimmed, "https://pharmatree.io");
      const qHash = url.searchParams.get("unitHash");
      const qGtin = url.searchParams.get("gtin") || undefined;
      const qLot = url.searchParams.get("lot") || undefined;
      const qSerial = url.searchParams.get("serial") || undefined;
      const qSecret = url.searchParams.get("secret") || undefined;

      const gs1FromUrl = parseGs1DigitalLink(trimmed);
      if (gs1FromUrl?.gtin && gs1FromUrl?.lot && gs1FromUrl?.serial) {
        const gtin14 = formatGtin14(gs1FromUrl.gtin);
        return {
          unitHash: computeSerialHash(gtin14, gs1FromUrl.lot, gs1FromUrl.serial).toLowerCase(),
          gtin: gtin14,
          lot: gs1FromUrl.lot,
          serial: gs1FromUrl.serial,
          expiry: gs1FromUrl.expiry,
          scratchSecret: qSecret,
          gs1Payload: trimmed,
        };
      }

      if (qHash && isBytes32Hex(qHash)) {
        return {
          unitHash: qHash.toLowerCase(),
          gtin: qGtin ? formatGtin14(qGtin) : undefined,
          lot: qLot,
          serial: qSerial,
          scratchSecret: qSecret,
        };
      }
      if (qGtin && qLot && qSerial) {
        const gtin14 = formatGtin14(qGtin);
        return {
          unitHash: computeSerialHash(gtin14, qLot, qSerial).toLowerCase(),
          gtin: gtin14,
          lot: qLot,
          serial: qSerial,
          scratchSecret: qSecret,
        };
      }
    } catch {
      // fall through
    }
  }

  const gs1Link = parseGs1DigitalLink(trimmed);
  if (gs1Link?.gtin && gs1Link?.lot && gs1Link?.serial) {
    const gtin14 = formatGtin14(gs1Link.gtin);
    return {
      unitHash: computeSerialHash(gtin14, gs1Link.lot, gs1Link.serial).toLowerCase(),
      gtin: gtin14,
      lot: gs1Link.lot,
      serial: gs1Link.serial,
      expiry: gs1Link.expiry,
      gs1Payload: trimmed,
    };
  }

  const gs1Elem = parseGs1ElementString(trimmed);
  if (gs1Elem?.gtin && gs1Elem?.lot && gs1Elem?.serial) {
    const gtin14 = formatGtin14(gs1Elem.gtin);
    return {
      unitHash: computeSerialHash(gtin14, gs1Elem.lot, gs1Elem.serial).toLowerCase(),
      gtin: gtin14,
      lot: gs1Elem.lot,
      serial: gs1Elem.serial,
      expiry: gs1Elem.expiry,
      gs1Payload: trimmed,
    };
  }

  return { unitHash: null };
}

export function parseScannedBoxInput(rawInput: string): string | null {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) return null;

  const sscc = parseSscc18(trimmed);
  if (sscc) return sscc.sscc;

  // Box URL: https://<host>/box/{boxId} or /box/{boxId}
  const boxPathMatch = trimmed.match(/\/box\/([^/?#]+)/i);
  if (boxPathMatch) {
    const candidate = decodeURIComponent(boxPathMatch[1]).trim();
    const candidateSscc = parseSscc18(candidate);
    if (candidateSscc) return candidateSscc.sscc;
    if (/^\d+$/.test(candidate) && BigInt(candidate) > BigInt(0)) {
      return candidate;
    }
    if (/^0x[0-9a-fA-F]{1,32}$/.test(candidate)) {
      return BigInt(candidate).toString();
    }
  }

  if (/^\d+$/.test(trimmed)) {
    try {
      const val = BigInt(trimmed);
      const maxUint128 = (BigInt(1) << BigInt(128)) - BigInt(1);
      if (val > BigInt(0) && val <= maxUint128) {
        return val.toString();
      }
    } catch {
      return null;
    }
  }

  if (/^0x[0-9a-fA-F]{1,32}$/.test(trimmed)) {
    try {
      const val = BigInt(trimmed);
      if (val > BigInt(0)) return val.toString();
    } catch {
      return null;
    }
  }

  return null;
}

export async function signForwardRequestWithBrowserWallet(params: {
  actorAddress: string;
  method: string;
  args: unknown[];
  contractAddress?: string;
  forwarderAddress?: string;
  chainId?: number;
  gas?: number;
}): Promise<Record<string, unknown> | undefined> {
  if (typeof window === "undefined" || !(window as any).ethereum) return undefined;
  const contractAddr = (params.contractAddress || getV3ContractAddress()).trim();
  if (!contractAddr || !ethers.isAddress(contractAddr)) return undefined;

  const provider = new ethers.BrowserProvider((window as any).ethereum);
  const signer = await provider.getSigner();
  const signerAddr = await signer.getAddress();
  if (signerAddr.toLowerCase() !== params.actorAddress.toLowerCase()) {
    return undefined;
  }

  const forwarderAddr = (params.forwarderAddress || getForwarderAddress()).trim();
  const forwarder = new ethers.Contract(forwarderAddr, V3_FORWARDER_ABI_MIN, provider);
  const iface = new ethers.Interface(V3_CONTRACT_ABI_MIN);
  const calldata = iface.encodeFunctionData(params.method, params.args);
  const nonce = await forwarder.nonces(signerAddr);
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const gas = params.gas ?? 500_000;
  const chainId = params.chainId ?? getChainId();

  const signature = await signer.signTypedData(
    {
      name: "PharmaTreeForwarder",
      version: "1",
      chainId,
      verifyingContract: ethers.getAddress(forwarderAddr),
    },
    V3_FORWARD_REQUEST_TYPES,
    {
      from: signerAddr,
      to: ethers.getAddress(contractAddr),
      value: BigInt(0),
      gas: BigInt(gas),
      nonce,
      deadline,
      data: calldata,
    }
  );

  return {
    from: signerAddr,
    to: ethers.getAddress(contractAddr),
    value: 0,
    gas,
    nonce: nonce.toString(),
    deadline,
    data: calldata,
    signature,
  };
}

export async function signReceiveBoxWithBrowserWallet(params: {
  receiverAddress: string;
  boxId: string;
  exceptionUnits: string[];
  reason: string;
  receiveNonce?: bigint | number;
  contractAddress?: string;
  chainId?: number;
}): Promise<{ signature: string; deadline: number } | undefined> {
  if (typeof window === "undefined" || !(window as any).ethereum) return undefined;
  const contractAddr = (params.contractAddress || getV3ContractAddress()).trim();
  if (!contractAddr || !ethers.isAddress(contractAddr)) return undefined;

  const provider = new ethers.BrowserProvider((window as any).ethereum);
  const signer = await provider.getSigner();
  const signerAddr = await signer.getAddress();
  if (signerAddr.toLowerCase() !== params.receiverAddress.toLowerCase()) {
    return undefined;
  }

  let nonce = params.receiveNonce;
  if (nonce === undefined) {
    const contract = new ethers.Contract(contractAddr, V3_CONTRACT_ABI_MIN, provider);
    const boxInfo = await contract.boxInfo(BigInt(params.boxId));
    nonce = BigInt(boxInfo.receiveNonce ?? boxInfo[6] ?? 0);
  }

  const deadline = Math.floor(Date.now() / 1000) + 600;
  const normalizedEx = params.exceptionUnits.map((h) => h.trim().toLowerCase());
  const exceptionUnitsHash =
    normalizedEx.length === 0
      ? ethers.keccak256("0x")
      : ethers.solidityPackedKeccak256(
          normalizedEx.map(() => "bytes32"),
          normalizedEx
        );
  const reasonHash = ethers.keccak256(ethers.toUtf8Bytes(params.reason ?? ""));
  const chainId = params.chainId ?? getChainId();

  const signature = await signer.signTypedData(
    {
      name: "PharmaTreeV3",
      version: "3",
      chainId,
      verifyingContract: ethers.getAddress(contractAddr),
    },
    V3_RECEIVE_BOX_TYPES,
    {
      boxId: BigInt(params.boxId),
      exceptionUnitsHash,
      reasonHash,
      nonce: BigInt(nonce),
      deadline: BigInt(deadline),
    }
  );

  return { signature, deadline };
}

export interface ExecuteOperationResult {
  ok: boolean;
  status?: number;
  data?: any;
  idempotencyKey: string;
  unknown?: boolean;
}

export async function executeV3Operation(opts: {
  url: string;
  body: Record<string, unknown>;
  op: OperationKind;
  attemptId: number;
  dispatch: (action: OperationAction) => void;
  idempotencyKey?: string;
  timeoutMs?: number;
}): Promise<ExecuteOperationResult> {
  const idempotencyKey = opts.idempotencyKey || createV3IdempotencyKey(opts.op);
  const timeoutOverride =
    typeof window !== "undefined" && typeof (window as any).__PHARMA_V3_OP_TIMEOUT_MS === "number"
      ? (window as any).__PHARMA_V3_OP_TIMEOUT_MS
      : undefined;
  const effectiveTimeout = opts.timeoutMs ?? timeoutOverride ?? 30_000;

  opts.dispatch({
    type: "START",
    attemptId: opts.attemptId,
    op: opts.op,
    idempotencyKey,
  });

  const t1 = setTimeout(() => {
    opts.dispatch({ type: "STEP", attemptId: opts.attemptId });
  }, 250);
  const t2 = setTimeout(() => {
    opts.dispatch({ type: "STEP", attemptId: opts.attemptId });
  }, 850);

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => {
    controller.abort();
  }, effectiveTimeout);

  try {
    const res = await fetch(opts.url, {
      method: "POST",
      headers: buildV3Headers(idempotencyKey),
      body: JSON.stringify(opts.body),
      signal: controller.signal,
    });

    clearTimeout(timeoutTimer);
    clearTimeout(t1);
    clearTimeout(t2);

    let data: any = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }

    if (res.ok && data?.success) {
      opts.dispatch({
        type: "SERVER_OK",
        attemptId: opts.attemptId,
        txHash: data.txHash,
        payload: data,
      });
      return { ok: true, status: res.status, data, idempotencyKey };
    }

    const serverOutcome = data?.outcome === "not_executed" ? "not_executed" : undefined;
    const isUnknown = res.status >= 500 && serverOutcome !== "not_executed";
    opts.dispatch({
      type: "SERVER_ERROR",
      attemptId: opts.attemptId,
      status: res.status,
      code: data?.error || `HTTP_${res.status}`,
      outcome: serverOutcome,
      message: data?.message || data?.error || `Request failed with HTTP ${res.status}`,
    });
    return { ok: false, status: res.status, data, idempotencyKey, unknown: isUnknown };
  } catch (err: any) {
    clearTimeout(timeoutTimer);
    clearTimeout(t1);
    clearTimeout(t2);

    if (err?.name === "AbortError") {
      opts.dispatch({ type: "TIMEOUT", attemptId: opts.attemptId });
    } else {
      opts.dispatch({
        type: "SERVER_ERROR",
        attemptId: opts.attemptId,
        status: undefined,
        code: err?.message || "NETWORK_ERROR",
        message: err?.message || "Network error occurred while submitting transaction.",
      });
    }
    return { ok: false, idempotencyKey, unknown: true };
  }
}

export async function resolveV3OperationStatus(opts: {
  idempotencyKey: string;
  attemptId: number;
  dispatch: (action: OperationAction) => void;
  endpoint?: string;
}): Promise<{
  outcome: "confirmed" | "failed" | "unknown" | "pending";
  data?: any;
  message: string;
}> {
  const url =
    opts.endpoint || `/api/v3/operations/${encodeURIComponent(opts.idempotencyKey)}`;
  const res = await fetch(url, {
    method: "GET",
    headers: buildV3Headers(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      outcome: "unknown",
      data,
      message: data?.message || `Status check returned HTTP ${res.status}. Operation remains locked.`,
    };
  }

  if (data.outcome === "confirmed" || data.status === "MINED") {
    opts.dispatch({
      type: "STATUS_RESOLVED",
      attemptId: opts.attemptId,
      outcome: "confirmed",
      txHash: data.txHash,
      payload: data.result || data,
    });
    return {
      outcome: "confirmed",
      data,
      message: "Operation confirmed on-chain.",
    };
  }

  if (data.outcome === "failed" || data.status === "FAILED") {
    opts.dispatch({
      type: "STATUS_RESOLVED",
      attemptId: opts.attemptId,
      outcome: "failed",
      code: data.error || "NOT_EXECUTED",
      message: data.message || "Operation did not execute on-chain; safe to retry.",
    });
    return {
      outcome: "failed",
      data,
      message: data.message || "Operation failed before execution.",
    };
  }

  return {
    outcome: data.outcome === "pending" ? "pending" : "unknown",
    data,
    message:
      data.message ||
      "Transaction is still pending/unconfirmed on-chain. Re-submission remains locked.",
  };
}
