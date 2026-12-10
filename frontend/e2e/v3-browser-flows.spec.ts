import { test, expect, type Page, type Route } from "@playwright/test";
import { ethers } from "ethers";
import {
  TEST_ACCOUNTS,
  injectTenantKey,
  installMockRpcRoutes,
} from "./helpers/browserFixtures";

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
      if (text.includes("Failed to load resource: net::ERR_FAILED")) {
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

/**
 * Simulates a USB/Bluetooth hardware barcode scanner wedge firing rapid
 * keystrokes (< 60ms interval) terminated by Enter while focus is outside inputs.
 */
async function simulateScannerWedge(page: Page, payload: string) {
  await page.locator("main").first().waitFor({ state: "visible" });
  await page.locator("main").first().click({ position: { x: 4, y: 4 } });
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el && typeof el.blur === "function") el.blur();
    window.focus();
  });
  await page.keyboard.type(payload, { delay: 0 });
  await page.keyboard.press("Enter");
}

function makeUnitHash(seed: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(seed)).toLowerCase();
}

interface MockV3World {
  boxes: Map<
    string,
    {
      boxId: string;
      sscc: string | null;
      batchId: number;
      ownerAddress: string;
      intendedReceiver: string | null;
      status: "OPEN" | "SEALED" | "SHIPPED" | "RECEIVED" | "CLOSED";
      members: string[];
      recalled: boolean;
    }
  >;
  units: Map<
    string,
    {
      unitHash: string;
      batchId: number;
      owner: string;
      boxId: string | null;
      status: 1 | 2 | 3; // 1=Active, 2=Sold, 3=Quarantined
      batchRecalled: boolean;
      expiry: number;
      lot: string;
      gtin: string;
      serial: string;
    }
  >;
  sessions: Map<
    string,
    {
      sessionId: string;
      boxId: string;
      receiverAddress: string;
      mode: "VERIFIED" | "SAMPLED" | "ACCEPT_ALL";
      sampledTargets: string[];
      scannedUnits: string[];
      expectedCount: number;
      status: "OPEN" | "COMPLETED";
    }
  >;
  history: Map<
    string,
    Array<{
      eventName: string;
      txHash: string;
      blockNumber: number;
      logIndex: number;
      batchId: number;
      boxId: string | null;
      actorAddress: string;
      targetAddress: string | null;
      createdAt: string;
    }>
  >;
}

function createMockV3World(): MockV3World {
  const futureExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;
  const gtin = "00300123456785";
  const lot1 = "LOT-V3-PACK-01";
  const lot2 = "LOT-V3-WRONG-02";

  const units = new Map<string, MockV3World["units"] extends Map<string, infer V> ? V : never>();
  const history = new Map<string, MockV3World["history"] extends Map<string, infer V> ? V : never>();

  // 10 units in Batch #1 owned by manufacturer
  for (let i = 1; i <= 10; i++) {
    const serial = `V3SERIALPACK${String(i).padStart(8, "0")}`;
    const coder = ethers.AbiCoder.defaultAbiCoder();
    const unitHash = ethers
      .keccak256(coder.encode(["string", "string", "string", "string"], ["PT1", gtin, lot1, serial]))
      .toLowerCase();
    units.set(unitHash, {
      unitHash,
      batchId: 1,
      owner: TEST_ACCOUNTS.manufacturer.toLowerCase(),
      boxId: null,
      status: 1,
      batchRecalled: false,
      expiry: futureExpiry,
      lot: lot1,
      gtin,
      serial,
    });
    history.set(unitHash, [
      {
        eventName: "UnitsRegistered",
        txHash: `0x${"1".repeat(64)}`,
        blockNumber: 100,
        logIndex: i,
        batchId: 1,
        boxId: null,
        actorAddress: TEST_ACCOUNTS.manufacturer.toLowerCase(),
        targetAddress: null,
        createdAt: new Date().toISOString(),
      },
    ]);
  }

  // Wrong-lot unit (Batch #2)
  const wrongLotHash = makeUnitHash("wrong-lot-unit-batch-2");
  units.set(wrongLotHash, {
    unitHash: wrongLotHash,
    batchId: 2,
    owner: TEST_ACCOUNTS.manufacturer.toLowerCase(),
    boxId: null,
    status: 1,
    batchRecalled: false,
    expiry: futureExpiry,
    lot: lot2,
    gtin,
    serial: "V3WRONGLOT00000001",
  });

  // Already-boxed unit (Batch #1 inside Box #999999 OPEN)
  const alreadyBoxedHash = makeUnitHash("already-boxed-unit-999999");
  units.set(alreadyBoxedHash, {
    unitHash: alreadyBoxedHash,
    batchId: 1,
    owner: TEST_ACCOUNTS.manufacturer.toLowerCase(),
    boxId: "999999",
    status: 1,
    batchRecalled: false,
    expiry: futureExpiry,
    lot: lot1,
    gtin,
    serial: "V3BOXEDALREADY0001",
  });

  const boxes = new Map<string, MockV3World["boxes"] extends Map<string, infer V> ? V : never>();
  boxes.set("999999", {
    boxId: "999999",
    sscc: "006141410000999999",
    batchId: 1,
    ownerAddress: TEST_ACCOUNTS.manufacturer.toLowerCase(),
    intendedReceiver: null,
    status: "SEALED",
    members: [alreadyBoxedHash],
    recalled: false,
  });

  return {
    boxes,
    units,
    sessions: new Map(),
    history,
  };
}

