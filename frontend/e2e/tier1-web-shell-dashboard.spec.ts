import { test, expect, type Page } from "@playwright/test";
import { ethers } from "ethers";
import {
  TEST_ACCOUNTS,
  installMockWallet,
  installMockRpcRoutes,
  injectKnownSerials,
  stubIssueSeal,
} from "./helpers/browserFixtures";

function attachErrorCollector(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  return {
    assertZeroErrors() {
      expect(pageErrors, `Unexpected pageerror(s): ${pageErrors.join("; ")}`).toEqual([]);
      expect(consoleErrors, `Unexpected console.error(s): ${consoleErrors.join("; ")}`).toEqual([]);
    },
  };
}

/**
 * Augments browserFixtures mock window.ethereum so eth_getTransactionByHash includes
 * ECDSA signature fields (r, s, v) required by ethers v6 BrowserProvider.wait().
 */
async function patchMockWalletTxSignatureAndSpy(page: Page, spyGlobalName?: string) {
  await page.addInitScript((globalName) => {
    const win = window as any;
    const origEth = win.ethereum;
    if (!origEth) return;
    if (globalName) win[globalName] = [];
    const origReq = origEth.request.bind(origEth);
    origEth.request = async (args: { method: string; params?: any[] }) => {
      if (
        globalName &&
        (args.method === "eth_sendTransaction" || args.method === "eth_signTypedData_v4")
      ) {
        win[globalName].push({ method: args.method, params: args.params });
      }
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
  }, spyGlobalName ?? "");
}

test.describe("Tier 1 — Web Shell & Dashboard (E2E-F1..E2E-F4)", () => {
  test.describe("E2E-F1: Navigation Shell & Accessibility Landmarks", () => {
    test("1.1 Root / renders <html lang='en'>, skip link -> #main-content, Main Navigation aside, and aria-current='page' on Overview", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);

      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");

      const skipLink = page.getByRole("link", { name: "Skip to main content" });
      await expect(skipLink).toHaveAttribute("href", "#main-content");
      await expect(page.locator("main#main-content")).toBeVisible();

      const aside = page.locator('aside[aria-label="Main Navigation"]');
      await expect(aside).toBeVisible();
      await expect(aside.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

      errs.assertZeroErrors();
    });

    test("1.2 Desktop sidebar links navigate cleanly across /, /admin, /transfers, /inventory, and /pos with aria-current updating", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/");

      const aside = page.locator('aside[aria-label="Main Navigation"]');
      await expect(aside.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

      await aside.getByRole("link", { name: "Admin" }).click();
      await expect(page).toHaveURL(/\/admin$/);
      await expect(aside.getByRole("link", { name: "Admin" })).toHaveAttribute("aria-current", "page");

      await aside.getByRole("link", { name: "Transfers" }).click();
      await expect(page).toHaveURL(/\/transfers$/);
      await expect(aside.getByRole("link", { name: "Transfers" })).toHaveAttribute("aria-current", "page");

      await aside.getByRole("link", { name: "Inventory" }).click();
      await expect(page).toHaveURL(/\/inventory$/);
      await expect(aside.getByRole("link", { name: "Inventory" })).toHaveAttribute("aria-current", "page");

      await aside.getByRole("link", { name: "POS Scanner" }).click();
      await expect(page).toHaveURL(/\/pos$/);
      await expect(aside.getByRole("link", { name: "POS Scanner" })).toHaveAttribute("aria-current", "page");

      errs.assertZeroErrors();
    });

    test("1.3 Create Unit sidebar link is hidden when disconnected or unprivileged, and visible for Manufacturer or Admin", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);

      // Disconnected
      await page.goto("/");
      const aside = page.locator('aside[aria-label="Main Navigation"]');
      await expect(aside.getByRole("link", { name: "Overview" })).toBeVisible();
      await expect(aside.getByRole("link", { name: "Create Unit" })).toHaveCount(0);

      // Connected as unprivileged account
      await installMockWallet(page, { address: TEST_ACCOUNTS.unprivileged });
      await page.reload();
      await expect(page.getByText("0x1111…1111").first()).toBeVisible();
      await expect(aside.getByRole("link", { name: "Create Unit" })).toHaveCount(0);

      // Connected as Manufacturer
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer });
      await page.reload();
      await expect(aside.getByRole("link", { name: "Create Unit" })).toBeVisible();
      await expect(aside.getByRole("link", { name: "Create Unit" })).toHaveAttribute("href", "/create");

      errs.assertZeroErrors();
    });

    test("1.4 Mobile viewport (390x844) opens MobileNavDrawer via Open menu, displays Navigation Menu dialog, and closes via Close navigation", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/");

      await expect(page.locator('aside[aria-label="Main Navigation"]')).toBeHidden();
      const openBtn = page.getByRole("button", { name: "Open menu" });
      await expect(openBtn).toBeVisible();
      await openBtn.click();

      const drawer = page.getByRole("dialog", { name: "Navigation Menu" });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

      await drawer.getByRole("button", { name: "Close navigation" }).click();
      await expect(drawer).toHaveCount(0);

      errs.assertZeroErrors();
    });

    test("1.5 Dashboard header displays PHARMATREE, transitions Connect Wallet -> formatted address, renders 4 KPI cards, and opens Custody Transfer Notifications modal", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy, autoConnect: false });

      await page.goto("/");
      await expect(page.getByText("PHARMATREE", { exact: true })).toBeVisible();

      await expect(page.getByText("Wallet Account", { exact: true })).toBeVisible();
      await expect(page.getByText("Role Authorization", { exact: true })).toBeVisible();
      await expect(page.getByText("Smart Contract", { exact: true })).toBeVisible();
      await expect(page.getByText("Pending Inbound", { exact: true })).toBeVisible();

      const connectBtn = page.getByRole("button", { name: "Connect Wallet" });
      await expect(connectBtn).toBeVisible();
      await connectBtn.click();

      const shortAddr = `${TEST_ACCOUNTS.pharmacy.slice(0, 6)}…${TEST_ACCOUNTS.pharmacy.slice(-4)}`;
      await expect(page.getByRole("button", { name: shortAddr })).toBeVisible();
      await expect(page.getByText("Handler", { exact: true })).toBeVisible();

      // Bell modal opens Custody Transfer Notifications (Unit #9 pending for pharmacy)
      const bellBtn = page.locator('button[aria-label^="Pending approvals:"]');
      await expect(bellBtn).toBeVisible();
      await bellBtn.click();

      const notifDialog = page.getByRole("dialog", { name: "Custody Transfer Notifications" });
      await expect(notifDialog).toBeVisible();
      await expect(notifDialog.getByText("Cold-Chain Insulin Glargine")).toBeVisible();

      await notifDialog.getByRole("button", { name: "Close dialog" }).click();
      await expect(notifDialog).toHaveCount(0);

      errs.assertZeroErrors();
    });
  });

  test.describe("E2E-F2: Overview Dashboard & Inventory Custody", () => {
    test("2.1 Disconnected / shows No Inventory in Custody, Total Stock Volume: 0 Units, and hides Production Batches", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);

      await page.goto("/");
      await expect(page.getByRole("heading", { name: "No Inventory in Custody" })).toBeVisible();
      await expect(page.getByText("Total Stock Volume:")).toBeVisible();
      await expect(page.getByText("0 Units", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Production Batches" })).toHaveCount(0);

      errs.assertZeroErrors();
    });

    test("2.2 Connected Manufacturer / shows Production Batches root summaries, Total Created Batches, and New Batch link", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer });

      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Production Batches" })).toBeVisible();
      await expect(page.getByText("Paracetamol 500mg").first()).toBeVisible();
      await expect(page.getByText("Azithromycin 500mg").first()).toBeVisible();
      await expect(page.getByText("Total Created Batches:")).toBeVisible();

      const newBatchBtn = page.getByRole("button", { name: "New Batch" });
      await expect(newBatchBtn).toBeVisible();
      await newBatchBtn.click();
      await expect(page).toHaveURL(/\/create$/);

      errs.assertZeroErrors();
    });

    test("2.3 Connected Pharmacy / shows owned active units (Unit #8 Ibuprofen 400mg) in Current Inventory with status counts and View All -> /inventory", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Current Inventory" })).toBeVisible();
      await expect(page.getByText("Ibuprofen 400mg", { exact: true }).first()).toBeVisible();
      await expect(page.getByText(/● \d+ Active/)).toBeVisible();
      await expect(page.getByText(/● \d+ Pending/)).toBeVisible();

      await page.getByRole("button", { name: "View All" }).click();
      await expect(page).toHaveURL(/\/inventory$/);

      errs.assertZeroErrors();
    });

    test("2.4 /inventory renders Medicine Inventory (...) and expands accordion (aria-expanded) with Manufacturer, Current Owner, Packaging Level, Registration Date, Custody History, and Sub-Unit Partitions", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer });

      await page.goto("/inventory");
      await expect(page.getByRole("heading", { name: /Medicine Inventory \(\d+\)/ })).toBeVisible();

      const palletBtn = page.getByRole("button", { name: /UNIT #3.*Demo Pallet Alpha/i });
      await expect(palletBtn).toHaveAttribute("aria-expanded", "false");
      await palletBtn.click();
      await expect(palletBtn).toHaveAttribute("aria-expanded", "true");

      await expect(page.getByText("Manufacturer", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Current Owner", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Packaging Level", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Container", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Registration Date", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("Custody History", { exact: true })).toBeVisible();
      await expect(page.getByText("Sub-Unit Partitions (3)")).toBeVisible();

      errs.assertZeroErrors();
    });

    test("2.5 /inventory Public QR Code opens QrCodeModal and Audit Details opens UnitDetailModal", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await injectKnownSerials(page);

      await page.goto("/inventory");
      const unit8Btn = page.getByRole("button", { name: /UNIT #8.*Ibuprofen 400mg/i });
      await unit8Btn.click();
      await expect(unit8Btn).toHaveAttribute("aria-expanded", "true");

      await page.getByRole("button", { name: "Public QR Code" }).click();
      const qrDialog = page.getByRole("dialog", { name: "Public Verification QR" });
      await expect(qrDialog).toBeVisible();
      await expect(qrDialog.getByText("Ibuprofen 400mg")).toBeVisible();
      await qrDialog.getByRole("button", { name: "Close dialog" }).click();
      await expect(qrDialog).toHaveCount(0);

      await page.getByRole("button", { name: "Audit Details" }).click();
      const detailDialog = page.getByRole("dialog", { name: /Ibuprofen 400mg/i });
      await expect(detailDialog).toBeVisible();
      await expect(detailDialog.getByText("Packaging Serial")).toBeVisible();
      await detailDialog.getByRole("button", { name: "Close dialog" }).click();
      await expect(detailDialog).toHaveCount(0);

      errs.assertZeroErrors();
    });
  });

  test.describe("E2E-F3: Role-Gated Batch Creation & Admin Management", () => {
    test("3.1 /create connected as Manufacturer renders Create Medicine Batch, #med-name, #med-quantity, and preset buttons update inputs", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer });

      await page.goto("/create");
      await expect(page.getByRole("heading", { name: "Create Medicine Batch" })).toBeVisible();

      const nameInput = page.locator("#med-name");
      const qtyInput = page.locator("#med-quantity");
      await expect(nameInput).toHaveValue("Paracetamol");
      await expect(qtyInput).toHaveValue("100");

      await page.getByRole("button", { name: /Amoxicillin\s*·\s*50 units/i }).click();
      await expect(nameInput).toHaveValue("Amoxicillin");
      await expect(qtyInput).toHaveValue("50");

      await page.getByRole("button", { name: /Vitamin D\s*·\s*120 units/i }).click();
      await expect(nameInput).toHaveValue("Vitamin D");
      await expect(qtyInput).toHaveValue("120");

      errs.assertZeroErrors();
    });

    test("3.2 /create submitting Register Medicine Unit executes createRootUnit tx + EIP-712 eth_signTypedData_v4 + POST /api/units/issue-seal", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer, createdUnitId: 15 });
      const issueSealStub = await stubIssueSeal(page);
      await patchMockWalletTxSignatureAndSpy(page, "__txCalls");

      await page.goto("/create");
      await expect(page.getByRole("heading", { name: "Create Medicine Batch" })).toBeVisible();

      await page.locator("#med-name").fill("Cefixime 200mg");
      await page.locator("#med-quantity").fill("80");
      await page.getByRole("button", { name: "Register Medicine Unit" }).click();

      await expect(page.getByText(/Medicine batch registered: Cefixime 200mg \(Unit #15\)/i)).toBeVisible();

      const txCalls = await page.evaluate(() => (window as any).__txCalls);
      const sendTxCall = txCalls.find((c: any) => c.method === "eth_sendTransaction");
      expect(sendTxCall).toBeTruthy();
      const createSelector = ethers.id("createRootUnit(uint8,string,uint256,bytes32,uint256)").slice(0, 10);
      expect(sendTxCall.params[0].data.startsWith(createSelector)).toBe(true);

      const signCall = txCalls.find((c: any) => c.method === "eth_signTypedData_v4");
      expect(signCall).toBeTruthy();

      const issueCalls = issueSealStub.getCalls();
      expect(issueCalls.length).toBe(1);
      expect(issueCalls[0].body.unitId).toBe("15");
      expect(issueCalls[0].body.signature).toBeTruthy();

      errs.assertZeroErrors();
    });

    test("3.3 /admin connected as Admin renders Access & Role Management, #target-address, and #role-select", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.admin });

      await page.goto("/admin");
      await expect(page.getByRole("heading", { name: "Access & Role Management" })).toBeVisible();
      await expect(page.locator("#target-address")).toBeVisible();
      await expect(page.locator("#role-select")).toBeVisible();
      await expect(page.getByRole("button", { name: "Grant Manufacturer Role" })).toBeVisible();

      errs.assertZeroErrors();
    });

    test("3.4 /admin granting Manufacturer role submits addManufacturer transaction", async ({ page }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.admin });
      await patchMockWalletTxSignatureAndSpy(page, "__adminTxCalls");

      const newMfr = "0x2222222222222222222222222222222222222222";
      await page.goto("/admin");
      await page.locator("#target-address").fill(newMfr);
      await page.locator("#role-select").selectOption("manufacturer");
      await page.getByRole("button", { name: "Grant Manufacturer Role" }).click();

      await expect(page.getByText(`Manufacturer role granted to ${newMfr}.`)).toBeVisible();
      const calls = await page.evaluate(() => (window as any).__adminTxCalls);
      expect(calls.length).toBe(1);
      expect(calls[0].params[0].data.startsWith(ethers.id("addManufacturer(address)").slice(0, 10))).toBe(true);

      errs.assertZeroErrors();
    });

    test("3.5 /admin granting Handler role submits addHandler transaction", async ({ page }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.admin });
      await patchMockWalletTxSignatureAndSpy(page, "__adminTxCalls");

      const newHandler = "0x3333333333333333333333333333333333333333";
      await page.goto("/admin");
      await page.locator("#target-address").fill(newHandler);
      await page.locator("#role-select").selectOption("handler");
      await page.getByRole("button", { name: "Grant Handler Role" }).click();

      await expect(page.getByText(`Handler role granted to ${newHandler}.`)).toBeVisible();
      const calls = await page.evaluate(() => (window as any).__adminTxCalls);
      expect(calls.length).toBe(1);
      expect(calls[0].params[0].data.startsWith(ethers.id("addHandler(address)").slice(0, 10))).toBe(true);

      errs.assertZeroErrors();
    });
  });

  test.describe("E2E-F4: Custody Transfers & Approvals", () => {
    test("4.1 /transfers shows Pending Transfer Approvals for incoming Unit #9 with Accept, Reject, and Details", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/transfers");
      await expect(page.getByRole("heading", { name: /Pending Transfer Approvals \(1\)/ })).toBeVisible();
      await expect(page.getByText("Cold-Chain Insulin Glargine").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Reject", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Details", exact: true })).toBeVisible();

      errs.assertZeroErrors();
    });

    test("4.2 Clicking Accept on pending incoming Unit #9 submits acceptTransfer transaction", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await patchMockWalletTxSignatureAndSpy(page, "__transferTxCalls");

      await page.goto("/transfers");
      await page.getByRole("button", { name: "Accept", exact: true }).click();

      await expect(page.getByText("Custody transfer accepted. Medicine added to inventory.")).toBeVisible();
      const calls = await page.evaluate(() => (window as any).__transferTxCalls);
      expect(calls.length).toBe(1);
      expect(calls[0].params[0].data.startsWith(ethers.id("acceptTransfer(uint256)").slice(0, 10))).toBe(true);

      errs.assertZeroErrors();
    });

    test("4.3 TransferActionForm renders Transfer Custody or Dispense, #unit-select, #transfer-receiver, and #transfer-quantity", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });

      await page.goto("/transfers");
      await expect(page.getByRole("heading", { name: "Transfer Custody or Dispense" })).toBeVisible();
      await expect(page.locator("#unit-select")).toBeVisible();
      await expect(page.locator("#transfer-receiver")).toBeVisible();
      await expect(page.locator("#transfer-quantity")).toBeVisible();
      await expect(page.getByRole("button", { name: "Initiate Transfer" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Mark as Sold / Dispense" })).toBeVisible();

      errs.assertZeroErrors();
    });

    test("4.4 Submitting Initiate Transfer with valid authorized receiver address & quantity triggers initiatePartialTransferWithSerialHash transaction", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await patchMockWalletTxSignatureAndSpy(page, "__transferTxCalls");

      await page.goto("/transfers");
      await page.locator("#unit-select").selectOption("8");
      await page.locator("#transfer-receiver").fill(TEST_ACCOUNTS.manufacturer);
      await page.locator("#transfer-quantity").fill("5");
      await page.getByRole("button", { name: "Initiate Transfer" }).click();

      await expect(page.getByText(/Custody transfer initiated\. Awaiting receiver approval\./)).toBeVisible();
      const calls = await page.evaluate(() => (window as any).__transferTxCalls);
      expect(calls.length).toBe(1);
      expect(
        calls[0].params[0].data.startsWith(
          ethers.id("initiatePartialTransferWithSerialHash(uint256,address,uint256,bytes32)").slice(0, 10)
        )
      ).toBe(true);

      errs.assertZeroErrors();
    });

    test("4.5 Clicking Mark as Sold / Dispense on active owned unit submits dispense transaction and Custody Audit Trail & Activity renders events", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
      await patchMockWalletTxSignatureAndSpy(page, "__dispenseTxCalls");

      await page.goto("/transfers");
      await expect(page.getByRole("heading", { name: "Custody Audit Trail & Activity" })).toBeVisible();
      // Synthetic history includes pending Unit #9 & sold Unit #2 for pharmacy
      await expect(page.getByText("Dispensed / Sold").first()).toBeVisible();

      await page.locator("#unit-select").selectOption("8");
      await page.locator("#transfer-quantity").fill("2");
      await page.getByRole("button", { name: "Mark as Sold / Dispense" }).click();

      await expect(page.getByText("Medicine marked as sold / dispensed.")).toBeVisible();
      const calls = await page.evaluate(() => (window as any).__dispenseTxCalls);
      expect(calls.length).toBe(1);
      expect(
        calls[0].params[0].data.startsWith(ethers.id("sellQuantityWithSerialHash(uint256,uint256,bytes32)").slice(0, 10))
      ).toBe(true);

      errs.assertZeroErrors();
    });
  });
});
