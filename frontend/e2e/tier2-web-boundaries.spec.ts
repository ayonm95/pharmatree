import { test, expect } from "@playwright/test";
import { ethers } from "ethers";
import {
  TEST_ACCOUNTS,
  E2E_UNITS,
  UNIT_ACTIVE_PARACETAMOL,
  UNIT_SOLD_AMOXICILLIN,
  UNIT_ACTIVE_IBUPROFEN,
  UNIT_PENDING_INSULIN,
  UNIT_REJECTED_DOXYCYCLINE,
  UNIT_RECALLED_IBUPROFEN,
  UNIT_EXPIRED_METFORMIN,
  installMockWallet,
  installMockRpcRoutes,
  injectTenantKey,
  injectKnownSerials,
  stubPosVerify,
  stubPosSell,
  stubPosIncident,
  stubScan,
  buildPosVerifyResponse,
} from "./helpers/browserFixtures";
import type { MockUnitRecord } from "./helpers/httpServerHelper";

function makePosVerifyBody(unit: MockUnitRecord, overrides: Record<string, unknown> = {}) {
  const base = buildPosVerifyResponse(unit, overrides);
  const isSold = unit.status === 2 || unit.quantity === 0;
  const isInTransit = unit.status === 1;
  const isRejected = unit.status === 3;
  const isRecalled = Boolean(unit.isRecalled);
  const isExpired = unit.expiry <= Math.floor(Date.now() / 1000);

  return {
    ...base,
    tiers: {
      tier1_registered: true,
      tier2_unsold: !isSold,
      tier3_custodyMatch: !isRecalled && !isRejected && !isInTransit,
      tier4_integrity: !isExpired && !isRecalled && !isRejected,
      tier5_tamperValid: true,
      ...(typeof overrides.tiers === "object" && overrides.tiers ? overrides.tiers : {}),
    },
  };
}

function makePosVerifySpec(unit: MockUnitRecord, overrides: Record<string, unknown> = {}) {
  return { status: 200, body: makePosVerifyBody(unit, overrides) };
}

