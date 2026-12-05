import type { Page, Request, Route } from "@playwright/test";
import { ethers } from "ethers";
import {
  DEFAULT_ADMIN_ADDRESS,
  DEFAULT_CONTRACT_ADDRESS,
  DEFAULT_MANUFACTURER_ADDRESS,
  DEFAULT_PHARMACY_ADDRESS,
  DEFAULT_QA_ADDRESS,
  DEFAULT_UNPRIVILEGED_ADDRESS,
  MockRpcStateInput,
  MockUnitRecord,
  MutableMockRpcState,
  buildDefaultMockUnits,
  createMockRpcState,
  handleMockJsonRpcCall,
} from "./httpServerHelper";

export const TEST_ACCOUNTS = {
  admin: DEFAULT_ADMIN_ADDRESS,
  manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
  pharmacy: DEFAULT_PHARMACY_ADDRESS,
  qa: DEFAULT_QA_ADDRESS,
  unprivileged: DEFAULT_UNPRIVILEGED_ADDRESS,
} as const;

export const E2E_TENANT_KEY = "e2e-test-tenant-key-001";
export const E2E_RESTRICTED_TENANT_KEY = "e2e-test-tenant-key-restricted";
export const E2E_SUSPENDED_TENANT_KEY = "e2e-test-tenant-key-suspended";
export const E2E_READY_TOKEN = "e2e-ready-token";

export const E2E_UNITS: MockUnitRecord[] = buildDefaultMockUnits();
export const E2E_UNIT_BY_ID: Record<number, MockUnitRecord> = Object.fromEntries(
  E2E_UNITS.map((u) => [u.unitId, u])
);

export const UNIT_ACTIVE_PARACETAMOL = E2E_UNIT_BY_ID[1];
export const UNIT_SOLD_AMOXICILLIN = E2E_UNIT_BY_ID[2];
export const UNIT_PARENT_CONTAINER = E2E_UNIT_BY_ID[3];
export const UNIT_CHILD_SHIPMENT = E2E_UNIT_BY_ID[4];
export const UNIT_CHILD_BOX = E2E_UNIT_BY_ID[5];
export const UNIT_CHILD_ITEM = E2E_UNIT_BY_ID[6];
export const UNIT_ACTIVE_AZITHROMYCIN = E2E_UNIT_BY_ID[7];
export const UNIT_ACTIVE_IBUPROFEN = E2E_UNIT_BY_ID[8];
export const UNIT_PENDING_INSULIN = E2E_UNIT_BY_ID[9];
export const UNIT_REJECTED_DOXYCYCLINE = E2E_UNIT_BY_ID[10];
export const UNIT_RECALLED_IBUPROFEN = E2E_UNIT_BY_ID[11];
export const UNIT_TAMPER_LOCKED_CIPRO = E2E_UNIT_BY_ID[12];
export const UNIT_EXPIRED_METFORMIN = E2E_UNIT_BY_ID[13];
export const UNIT_ACTIVE_ATORVASTATIN = E2E_UNIT_BY_ID[14];

const UNIT_LEVEL_NAMES = ["Container", "Shipment", "Batch", "Box", "IndividualItem"] as const;
const UNIT_STATUS_NAMES = ["Active", "PendingTransfer", "Sold", "Rejected"] as const;

const UNIT_CREATED_TOPIC0 = ethers.id("UnitCreated(uint256,uint256,uint8,address)");

export interface MockWalletReceiptLog {
  address?: string;
  topics: string[];
  data: string;
}

export interface MockWalletOptions {
  address?: string | null;
  chainIdHex?: string;
  autoConnect?: boolean;
  rejectConnect?: boolean;
  rejectTx?: boolean;
  rejectSwitchChain?: boolean;
  unrecognizedChainOnSwitch?: boolean;
  txStatusHex?: string;
  txHash?: string;
  createdUnitId?: number;
  txReceiptLogs?: MockWalletReceiptLog[];
  typedDataSignature?: string;
}

