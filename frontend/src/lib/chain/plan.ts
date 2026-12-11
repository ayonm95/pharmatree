// Builds the calls for one user action. Every action is a single transaction.
import { iface, MAX_PACKS } from "./config";
import type { Ledger } from "./ledger";
import type { Row } from "./rows";

const call = (fn: string, args: unknown[]): string => iface.encodeFunctionData(fn, args);

export function takeFromRow(row: Row, quantity: number): string[] {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("Enter a whole quantity above zero.");
  if (quantity > row.packs.length) throw new Error(`Only ${row.packs.length} available.`);
  if (quantity > MAX_PACKS) throw new Error(`At most ${MAX_PACKS} packs in one transaction.`);
  return row.packs.slice(0, quantity);
}

/** removeUnits calls for packs that must leave their box first. */
function unboxCalls(ledger: Ledger, codes: string[], keepIf: (boxStatus: string) => boolean): string[] {
  const byBox = new Map<bigint, string[]>();
  for (const code of codes) {
    const { boxId } = ledger.packs.get(code)!;
    if (!boxId || keepIf(ledger.boxes.get(boxId)!.status)) continue;
    byBox.set(boxId, [...(byBox.get(boxId) ?? []), code]);
  }
  return [...byBox].map(([boxId, units]) => call("removeUnits", [boxId, units]));
}

export function sendCalls(ledger: Ledger, codes: string[], receiver: string, newBoxId: bigint): string[] {
  // Sending exactly the contents of one box re-ships that box.
  const { boxId } = ledger.packs.get(codes[0])!;
  const box = boxId ? ledger.boxes.get(boxId)! : null;
  if (box && box.packs.size === codes.length && codes.every((code) => box.packs.has(code))) {
    return [call("shipBox", [box.id, receiver])];
  }
  return [
    ...unboxCalls(ledger, codes, () => false),
    call("createBox", [newBoxId]),
    call("addUnits", [newBoxId, codes]),
    call("sealBox", [newBoxId]),
    call("shipBox", [newBoxId, receiver]),
  ];
}

export function sellCalls(ledger: Ledger, codes: string[]): string[] {
  // A received box can be sold from directly; a sealed one (cancelled shipment) cannot.
  return [
    ...unboxCalls(ledger, codes, (status) => status === "received"),
    ...codes.map((code) => call("sellUnit", [code])),
  ];
}

export function receiveCalls(ledger: Ledger, boxId: bigint, rejectedReason?: string): string[] {
  const box = ledger.boxes.get(boxId)!;
  const exceptions = rejectedReason ? [...box.packs] : [];
  return [call("confirmReceipt", [boxId, box.nonce, exceptions, rejectedReason ?? ""])];
}

export const cancelCalls = (boxId: bigint): string[] => [call("cancelShipment", [boxId])];
