import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ethers } from "ethers";
import {
  E2E_TENANT_KEY,
  E2E_UNITS,
  TEST_ACCOUNTS,
  UNIT_ACTIVE_AZITHROMYCIN,
  UNIT_ACTIVE_IBUPROFEN,
  UNIT_SOLD_AMOXICILLIN,
  UNIT_TAMPER_LOCKED_CIPRO,
  buildPosVerifyResponse,
  injectKnownSerials,
  injectTenantKey,
  installMockRpcRoutes,
  installMockWallet,
  stubIssueSeal,
  stubPosSell,
  stubPosVerify,
  stubScan,
} from "./helpers/browserFixtures";
import {
  DEFAULT_CONTRACT_ADDRESS,
  createMockMonitorTargetServer,
  createMockRpcState,
  createStaticFixtureServer,
  createTempDir,
  removeTempDir,
  type MockUnitRecord,
  type MutableMockRpcState,
} from "./helpers/httpServerHelper";

const repoRoot = path.resolve(__dirname, "../..");
const frontendDir = path.resolve(__dirname, "..");
const monitorWorkerPath = path.join(repoRoot, "scripts", "monitor-worker.mjs");
const checkDocCountsPath = path.join(repoRoot, "scripts", "check-doc-counts.mjs");
const auditTestsPath = path.join(repoRoot, "scripts", "audit-tests.mjs");
const verifyGate3Path = path.join(repoRoot, "scripts", "verify-gate3-browser.mjs");
const gate3GoodHtmlPath = path.join(repoRoot, "scripts", "fixtures", "gate3-good.html");
const gate3BadHtmlPath = path.join(repoRoot, "scripts", "fixtures", "gate3-bad.html");

const PHARMA_WRITE_IFACE = new ethers.Interface([
  "function createRootUnit(uint8 _level, string _metadata, uint256 _quantity, bytes32 _serialHash, uint256 _expiry)",
  "function initiateTransfer(uint256 _unitId, address _to)",
  "function initiatePartialTransfer(uint256 _unitId, address _to, uint256 _quantity)",
  "function initiatePartialTransferWithSerialHash(uint256 _unitId, address _to, uint256 _quantity, bytes32 _childSerialHash)",
  "function acceptTransfer(uint256 _unitId)",
  "function rejectTransfer(uint256 _unitId)",
  "function clearRejected(uint256 _unitId, bytes32 _evidenceHash)",
  "function reclaimRejectedUnit(uint256 _unitId)",
]);

const TOPIC_UNIT_CREATED = ethers.id("UnitCreated(uint256,uint256,uint8,address)");
const TOPIC_TRANSFER_INITIATED = ethers.id("TransferInitiated(uint256,address,address)");
const TOPIC_TRANSFER_COMPLETED = ethers.id("TransferCompleted(uint256,address,address)");
const TOPIC_TRANSFER_REJECTED = ethers.id("TransferRejected(uint256,address,address)");

function attachErrorCollector(page: Page, opts: { ignoreHttpStatuses?: number[] } = {}) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (opts.ignoreHttpStatuses?.some((status) => text.includes(`status of ${status}`))) {
        return;
      }
      consoleErrors.push(text);
    }
  });
  return {
    assertZeroErrors() {
      expect(pageErrors, `Unexpected pageerror(s): ${pageErrors.join("; ")}`).toEqual([]);
      expect(consoleErrors, `Unexpected console.error(s): ${consoleErrors.join("; ")}`).toEqual([]);
    },
  };
}

function pushMockLog(
  state: MutableMockRpcState,
  txHash: string,
  topics: string[],
  data = "0x"
) {
  state.logs.push({
    address: DEFAULT_CONTRACT_ADDRESS,
    topics,
    data,
    blockNumber: state.blockNumberHex,
    transactionHash: txHash,
    transactionIndex: "0x0",
    blockHash: `0x${"1".repeat(64)}`,
    logIndex: `0x${state.logs.length.toString(16)}`,
    removed: false,
  });
}