export async function installMockWallet(page: Page, opts: MockWalletOptions = {}): Promise<void> {
  const initialAddress = opts.address === undefined ? TEST_ACCOUNTS.pharmacy : opts.address;
  const createdUnitId = opts.createdUnitId ?? 15;
  const defaultUnitCreatedLog: MockWalletReceiptLog = {
    address: DEFAULT_CONTRACT_ADDRESS,
    topics: [
      UNIT_CREATED_TOPIC0,
      ethers.zeroPadValue(ethers.toBeHex(createdUnitId), 32),
      ethers.ZeroHash,
      ethers.zeroPadValue(initialAddress || TEST_ACCOUNTS.manufacturer, 32),
    ],
    data: ethers.AbiCoder.defaultAbiCoder().encode(["uint8"], [0]),
  };

  const config = {
    initialAddress,
    chainIdHex: opts.chainIdHex ?? "0xaa36a7",
    autoConnect: opts.autoConnect ?? true,
    rejectConnect: opts.rejectConnect ?? false,
    rejectTx: opts.rejectTx ?? false,
    rejectSwitchChain: opts.rejectSwitchChain ?? false,
    unrecognizedChainOnSwitch: opts.unrecognizedChainOnSwitch ?? false,
    txStatusHex: opts.txStatusHex ?? "0x1",
    txHash: opts.txHash ?? `0x${"a".repeat(64)}`,
    txReceiptLogs: opts.txReceiptLogs ?? [defaultUnitCreatedLog],
    typedDataSignature: opts.typedDataSignature ?? `0x${"11".repeat(32)}${"22".repeat(32)}1b`,
  };

  await page.addInitScript((cfg) => {
    let activeAddress: string | null = cfg.initialAddress;
    let currentChainHex: string = cfg.chainIdHex;
    let isConnected: boolean = Boolean(cfg.autoConnect && activeAddress);
    let chainAdded = false;
    let txSeq = 0;

    const listeners: Record<string, Array<(...args: any[]) => void>> = {};
    const receipts = new Map<string, any>();
    const txs = new Map<string, any>();

    function emit(event: string, ...args: any[]) {
      const list = listeners[event] || [];
      for (const fn of list) {
        try {
          fn(...args);
        } catch {
          // Ignore listener errors in mock provider
        }
      }
    }

    function nextTxHash() {
      txSeq += 1;
      if (txSeq === 1 && cfg.txHash) return cfg.txHash;
      const suffix = txSeq.toString(16).padStart(8, "0");
      return `0x${"b".repeat(56)}${suffix}`;
    }

    const provider: any = {
      isMetaMask: true,
      isStatus: false,
      selectedAddress: isConnected ? activeAddress : null,
      chainId: currentChainHex,
      networkVersion: String(parseInt(currentChainHex, 16)),

      on(event: string, listener: (...args: any[]) => void) {
        if (!listeners[event]) listeners[event] = [];
        listeners[event].push(listener);
        return provider;
      },

      removeListener(event: string, listener: (...args: any[]) => void) {
        if (!listeners[event]) return provider;
        listeners[event] = listeners[event].filter((fn) => fn !== listener);
        return provider;
      },

      async request({ method, params }: { method: string; params?: any[] }) {
        switch (method) {
          case "eth_accounts":
            return isConnected && activeAddress ? [activeAddress] : [];

          case "eth_requestAccounts": {
            if (cfg.rejectConnect) {
              const err: any = new Error("User rejected the request.");
              err.code = 4001;
              throw err;
            }
            if (!activeAddress) return [];
            isConnected = true;
            provider.selectedAddress = activeAddress;
            emit("accountsChanged", [activeAddress]);
            return [activeAddress];
          }

          case "eth_chainId":
            return currentChainHex;

          case "net_version":
            return String(parseInt(currentChainHex, 16));

          case "wallet_switchEthereumChain": {
            if (cfg.rejectSwitchChain) {
              const err: any = new Error("User rejected network switch.");
              err.code = 4001;
              throw err;
            }
            if (cfg.unrecognizedChainOnSwitch && !chainAdded) {
              const err: any = new Error("Unrecognized chain ID.");
              err.code = 4902;
              throw err;
            }
            const target = params?.[0]?.chainId;
            if (typeof target === "string") {
              currentChainHex = target;
              provider.chainId = target;
              provider.networkVersion = String(parseInt(target, 16));
            }
            return null;
          }

          case "wallet_addEthereumChain": {
            chainAdded = true;
            const target = params?.[0]?.chainId;
            if (typeof target === "string") {
              currentChainHex = target;
              provider.chainId = target;
              provider.networkVersion = String(parseInt(target, 16));
            }
            return null;
          }

          case "eth_getBalance":
            return "0x0de0b6b3a7640000";

          case "eth_getTransactionCount":
            return "0x1";

          case "eth_estimateGas":
            return "0x30d40";

          case "eth_gasPrice":
          case "eth_maxPriorityFeePerGas":
            return "0x3b9aca00";

          case "eth_feeHistory":
            return {
              oldestBlock: "0xb7c220",
              baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"],
              gasUsedRatio: [0.5],
              reward: [["0x3b9aca00"]],
            };

          case "eth_blockNumber":
            return "0xb7c226";

          case "eth_getBlockByNumber":
            return {
              number: "0xb7c226",
              hash: `0x${"1".repeat(64)}`,
              parentHash: `0x${"0".repeat(64)}`,
              timestamp: "0x673e0000",
              baseFeePerGas: "0x3b9aca00",
              gasLimit: "0x1c9c380",
              gasUsed: "0x5208",
              transactions: [],
            };

          case "eth_getCode":
            return "0x60806040";

          case "eth_call":
            return `0x${"0".repeat(64)}`;

          case "eth_sendTransaction": {
            if (cfg.rejectTx) {
              const err: any = new Error("User denied transaction signature.");
              err.code = 4001;
              throw err;
            }
            const txParams = params?.[0] || {};
            const hash = nextTxHash();
            const fromAddr = txParams.from || activeAddress || "0x0000000000000000000000000000000000000000";
            const toAddr = txParams.to || "0x0000000000000000000000000000000000000000";
            const blockHash = `0x${"1".repeat(64)}`;

            txs.set(hash, {
              hash,
              from: fromAddr,
              to: toAddr,
              value: txParams.value || "0x0",
              input: txParams.data || "0x",
              nonce: "0x1",
              gas: txParams.gas || "0x30d40",
              gasPrice: "0x3b9aca00",
              blockHash,
              blockNumber: "0xb7c226",
              transactionIndex: "0x0",
              r: `0x${"11".repeat(32)}`,
              s: `0x${"22".repeat(32)}`,
              v: "0x1b",
            });

            const logs = (cfg.txReceiptLogs || []).map((log: any, idx: number) => ({
              address: log.address || toAddr,
              topics: log.topics || [],
              data: log.data || "0x",
              blockNumber: "0xb7c226",
              transactionHash: hash,
              transactionIndex: "0x0",
              blockHash,
              logIndex: `0x${idx.toString(16)}`,
              removed: false,
            }));

            receipts.set(hash, {
              transactionHash: hash,
              transactionIndex: "0x0",
              blockHash,
              blockNumber: "0xb7c226",
              from: fromAddr,
              to: toAddr,
              cumulativeGasUsed: "0x5208",
              gasUsed: "0x5208",
              contractAddress: null,
              logs,
              logsBloom: `0x${"0".repeat(512)}`,
              status: cfg.txStatusHex,
              effectiveGasPrice: "0x3b9aca00",
              type: "0x2",
            });

            return hash;
          }

          case "eth_getTransactionByHash":
            return txs.get(params?.[0]) || null;

          case "eth_getTransactionReceipt":
            return receipts.get(params?.[0]) || null;

          case "eth_signTypedData_v4":
          case "eth_signTypedData":
          case "personal_sign":
            return cfg.typedDataSignature;

          default:
            return null;
        }
      },
    };

    Object.defineProperty(window, "ethereum", {
      value: provider,
      writable: true,
      configurable: true,
    });

    (window as any).__e2eMockWallet = {
      setAccount(nextAddress: string | null) {
        activeAddress = nextAddress;
        isConnected = Boolean(nextAddress);
        provider.selectedAddress = nextAddress;
        emit("accountsChanged", nextAddress ? [nextAddress] : []);
      },
      setChainId(nextChainHex: string) {
        currentChainHex = nextChainHex;
        provider.chainId = nextChainHex;
        provider.networkVersion = String(parseInt(nextChainHex, 16));
        emit("chainChanged", nextChainHex);
      },
    };
  }, config);
}