test.describe("Tier 2 — Web UI Boundary, Corner & Negative Suites (E2E-F1..E2E-F7)", () => {
  test.describe("E2E-F1 Boundaries: Shell, Wallet & Route Guards", () => {
    test("B1.1 Unknown route /analytics renders unified 404 (Unit Not Found, Return to Verification)", async ({
      page,
    }) => {
      const res = await page.goto("/analytics");
      expect(res?.status()).toBe(404);
      await expect(page.getByRole("heading", { name: "Unit Not Found" })).toBeVisible();
      const backLink = page.getByRole("link", { name: "Return to Verification" });
      await expect(backLink).toHaveAttribute("href", "/verify");
    });

    test("B1.2 Missing window.ethereum shows MetaMask is not detected toast on Connect Wallet", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await page.goto("/");
      await page.getByRole("button", { name: "Connect Wallet" }).click();
      await expect(page.getByText(/MetaMask is not detected/i)).toBeVisible();
    });

    test("B1.3 Wrong chain (0x1) with rejected switch shows error toast and keeps wallet disconnected", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, {
        address: TEST_ACCOUNTS.pharmacy,
        chainIdHex: "0x1",
        autoConnect: false,
        rejectSwitchChain: true,
      });

      await page.goto("/");
      await page.getByRole("button", { name: "Connect Wallet" }).click();
      await expect(page.getByText(/Network switch to Sepolia was rejected in MetaMask/i)).toBeVisible();
      await expect(page.getByRole("button", { name: "Connect Wallet" })).toBeVisible();
    });

    test("B1.4 Escape key closes MobileNavDrawer on 390x844 viewport", async ({ page }) => {
      await installMockRpcRoutes(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");

      await page.getByRole("button", { name: "Open menu" }).click();
      const drawer = page.getByRole("dialog", { name: "Navigation Menu" });
      await expect(drawer).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
    });

    test("B1.5 Direct navigation to /create by unprivileged account renders Access Restricted", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.unprivileged });

      await page.goto("/create");
      await expect(page.getByRole("heading", { name: "Access Restricted" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Register Medicine Unit" })).toHaveCount(0);
    });
  });

  test.describe("E2E-F2 Boundaries: Inventory & Overview Edge Cases", () => {
    test("B2.1 /inventory empty state renders No Medicine Inventory Records for account with 0 units", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.unprivileged });

      await page.goto("/inventory");
      await expect(page.getByRole("heading", { name: "Medicine Inventory (0)" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "No Medicine Inventory Records" })).toBeVisible();
    });

    test("B2.2 /inventory Reclaim button visible on rejected partition owned by caller, hidden for non-owner, and non-QA failure surfaces error toast", async ({
      page,
    }) => {
      const futureExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;
      const customUnits: MockUnitRecord[] = [
        ...E2E_UNITS,
        {
          unitId: 15,
          parentId: 3,
          rootId: 3,
          level: 1,
          manufacturer: TEST_ACCOUNTS.manufacturer,
          currentOwner: TEST_ACCOUNTS.manufacturer,
          pendingReceiver: ethers.ZeroAddress,
          status: 3,
          quantity: 1,
          metadata: "Rejected Partition 15",
          serialHash: ethers.ZeroHash,
          expiry: futureExpiry,
        },
      ];

      await installMockRpcRoutes(page, { units: customUnits });
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer, rejectTx: true });

      await page.goto("/inventory");
      await page.getByRole("button", { name: /UNIT #3.*Demo Pallet Alpha/i }).click();
      const reclaimBtn = page.getByRole("button", { name: "Reclaim", exact: true });
      await expect(reclaimBtn).toBeVisible();

      // Non-QA / rejected transaction attempt surfaces error toast cleanly
      await reclaimBtn.click();
      await expect(page.getByText(/Failed to clear quarantined unit/i)).toBeVisible();

      // Pharmacy (non-owner) does not see Reclaim button
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await page.reload();
      await expect(page.getByRole("button", { name: "Reclaim", exact: true })).toHaveCount(0);
    });

    test("B2.3 /api/units 500 falls back cleanly to getUnitDetails RPC reads on /inventory", async ({
      page,
    }) => {
      await installMockRpcRoutes(page, undefined, { stubApiUnits: false });
      await page.route("**/api/units*", (route) =>
        route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "DB_DOWN" }),
        })
      );
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/inventory");
      await expect(page.getByRole("button", { name: /UNIT #8.*Ibuprofen 400mg/i })).toBeVisible();
    });

    test("B2.4 /inventory accordion items toggle aria-expanded independently without collapsing siblings", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/inventory");
      const unit1Btn = page.getByRole("button", { name: /UNIT #1.*Paracetamol 500mg/i });
      const unit8Btn = page.getByRole("button", { name: /UNIT #8.*Ibuprofen 400mg/i });

      await expect(unit1Btn).toHaveAttribute("aria-expanded", "false");
      await expect(unit8Btn).toHaveAttribute("aria-expanded", "false");

      await unit1Btn.click();
      await expect(unit1Btn).toHaveAttribute("aria-expanded", "true");
      await expect(unit8Btn).toHaveAttribute("aria-expanded", "false");

      await unit8Btn.click();
      await expect(unit1Btn).toHaveAttribute("aria-expanded", "true");
      await expect(unit8Btn).toHaveAttribute("aria-expanded", "true");

      await unit1Btn.click();
      await expect(unit1Btn).toHaveAttribute("aria-expanded", "false");
      await expect(unit8Btn).toHaveAttribute("aria-expanded", "true");
    });

    test("B2.5 / empty Production Batches for Manufacturer with 0 created batches renders No Medicines Created and Total Created Batches: 0", async ({
      page,
    }) => {
      const nonAdminManufacturer = "0x2222222222222222222222222222222222222222";
      await installMockRpcRoutes(page, {
        units: [],
        unitCounter: 0,
        manufacturers: [nonAdminManufacturer],
      });
      await installMockWallet(page, { address: nonAdminManufacturer });

      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Production Batches" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "No Medicines Created" })).toBeVisible();
      await expect(page.getByText("Total Created Batches:")).toBeVisible();
      await expect(page.getByText("0", { exact: true }).first()).toBeVisible();
    });
  });

  test.describe("E2E-F3 Boundaries: Batch Creation & Admin Validation", () => {
    test("B3.1 /create disconnected renders Wallet Not Connected", async ({ page }) => {
      await installMockRpcRoutes(page);
      await page.goto("/create");
      await expect(page.getByRole("heading", { name: "Wallet Not Connected" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Connect Wallet" }).first()).toBeVisible();
    });

    test("B3.2 /create non-Manufacturer (Pharmacy) renders Access Restricted", async ({ page }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await page.goto("/create");
      await expect(page.getByRole("heading", { name: "Access Restricted" })).toBeVisible();
    });

    test("B3.3 /create blank name disables submit and 0/negative quantity blocks minting (0 transactions)", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer });
      await page.addInitScript(() => {
        const win = window as any;
        const origEth = win.ethereum;
        win.__createTxCount = 0;
        const origReq = origEth.request.bind(origEth);
        origEth.request = async (args: { method: string; params?: any[] }) => {
          if (args.method === "eth_sendTransaction") win.__createTxCount += 1;
          return origReq(args);
        };
      });

      await page.goto("/create");
      const submitBtn = page.getByRole("button", { name: "Register Medicine Unit" });

      await page.locator("#med-name").fill("   ");
      await expect(submitBtn).toBeDisabled();

      await page.locator("#med-name").fill("Valid Drug");
      await page.locator("#med-quantity").fill("0");
      await submitBtn.click();
      expect(await page.evaluate(() => (window as any).__createTxCount)).toBe(0);

      await page.locator("#med-quantity").fill("-5");
      await submitBtn.click();
      expect(await page.evaluate(() => (window as any).__createTxCount)).toBe(0);
    });

    test("B3.4 /admin non-Admin (Pharmacy) renders Administrator Privileges Required", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await page.goto("/admin");
      await expect(page.getByRole("heading", { name: "Administrator Privileges Required" })).toBeVisible();
    });

    test("B3.5 /admin invalid Ethereum address shows inline validation error and disables submit", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.admin });

      await page.goto("/admin");
      await page.locator("#target-address").fill("0xnot-a-valid-address");
      await expect(page.getByText("Please enter a valid Ethereum address.")).toBeVisible();
      await expect(page.getByRole("button", { name: /Grant .* Role/ })).toBeDisabled();
    });
  });

  test.describe("E2E-F4 Boundaries: Custody Transfer Validation & Rejection", () => {
    test("B4.1 /transfers with 0 active stock renders No Active Inventory in Stock", async ({ page }) => {
      await installMockRpcRoutes(page, { units: [], unitCounter: 0 });
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/transfers");
      await expect(page.getByRole("heading", { name: "No Active Inventory in Stock" })).toBeVisible();
    });

    test("B4.2 Invalid receiver address disables Initiate Transfer", async ({ page }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/transfers");
      await page.locator("#transfer-receiver").fill("invalid-eth-addr");
      await expect(page.getByRole("button", { name: "Initiate Transfer" })).toBeDisabled();
    });

    test("B4.3 Quantity > max or <= 0 prevents transfer transaction submission", async ({ page }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await page.addInitScript(() => {
        const win = window as any;
        const origEth = win.ethereum;
        win.__txSent = 0;
        const origReq = origEth.request.bind(origEth);
        origEth.request = async (args: { method: string; params?: any[] }) => {
          if (args.method === "eth_sendTransaction") win.__txSent += 1;
          return origReq(args);
        };
      });

      await page.goto("/transfers");
      await page.locator("#unit-select").selectOption("8"); // qty 20
      await page.locator("#transfer-receiver").fill(TEST_ACCOUNTS.manufacturer);
      await page.locator("#transfer-quantity").fill("999");
      await page.getByRole("button", { name: "Initiate Transfer" }).click();

      expect(await page.evaluate(() => (window as any).__txSent)).toBe(0);

      await page.locator("#transfer-quantity").fill("0");
      await page.getByRole("button", { name: "Initiate Transfer" }).click();
      expect(await page.evaluate(() => (window as any).__txSent)).toBe(0);
    });

    test("B4.4 Clicking Reject on pending incoming transfer (Unit #9) submits rejectTransfer transaction", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await page.addInitScript(() => {
        const win = window as any;
        const origEth = win.ethereum;
        win.__rejectTxCalls = [];
        const origReq = origEth.request.bind(origEth);
        origEth.request = async (args: { method: string; params?: any[] }) => {
          if (args.method === "eth_sendTransaction") win.__rejectTxCalls.push(args.params?.[0]);
          const res = await origReq(args);
          if (args.method === "eth_getTransactionByHash" && res && typeof res === "object" && !res.r) {
            return {
              ...res,
              r: `0x${"1".repeat(64)}`,
              s: `0x${"2".repeat(64)}`,
              v: "0x1b",
            };
          }
          return res;
        };
      });

      await page.goto("/transfers");
      await page.getByRole("button", { name: "Reject", exact: true }).click();
      await expect(page.getByText("Custody transfer rejected.")).toBeVisible();

      const calls = await page.evaluate(() => (window as any).__rejectTxCalls);
      expect(calls.length).toBe(1);
      expect(calls[0].data.startsWith(ethers.id("rejectTransfer(uint256)").slice(0, 10))).toBe(true);
    });

    test("B4.5 Outgoing pending transfer (Manufacturer view of Unit #9) shows Waiting for recipient to accept without Accept/Reject buttons", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer });

      await page.goto("/transfers");
      await expect(page.getByRole("heading", { name: /Pending Transfer Approvals \(1\)/ })).toBeVisible();
      await expect(page.getByText("Waiting for recipient to accept")).toBeVisible();
      await expect(page.getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
    });
  });

  test.describe("E2E-F5 Boundaries: Consumer Verification Security & Alerts", () => {
    test("B5.1 ?secret=LEAK query param is ignored on /verify (scratch input remains empty)", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(
        page,
        makePosVerifySpec(UNIT_SOLD_AMOXICILLIN, { sealProvisioned: true, tamperSealStatus: "unverified" })
      );

      const query = new URLSearchParams({
        unitId: "2",
        serial: UNIT_SOLD_AMOXICILLIN.serial,
        secret: "TEST_IGNORED_PARAM",
      });
      await page.goto(`/verify?${query.toString()}`);
      const scratchInput = page.getByPlaceholder("Enter 12-char scratch seal code");
      await expect(scratchInput).toBeVisible();
      await expect(scratchInput).toHaveValue("");
    });

    test("B5.2 Consumer serial omission on /verify?unitId=1 shows Provenance Shown — Packaging Not Verified and Inspection Mode", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(
        page,
        makePosVerifySpec(UNIT_ACTIVE_PARACETAMOL, { sealProvisioned: true, tamperSealStatus: "unverified" })
      );

      await page.goto("/verify?unitId=1");
      await expect(page.getByRole("heading", { name: "Provenance Shown — Packaging Not Verified" })).toBeVisible();
      await expect(page.getByText("Inspection Mode", { exact: true })).toBeVisible();
    });

    test("B5.3 Recalled unit (unitId=11) shows CRITICAL RECALL ALERT: Product Officially Recalled", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(page, makePosVerifySpec(UNIT_RECALLED_IBUPROFEN));

      await page.goto(`/verify?unitId=11&serial=${UNIT_RECALLED_IBUPROFEN.serial}`);
      await expect(
        page.getByRole("heading", { name: "CRITICAL RECALL ALERT: Product Officially Recalled" })
      ).toBeVisible();
    });

    test("B5.4 Expired unit (unitId=13) shows EXPIRY ALERT: Medication Past Safe Shelf Life", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(page, makePosVerifySpec(UNIT_EXPIRED_METFORMIN));

      await page.goto(`/verify?unitId=13&serial=${UNIT_EXPIRED_METFORMIN.serial}`);
      await expect(
        page.getByRole("heading", { name: "EXPIRY ALERT: Medication Past Safe Shelf Life" })
      ).toBeVisible();
    });

    test("B5.5 Tamper-seal invalid and locked states on sold unit show Tamper Seal Mismatch and Security Lockout with lockout-countdown-timer", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await stubScan(page);
      let attempt = 0;
      await stubPosVerify(page, (ctx) => {
        if (ctx.body?.scratchSecret === "BADCODE1") {
          attempt += 1;
          if (attempt === 1) {
            return {
              status: 200,
              body: makePosVerifyBody(UNIT_SOLD_AMOXICILLIN, {
                sealProvisioned: true,
                tamperSealStatus: "invalid",
              }),
            };
          }
          return {
            status: 200,
            body: makePosVerifyBody(UNIT_SOLD_AMOXICILLIN, {
              sealProvisioned: true,
              tamperSealStatus: "locked",
              lockedUntil: new Date(Date.now() + 3600_000).toISOString(),
            }),
          };
        }
        return {
          status: 200,
          body: makePosVerifyBody(UNIT_SOLD_AMOXICILLIN, {
            sealProvisioned: true,
            tamperSealStatus: "unverified",
          }),
        };
      });

      await page.goto(`/verify?unitId=2&serial=${UNIT_SOLD_AMOXICILLIN.serial}`);
      const scratchInput = page.getByPlaceholder("Enter 12-char scratch seal code");
      await scratchInput.fill("BADCODE1");
      await page.getByRole("button", { name: "Verify Seal Code" }).click();

      await expect(
        page.getByRole("heading", { name: /Tamper Seal Mismatch: Potential Cloned Packaging/i })
      ).toBeVisible();

      await scratchInput.fill("BADCODE1");
      await page.getByRole("button", { name: "Verify Seal Code" }).click();
      await expect(
        page.getByRole("heading", { name: /Security Lockout: Tamper Seal Verification Locked/i })
      ).toBeVisible();
      await expect(page.getByTestId("lockout-countdown-timer").first()).toBeVisible();
    });

    test("B5.6 Invalid Luhn GTIN /01/12345678901234/10/LOT1/21/SER1 returns 404 Unit Not Found", async ({
      page,
    }) => {
      const res = await page.goto("/01/12345678901234/10/LOT1/21/SER1");
      expect(res?.status()).toBe(404);
      await expect(page.getByRole("heading", { name: "Unit Not Found" })).toBeVisible();
    });
  });

  test.describe("E2E-F6 Boundaries: POS Safety Interception & Quarantine", () => {
    test("B6.1 /pos in-transit unit (Unit #9) locks dispensing with IN TRANSIT: DISPENSING LOCKED", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_PENDING_INSULIN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_PENDING_INSULIN));

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("9");
      await page.getByRole("button", { name: "Inspect" }).click();

      await expect(page.getByText("IN TRANSIT: DISPENSING LOCKED")).toBeVisible();
      await expect(page.getByText("Dispensing Locked: Unit In-Transit (Awaiting Acceptance)")).toBeVisible();
      await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);
    });

    test("B6.2 /pos quarantined unit (Unit #10) displays QUARANTINE ISOLATION and blocks dispensing", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_REJECTED_DOXYCYCLINE]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_REJECTED_DOXYCYCLINE));

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("10");
      await page.getByRole("button", { name: "Inspect" }).click();

      await expect(page.getByText("QUARANTINE ISOLATION")).toBeVisible();
      await expect(page.getByText("Dispensing Blocked: Unit Quarantined (Transit Rejected)")).toBeVisible();
      await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);
    });

    test("B6.3 /pos recalled unit (Unit #11) shows CRITICAL: DO NOT DISPENSE and Lock & Quarantine Stock logs incident", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_RECALLED_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_RECALLED_IBUPROFEN));
      const incidentStub = await stubPosIncident(page);

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("11");
      await page.getByRole("button", { name: "Inspect" }).click();

      await expect(page.getByText("CRITICAL: DO NOT DISPENSE")).toBeVisible();
      const lockBtn = page.getByRole("button", { name: "Lock & Quarantine Stock" });
      await expect(lockBtn).toBeVisible();
      await lockBtn.click();

      await expect(page.getByRole("button", { name: /Quarantine Logged \(INC-E2E-001\)/ })).toBeVisible();
      expect(incidentStub.getCalls().length).toBe(1);
      await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);
    });

    test("B6.4 Duplicate scan within 1200ms is debounced to a single POST /api/pos/verify call", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      const verifyStub = await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      const inspectBtn = page.getByRole("button", { name: "Inspect" });
      await inspectBtn.click();
      await inspectBtn.click();

      await expect(page.getByTestId("pos-presale-card")).toBeVisible();
      expect(verifyStub.getCalls().length).toBe(1);
    });

    test("B6.5 Verification error shows Verification Incomplete (Network / Server Notice) and Retry Verification recovers", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      const verifyStub = await stubPosVerify(page, [
        {
          status: 502,
          body: {
            authentic: false,
            error: "RPC_TIMEOUT",
            message: "Upstream RPC timed out",
          },
        },
        {
          status: 200,
          body: makePosVerifyBody(UNIT_ACTIVE_IBUPROFEN),
        },
      ]);

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      await expect(
        page.getByRole("heading", { name: "Verification Incomplete (Network / Server Notice)" })
      ).toBeVisible();
      const retryBtn = page.getByRole("button", { name: "Retry Verification" });
      await expect(retryBtn).toBeVisible();

      // Wait past 1200ms debounce before retrying same unit ID
      await page.waitForTimeout(1300);
      await retryBtn.click();

      await expect(page.getByTestId("pos-presale-card")).toBeVisible();
      expect(verifyStub.getCalls().length).toBe(2);
    });
  });

  test.describe("E2E-F7 Boundaries: POS Sale Failure-Injection Matrix (PLAN §1.5)", () => {
    async function inspectUnit8(page: import("@playwright/test").Page) {
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));
      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();
      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled();
      return confirmBtn;
    }

    test("B7.1 401 (MISSING_TENANT_KEY) and 403 (UNAUTHORIZED_TENANT_VENDOR) enter Transaction Failed with Dismiss", async ({
      page,
    }) => {
      await stubPosSell(page, [
        { status: 401, body: { error: "MISSING_TENANT_KEY", message: "Tenant key required" } },
        { status: 403, body: { error: "UNAUTHORIZED_TENANT_VENDOR", message: "Vendor forbidden" } },
      ]);

      const confirmBtn = await inspectUnit8(page);
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
      await expect(dialog.getByText("Tenant key required")).toBeVisible();
      await dialog.getByRole("button", { name: "Dismiss" }).click();
      await expect(dialog).toHaveCount(0);

      // Dismiss resets modal to idle so a fresh sale can be attempted -> 403 also fails cleanly
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();
      await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
      await expect(dialog.getByText("Vendor forbidden")).toBeVisible();
      await dialog.getByRole("button", { name: "Dismiss" }).click();
    });

    test("B7.2 429 (RATE_LIMITED) enters Transaction Failed and re-enables Confirm after Dismiss", async ({
      page,
    }) => {
      await stubPosSell(page, {
        status: 429,
        body: { error: "RATE_LIMITED", message: "Too many dispense requests" },
      });

      const confirmBtn = await inspectUnit8(page);
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
      await expect(dialog.getByText("Too many dispense requests")).toBeVisible();

      await dialog.getByRole("button", { name: "Dismiss" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(confirmBtn).toBeEnabled();
    });

    test("B7.3 503 with outcome: not_executed enters Transaction Failed (NOT Unknown) and re-enables Confirm after Dismiss", async ({
      page,
    }) => {
      await stubPosSell(page, {
        status: 503,
        body: {
          error: "STORE_UNAVAILABLE",
          outcome: "not_executed",
          message: "Durable store unavailable pre-broadcast",
        },
      });

      const confirmBtn = await inspectUnit8(page);
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
      await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toHaveCount(0);
      await expect(dialog.getByText("STORE_UNAVAILABLE")).toBeVisible();

      await dialog.getByRole("button", { name: "Dismiss" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(confirmBtn).toBeEnabled();
    });

    test("B7.4 Bare 500 / 503 (without not_executed) / 504 locks into Transaction Status Unknown with no Dismiss and blocks Escape", async ({
      page,
    }) => {
      for (const status of [500, 503, 504]) {
        const sellStub = await stubPosSell(page, {
          status,
          body: { error: `SERVER_${status}`, message: "Post-broadcast ambiguity" },
        });

        const confirmBtn = await inspectUnit8(page);
        await confirmBtn.click();

        const dialog = page.getByRole("dialog");
        await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Check On-Chain Status" })).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Dismiss" })).toHaveCount(0);

        await page.keyboard.press("Escape");
        await expect(dialog).toBeVisible();
        await expect(confirmBtn).toBeDisabled();
        await expect(confirmBtn).toContainText("Dispensing Blocked: Status Unknown");

        await sellStub.unmount();
      }
    });

    test("B7.5 Exhausted 409 retries (4 consecutive 409s without not_executed) enter Transaction Status Unknown", async ({
      page,
    }) => {
      const sellStub = await stubPosSell(page, {
        status: 409,
        headers: { "Retry-After": "0.05" },
        body: { error: "CONCURRENT_LOCK", message: "Lock contention persisted" },
      });

      const confirmBtn = await inspectUnit8(page);
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
      expect(sellStub.getCalls().length).toBe(4); // initial + 3 retries
    });

    test("B7.6 Double-click pos-confirm-button fires at most 1 POST /api/pos/sell and plain Enter fires 0", async ({
      page,
    }) => {
      const sellStub = await stubPosSell(page, {
        status: 200,
        delayMs: 250,
        body: {
          success: true,
          txHash: `0x${"9".repeat(64)}`,
          dispensedQuantity: 20,
          remainingQuantity: 0,
          soldUnitId: 8,
        },
      });

      const confirmBtn = await inspectUnit8(page);

      // Plain Enter outside input must fire 0 sell requests
      await page.getByTestId("presale-drug").click();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      expect(sellStub.getCalls().length).toBe(0);
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // Double-click confirm button must fire exactly 1 sell request
      await confirmBtn.dblclick();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
      expect(sellStub.getCalls().length).toBe(1);
    });

    test("B7.7 handleResolveStatus fails closed when status=0, confirms when status=2, and network abort enters Unknown", async ({
      page,
    }) => {
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);

      let verifyPhase: "initial" | "still_active" | "now_sold" = "initial";
      await stubPosVerify(page, () => {
        if (verifyPhase === "now_sold") {
          return {
            status: 200,
            body: makePosVerifyBody({
              ...UNIT_ACTIVE_IBUPROFEN,
              status: 2,
              quantity: 0,
            }),
          };
        }
        return {
          status: 200,
          body: makePosVerifyBody(UNIT_ACTIVE_IBUPROFEN),
        };
      });

      await stubPosSell(page, { abort: "failed" });

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();

      // Phase 1: unit still active (status 0) -> fails closed, stays in unknown, shows notice
      verifyPhase = "still_active";
      await dialog.getByRole("button", { name: "Check On-Chain Status" }).click();
      await expect(page.getByTestId("pos-resolve-status-notice")).toContainText(
        "Unit still shows Active on-chain"
      );
      await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();

      // Phase 2: unit confirmed sold (status 2) -> transitions to Transaction Confirmed & renders receipt
      verifyPhase = "now_sold";
      await dialog.getByRole("button", { name: "Check On-Chain Status" }).click();
      await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();

      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(page.getByTestId("pos-dispense-receipt")).toBeVisible();
    });
  });
});