async function attachStatefulTxBridge(page: Page, state: MutableMockRpcState) {
  let txCounter = 0;
  await page.exposeFunction("__e2eApplyTx", (dataHex: string, fromAddr: string) => {
    txCounter += 1;
    const txHash = `0x${txCounter.toString(16).padStart(64, "0")}`;
    const parsed = PHARMA_WRITE_IFACE.parseTransaction({ data: dataHex });
    if (!parsed) return;

    const sender = ethers.getAddress(fromAddr || state.admin);
    const abiCoder = ethers.AbiCoder.defaultAbiCoder();

    switch (parsed.name) {
      case "createRootUnit": {
        const level = Number(parsed.args[0]);
        const metadata = String(parsed.args[1]);
        const quantity = Number(parsed.args[2]);
        const serialHash = String(parsed.args[3]);
        const expiry = Number(parsed.args[4]);
        const newId = state.unitCounter + 1;
        state.unitCounter = newId;
        state.units.set(newId, {
          unitId: newId,
          parentId: 0,
          rootId: newId,
          level,
          manufacturer: sender,
          currentOwner: sender,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity,
          metadata,
          serialHash,
          expiry,
        });
        state.serialHashToUnitId.set(serialHash.toLowerCase(), newId);
        pushMockLog(
          state,
          txHash,
          [
            TOPIC_UNIT_CREATED,
            ethers.zeroPadValue(ethers.toBeHex(newId), 32),
            ethers.ZeroHash,
            ethers.zeroPadValue(sender, 32),
          ],
          abiCoder.encode(["uint8"], [level])
        );
        break;
      }
      case "initiateTransfer": {
        const unitId = Number(parsed.args[0]);
        const to = ethers.getAddress(String(parsed.args[1]));
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.status = 1;
        unit.pendingReceiver = to;
        pushMockLog(state, txHash, [
          TOPIC_TRANSFER_INITIATED,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(unit.currentOwner, 32),
          ethers.zeroPadValue(to, 32),
        ]);
        break;
      }
      case "initiatePartialTransfer":
      case "initiatePartialTransferWithSerialHash": {
        const unitId = Number(parsed.args[0]);
        const to = ethers.getAddress(String(parsed.args[1]));
        const qty = Number(parsed.args[2]);
        const providedSerialHash = parsed.args.length > 3 ? String(parsed.args[3]) : ethers.ZeroHash;
        const unit = state.units.get(unitId);
        if (!unit) break;

        if (qty >= unit.quantity) {
          unit.status = 1;
          unit.pendingReceiver = to;
          pushMockLog(state, txHash, [
            TOPIC_TRANSFER_INITIATED,
            ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
            ethers.zeroPadValue(unit.currentOwner, 32),
            ethers.zeroPadValue(to, 32),
          ]);
        } else {
          unit.quantity -= qty;
          const childId = state.unitCounter + 1;
          state.unitCounter = childId;
          state.units.set(childId, {
            unitId: childId,
            parentId: unit.unitId,
            rootId: unit.rootId || unit.unitId,
            level: unit.level,
            manufacturer: unit.manufacturer,
            currentOwner: unit.currentOwner,
            pendingReceiver: to,
            status: 1,
            quantity: qty,
            metadata: unit.metadata,
            serialHash: providedSerialHash,
            expiry: unit.expiry,
          });
          pushMockLog(
            state,
            txHash,
            [
              TOPIC_UNIT_CREATED,
              ethers.zeroPadValue(ethers.toBeHex(childId), 32),
              ethers.zeroPadValue(ethers.toBeHex(unit.unitId), 32),
              ethers.zeroPadValue(unit.currentOwner, 32),
            ],
            abiCoder.encode(["uint8"], [unit.level])
          );
          pushMockLog(state, txHash, [
            TOPIC_TRANSFER_INITIATED,
            ethers.zeroPadValue(ethers.toBeHex(childId), 32),
            ethers.zeroPadValue(unit.currentOwner, 32),
            ethers.zeroPadValue(to, 32),
          ]);
        }
        break;
      }
      case "acceptTransfer": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        const prevOwner = unit.currentOwner;
        unit.currentOwner = unit.pendingReceiver !== ethers.ZeroAddress ? unit.pendingReceiver : sender;
        unit.pendingReceiver = ethers.ZeroAddress;
        unit.status = 0;
        pushMockLog(state, txHash, [
          TOPIC_TRANSFER_COMPLETED,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(prevOwner, 32),
          ethers.zeroPadValue(unit.currentOwner, 32),
        ]);
        break;
      }
      case "rejectTransfer": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.pendingReceiver = ethers.ZeroAddress;
        unit.status = 3;
        pushMockLog(state, txHash, [
          TOPIC_TRANSFER_REJECTED,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(unit.currentOwner, 32),
          ethers.zeroPadValue(sender, 32),
        ]);
        break;
      }
      case "clearRejected":
      case "reclaimRejectedUnit": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.status = 0;
        unit.pendingReceiver = ethers.ZeroAddress;
        break;
      }
      default:
        break;
    }
  });

  await page.addInitScript(() => {
    const win = window as any;
    const origEth = win.ethereum;
    if (!origEth) return;
    const origReq = origEth.request.bind(origEth);
    origEth.request = async (args: { method: string; params?: any[] }) => {
      if (args.method === "eth_sendTransaction" && args.params?.[0]?.data) {
        const tx = args.params[0];
        await win.__e2eApplyTx(tx.data, tx.from || origEth.selectedAddress || "");
      }
      return origReq(args);
    };
  });
}