export interface MockRpcRoutesOptions {
  stubApiUnits?: boolean;
}

function isMutableState(input: MockRpcStateInput | MutableMockRpcState): input is MutableMockRpcState {
  return input instanceof Object && "units" in input && input.units instanceof Map;
}

function isExternalRpcUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "0.0.0.0") {
      return false;
    }
    return (
      parsed.hostname.includes("publicnode.com") ||
      parsed.hostname.includes("tenderly.co") ||
      parsed.hostname.includes("alchemy.com") ||
      parsed.hostname.includes("infura.io") ||
      parsed.hostname.includes("sepolia.org") ||
      parsed.protocol === "https:"
    );
  } catch {
    return false;
  }
}

export async function installMockRpcRoutes(
  page: Page,
  stateOrInput?: MockRpcStateInput | MutableMockRpcState,
  opts: MockRpcRoutesOptions = {}
): Promise<{ state: MutableMockRpcState; unmount: () => Promise<void> }> {
  const state = stateOrInput
    ? isMutableState(stateOrInput)
      ? stateOrInput
      : createMockRpcState(stateOrInput)
    : createMockRpcState();

  const stubApiUnits = opts.stubApiUnits ?? true;

  const rpcHandler = async (route: Route) => {
    const req = route.request();
    const url = req.url();
    if (req.method() !== "POST" || !isExternalRpcUrl(url)) {
      await route.fallback();
      return;
    }

    let parsed: any = null;
    try {
      parsed = req.postDataJSON();
    } catch {
      await route.fallback();
      return;
    }

    const isJsonRpc = Array.isArray(parsed)
      ? parsed.length > 0 && typeof parsed[0]?.method === "string"
      : Boolean(parsed && parsed.jsonrpc === "2.0" && typeof parsed.method === "string");

    if (!isJsonRpc) {
      await route.fallback();
      return;
    }

    const reply = Array.isArray(parsed)
      ? parsed.map((item) => handleMockJsonRpcCall(state, item))
      : handleMockJsonRpcCall(state, parsed);

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(reply),
    });
  };

  await page.route("**/*", rpcHandler);

  const unitsHandler = async (route: Route) => {
    const req = route.request();
    const urlObj = new URL(req.url());
    const ownerFilter = urlObj.searchParams.get("owner")?.toLowerCase();
    const statusFilterParam = urlObj.searchParams.get("status");
    const statusFilter = statusFilterParam !== null && statusFilterParam !== "" ? Number(statusFilterParam) : undefined;
    const limit = Math.min(Math.max(Number(urlObj.searchParams.get("limit") || "100"), 1), 100);
    const cursor = Math.max(Number(urlObj.searchParams.get("cursor") || "0"), 0);

    let list = Array.from(state.units.values())
      .sort((a, b) => a.unitId - b.unitId)
      .map((u) => ({
        unitId: u.unitId,
        parentId: u.parentId,
        rootId: u.rootId,
        level: u.level,
        levelName: UNIT_LEVEL_NAMES[u.level] ?? "Unknown",
        manufacturer: u.manufacturer,
        currentOwner: u.currentOwner,
        pendingReceiver: u.pendingReceiver,
        status: u.status,
        statusName: UNIT_STATUS_NAMES[u.status] ?? "Unknown",
        quantity: String(u.quantity),
        metadata: u.metadata,
        serialHash: u.serialHash,
        expiry: u.expiry,
        serial: u.serial ? "[PROTECTED]" : undefined,
      }));

    if (ownerFilter) {
      list = list.filter((u) => u.currentOwner.toLowerCase() === ownerFilter);
    }
    if (statusFilter !== undefined && !Number.isNaN(statusFilter)) {
      list = list.filter((u) => u.status === statusFilter);
    }

    const slice = list.slice(cursor, cursor + limit);
    const nextCursor = cursor + limit < list.length ? cursor + limit : null;

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        units: slice,
        nextCursor,
        total: list.length,
      }),
    });
  };

  if (stubApiUnits) {
    await page.route("**/api/units*", unitsHandler);
  }

  return {
    state,
    async unmount() {
      await page.unroute("**/*", rpcHandler);
      if (stubApiUnits) {
        await page.unroute("**/api/units*", unitsHandler);
      }
    },
  };
}