async function installV3ApiMock(page: Page, world: MockV3World) {
  await page.route("**/api/v3/**", async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();
    const json = (status: number, body: unknown) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });

    let body: any = {};
    try {
      body = req.postDataJSON() ?? {};
    } catch {
      body = {};
    }

    // 1. POST /api/v3/pos/verify
    if (pathname === "/api/v3/pos/verify" && method === "POST") {
      let uh = typeof body.unitHash === "string" ? body.unitHash.trim().toLowerCase() : "";
      if (!uh && body.gtin && body.lot && body.serial) {
        const coder = ethers.AbiCoder.defaultAbiCoder();
        uh = ethers
          .keccak256(
            coder.encode(
              ["string", "string", "string", "string"],
              ["PT1", body.gtin, body.lot, body.serial.toUpperCase().replace(/[\s-]+/g, "")]
            )
          )
          .toLowerCase();
      }
      const u = world.units.get(uh);
      if (!u) {
        return json(404, {
          authentic: false,
          canDispense: false,
          dispensable: false,
          reason: "UNIT_NOT_FOUND",
          blockReason: "UNIT_NOT_FOUND",
          message: "Unit details could not be retrieved for the specified identifier or serial.",
        });
      }

      const box = u.boxId ? world.boxes.get(u.boxId) ?? null : null;
      const effectiveOwner = box ? box.ownerAddress : u.owner;
      const boxStatus = box ? box.status : null;
      const isSold = u.status === 2;
      const isQuarantined = u.status === 3;
      const boxAllows = !box || box.status === "RECEIVED";
      const vendorLower = typeof body.vendorAddress === "string" ? body.vendorAddress.toLowerCase() : "";
      const diversionDetected = Boolean(vendorLower && effectiveOwner !== vendorLower);

      let blockReason: string | null = null;
      let dispensable = true;
      let authentic = true;
      let message = "Unit verified authentic on-chain.";
      if (isSold) {
        authentic = false;
        dispensable = false;
        blockReason = "ALREADY_SOLD_REPLAY";
        message = "This unit was ALREADY SOLD on-chain.";
      } else if (isQuarantined) {
        authentic = false;
        dispensable = false;
        blockReason = "REJECTED_QUARANTINE";
        message = "This unit is quarantined on-chain.";
      } else if (!boxAllows) {
        dispensable = false;
        blockReason = boxStatus === "SHIPPED" ? "IN_TRANSIT_PENDING_ACCEPTANCE" : boxStatus === "CLOSED" ? "BOX_CLOSED" : "BOX_NOT_RECEIVED";
        message = `Unit is inside a ${boxStatus} box and cannot be sold until Received.`;
      } else if (diversionDetected) {
        dispensable = false;
        blockReason = "CUSTODY_DIVERSION";
        message = "Effective owner mismatch.";
      }

      return json(isSold || isQuarantined ? 400 : 200, {
        authentic,
        canDispense: dispensable,
        dispensable,
        unitHash: uh,
        effectiveOwner,
        boxId: u.boxId,
        boxStatus,
        blockReason,
        reason: blockReason,
        message,
        tiers: {
          tier1_registered: true,
          tier2_unsold: !isSold,
          tier3_custodyMatch: !diversionDetected,
          tier4_integrity: !isQuarantined && !u.batchRecalled,
          tier5_tamperValid: body.scratchSecret === "GOODSEAL9999",
        },
        diversionDetected,
        packagingSerialVerified: true,
        tamperSealStatus: body.scratchSecret === "GOODSEAL9999" ? "verified" : "unverified",
        sealProvisioned: true,
        unit: {
          unitHash: uh,
          batchId: u.batchId,
          owner: u.owner,
          effectiveOwner,
          boxId: u.boxId,
          status: u.status,
          statusName: u.status === 2 ? "SOLD" : u.status === 3 ? "QUARANTINED" : "ACTIVE",
          batchRecalled: u.batchRecalled,
          expiry: u.expiry,
        },
        box: box
          ? {
              boxId: box.boxId,
              owner: box.ownerAddress,
              intendedReceiver: box.intendedReceiver,
              status: box.status,
              memberCount: box.members.length,
              batchId: box.batchId,
            }
          : null,
      });
    }

    // 2. POST /api/v3/pos/sell
    if (pathname === "/api/v3/pos/sell" && method === "POST") {
      if (!body.forwardRequest && body.useManagedSigner !== true) {
        return json(400, {
          success: false,
          outcome: "not_executed",
          error: "CUSTODY_MISMATCH_REQUIRES_SIGNATURE",
          requiresClientSigning: true,
          message:
            "Actor differs from relayer; provide a signed EIP-712 forwardRequest or set useManagedSigner: true.",
        });
      }
      const uh = String(body.unitHash || "").toLowerCase();
      const u = world.units.get(uh);
      if (!u) return json(404, { success: false, outcome: "not_executed", error: "UNIT_NOT_FOUND" });
      if (u.status === 2) return json(400, { success: false, outcome: "not_executed", error: "ALREADY_SOLD" });
      if (u.boxId) {
        const bx = world.boxes.get(u.boxId);
        if (bx && bx.status !== "RECEIVED") {
          return json(400, { success: false, outcome: "not_executed", error: "BOX_NOT_RECEIVED" });
        }
        if (bx) {
          bx.members = bx.members.filter((m) => m !== uh);
        }
        u.boxId = null;
      }
      u.status = 2;
      const txHash = `0x${"a".repeat(64)}`;
      const hist = world.history.get(uh) || [];
      hist.push({
        eventName: "UnitSold",
        txHash,
        blockNumber: 120,
        logIndex: 0,
        batchId: u.batchId,
        boxId: null,
        actorAddress: String(body.vendorAddress || u.owner).toLowerCase(),
        targetAddress: null,
        createdAt: new Date().toISOString(),
      });
      world.history.set(uh, hist);
      return json(200, { success: true, txHash, unitHash: uh, batchId: u.batchId });
    }

    // 3. GET /api/v3/units/:unitHash/history
    const histMatch = pathname.match(/^\/api\/v3\/units\/([^/]+)\/history$/);
    if (histMatch && method === "GET") {
      const uh = decodeURIComponent(histMatch[1]).toLowerCase();
      const u = world.units.get(uh);
      if (!u) return json(404, { success: false, error: "UNIT_NOT_FOUND" });
      return json(200, {
        success: true,
        unitHash: uh,
        unit: u,
        history: world.history.get(uh) || [],
      });
    }

    // 4. GET /api/v3/boxes & POST /api/v3/boxes
    if (pathname === "/api/v3/boxes" && method === "GET") {
      const statusFilter = url.searchParams.get("status")?.toUpperCase();
      let list = Array.from(world.boxes.values()).map((b) => ({
        boxId: b.boxId,
        sscc: b.sscc,
        batchId: b.batchId,
        ownerAddress: b.ownerAddress,
        intendedReceiver: b.intendedReceiver,
        status: b.status,
        memberCount: b.members.length,
        recalled: b.recalled,
      }));
      if (statusFilter) {
        list = list.filter((b) => b.status === statusFilter);
      }
      return json(200, { success: true, boxes: list });
    }

    if (pathname === "/api/v3/boxes" && method === "POST") {
      const boxId = String(body.boxId);
      const actor = String(body.actorAddress || TEST_ACCOUNTS.manufacturer).toLowerCase();
      world.boxes.set(boxId, {
        boxId,
        sscc: body.sscc || null,
        batchId: 0,
        ownerAddress: actor,
        intendedReceiver: null,
        status: "OPEN",
        members: [],
        recalled: false,
      });
      return json(200, {
        success: true,
        boxId,
        sscc: body.sscc || null,
        owner: actor,
        txHash: `0x${"b".repeat(64)}`,
      });
    }

    // 5. GET /api/v3/boxes/:boxId (public box status, NO member list)
    const boxGetMatch = pathname.match(/^\/api\/v3\/boxes\/([^/]+)$/);
    if (boxGetMatch && method === "GET") {
      const rawId = decodeURIComponent(boxGetMatch[1]);
      const bx =
        world.boxes.get(rawId) ||
        Array.from(world.boxes.values()).find((b) => b.sscc === rawId);
      if (!bx) {
        return json(404, { success: false, error: "BOX_NOT_FOUND", message: "Box not found." });
      }
      return json(200, {
        success: true,
        boxId: bx.boxId,
        sscc: bx.sscc,
        status: bx.status,
        memberCount: bx.members.length,
        batchId: bx.batchId,
        owner: bx.ownerAddress,
        intendedReceiver: bx.intendedReceiver,
        recalled: bx.recalled,
      });
    }

    // 6. Box mutations: add-units, seal, ship
    const boxActionMatch = pathname.match(/^\/api\/v3\/boxes\/([^/]+)\/(add-units|seal|ship|cancel-shipment)$/);
    if (boxActionMatch && method === "POST") {
      const boxId = decodeURIComponent(boxActionMatch[1]);
      const action = boxActionMatch[2];
      const bx = world.boxes.get(boxId);
      if (!bx) return json(404, { success: false, outcome: "not_executed", error: "BOX_NOT_FOUND" });

      if (action === "add-units") {
        const list: string[] = Array.isArray(body.unitHashes) ? body.unitHashes : [];
        for (const rawUh of list) {
          const uh = rawUh.toLowerCase();
          const u = world.units.get(uh);
          if (!u) return json(404, { success: false, outcome: "not_executed", error: "UNIT_NOT_FOUND" });
          if (u.boxId) return json(409, { success: false, outcome: "not_executed", error: "UNIT_ALREADY_BOXED" });
          if (bx.batchId === 0) bx.batchId = u.batchId;
          u.boxId = boxId;
          bx.members.push(uh);
          const hist = world.history.get(uh) || [];
          hist.push({
            eventName: "UnitsAdded",
            txHash: `0x${"c".repeat(64)}`,
            blockNumber: 105,
            logIndex: bx.members.length,
            batchId: u.batchId,
            boxId,
            actorAddress: bx.ownerAddress,
            targetAddress: null,
            createdAt: new Date().toISOString(),
          });
          world.history.set(uh, hist);
        }
        return json(200, { success: true, boxId, memberCount: bx.members.length, txHash: `0x${"c".repeat(64)}` });
      }

      if (action === "seal") {
        bx.status = "SEALED";
        return json(200, { success: true, boxId, status: "SEALED", txHash: `0x${"d".repeat(64)}` });
      }

      if (action === "ship") {
        const receiver = String(body.receiverAddress).toLowerCase();
        bx.status = "SHIPPED";
        bx.intendedReceiver = receiver;
        for (const uh of bx.members) {
          const hist = world.history.get(uh) || [];
          hist.push({
            eventName: "BoxShipped",
            txHash: `0x${"e".repeat(64)}`,
            blockNumber: 110,
            logIndex: 0,
            batchId: bx.batchId,
            boxId,
            actorAddress: bx.ownerAddress,
            targetAddress: receiver,
            createdAt: new Date().toISOString(),
          });
          world.history.set(uh, hist);
        }
        return json(200, { success: true, boxId, status: "SHIPPED", receiver, txHash: `0x${"e".repeat(64)}` });
      }

      if (action === "cancel-shipment") {
        bx.status = "SEALED";
        bx.intendedReceiver = null;
        return json(200, { success: true, boxId, restoredStatus: "SEALED", txHash: `0x${"f".repeat(64)}` });
      }
    }

    // 7. Receive sessions
    if (pathname === "/api/v3/receive/sessions" && method === "POST") {
      const boxId = String(body.boxId);
      const bx = world.boxes.get(boxId);
      if (!bx) return json(404, { success: false, error: "BOX_NOT_FOUND" });
      const sessionId = `sess-${Date.now()}`;
      const session = {
        sessionId,
        boxId,
        receiverAddress: String(body.receiverAddress || TEST_ACCOUNTS.pharmacy).toLowerCase(),
        mode: (body.mode || "VERIFIED") as "VERIFIED" | "SAMPLED" | "ACCEPT_ALL",
        sampledTargets: [],
        scannedUnits: [],
        expectedCount: bx.members.length,
        status: "OPEN" as const,
      };
      world.sessions.set(sessionId, session);
      return json(200, { success: true, session });
    }

    const sessGetMatch = pathname.match(/^\/api\/v3\/receive\/sessions\/([^/]+)$/);
    if (sessGetMatch && method === "GET") {
      const session = world.sessions.get(decodeURIComponent(sessGetMatch[1]));
      if (!session) return json(404, { success: false, error: "SESSION_NOT_FOUND" });
      const bx = world.boxes.get(session.boxId)!;
      const missingUnits = bx.members.filter((m) => !session.scannedUnits.includes(m));
      return json(200, {
        success: true,
        session,
        missingUnits,
        sampledRemaining: [],
      });
    }

    const sessActionMatch = pathname.match(/^\/api\/v3\/receive\/sessions\/([^/]+)\/(scan|finish)$/);
    if (sessActionMatch && method === "POST") {
      const sessionId = decodeURIComponent(sessActionMatch[1]);
      const action = sessActionMatch[2];
      const session = world.sessions.get(sessionId);
      if (!session) return json(404, { success: false, error: "SESSION_NOT_FOUND" });
      const bx = world.boxes.get(session.boxId)!;

      if (action === "scan") {
        let uh = typeof body.unitHash === "string" ? body.unitHash.toLowerCase() : "";
        if (!uh && body.gtin && body.lot && body.serial) {
          const coder = ethers.AbiCoder.defaultAbiCoder();
          uh = ethers
            .keccak256(
              coder.encode(
                ["string", "string", "string", "string"],
                ["PT1", body.gtin, body.lot, body.serial.toUpperCase().replace(/[\s-]+/g, "")]
              )
            )
            .toLowerCase();
        }
        if (!bx.members.includes(uh)) {
          return json(400, {
            success: false,
            matched: false,
            alert: true,
            reason: "NON_MEMBER_SWAPPED_UNIT",
            message: "Scanned unit is NOT an active member of this box!",
          });
        }
        if (!session.scannedUnits.includes(uh)) {
          session.scannedUnits.push(uh);
        }
        return json(200, {
          success: true,
          matched: true,
          unitHash: uh,
          scannedCount: session.scannedUnits.length,
          expectedCount: session.expectedCount,
          session,
        });
      }

      if (action === "finish") {
        if (!body.signature && body.useManagedSigner !== true) {
          return json(400, {
            success: false,
            outcome: "not_executed",
            error: "RECEIVER_SIGNATURE_REQUIRED",
            message:
              "Receiver EIP-712 signature is required when useManagedSigner is not enabled.",
          });
        }
        const exceptionUnits =
          session.mode === "VERIFIED"
            ? bx.members.filter((m) => !session.scannedUnits.includes(m))
            : [];
        const prevOwner = bx.ownerAddress;
        for (const exUh of exceptionUnits) {
          const u = world.units.get(exUh);
          if (u) {
            u.boxId = null;
            u.owner = prevOwner;
            u.status = 3; // Quarantined
          }
          bx.members = bx.members.filter((m) => m !== exUh);
        }
        bx.ownerAddress = session.receiverAddress;
        bx.intendedReceiver = null;
        bx.status = bx.members.length === 0 ? "CLOSED" : "RECEIVED";
        session.status = "COMPLETED";

        for (const uh of bx.members) {
          const hist = world.history.get(uh) || [];
          hist.push({
            eventName: "BoxReceived",
            txHash: `0x${"f".repeat(64)}`,
            blockNumber: 115,
            logIndex: 0,
            batchId: bx.batchId,
            boxId: bx.boxId,
            actorAddress: prevOwner,
            targetAddress: bx.ownerAddress,
            createdAt: new Date().toISOString(),
          });
          world.history.set(uh, hist);
        }

        return json(200, {
          success: true,
          boxId: bx.boxId,
          acceptedCount: bx.members.length,
          exceptionUnits,
          boxClosed: bx.status === "CLOSED",
          txHash: `0x${"f".repeat(64)}`,
        });
      }
    }

    return json(404, { success: false, error: "UNHANDLED_MOCK_V3_ROUTE", pathname });
  });
}

