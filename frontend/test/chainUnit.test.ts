import { describe, expect, it } from "vitest";
import { ethers } from "ethers";
import { describeError } from "@/lib/chain/errors";
import { iface, ROLES } from "@/lib/chain/config";
import { bytes32ToText, newBoxId, newPackCode, packVerifyUrl, parsePackCode, textToBytes32 } from "@/lib/chain/ids";
import { buildLedger, type ChainEvent } from "@/lib/chain/ledger";
import { buildRows } from "@/lib/chain/rows";
import { receiveCalls, sellCalls, takeFromRow } from "@/lib/chain/plan";
import { packVerdict } from "@/components/wallet/PackSummary";

const maker = ethers.getAddress("0x" + "11".repeat(20));
const pharmacy = ethers.getAddress("0x" + "22".repeat(20));
const codes = ["a", "b", "c"].map((s) => ethers.id(s));
const FUTURE = 4_000_000_000;

let block = 0;
const ev = (name: string, args: object): ChainEvent => ({ name, args, block: ++block, logIndex: 0, txHash: `0x${block}` });

const created = [
  ev("RoleGranted", { role: ROLES.manufacturer, account: maker }),
  ev("BatchCreated", { batchId: 1, manufacturer: maker, gtinHash: textToBytes32("Paracetamol"), lotHash: textToBytes32("L1"), expiry: FUTURE }),
  ev("UnitsRegistered", { batchId: 1, manufacturer: maker, unitHashes: codes }),
];
const shipped = [
  ...created,
  ev("BoxCreated", { boxId: 9n, owner: maker }),
  ev("UnitsAdded", { boxId: 9n, actor: maker, unitHashes: codes.slice(0, 2) }),
  ev("BoxSealed", { boxId: 9n, actor: maker }),
  ev("BoxShipped", { boxId: 9n, from: maker, receiver: pharmacy, preShipStatus: 2 }),
];

describe("pack codes", () => {
  it("round-trips medicine names and rejects ones that do not fit on chain", () => {
    expect(bytes32ToText(textToBytes32("Paracetamol 500mg"))).toBe("Paracetamol 500mg");
    expect(() => textToBytes32("x".repeat(32))).toThrow("31 characters");
    expect(() => textToBytes32("  ")).toThrow("required");
  });

  it("makes distinct random codes and box ids", () => {
    expect(newPackCode()).not.toBe(newPackCode());
    expect(newBoxId()).toBeGreaterThan(0n);
  });

  it("reads a code from a bare value or a scanned link only", () => {
    const code = codes[0];
    expect(parsePackCode(` ${code} `)).toBe(code);
    expect(parsePackCode(packVerifyUrl("https://example.test", code))).toBe(code);
    expect(parsePackCode("0x1234")).toBeNull();
    expect(parsePackCode(`${code}ff`)).toBeNull();
  });
});

describe("ledger, rows and plans", () => {
  it("shows a shipment as pending for the receiver", () => {
    const { units, rows } = buildRows(buildLedger(shipped));
    expect(units.map((u) => [u.id, u.quantity, u.status])).toEqual([["1", "1", 0], ["1-T1", "2", 1]]);
    expect(units[1].pendingReceiver).toBe(pharmacy);
    expect(rows.get("1-T1")!.boxId).toBe(9n);
  });

  it("builds a rejection that names every pack in the shipment", () => {
    const [data] = receiveCalls(buildLedger(shipped), 9n, "Damaged");
    const args = iface.decodeFunctionData("confirmReceipt", data);
    expect([...args[2]]).toEqual(codes.slice(0, 2));
    expect(args[3]).toBe("Damaged");
  });

  it("takes loose packs first and limits quantities", () => {
    const row = buildRows(buildLedger(created)).rows.get("1")!;
    expect(takeFromRow(row, 2)).toHaveLength(2);
    expect(() => takeFromRow(row, 0)).toThrow("above zero");
    expect(() => takeFromRow(row, 4)).toThrow("Only 3");
    expect(sellCalls(buildLedger(created), codes)).toHaveLength(3);
  });

  it("gives a public verdict for each kind of pack", () => {
    const ledger = buildLedger(shipped);
    expect(packVerdict(ledger, codes[2]).label).toBe("Genuine");
    expect(packVerdict(ledger, codes[0]).label).toBe("In transit");
    expect(packVerdict(ledger, ethers.id("fake")).label).toBe("Not found");
    expect(packVerdict(ledger, codes[2], FUTURE + 1).label).toBe("Expired");
    const sold = buildLedger([...created, ev("UnitSold", { unitHash: codes[0], batchId: 1, soldBy: maker, fromBoxId: 0n })]);
    expect(packVerdict(sold, codes[0]).label).toBe("Already sold");
    const recalled = buildLedger([...created, ev("BatchRecalled", { batchId: 1 })]);
    expect(packVerdict(recalled, codes[0]).label).toBe("Recalled");
  });
});

describe("error messages", () => {
  it("explains wallet refusals and contract refusals", () => {
    expect(describeError({ code: "ACTION_REJECTED" })).toMatch("rejected the request");
    expect(describeError({ code: "INSUFFICIENT_FUNDS" })).toMatch("gas");
    const data = iface.encodeErrorResult("BatchIsRecalled", [1]);
    expect(describeError({ info: { error: { data } } })).toBe("This batch has been recalled.");
    expect(describeError({ shortMessage: "network down" })).toBe("network down");
  });
});