export async function injectTenantKey(page: Page, key: string = E2E_TENANT_KEY): Promise<void> {
  await page.addInitScript((tenantKey) => {
    window.sessionStorage.setItem("pharma_tenant_key", tenantKey);
  }, key);
}

export async function injectKnownSerials(
  page: Page,
  units: MockUnitRecord[] = E2E_UNITS
): Promise<void> {
  const map: Record<
    string,
    { unitId: string; serial: string; name?: string; serialHash?: string; gtin?: string; lot?: string; savedAt: number }
  > = {};

  for (const u of units) {
    if (!u.serial) continue;
    map[String(u.unitId)] = {
      unitId: String(u.unitId),
      serial: u.serial,
      name: u.metadata,
      serialHash: u.serialHash,
      gtin: u.gtin,
      lot: u.lot,
      savedAt: Date.now(),
    };
  }

  await page.addInitScript((payload) => {
    window.localStorage.setItem("pharmatree_known_serials", JSON.stringify(payload));
  }, map);
}

export interface StubResponseSpec {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
  abort?: string;
}

export interface StubCallbackContext {
  body: any;
  headers: Record<string, string>;
  url: string;
  method: string;
  callIndex: number;
  request: Request;
}

export type StubHandler =
  | StubResponseSpec
  | StubResponseSpec[]
  | ((ctx: StubCallbackContext) => StubResponseSpec | Promise<StubResponseSpec>);

