import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import type { Batch, Box, Ledger, Pack } from "../src/lib/chain/ledger";
import { countStates, describePack, featuredBatch, holderName, isInvolved, packState } from "../src/lib/sheet";
import { PackSheet } from "../src/components/PackSheet";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

const MAKER = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
const PHARMACY = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";

function ledgerWith(): Ledger {
  const pack = (code: string, over: Partial<Pack> = {}): [string, Pack] => [
    code,
    { code, batchId: 1, owner: MAKER, boxId: 0n, status: "active", trail: [], ...over },
  ];
  const box = (id: bigint, status: Box["status"]): [bigint, Box] => [
    id,
    { id, owner: MAKER, receiver: PHARMACY, batchId: 1, status, nonce: 0, packs: new Set(), shipment: 1 },
  ];
  const batch = (id: number, packs: string[]): Batch => ({
    id, manufacturer: MAKER, name: "Paracetamol", lot: "LOT-1", expiry: 2e9, recalled: false, recallClearAfter: null, createdAt: 1, packs, shipments: 1,
  });
  return {
    batches: new Map([[1, batch(1, ["a", "b", "c", "d", "e"])], [2, batch(2, ["f"])], [3, batch(3, [])]]),
    packs: new Map([
      pack("a"),
      pack("b", { boxId: 7n }),
      pack("c", { status: "sold", owner: PHARMACY }),
      pack("d", { status: "quarantined" }),
      pack("e", { boxId: 8n }),
      pack("f", { batchId: 2 }),
    ]),
    boxes: new Map([box(7n, "shipped"), box(8n, "received")]),
    roles: { manufacturer: new Set([MAKER]), handler: new Set([PHARMACY]), dispenser: new Set([PHARMACY]), qa: new Set() },
    history: [],
  };
}

describe("pack sheet", () => {
  const ledger = ledgerWith();

  it("reads each pack's state; only a shipped box counts as in transit", () => {
    expect(["a", "b", "c", "d", "e"].map((c) => packState(ledger, c))).toEqual(["stock", "transit", "sold", "hold", "stock"]);
    expect(countStates(ledger, ledger.batches.get(1)!.packs)).toEqual({ stock: 2, transit: 1, sold: 1, hold: 1 });
  });

  it("names holders by role, and the viewer as you", () => {
    expect(holderName(ledger, PHARMACY)).toBe("Pharmacy 0xe88a…540B");
    expect(holderName(ledger, PHARMACY, PHARMACY.toLowerCase())).toBe("You");
    expect(describePack(ledger, "b", PHARMACY)).toBe("in transit to you");
  });

  it("counts a receiver as involved only while the shipment is on its way", () => {
    expect(isInvolved(ledger, "b", PHARMACY)).toBe(true);
    expect(isInvolved(ledger, "e", PHARMACY)).toBe(false);
  });

  it("features the batch with the most varied packs and skips empty ones", () => {
    expect(featuredBatch(ledger, 0)!.id).toBe(1);
  });

  it("never features a recalled or expired batch", () => {
    const batch = ledger.batches.get(1)!;
    const recalled = { ...ledger, batches: new Map([[1, { ...batch, recalled: true }]]) };
    expect(featuredBatch(recalled, 0)).toBeUndefined();
    expect(featuredBatch(ledger, Number.MAX_SAFE_INTEGER)).toBeUndefined();
  });

  it("renders one labelled link per pack with a single tab stop", () => {
    const html = renderToString(React.createElement(PackSheet, { ledger, batch: ledger.batches.get(1)! }));
    expect(html.match(/href="\/verify\?code=/g)).toHaveLength(5);
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
    expect(html).toContain("Pack 3, sold by Pharmacy 0xe88a…540B");
    expect(html).toContain("2 in stock, 1 in transit, 1 sold, 1 on hold");
  });
});