function runNodeCli(
  scriptPath: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: opts.cwd ?? repoRoot,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

type MonitorWorkerModule = {
  runMonitor: (
    env: Record<string, unknown>,
    deps?: {
      fetch?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    }
  ) => Promise<{ ok: boolean; failures: Array<{ probe: string; reason: string }> }>;
};

async function loadMonitorWorker(): Promise<MonitorWorkerModule> {
  return (await import(pathToFileURL(monitorWorkerPath).href)) as MonitorWorkerModule;
}

function createMemoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    async put(key: string, val: string) {
      store.set(key, String(val));
    },
  };
}

test.describe("Tier 4 — Real-World Application Scenarios (S1..S7)", () => {
  test("S1: End-to-End Drug Lifecycle: Mint (/create) -> Transfer (/transfers) -> Accept -> POS Dispense (/pos) -> Consumer Verify + Tier 5 Scratch Seal (/verify)", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const rpcState = createMockRpcState();
    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer, createdUnitId: 15 });
    await attachStatefulTxBridge(page, rpcState);
    await injectTenantKey(page);

    const issuedSecret = "E2ELIFECYCLE1";
    await stubIssueSeal(page, () => ({
      status: 201,
      body: { success: true, unitId: "15", secret: issuedSecret },
    }));
    const scanStub = await stubScan(page);
    await stubPosVerify(page, (ctx) => {
      const liveUnit15 = rpcState.units.get(15)!;
      if (ctx.body?.scratchSecret === issuedSecret) {
        return {
          status: 200,
          body: buildPosVerifyResponse(liveUnit15, {
            sealProvisioned: true,
            tamperSealStatus: "verified",
            tiers: { tier2_unsold: true, tier5_tamperValid: true },
          }),
        };
      }
      return {
        status: 200,
        body: buildPosVerifyResponse(liveUnit15, {
          sealProvisioned: true,
          tamperSealStatus: "unverified",
        }),
      };
    });

    const soldTxHash = `0x${"7".repeat(64)}`;
    await stubPosSell(page, () => {
      const liveUnit15 = rpcState.units.get(15)!;
      liveUnit15.status = 2;
      liveUnit15.quantity = 0;
      return {
        status: 200,
        body: {
          success: true,
          txHash: soldTxHash,
          dispensedQuantity: 30,
          remainingQuantity: 0,
          soldUnitId: 15,
          isFractional: false,
        },
      };
    });

    // 1. Manufacturer mints Unit #15 on /create
    await page.goto("/create");
    await page.locator("#med-name").fill("Amoxicillin Clavulanate 625mg");
    await page.locator("#med-quantity").fill("30");
    await page.getByRole("button", { name: "Register Medicine Unit" }).click();
    await expect(
      page.getByText(/Medicine batch registered: Amoxicillin Clavulanate 625mg \(Unit #15\)/i)
    ).toBeVisible();

    const saved = await page.evaluate(() => {
      const raw = window.localStorage.getItem("pharmatree_known_serials");
      return raw ? JSON.parse(raw)["15"] : null;
    });
    expect(saved?.serial).toBeTruthy();

    // 2. Manufacturer initiates full transfer of Unit #15 to Pharmacy on /transfers
    await page.goto("/transfers");
    await page.locator("#unit-select").selectOption("15");
    await page.locator("#transfer-receiver").fill(TEST_ACCOUNTS.pharmacy);
    await page.locator("#transfer-quantity").fill("30");
    await page.getByRole("button", { name: "Initiate Transfer" }).click();
    await expect(page.getByText("Custody transfer initiated. Awaiting receiver approval.")).toBeVisible();

    // 3. Pharmacy accepts incoming transfer for Unit #15 in-place on /transfers
    await page.evaluate((pharmacyAddr) => {
      (window as any).__e2eMockWallet.setAccount(pharmacyAddr);
    }, TEST_ACCOUNTS.pharmacy);
    const unit15PendingCard = page
      .locator("div")
      .filter({ hasText: "Amoxicillin Clavulanate 625mg" })
      .filter({ has: page.getByRole("button", { name: "Accept", exact: true }) })
      .last();
    await expect(unit15PendingCard.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
    await unit15PendingCard.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(page.getByText("Custody transfer accepted. Medicine added to inventory.")).toBeVisible();

    // 4. Pharmacy dispenses Unit #15 on /pos
    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("15");
    await page.getByRole("button", { name: "Inspect" }).click();
    await expect(page.getByTestId("pos-presale-card")).toBeVisible();
    await expect(page.getByTestId("presale-drug")).toContainText("Amoxicillin Clavulanate 625mg");

    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("pos-dispense-receipt")).toContainText(
      "Successfully sold 30 unit(s). Remaining stock: 0."
    );

    // 5. Consumer verifies dispensed Unit #15 on /verify and validates Tier 5 scratch seal
    await page.goto(
      `/verify?unitId=15&serial=${encodeURIComponent(saved.serial)}&gtin=${encodeURIComponent(saved.gtin)}&lot=${encodeURIComponent(saved.lot)}#secret=${issuedSecret}`
    );
    await expect(
      page.getByRole("heading", { name: "Dispensed Packaging: Scratch Seal Verification Required" })
    ).toBeVisible();
    expect(scanStub.getCalls().some((c) => c.method === "POST" && String(c.body?.unitId) === "15")).toBe(true);

    const scratchInput = page.getByPlaceholder("Enter 12-char scratch seal code");
    await expect(scratchInput).toHaveValue(issuedSecret);
    await page.getByRole("button", { name: "Verify Seal Code" }).click();
    await expect(
      page.getByRole("heading", { name: /Seal Verified Genuine: Single-Use Dispensed Unit/i })
    ).toBeVisible();

    errs.assertZeroErrors();
  });

  test("S2: Fractional Dispensing & Replay Protection Under Pharmacy POS Shift", async ({ page }) => {
    const errs = attachErrorCollector(page);
    const rpcState = createMockRpcState();
    await installMockRpcRoutes(page, rpcState);
    await injectTenantKey(page);
    await injectKnownSerials(page, [UNIT_ACTIVE_AZITHROMYCIN]);

    await stubPosVerify(page, (ctx) => {
      const uid = Number(ctx.body?.unitId);
      const u = rpcState.units.get(uid);
      if (!u) {
        return {
          status: 404,
          body: { authentic: false, reason: "UNIT_NOT_FOUND" },
        };
      }
      return { status: 200, body: buildPosVerifyResponse(u) };
    });

    await stubPosSell(page, () => {
      const parent = rpcState.units.get(7)!;
      parent.quantity = 90;
      const childUnit: MockUnitRecord = {
        unitId: 101,
        parentId: 7,
        rootId: 7,
        level: 4,
        manufacturer: parent.manufacturer,
        currentOwner: parent.currentOwner,
        pendingReceiver: ethers.ZeroAddress,
        status: 2,
        quantity: 0,
        metadata: parent.metadata,
        serial: "CHILDSER101",
        serialHash: ethers.keccak256(ethers.toUtf8Bytes("CHILDSER101")),
        expiry: parent.expiry,
      };
      rpcState.units.set(101, childUnit);
      rpcState.serialHashToUnitId.set(childUnit.serialHash.toLowerCase(), 101);

      return {
        status: 200,
        body: {
          success: true,
          txHash: `0x${"a".repeat(64)}`,
          dispensedQuantity: 10,
          remainingQuantity: 90,
          soldUnitId: 101,
          isFractional: true,
          childSerial: "CHILDSER101",
        },
      };
    });

    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("7");
    await page.getByRole("button", { name: "Inspect" }).click();

    await page.getByRole("spinbutton", { name: "Dispense quantity" }).fill("10");
    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();

    const receipt = page.getByTestId("pos-dispense-receipt");
    await expect(receipt).toBeVisible();
    await expect(receipt).toContainText(
      "Dispensed portion: 10 unit(s) (Child Unit #101). Remaining parent stock: 90 units."
    );
    await expect(receipt.getByRole("link", { name: /View Patient QR Label \(#101\)/i })).toHaveAttribute(
      "href",
      /\/verify\?unitId=101&serial=CHILDSER101/
    );

    // Subsequent replay scan on sold Child Unit #101 in the same shift is blocked with CRITICAL: DO NOT DISPENSE
    await page.evaluate(() => {
      const raw = window.localStorage.getItem("pharmatree_known_serials");
      const map = raw ? JSON.parse(raw) : {};
      map["101"] = { unitId: "101", serial: "CHILDSER101", savedAt: Date.now() };
      window.localStorage.setItem("pharmatree_known_serials", JSON.stringify(map));
    });
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("101");
    await page.getByRole("button", { name: "Inspect" }).click();

    await expect(page.getByText("CRITICAL: DO NOT DISPENSE")).toBeVisible();
    await expect(page.getByText("✕ Already Sold (Replay Attack)")).toBeVisible();
    await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);

    errs.assertZeroErrors();
  });

  test("S3: Pre-Broadcast DB Outage vs Ambiguous Post-Broadcast Timeout Recovery", async ({ page }) => {
    await installMockRpcRoutes(page);
    await injectTenantKey(page);
    await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);

    let onChainPhase: "active" | "sold" = "active";
    await stubPosVerify(page, () => {
      if (onChainPhase === "sold") {
        return {
          status: 200,
          body: buildPosVerifyResponse({
            ...UNIT_ACTIVE_IBUPROFEN,
            status: 2,
            quantity: 0,
          }),
        };
      }
      return { status: 200, body: buildPosVerifyResponse(UNIT_ACTIVE_IBUPROFEN) };
    });

    await stubPosSell(page, [
      {
        status: 503,
        body: {
          success: false,
          error: "STORE_UNAVAILABLE",
          outcome: "not_executed",
          message: "Database cold-start pre-broadcast failure",
        },
      },
      {
        status: 503,
        body: {
          success: false,
          error: "GATEWAY_TIMEOUT",
          message: "Ambiguous post-broadcast timeout",
        },
      },
    ]);

    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
    await page.getByRole("button", { name: "Inspect" }).click();

    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();

    // 1. Pre-broadcast 503 (outcome: "not_executed") -> Transaction Failed -> Dismiss unlocks retry
    await confirmBtn.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Dismiss" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(confirmBtn).toBeEnabled();

    // 2. Retry hits bare 503 -> locked Transaction Status Unknown
    await confirmBtn.click();
    await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Dismiss" })).toHaveCount(0);

    // 3. Check On-Chain Status when still Active (status=0) -> fails closed with pos-resolve-status-notice
    onChainPhase = "active";
    await dialog.getByRole("button", { name: "Check On-Chain Status" }).click();
    await expect(page.getByTestId("pos-resolve-status-notice")).toContainText(
      "Unit still shows Active on-chain"
    );
    await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();
    await expect(confirmBtn).toBeDisabled();

    // 4. Check On-Chain Status after tx mines (status=2) -> resolves Transaction Confirmed & receipt
    onChainPhase = "sold";
    await dialog.getByRole("button", { name: "Check On-Chain Status" }).click();
    await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByTestId("pos-dispense-receipt")).toBeVisible();
  });

  test("S4: Counterfeit Serial & Tamper-Seal Brute-Force Lockout Journey (/verify -> /pos)", async ({
    page,
  }) => {
    await installMockRpcRoutes(page);
    await stubScan(page);
    await injectKnownSerials(page, [UNIT_TAMPER_LOCKED_CIPRO]);

    let sealAttempt = 0;
    await stubPosVerify(page, (ctx) => {
      const uid = Number(ctx.body?.unitId);
      if (uid === 12) {
        return {
          status: 200,
          body: buildPosVerifyResponse(UNIT_TAMPER_LOCKED_CIPRO, {
            canDispense: false,
            dispensable: false,
            blockReason: "SEAL_LOCKED",
            sealProvisioned: true,
            tamperSealStatus: "locked",
            tiers: { tier5_tamperValid: false },
          }),
        };
      }
      if (ctx.body?.scratchSecret) {
        sealAttempt += 1;
        if (sealAttempt === 1) {
          return {
            status: 200,
            body: buildPosVerifyResponse(UNIT_SOLD_AMOXICILLIN, {
              sealProvisioned: true,
              tamperSealStatus: "invalid",
            }),
          };
        }
        return {
          status: 200,
          body: buildPosVerifyResponse(UNIT_SOLD_AMOXICILLIN, {
            sealProvisioned: true,
            tamperSealStatus: "locked",
            lockedUntil: new Date(Date.now() + 3600_000).toISOString(),
          }),
        };
      }
      return {
        status: 200,
        body: buildPosVerifyResponse(UNIT_SOLD_AMOXICILLIN, {
          sealProvisioned: true,
          tamperSealStatus: "unverified",
        }),
      };
    });

    // 1. Consumer verification with wrong packaging serial shows counterfeit mismatch error
    await page.goto("/verify?unitId=2&serial=COUNTERFEIT-SER-999");
    await expect(page.getByRole("heading", { name: "Unit Record Not Found" })).toBeVisible();
    await expect(page.getByText(/Packaging serial number does not match registered unit #2/i)).toBeVisible();

    // 2. Valid serial on sold Unit #2 followed by brute-force scratch attempts triggers Security Lockout
    await page.goto(`/verify?unitId=2&serial=${UNIT_SOLD_AMOXICILLIN.serial}`);
    const scratchInput = page.getByPlaceholder("Enter 12-char scratch seal code");
    await scratchInput.fill("GUESS000001");
    await page.getByRole("button", { name: "Verify Seal Code" }).click();
    await expect(
      page.getByRole("heading", { name: /Tamper Seal Mismatch: Potential Cloned Packaging/i })
    ).toBeVisible();

    await scratchInput.fill("GUESS000002");
    await page.getByRole("button", { name: "Verify Seal Code" }).click();
    await expect(
      page.getByRole("heading", { name: /Security Lockout: Tamper Seal Verification Locked/i })
    ).toBeVisible();
    await expect(page.getByTestId("lockout-countdown-timer").first()).toBeVisible();

    // 3. Locked tamper seal on /pos blocks dispensing
    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("12");
    await page.getByRole("button", { name: "Inspect" }).click();
    await expect(page.getByRole("heading", { name: "Unit #12" })).toBeVisible();
    await expect(page.getByText("Dispensing Unavailable")).toBeVisible();
    await expect(page.getByText(/Locked \(24h Cooldown\)/i)).toBeVisible();
    await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);
  });

  test("S5: Quarantined Shipment Rejection (/transfers) -> POS Block (/pos) -> QA Reclaim (/inventory) -> Active Unblock", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const futureExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;
    const partition15: MockUnitRecord = {
      unitId: 15,
      parentId: 3,
      rootId: 3,
      level: 1,
      manufacturer: TEST_ACCOUNTS.manufacturer,
      currentOwner: TEST_ACCOUNTS.manufacturer,
      pendingReceiver: TEST_ACCOUNTS.pharmacy,
      status: 1,
      quantity: 12,
      metadata: "Cold-Chain Partition 15",
      serialHash: ethers.ZeroHash,
      expiry: futureExpiry,
    };
    const rpcState = createMockRpcState({
      units: [...E2E_UNITS, partition15],
      qas: [TEST_ACCOUNTS.qa, TEST_ACCOUNTS.manufacturer],
    });

    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
    await attachStatefulTxBridge(page, rpcState);
    await stubPosVerify(page, () => {
      const liveUnit15 = rpcState.units.get(15)!;
      return { status: 200, body: buildPosVerifyResponse(liveUnit15) };
    });

    // 1. Pharmacy rejects pending partition #15 on /transfers
    await page.goto("/transfers");
    const pendingCard = page
      .locator("div")
      .filter({ hasText: "Cold-Chain Partition 15" })
      .filter({ has: page.getByRole("button", { name: "Reject", exact: true }) })
      .last();
    await pendingCard.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(page.getByText("Custody transfer rejected.")).toBeVisible();

    // 2. /pos enforces QUARANTINE ISOLATION and blocks dispensing
    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("15");
    await page.getByRole("button", { name: "Inspect" }).click();
    await expect(page.getByText("QUARANTINE ISOLATION")).toBeVisible();
    await expect(page.getByText("Dispensing Blocked: Unit Quarantined (Transit Rejected)")).toBeVisible();
    await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);

    // 3. Manufacturer/QA reclaims rejected partition in /inventory -> Active status restored
    await page.goto("/inventory");
    await expect(page.getByRole("heading", { name: /Medicine Inventory/i })).toBeVisible();
    await page.evaluate((mfrAddr) => {
      (window as any).__e2eMockWallet.setAccount(mfrAddr);
    }, TEST_ACCOUNTS.manufacturer);
    await page.getByRole("button", { name: /^UNIT #3\s*·\s*Demo Pallet Alpha/i }).click();
    await page.getByRole("button", { name: "Reclaim", exact: true }).click();
    await expect(
      page.getByText("Quarantined unit cleared by QA audit and restored to Active stock.")
    ).toBeVisible();
    expect(rpcState.units.get(15)!.status).toBe(0);

    // 4. Navigate to /pos via Sidebar as owner Manufacturer and inspect Unit #15 -> cleared Active status
    await page.locator('aside[aria-label="Main Navigation"]').getByRole("link", { name: "POS Scanner" }).click();
    await expect(page).toHaveURL(/\/pos$/);
    await expect(page.getByText("0x6537…1537").first()).toBeVisible();
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("15");
    await page.getByRole("button", { name: "Inspect" }).click();
    await expect(page.getByText("QUARANTINE ISOLATION")).toHaveCount(0);
    await expect(page.getByTestId("pos-confirm-button")).toBeEnabled();

    errs.assertZeroErrors();
  });

  test("S6: Production Uptime Incident Lifecycle: Cold-Start Blip vs Real Outage, Dedupe & Recovery", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: [
        { status: 503, body: { ready: false } },
        { status: 200, body: { ready: true, status: "ready" } },
      ],
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const kv = createMemoryKv();
      let nowMs = 1_700_000_000_000;
      const env = {
        TARGET: targetSrv.url,
        ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
        HEARTBEAT_URL: `${targetSrv.url}/heartbeat`,
        STATE: kv,
      };

      // Phase 1: Cold-start blip (503 -> 200 on retry) absorbed cleanly with heartbeat, 0 alerts
      const sleepDurations: number[] = [];
      const phase1 = await worker.runMonitor(env, {
        sleep: async (ms) => {
          sleepDurations.push(ms);
        },
        now: () => nowMs,
      });
      expect(phase1).toEqual({ ok: true, failures: [] });
      expect(sleepDurations).toEqual([5000]);
      expect(targetSrv.requests.webhook).toHaveLength(0);
      expect(targetSrv.requests.heartbeat).toHaveLength(1);
      expect(kv.store.get("status")).toBe("up");

      // Phase 2: Sustained outage -> 1 DOWN alert, heartbeat suppressed
      targetSrv.setReadyResponses({ status: 503, body: { ready: false } });
      nowMs += 5 * 60 * 1000;
      const phase2 = await worker.runMonitor(env, { sleep: async () => {}, now: () => nowMs });
      expect(phase2.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(1);
      expect(targetSrv.requests.webhook[0].rawBody).toMatch(/^DOWN:/);
      expect(targetSrv.requests.heartbeat).toHaveLength(1);
      expect(kv.store.get("status")).toBe("down");

      // Phase 3: Still down at T+25m -> deduped (0 extra alerts, heartbeat still suppressed)
      nowMs += 25 * 60 * 1000;
      const phase3 = await worker.runMonitor(env, { sleep: async () => {}, now: () => nowMs });
      expect(phase3.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(1);
      expect(targetSrv.requests.heartbeat).toHaveLength(1);

      // Phase 4: Still down at T+65m (>= 1h) -> 1 re-alert
      nowMs += 40 * 60 * 1000;
      const phase4 = await worker.runMonitor(env, { sleep: async () => {}, now: () => nowMs });
      expect(phase4.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(2);

      // Phase 5: Recovery -> 1 RECOVERED alert + heartbeat ping
      targetSrv.setReadyResponses({ status: 200, body: { ready: true } });
      nowMs += 5 * 60 * 1000;
      const phase5 = await worker.runMonitor(env, { sleep: async () => {}, now: () => nowMs });
      expect(phase5).toEqual({ ok: true, failures: [] });
      expect(targetSrv.requests.webhook).toHaveLength(3);
      expect(targetSrv.requests.webhook[2].rawBody).toBe(
        `RECOVERED: ${targetSrv.url} is healthy again`
      );
      expect(targetSrv.requests.heartbeat).toHaveLength(2);
      expect(kv.store.get("status")).toBe("up");
    } finally {
      await targetSrv.close();
    }
  });

  test("S7: Release Governance Gate: Gate 3 Canary Audit (Good vs Bad) + Doc-Count v3 + Vitest Isolation", async () => {
    test.setTimeout(120_000);
    const tmpDir = createTempDir("pharmatree-s7-governance-");
    const goodHtml = fs.readFileSync(gate3GoodHtmlPath, "utf8");
    const badHtml = fs.readFileSync(gate3BadHtmlPath, "utf8");
    const srv = await createStaticFixtureServer({
      "/gate3-good.html": goodHtml,
      "/gate3-bad.html": badHtml,
    });

    const cliEnv = {
      ...process.env,
      PATH: `${path.join(repoRoot, "node_modules", ".bin")}:${process.env.PATH || ""}`,
    };
    const vitestBin = path.join(repoRoot, "node_modules", ".bin", "vitest");
    const vitestReportPath = path.join(tmpDir, "vitest-report.json");
    const goodReportPath = path.join(tmpDir, "gate3-good.json");
    const badReportPath = path.join(tmpDir, "gate3-bad.json");

    try {
      // 1. Positive Gate 3 canary passes
      const goodRes = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-good.html`, "--no-server", "--out", goodReportPath],
        { cwd: tmpDir, env: cliEnv }
      );
      expect(goodRes.code, goodRes.stderr).toBe(0);
      expect(JSON.parse(fs.readFileSync(goodReportPath, "utf8")).allPass).toBe(true);

      // 2. Negative Gate 3 canary fails with Axe critical image-alt & serious color-contrast
      const badRes = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-bad.html`, "--no-server", "--out", badReportPath],
        { cwd: tmpDir, env: cliEnv }
      );
      expect(badRes.code).toBe(1);
      const badReport = JSON.parse(fs.readFileSync(badReportPath, "utf8"));
      expect(badReport.allPass).toBe(false);
      expect(badReport.routes[0].criticalIds).toContain("image-alt");
      expect(badReport.routes[0].seriousIds).toContain("color-contrast");

      // 3. Vitest runs isolated from frontend/e2e/*.spec.ts and satisfies audit-tests + check-doc-counts v3
      const vitestRes = await runNodeCli(
        vitestBin,
        ["run", "--reporter=json", "--outputFile", vitestReportPath],
        { cwd: frontendDir }
      );
      expect(vitestRes.code, vitestRes.stderr).toBe(0);
      const vReport = JSON.parse(fs.readFileSync(vitestReportPath, "utf8"));
      expect(vReport.numTotalTests).toBe(757);
      expect(vReport.testResults).toHaveLength(40);

      const auditRes = await runNodeCli(auditTestsPath, [
        "--report",
        vitestReportPath,
        "--max-markup-share",
        "0.39",
      ]);
      expect(auditRes.code, auditRes.stderr).toBe(0);
      expect(auditRes.stdout).toContain("Loop-generated markup: 283");

      const docRes = await runNodeCli(checkDocCountsPath, [
        "--vitest-json",
        vitestReportPath,
        "README.md",
        "PROJECT_DOCUMENTATION.md",
        "PROGRESS_TRACKER.md",
        "PROGRESS.md",
      ]);
      expect(docRes.code, docRes.stderr).toBe(0);
      expect(docRes.stdout).toContain("doc counts: OK (4 files)");
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });
});