async function installRouteStub(
  page: Page,
  urlPattern: string,
  handler: StubHandler,
  opts?: { injectTenantHeaders?: boolean }
): Promise<{ getCalls: () => StubCallbackContext[]; unmount: () => Promise<void> }> {
  const calls: StubCallbackContext[] = [];
  let queueIndex = 0;

  const routeHandler = async (route: Route) => {
    const req = route.request();
    const reqHeaders = await req.allHeaders();
    let parsedBody: any = null;
    try {
      parsedBody = req.postDataJSON();
    } catch {
      parsedBody = req.postData();
    }

    const ctx: StubCallbackContext = {
      body: parsedBody,
      headers: reqHeaders,
      url: req.url(),
      method: req.method(),
      callIndex: calls.length,
      request: req,
    };
    calls.push(ctx);

    let spec: StubResponseSpec;
    if (typeof handler === "function") {
      spec = await handler(ctx);
    } else if (Array.isArray(handler)) {
      const idx = Math.min(queueIndex, Math.max(handler.length - 1, 0));
      queueIndex += 1;
      spec = handler[idx] ?? { status: 200, body: {} };
    } else {
      spec = handler;
    }

    if (spec.delayMs && spec.delayMs > 0) {
      await new Promise((r) => setTimeout(r, spec.delayMs));
    }

    if (spec.abort) {
      await route.abort(spec.abort);
      return;
    }

    const responseHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      ...(spec.headers ?? {}),
    };

    if (opts?.injectTenantHeaders && reqHeaders["x-tenant-key"] && !responseHeaders["x-tenant-id"]) {
      responseHeaders["x-tenant-id"] = "e2e-tenant-primary";
      responseHeaders["x-tenant-tier"] = "enterprise";
      responseHeaders["x-tenant-quota-remaining"] = "999";
    }

    await route.fulfill({
      status: spec.status ?? 200,
      headers: responseHeaders,
      body: typeof spec.body === "string" ? spec.body : JSON.stringify(spec.body ?? {}),
    });
  };

  await page.route(urlPattern, routeHandler);
  return {
    getCalls: () => [...calls],
    unmount: () => page.unroute(urlPattern, routeHandler),
  };
}

