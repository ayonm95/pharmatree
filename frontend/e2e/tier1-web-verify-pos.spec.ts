import { test, expect, type Page } from "@playwright/test";
import {
  TEST_ACCOUNTS,
  UNIT_ACTIVE_PARACETAMOL,
  UNIT_SOLD_AMOXICILLIN,
  UNIT_ACTIVE_IBUPROFEN,
  UNIT_ACTIVE_ATORVASTATIN,
  installMockWallet,
  installMockRpcRoutes,
  injectTenantKey,
  injectKnownSerials,
  stubPosVerify,
  stubPosSell,
  stubScan,
  buildPosVerifyResponse,
} from "./helpers/browserFixtures";
import type { MockUnitRecord } from "./helpers/httpServerHelper";

function attachErrorCollector(page: Page, opts: { ignoreHttpStatuses?: number[] } = {}) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (
        opts.ignoreHttpStatuses?.some((status) =>
          text.includes(`status of ${status}`)
        )
      ) {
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

test.describe("Tier 1 — Verify & POS Flows (E2E-F5..E2E-F7)", () => {
  test.describe("E2E-F5: Consumer Verification & GS1 Digital Link", () => {
    test("5.1 /verify?unitId=1&serial=... displays Verified Authentic Pharmaceutical - In Stock and 4-step journey", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(
        page,
        makePosVerifySpec(UNIT_ACTIVE_PARACETAMOL, {
          sealProvisioned: true,
          tamperSealStatus: "unverified",
        })
      );

      await page.goto(`/verify?unitId=1&serial=${UNIT_ACTIVE_PARACETAMOL.serial}`);
      await expect(page.getByRole("heading", { name: "Verified Authentic Pharmaceutical - In Stock" })).toBeVisible();
      await expect(page.getByText("Paracetamol 500mg")).toBeVisible();

      // 4-step journey cards
      await expect(page.getByText("1. Genesis Packaged")).toBeVisible();
      await expect(page.getByText("2. B2B Handshakes")).toBeVisible();
      await expect(page.getByText("3. Pharmacy POS")).toBeVisible();
      await expect(page.getByText("4. Patient Check")).toBeVisible();

      errs.assertZeroErrors();
    });

    test("5.2 Manual lookup form (Unit ID, Packaging Serial, Verify Unit) resolves and displays unit specifications & custody timeline", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(page, (ctx) => {
        const uid = Number(ctx.body?.unitId);
        const unit = uid === 8 ? UNIT_ACTIVE_IBUPROFEN : UNIT_ACTIVE_PARACETAMOL;
        return {
          status: 200,
          body: makePosVerifyBody(unit, { sealProvisioned: true, tamperSealStatus: "unverified" }),
        };
      });

      await page.goto("/verify");
      await page.getByPlaceholder("Unit ID (e.g. 1)").fill("8");
      await page.getByPlaceholder("Packaging Serial (optional)").fill(UNIT_ACTIVE_IBUPROFEN.serial!);
      await page.getByRole("button", { name: "Verify Unit" }).click();

      await expect(page.getByRole("heading", { name: "Verified Authentic Pharmaceutical - In Stock" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Batch Specifications" })).toBeVisible();
      await expect(page.getByText("Ibuprofen 400mg")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Chain of Custody Timeline" })).toBeVisible();

      errs.assertZeroErrors();
    });

    test("5.3 Sold unit (unitId=2) with #secret=... pre-fills scratch input and Verify Seal Code shows Seal Verified Genuine: Single-Use Dispensed Unit", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(page, (ctx) => {
        if (ctx.body?.scratchSecret === "SCRATCH123456") {
          return {
            status: 200,
            body: makePosVerifyBody(UNIT_SOLD_AMOXICILLIN, {
              sealProvisioned: true,
              tamperSealStatus: "verified",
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

      await page.goto(`/verify?unitId=2&serial=${UNIT_SOLD_AMOXICILLIN.serial}#secret=scratch123456`);

      const scratchInput = page.getByPlaceholder("Enter 12-char scratch seal code");
      await expect(scratchInput).toHaveValue("SCRATCH123456");

      await page.getByRole("button", { name: "Verify Seal Code" }).click();
      await expect(
        page.getByRole("heading", { name: /Seal Verified Genuine: Single-Use Dispensed Unit/i })
      ).toBeVisible();

      errs.assertZeroErrors();
    });

    test("5.4 Valid GS1 Digital Link /01/<gtin14>/10/<lot>/21/<serial> redirects to /verify?unitId=...&serial=...&gtin=...&lot=... with unit details loaded", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(
        page,
        makePosVerifySpec(UNIT_ACTIVE_ATORVASTATIN, {
          sealProvisioned: true,
          tamperSealStatus: "unverified",
        })
      );

      await page.goto(
        `/01/${UNIT_ACTIVE_ATORVASTATIN.gtin}/10/${UNIT_ACTIVE_ATORVASTATIN.lot}/21/${UNIT_ACTIVE_ATORVASTATIN.serial}`
      );
      await expect(page).toHaveURL(
        new RegExp(
          `/verify\\?unitId=14&serial=${UNIT_ACTIVE_ATORVASTATIN.serial}&gtin=${UNIT_ACTIVE_ATORVASTATIN.gtin}&lot=${UNIT_ACTIVE_ATORVASTATIN.lot}`
        )
      );
      await expect(page.getByText("Atorvastatin 20mg")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Verified Authentic Pharmaceutical - In Stock" })).toBeVisible();

      errs.assertZeroErrors();
    });

    test("5.5 Audio toggle button and AudioAlertBanner work cleanly on /verify", async ({ page }) => {
      const errs = attachErrorCollector(page);
      // Simulate strict browser autoplay policy where AudioContext starts suspended until user gesture
      await page.addInitScript(() => {
        class SuspendedMockAudioContext {
          state: AudioContextState = "suspended";
          currentTime = 0;
          destination = {};
          async resume() {
            // Keep suspended during initial mount check so AudioAlertBanner renders deterministically
          }
          createOscillator() {
            return {
              type: "sine",
              frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
              connect() {},
              start() {},
              stop() {},
            };
          }
          createGain() {
            return {
              gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} },
              connect() {},
            };
          }
        }
        Object.defineProperty(window, "AudioContext", {
          value: SuspendedMockAudioContext,
          writable: true,
          configurable: true,
        });
        Object.defineProperty(window, "webkitAudioContext", {
          value: SuspendedMockAudioContext,
          writable: true,
          configurable: true,
        });
      });
      await installMockRpcRoutes(page);
      await stubScan(page);
      await stubPosVerify(
        page,
        makePosVerifySpec(UNIT_ACTIVE_PARACETAMOL, { sealProvisioned: true, tamperSealStatus: "unverified" })
      );

      await page.goto(`/verify?unitId=1&serial=${UNIT_ACTIVE_PARACETAMOL.serial}`);

      const banner = page.getByTestId("audio-alert-banner");
      await expect(banner).toBeVisible();
      await banner.getByRole("button", { name: "Enable Audio Alerts" }).click();
      await expect(banner).toHaveCount(0);

      const muteBtn = page.getByRole("button", { name: "Audio ON - Mute audio cues" });
      await expect(muteBtn).toBeVisible();
      await muteBtn.click();

      const unmuteBtn = page.getByRole("button", { name: "Audio OFF - Unmute audio cues" });
      await expect(unmuteBtn).toBeVisible();
      await unmuteBtn.click();
      await expect(page.getByRole("button", { name: "Audio ON - Mute audio cues" })).toBeVisible();

      errs.assertZeroErrors();
    });
  });

  test.describe("E2E-F6: POS Inspection, Scanning & Safety Checklist", () => {
    test("6.1 /pos renders idle state Ready to Scan Medicine Packaging, Active Dispensary ID (Pharmacy default), and Mfr toggle", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);

      await page.goto("/pos");
      await expect(page.getByRole("heading", { name: "Ready to Scan Medicine Packaging" })).toBeVisible();
      await expect(page.getByText("Active Dispensary ID")).toBeVisible();
      await expect(page.getByText("0xe88a…540B")).toBeVisible();

      await page.getByRole("button", { name: "Mfr", exact: true }).click();
      await expect(page.getByText("0x6537…1537")).toBeVisible();

      await page.getByRole("button", { name: "Pharmacy", exact: true }).click();
      await expect(page.getByText("0xe88a…540B")).toBeVisible();

      errs.assertZeroErrors();
    });

    test("6.2 Entering active unit ID + Inspect populates pos-presale-card, 5-tier checklist, and tenant quota badge", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const card = page.getByTestId("pos-presale-card");
      await expect(card).toBeVisible();
      await expect(page.getByTestId("presale-drug")).toContainText("Ibuprofen 400mg");
      await expect(page.getByTestId("presale-seal-state")).toContainText("Seal Intact");
      await expect(page.getByTestId("presale-qty")).toContainText("20 / 20 units");
      await expect(page.getByTestId("presale-lot")).toContainText("LOT-0008");
      await expect(page.getByTestId("presale-expiry")).toBeVisible();

      await expect(page.getByText("Tier 1: On-Chain Genesis Registration")).toBeVisible();
      await expect(page.getByText("✓ Valid Unit ID")).toBeVisible();
      await expect(page.getByText("✓ Unsold & Active")).toBeVisible();
      await expect(page.getByText("✓ Authorized Dispensary Stock")).toBeVisible();
      await expect(page.getByText("✓ Verified Transit Handshake")).toBeVisible();
      await expect(page.getByText("Tenant: e2e-tenant-primary (999 tx left)")).toBeVisible();

      errs.assertZeroErrors();
    });

    test("6.3 Quantity controls (Decrease, Increase, 1 Unit, 10 Units, Full Pack) update Dispense quantity and confirm button label", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const qtyInput = page.getByRole("spinbutton", { name: "Dispense quantity" });
      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(qtyInput).toHaveValue("20");
      await expect(confirmBtn).toContainText("Confirm & Mark 20 Unit(s) as Sold (Gasless)");

      await page.getByRole("button", { name: "Dispense 1 unit" }).click();
      await expect(qtyInput).toHaveValue("1");
      await expect(confirmBtn).toContainText("Confirm & Mark 1 Unit(s) as Sold (Gasless)");

      await page.getByRole("button", { name: "Increase dispense quantity" }).click();
      await expect(qtyInput).toHaveValue("2");

      await page.getByRole("button", { name: "Decrease dispense quantity" }).click();
      await expect(qtyInput).toHaveValue("1");

      await page.getByRole("button", { name: "Dispense 10 units" }).click();
      await expect(qtyInput).toHaveValue("10");
      await expect(confirmBtn).toContainText("Confirm & Mark 10 Unit(s) as Sold (Gasless)");

      await page.getByRole("button", { name: "Dispense full pack of 20 units" }).click();
      await expect(qtyInput).toHaveValue("20");
      await expect(confirmBtn).toContainText("Confirm & Mark 20 Unit(s) as Sold (Gasless)");

      errs.assertZeroErrors();
    });

    test("6.4 Collapsible Tier 5 Tamper Scratch Seal verifies scratch code via Verify Code", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, (ctx) => {
        if (ctx.body?.scratchSecret === "GOODSEAL99") {
          return {
            status: 200,
            body: makePosVerifyBody(UNIT_ACTIVE_IBUPROFEN, {
              tamperSealStatus: "verified",
              tamperSealMessage: "Seal verified authentic",
            }),
          };
        }
        return {
          status: 200,
          body: makePosVerifyBody(UNIT_ACTIVE_IBUPROFEN, { tamperSealStatus: "unverified" }),
        };
      });

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      await page.getByText("Tier 5: Tamper Scratch Seal (Optional Inspection)").click();
      await page.getByPlaceholder(/Enter 12-char scratch seal secret/i).fill("GOODSEAL99");
      await page.getByRole("button", { name: "Verify Code" }).click();

      await expect(page.getByText("✓ Cryptographically Verified")).toBeVisible();
      await expect(page.getByTestId("presale-seal-state")).toContainText("Seal Verified Authentic");

      errs.assertZeroErrors();
    });

    test("6.5 Scanning a GS1 element string / query payload parses unitId & serial and updates Shift Scan Activity Log", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      const verifyStub = await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_ATORVASTATIN));

      await page.goto("/pos");
      const gs1String = `(01)${UNIT_ACTIVE_ATORVASTATIN.gtin}(10)${UNIT_ACTIVE_ATORVASTATIN.lot}\x1d(21)${UNIT_ACTIVE_ATORVASTATIN.serial}`;
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill(gs1String);
      await page.getByRole("button", { name: "Inspect" }).click();

      await expect(page.getByTestId("pos-presale-card")).toBeVisible();
      await expect(page.getByTestId("presale-drug")).toContainText("Atorvastatin 20mg");
      await expect(page.getByText("1 event(s) recorded")).toBeVisible();
      await expect(page.getByText("Stock Active: 40 units")).toBeVisible();

      const calls = verifyStub.getCalls();
      expect(calls.length).toBe(1);
      expect(calls[0].body.gtin).toBe(UNIT_ACTIVE_ATORVASTATIN.gtin);
      expect(calls[0].body.lot).toBe(UNIT_ACTIVE_ATORVASTATIN.lot);
      expect(calls[0].body.serial).toBe(UNIT_ACTIVE_ATORVASTATIN.serial);

      errs.assertZeroErrors();
    });
  });

  test.describe("E2E-F7: POS Dispensing State Machine Happy Paths", () => {
    test("7.1 Confirm button obeys 400ms safety delay (Verifying Dispense Safety -> Confirm & Mark)", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toContainText("Verifying Dispense Safety (400ms delay)...");
      await expect(confirmBtn).toBeDisabled();

      await expect(confirmBtn).toBeEnabled({ timeout: 2000 });
      await expect(confirmBtn).toContainText("Confirm & Mark 20 Unit(s) as Sold (Gasless)");

      errs.assertZeroErrors();
    });

    test("7.2 Full-pack 200 sale transitions modal to Transaction Confirmed, shows Sepolia Tx Hash, and keeps pos-dispense-receipt visible after Done", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      const txHash = `0x${"c".repeat(64)}`;
      await stubPosSell(page, {
        status: 200,
        body: {
          success: true,
          txHash,
          dispensedQuantity: 20,
          remainingQuantity: 0,
          soldUnitId: 8,
          isFractional: false,
        },
      });

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
      await expect(dialog.getByText("Sepolia Tx Hash")).toBeVisible();
      await expect(dialog.getByText("0xcccc…cccc")).toBeVisible();

      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toHaveCount(0);

      // Receipt MUST remain visible on full-pack sale even though remaining qty is 0 / Sold!
      const receipt = page.getByTestId("pos-dispense-receipt");
      await expect(receipt).toBeVisible();
      await expect(receipt).toContainText("Successfully sold 20 unit(s). Remaining stock: 0.");
      await expect(receipt.getByRole("link", { name: /View Sepolia Etherscan Receipt/i })).toHaveAttribute(
        "href",
        `https://sepolia.etherscan.io/tx/${txHash}`
      );
      await expect(receipt.getByRole("link", { name: /View Patient QR Label \(#8\)/i })).toBeVisible();
      await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);

      errs.assertZeroErrors();
    });

    test("7.3 Fractional 200 sale updates receipt with dispensed & remaining quantities and child sold unit ID", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      const txHash = `0x${"d".repeat(64)}`;
      await stubPosSell(page, {
        status: 200,
        body: {
          success: true,
          txHash,
          dispensedQuantity: 5,
          remainingQuantity: 15,
          soldUnitId: 99,
          isFractional: true,
          childSerial: "CHILDSERIAL99",
        },
      });

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      await page.getByRole("spinbutton", { name: "Dispense quantity" }).fill("5");
      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
      await dialog.getByRole("button", { name: "Done" }).click();

      const receipt = page.getByTestId("pos-dispense-receipt");
      await expect(receipt).toBeVisible();
      await expect(receipt).toContainText("Dispensed portion: 5 unit(s) (Child Unit #99). Remaining parent stock: 15 units.");
      await expect(receipt.getByRole("link", { name: /View Patient QR Label \(#99\)/i })).toHaveAttribute(
        "href",
        /\/verify\?unitId=99&serial=CHILDSERIAL99/
      );

      errs.assertZeroErrors();
    });

    test("7.4 Ctrl+Enter (when focus is outside INPUT/TEXTAREA) triggers sale cleanly", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      const sellStub = await stubPosSell(page, {
        status: 200,
        body: {
          success: true,
          txHash: `0x${"e".repeat(64)}`,
          dispensedQuantity: 20,
          remainingQuantity: 0,
          soldUnitId: 8,
          isFractional: false,
        },
      });

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled();

      // Move focus away from inputs onto pre-sale card text
      await page.getByTestId("presale-drug").click();
      await page.keyboard.press("Control+Enter");

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
      expect(sellStub.getCalls().length).toBe(1);

      errs.assertZeroErrors();
    });

    test("7.5 409 transient contention followed by 200 retries automatically with the same Idempotency-Key and succeeds", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page, { ignoreHttpStatuses: [409] });
      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
      await stubPosVerify(page, makePosVerifySpec(UNIT_ACTIVE_IBUPROFEN));

      const sellStub = await stubPosSell(page, [
        {
          status: 409,
          headers: { "Retry-After": "0.1" },
          body: { error: "CONCURRENT_LOCK", message: "Relayer busy, retry shortly" },
        },
        {
          status: 200,
          body: {
            success: true,
            txHash: `0x${"f".repeat(64)}`,
            dispensedQuantity: 20,
            remainingQuantity: 0,
            soldUnitId: 8,
            isFractional: false,
          },
        },
      ]);

      await page.goto("/pos");
      await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
      await page.getByRole("button", { name: "Inspect" }).click();

      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();

      const calls = sellStub.getCalls();
      expect(calls.length).toBe(2);
      expect(calls[0].headers["idempotency-key"]).toBeTruthy();
      expect(calls[0].headers["idempotency-key"]).toBe(calls[1].headers["idempotency-key"]);

      errs.assertZeroErrors();
    });
  });
});