test.describe("Milestone M4: PharmaTree v3 Browser Flows & No-False-Success Injection", () => {
  test("Full keystroke-simulated scanner flow: Pack 10 (with duplicate/wrong-lot/already-boxed alarms) -> Seal & Label -> Ship -> Receive Verified (9 + 1 exception) -> Sell 1 on /pos?v3=1 -> Verify Sold Warning", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page, { ignoreHttpStatuses: [400, 404, 409] });
    const world = createMockV3World();
    await installMockRpcRoutes(page);
    await injectTenantKey(page);
    await installV3ApiMock(page, world);

    const batch1Units = Array.from(world.units.values()).filter((u) => u.batchId === 1 && !u.boxId);
    expect(batch1Units.length).toBe(10);
    const wrongLotUnit = Array.from(world.units.values()).find((u) => u.batchId === 2)!;
    const alreadyBoxedUnit = Array.from(world.units.values()).find((u) => u.boxId === "999999")!;

    // -------------------------------------------------------------------------
    // 1. /pack: Create box, scan 10 units via keystroke scanner wedge, test alarms, seal & print label
    // -------------------------------------------------------------------------
    await page.goto("/pack");
    await page.getByTestId("pack-create-box-btn").click();
    const boxIdText = await page.getByTestId("pack-active-box-id").innerText();
    const createdBoxId = boxIdText.replace(/^#/, "").trim();
    expect(createdBoxId).toMatch(/^\d+$/);
    await expect(page.getByTestId("pack-box-status")).toHaveText("OPEN");
    await expect(page.getByTestId("pack-counter")).toHaveText("0 of 10");

    // Scan unit #1 via keystroke scanner wedge using GS1 Digital Link
    const firstUnitLink = `https://pharmatree.io/01/${batch1Units[0].gtin}/10/${batch1Units[0].lot}/21/${batch1Units[0].serial}?17=281231`;
    await simulateScannerWedge(page, firstUnitLink);
    await expect(page.getByTestId("pack-counter")).toHaveText("1 of 10");
    await expect(page.getByTestId("pack-lot-lock")).toContainText("Batch #1");

    // Duplicate scan after 1200ms hardware debounce window triggers DUPLICATE_UNIT alarm
    await page.waitForTimeout(1250);
    await simulateScannerWedge(page, firstUnitLink);
    await expect(page.getByTestId("pack-alarm-banner")).toContainText("DUPLICATE_UNIT");

    // Wrong-lot scan triggers WRONG_LOT alarm
    await page.waitForTimeout(280);
    await simulateScannerWedge(page, wrongLotUnit.unitHash);
    await expect(page.getByTestId("pack-alarm-banner")).toContainText("WRONG_LOT");

    // Already-boxed scan triggers UNIT_ALREADY_BOXED alarm
    await page.waitForTimeout(280);
    await simulateScannerWedge(page, alreadyBoxedUnit.unitHash);
    await expect(page.getByTestId("pack-alarm-banner")).toContainText("UNIT_ALREADY_BOXED");

    // Scan remaining 9 units (2..10)
    for (let i = 1; i < 10; i++) {
      await page.waitForTimeout(280);
      await simulateScannerWedge(page, batch1Units[i].unitHash);
      await expect(page.getByTestId("pack-counter")).toHaveText(`${i + 1} of 10`);
    }

    // Seal & Print Box Label
    await page.getByTestId("pack-seal-btn").click();
    const labelPrint = page.getByTestId("box-label-print");
    await expect(labelPrint).toBeVisible();
    await expect(page.getByTestId("box-label-count")).toHaveText("10");
    await expect(page.getByTestId("box-label-sscc")).toContainText("(00)");
    await expect(labelPrint.locator(`img[alt="Box QR code for ${createdBoxId}"]`)).toBeVisible();
    await expect(labelPrint.locator('img[alt^="GS1 DataMatrix for SSCC"]')).toBeVisible();
    await expect(labelPrint.locator('img[alt^="GS1-128 SSCC Barcode"]')).toBeVisible();

    // -------------------------------------------------------------------------
    // 2. /ship: Select sealed box, confirm count, ship to Pharmacy receiver
    // -------------------------------------------------------------------------
    await page.goto("/ship");
    await page.getByTestId("ship-box-lookup-input").fill(createdBoxId);
    await page.getByTestId("ship-box-lookup-btn").click();
    await expect(page.getByTestId("ship-box-status")).toHaveText("SEALED");
    await page.getByTestId("ship-confirm-count-checkbox").check();
    await page.getByTestId("ship-submit-btn").click();
    await expect(page.getByTestId("ship-confirmed-banner")).toContainText(`Box #${createdBoxId} Shipped!`);

    // -------------------------------------------------------------------------
    // 3. /receive: Load Box QR, start VERIFIED session, scan 9 units, finish with 1 missing exception
    // -------------------------------------------------------------------------
    await page.goto("/receive");
    await page.getByTestId("receive-box-input").fill(`https://pharmatree.io/box/${createdBoxId}`);
    await page.getByTestId("receive-load-box-btn").click();
    await expect(page.getByTestId("receive-box-summary")).toContainText("SHIPPED");
    await expect(page.getByTestId("receive-mode-select")).toHaveValue("VERIFIED");
    await page.getByTestId("receive-open-session-btn").click();

    await expect(page.getByTestId("receive-progress")).toHaveText("0 / 10 units scanned");

    for (let i = 0; i < 9; i++) {
      await page.waitForTimeout(280);
      await simulateScannerWedge(page, batch1Units[i].unitHash);
      await expect(page.getByTestId("receive-progress")).toHaveText(`${i + 1} / 10 units scanned`);
    }

    const missingUnitHash = batch1Units[9].unitHash;
    await expect(page.getByTestId("receive-missing-list")).toContainText(missingUnitHash);

    await page.getByTestId("receive-finish-btn").click();
    await expect(page.getByTestId("receive-finish-dialog")).toBeVisible();
    await expect(page.getByTestId("receive-dialog-exceptions")).toContainText(missingUnitHash);
    await page.getByTestId("receive-confirm-finish-btn").click();

    await expect(page.getByTestId("receive-confirmed-banner")).toContainText(
      `Accepted 9 unit(s); 1 exception(s) quarantined.`
    );

    // -------------------------------------------------------------------------
    // 4. /box/[boxId]: Public box resolver shows status without unit list
    // -------------------------------------------------------------------------
    await page.goto(`/box/${createdBoxId}`);
    await expect(page.getByTestId("box-public-status-card")).toBeVisible();
    await expect(page.getByTestId("box-public-status-badge")).toHaveText("RECEIVED");
    await expect(page.getByTestId("box-public-status-card")).not.toContainText(batch1Units[0].unitHash);

    // -------------------------------------------------------------------------
    // 5. /pos?v3=1: Sell 1 unit from Received box (no quantity selector, 400ms delay)
    // -------------------------------------------------------------------------
    await page.goto("/pos?v3=1");
    await expect(page.getByRole("heading", { name: "Ready to Scan Medicine Packaging" })).toBeVisible();
    await expect(page.getByTestId("pos-v3-mode-toggle")).toHaveText("v3 Per-Unit");
    await simulateScannerWedge(page, batch1Units[0].unitHash);

    await expect(page.getByTestId("v3-pos-custody-summary")).toContainText("Inside Received Box");
    await expect(page.getByTestId("v3-pos-custody-summary")).toContainText("1 Serialized Unit = 1 Sale");
    await expect(page.getByRole("spinbutton", { name: "Dispense quantity" })).toHaveCount(0);

    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toContainText("Verifying Dispense Safety (400ms delay)...");
    await expect(confirmBtn).toBeDisabled();
    await expect(confirmBtn).toBeEnabled({ timeout: 2000 });
    await expect(confirmBtn).toContainText("Confirm & Mark 1 Unit(s) as Sold (Gasless)");
    await confirmBtn.click();

    const posDialog = page.getByRole("dialog");
    await expect(posDialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
    await posDialog.getByRole("button", { name: "Done" }).click();

    await expect(page.getByTestId("pos-dispense-receipt")).toContainText("Successfully sold 1 unit(s)");

    // Verify a unit inside a non-Received (SEALED) box cannot be sold
    await page.waitForTimeout(280);
    await simulateScannerWedge(page, alreadyBoxedUnit.unitHash);
    await expect(page.getByTestId("v3-box-blocked-notice")).toContainText("Sale Blocked: Box #999999 is SEALED");
    await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);

    // -------------------------------------------------------------------------
    // 6. /verify?unitHash=...: Consumer warning for Sold unit + custody timeline
    // -------------------------------------------------------------------------
    await page.goto(`/verify?unitHash=${batch1Units[0].unitHash}`);
    await expect(page.getByTestId("v3-sold-consumer-warning")).toContainText(
      "CONSUMER WARNING: Unit Already Sold"
    );
    await expect(page.getByTestId("v3-custody-timeline")).toContainText("UnitSold");
    await expect(page.getByTestId("v3-custody-timeline")).toContainText("BoxReceived");

    errs.assertZeroErrors();
  });

  test.describe("Failure Injection (401, 409, 429, 500, offline abort, slow response > timeout) — Zero False Success States", () => {
    const FAILURE_MODES = [
      { name: "401 Unauthorized", status: 401, body: { success: false, outcome: "not_executed", error: "UNAUTHORIZED", message: "Invalid tenant key" } },
      { name: "409 Conflict", status: 409, body: { success: false, outcome: "not_executed", error: "OPERATION_IN_PROGRESS", message: "Concurrent lock held" } },
      { name: "429 Rate Limited", status: 429, body: { success: false, outcome: "not_executed", error: "RATE_LIMITED", message: "Too many requests" } },
      { name: "500 Server Error", status: 500, body: { success: false, error: "INTERNAL_ERROR", message: "Post-broadcast ambiguity" } },
      { name: "Offline Abort", abort: "failed" as const },
      { name: "Slow Response > Timeout", status: 200, delayMs: 1200, timeoutOverrideMs: 250, body: { success: true, txHash: `0x${"f".repeat(64)}` } },
    ] as const;

    async function fulfillFailure(route: Route, mode: (typeof FAILURE_MODES)[number]) {
      if ("delayMs" in mode && mode.delayMs) {
        await new Promise((r) => setTimeout(r, mode.delayMs));
      }
      if ("abort" in mode && mode.abort) {
        await route.abort(mode.abort);
        return;
      }
      await route.fulfill({
        status: mode.status,
        contentType: "application/json",
        body: JSON.stringify(mode.body),
      });
    }

    for (const mode of FAILURE_MODES) {
      test(`/pack sealBox rejects ${mode.name} without showing confirmed label`, async ({ page }) => {
        attachErrorCollector(page, { ignoreHttpStatuses: [401, 409, 429, 500] });
        const world = createMockV3World();
        await installMockRpcRoutes(page);
        await injectTenantKey(page);
        await installV3ApiMock(page, world);

        if ("timeoutOverrideMs" in mode && mode.timeoutOverrideMs) {
          await page.addInitScript((ms) => {
            (window as any).__PHARMA_V3_OP_TIMEOUT_MS = ms;
          }, mode.timeoutOverrideMs);
        }

        // Override seal endpoint to fail
        await page.route("**/api/v3/boxes/*/seal", (route) => fulfillFailure(route, mode));

        const u1 = Array.from(world.units.values())[0];
        await page.goto("/pack");
        await page.getByTestId("pack-create-box-btn").click();
        await expect(page.getByTestId("pack-box-status")).toHaveText("OPEN");
        await simulateScannerWedge(page, u1.unitHash);
        await expect(page.getByTestId("pack-counter")).toHaveText("1 of 10");

        await page.getByTestId("pack-seal-btn").click();
        const modal = page.getByTestId("v3-operation-modal");
        await expect(modal).toBeVisible();
        await expect(modal.getByRole("heading", { name: "Operation Confirmed" })).toHaveCount(0);
        await expect(page.getByTestId("box-label-print")).toHaveCount(0);
        await expect(
          modal.getByRole("heading", { name: /Operation (Failed|Status Unknown)/ })
        ).toBeVisible();
      });

      test(`/ship shipBox rejects ${mode.name} without showing shipped banner`, async ({ page }) => {
        attachErrorCollector(page, { ignoreHttpStatuses: [401, 409, 429, 500] });
        const world = createMockV3World();
        await installMockRpcRoutes(page);
        await injectTenantKey(page);
        await installV3ApiMock(page, world);

        if ("timeoutOverrideMs" in mode && mode.timeoutOverrideMs) {
          await page.addInitScript((ms) => {
            (window as any).__PHARMA_V3_OP_TIMEOUT_MS = ms;
          }, mode.timeoutOverrideMs);
        }

        await page.route("**/api/v3/boxes/*/ship", (route) => fulfillFailure(route, mode));

        await page.goto("/ship");
        await page.getByTestId("ship-box-lookup-input").fill("999999");
        await page.getByTestId("ship-box-lookup-btn").click();
        await expect(page.getByTestId("ship-box-status")).toHaveText("SEALED");
        await page.getByTestId("ship-confirm-count-checkbox").check();
        await page.getByTestId("ship-submit-btn").click();

        const modal = page.getByTestId("v3-operation-modal");
        await expect(modal).toBeVisible();
        await expect(modal.getByRole("heading", { name: "Operation Confirmed" })).toHaveCount(0);
        await expect(page.getByTestId("ship-confirmed-banner")).toHaveCount(0);
        await expect(
          modal.getByRole("heading", { name: /Operation (Failed|Status Unknown)/ })
        ).toBeVisible();
      });

      test(`/receive finish rejects ${mode.name} without showing receipt banner`, async ({ page }) => {
        attachErrorCollector(page, { ignoreHttpStatuses: [401, 409, 429, 500] });
        const world = createMockV3World();
        const shipBox = world.boxes.get("999999")!;
        shipBox.status = "SHIPPED";
        shipBox.intendedReceiver = TEST_ACCOUNTS.pharmacy.toLowerCase();

        await installMockRpcRoutes(page);
        await injectTenantKey(page);
        await installV3ApiMock(page, world);

        if ("timeoutOverrideMs" in mode && mode.timeoutOverrideMs) {
          await page.addInitScript((ms) => {
            (window as any).__PHARMA_V3_OP_TIMEOUT_MS = ms;
          }, mode.timeoutOverrideMs);
        }

        await page.route("**/api/v3/receive/sessions/*/finish", (route) => fulfillFailure(route, mode));

        await page.goto("/receive");
        await page.getByTestId("receive-box-input").fill("999999");
        await page.getByTestId("receive-load-box-btn").click();
        await page.getByTestId("receive-open-session-btn").click();
        await page.getByTestId("receive-finish-btn").click();
        await page.getByTestId("receive-confirm-finish-btn").click();

        const modal = page.getByTestId("v3-operation-modal");
        await expect(modal).toBeVisible();
        await expect(modal.getByRole("heading", { name: "Operation Confirmed" })).toHaveCount(0);
        await expect(page.getByTestId("receive-confirmed-banner")).toHaveCount(0);
        await expect(
          modal.getByRole("heading", { name: /Operation (Failed|Status Unknown)/ })
        ).toBeVisible();
      });

      test(`/pos?v3=1 sellUnit rejects ${mode.name} without showing dispense receipt`, async ({ page }) => {
        attachErrorCollector(page, { ignoreHttpStatuses: [401, 409, 429, 500] });
        const world = createMockV3World();
        const u1 = Array.from(world.units.values())[0];
        u1.owner = TEST_ACCOUNTS.pharmacy.toLowerCase();

        await installMockRpcRoutes(page);
        await injectTenantKey(page);
        await installV3ApiMock(page, world);

        if ("timeoutOverrideMs" in mode && mode.timeoutOverrideMs) {
          await page.addInitScript((ms) => {
            (window as any).__PHARMA_V3_OP_TIMEOUT_MS = ms;
          }, mode.timeoutOverrideMs);
        }

        await page.route("**/api/v3/pos/sell*", (route) => fulfillFailure(route, mode));

        await page.goto("/pos?v3=1");
        await expect(page.getByRole("heading", { name: "Ready to Scan Medicine Packaging" })).toBeVisible();
        await expect(page.getByTestId("pos-v3-mode-toggle")).toHaveText("v3 Per-Unit");
        await simulateScannerWedge(page, u1.unitHash);
        const confirmBtn = page.getByTestId("pos-confirm-button");
        await expect(confirmBtn).toBeEnabled({ timeout: 2000 });
        await confirmBtn.click();

        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toHaveCount(0);
        await expect(page.getByTestId("pos-dispense-receipt")).toHaveCount(0);
        await expect(
          dialog.getByRole("heading", { name: /Transaction (Failed|Status Unknown)/ })
        ).toBeVisible();
      });
    }
  });

  test.describe("Signer Safety (Fail-Closed when Managed Signer Unchecked without MetaMask)", () => {
    test("/pos?v3=1 unchecking managed signer without MetaMask fails closed and never sends useManagedSigner: true", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page, { ignoreHttpStatuses: [400] });
      const world = createMockV3World();
      const u1 = Array.from(world.units.values())[0];
      u1.owner = TEST_ACCOUNTS.pharmacy.toLowerCase();

      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await installV3ApiMock(page, world);

      const sellRequests: any[] = [];
      await page.route("**/api/v3/pos/sell*", async (route) => {
        try {
          sellRequests.push(route.request().postDataJSON());
        } catch {
          sellRequests.push({});
        }
        await route.fallback();
      });

      await page.goto("/pos?v3=1");
      await expect(page.getByRole("heading", { name: "Ready to Scan Medicine Packaging" })).toBeVisible();
      await simulateScannerWedge(page, u1.unitHash);

      const managedToggle = page.getByTestId("v3-pos-managed-signer-toggle");
      await expect(managedToggle).toBeChecked();
      await managedToggle.uncheck();
      await expect(managedToggle).not.toBeChecked();

      const confirmBtn = page.getByTestId("pos-confirm-button");
      await expect(confirmBtn).toBeEnabled({ timeout: 2000 });
      await confirmBtn.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
      await expect(dialog).toContainText("CUSTODY_MISMATCH_REQUIRES_SIGNATURE");
      await expect(page.getByTestId("pos-dispense-receipt")).toHaveCount(0);

      expect(sellRequests.filter((r) => r?.useManagedSigner === true)).toEqual([]);
      expect(sellRequests).toHaveLength(0);

      errs.assertZeroErrors();
    });

    test("/receive unchecking managed signer without MetaMask aborts before /finish and surfaces wallet-signing error", async ({
      page,
    }) => {
      const errs = attachErrorCollector(page);
      const world = createMockV3World();
      const shipBox = world.boxes.get("999999")!;
      shipBox.status = "SHIPPED";
      shipBox.intendedReceiver = TEST_ACCOUNTS.pharmacy.toLowerCase();

      await installMockRpcRoutes(page);
      await injectTenantKey(page);
      await installV3ApiMock(page, world);

      const finishRequests: any[] = [];
      await page.route("**/api/v3/receive/sessions/*/finish", async (route) => {
        try {
          finishRequests.push(route.request().postDataJSON());
        } catch {
          finishRequests.push({});
        }
        await route.fallback();
      });

      await page.goto("/receive");
      await page.getByTestId("receive-box-input").fill("999999");
      await page.getByTestId("receive-load-box-btn").click();
      await page.getByTestId("receive-open-session-btn").click();
      await page.getByTestId("receive-finish-btn").click();

      const finishDialog = page.getByTestId("receive-finish-dialog");
      await expect(finishDialog).toBeVisible();

      const managedToggle = page.getByTestId("receive-managed-signer-toggle");
      await expect(managedToggle).toBeChecked();
      await managedToggle.uncheck();
      await expect(managedToggle).not.toBeChecked();

      await page.getByTestId("receive-confirm-finish-btn").click();

      await expect(finishDialog).toHaveCount(0);
      await expect(page.getByTestId("v3-operation-modal")).toHaveCount(0);
      await expect(page.getByTestId("receive-confirmed-banner")).toHaveCount(0);

      const alarmBanner = page.getByTestId("receive-alarm-banner");
      await expect(alarmBanner).toBeVisible();
      await expect(alarmBanner).toContainText("WALLET_SIGNATURE_REQUIRED");

      expect(finishRequests).toHaveLength(0);

      errs.assertZeroErrors();
    });
  });
});