export function buildPosVerifyResponse(
  unit: MockUnitRecord,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const isSold = unit.status === 2 || unit.quantity === 0;
  const isInTransit = unit.status === 1;
  const isRejected = unit.status === 3;
  const isRecalled = Boolean(unit.isRecalled);
  const isExpired = unit.expiry <= Math.floor(Date.now() / 1000);
  const authentic = !isRecalled && !isRejected;
  const dispensable = authentic && !isSold && !isInTransit && !isExpired;

  const { tiers: overrideTiers, ...restOverrides } = overrides as {
    tiers?: Record<string, boolean>;
    [key: string]: unknown;
  };

  return {
    authentic,
    canDispense: dispensable,
    dispensable,
    blockReason: isInTransit
      ? "IN_TRANSIT_PENDING_ACCEPTANCE"
      : isRejected
      ? "REJECTED_QUARANTINE"
      : undefined,
    tierFailed: isRecalled ? 3 : isExpired ? 4 : isSold ? 2 : isRejected ? 3 : undefined,
    reason: isRecalled
      ? "BATCH_RECALLED"
      : isExpired
      ? "EXPIRED"
      : isSold
      ? "ALREADY_SOLD"
      : isRejected
      ? "REJECTED_TRANSIT"
      : undefined,
    message: isInTransit
      ? `Unit #${unit.unitId} is currently in transit awaiting recipient acceptance.`
      : isRejected
      ? `Unit #${unit.unitId} was rejected during transit and is quarantined.`
      : isRecalled
      ? `CRITICAL SAFETY ALERT: Batch #${unit.rootId} has been recalled.`
      : isExpired
      ? `Unit #${unit.unitId} has passed its expiration date.`
      : isSold
      ? `Unit #${unit.unitId} has already been sold/dispensed.`
      : `Unit #${unit.unitId} passed all verification tiers.`,
    unit: {
      id: String(unit.unitId),
      parentId: String(unit.parentId),
      rootId: String(unit.rootId),
      level: unit.level,
      levelName: UNIT_LEVEL_NAMES[unit.level] ?? "IndividualItem",
      manufacturer: unit.manufacturer,
      currentOwner: unit.currentOwner,
      pendingReceiver: unit.pendingReceiver,
      status: unit.status,
      statusName: UNIT_STATUS_NAMES[unit.status] ?? "Active",
      quantity: String(unit.quantity),
      metadata: unit.metadata,
      expiry: unit.expiry,
    },
    tiers: {
      tier1_registered: true,
      tier2_unsold: !isSold,
      tier3_custodyMatch: !isRecalled && !isRejected && !isInTransit,
      tier4_integrity: !isExpired && !isRecalled && !isRejected,
      tier5_tamperValid: true,
      ...(overrideTiers && typeof overrideTiers === "object" ? overrideTiers : {}),
    },
    diversionDetected: false,
    packagingSerialVerified: Boolean(unit.serial),
    tamperSealStatus: "not_provisioned",
    sealProvisioned: false,
    ...restOverrides,
  };
}

export function stubPosVerify(page: Page, handler: StubHandler) {
  return installRouteStub(page, "**/api/pos/verify*", handler, { injectTenantHeaders: true });
}

export function stubPosSell(page: Page, handler: StubHandler) {
  return installRouteStub(page, "**/api/pos/sell*", handler, { injectTenantHeaders: true });
}

export function stubPosIncident(page: Page, handler?: StubHandler) {
  const defaultHandler: StubHandler = handler ?? ((ctx) => ({
    status: 200,
    body: {
      success: true,
      incident: {
        incidentId: `INC-E2E-${String(ctx.callIndex + 1).padStart(3, "0")}`,
        unitId: String(ctx.body?.unitId ?? "1"),
        tierFailed: ctx.body?.tierFailed ?? 1,
        reason: ctx.body?.reason ?? "COUNTERFEIT_DETECTED",
        timestamp: Math.floor(Date.now() / 1000),
      },
    },
  }));
  return installRouteStub(page, "**/api/pos/incident*", defaultHandler);
}

export function stubScan(page: Page, handler?: StubHandler) {
  let scanCount = 0;
  const defaultHandler: StubHandler = handler ?? ((ctx) => {
    const unitId = String(
      ctx.body?.unitId ?? new URL(ctx.url).searchParams.get("id") ?? new URL(ctx.url).searchParams.get("unitId") ?? "1"
    );
    if (ctx.method === "POST") {
      scanCount += 1;
    }
    const now = Math.floor(Date.now() / 1000);
    return {
      status: 200,
      body: {
        unitId,
        scanCount: Math.max(scanCount, 1),
        firstScanTime: now,
        lastScanTime: now,
        isFirstScan: scanCount <= 1,
        seal: null,
      },
    };
  });
  return installRouteStub(page, "**/api/scan*", defaultHandler);
}

export function stubIssueSeal(page: Page, handler?: StubHandler) {
  const defaultHandler: StubHandler = handler ?? ((ctx) => ({
    status: 200,
    body: {
      success: true,
      unitId: String(ctx.body?.unitId ?? "15"),
      secret: "E2ESCRATCHSEAL9999",
      scheme: "PT1",
    },
  }));
  return installRouteStub(page, "**/api/units/issue-seal*", defaultHandler);
}
