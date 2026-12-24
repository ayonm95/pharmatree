// What the pack sheet shows: the state of every pack in a batch, and who holds it.
import { ROLE_LABELS, type RoleName } from "@/lib/chain/config";
import { ownerOf, type Batch, type Ledger } from "@/lib/chain/ledger";
import { formatAddress } from "@/lib/format";

export type PackState = "stock" | "transit" | "sold" | "hold";

export const PACK_STATES: PackState[] = ["stock", "transit", "sold", "hold"];
export const STATE_LABELS: Record<PackState, string> = {
  stock: "In stock",
  transit: "In transit",
  sold: "Sold",
  hold: "On hold",
};

export function packState(ledger: Ledger, code: string): PackState {
  const pack = ledger.packs.get(code)!;
  if (pack.status === "sold") return "sold";
  if (pack.status === "quarantined") return "hold";
  return pack.boxId && ledger.boxes.get(pack.boxId)!.status === "shipped" ? "transit" : "stock";
}

export function countStates(ledger: Ledger, codes: Iterable<string>): Record<PackState, number> {
  const counts: Record<PackState, number> = { stock: 0, transit: 0, sold: 0, hold: 0 };
  for (const code of codes) counts[packState(ledger, code)] += 1;
  return counts;
}

/** True when the wallet holds the pack or is about to receive it. */
export function isInvolved(ledger: Ledger, code: string, account: string): boolean {
  const pack = ledger.packs.get(code)!;
  const me = account.toLowerCase();
  if (ownerOf(ledger, pack).toLowerCase() === me) return true;
  const box = pack.boxId ? ledger.boxes.get(pack.boxId)! : null;
  return box?.status === "shipped" && box.receiver.toLowerCase() === me;
}

const SHORT_ROLES: Record<RoleName, string> = { ...ROLE_LABELS, dispenser: "Pharmacy", qa: "Quality" };
const ROLE_ORDER: RoleName[] = ["manufacturer", "dispenser", "handler", "qa"];

/** "You", or the wallet's role and short address: "Pharmacy 0x90F7…b906". */
export function holderName(ledger: Ledger | null, address: string | undefined, account = ""): string {
  if (!address) return "Unknown";
  if (account && address.toLowerCase() === account.toLowerCase()) return "You";
  const role = ledger && ROLE_ORDER.find((name) => ledger.roles[name].has(address));
  return `${role ? `${SHORT_ROLES[role]} ` : ""}${formatAddress(address)}`;
}

export function describePack(ledger: Ledger, code: string, account = ""): string {
  const pack = ledger.packs.get(code)!;
  const owner = holderName(ledger, ownerOf(ledger, pack), account);
  const state = packState(ledger, code);
  if (state === "transit") {
    return `in transit to ${holderName(ledger, ledger.boxes.get(pack.boxId)!.receiver, account).replace(/^You$/, "you")}`;
  }
  const who = owner === "You" ? "you" : owner;
  if (state === "sold") return `sold by ${who}`;
  return state === "hold" ? `on hold with ${who}` : `in stock with ${who}`;
}

/** The usable batch that shows the most: most different pack states, then the newest. Never a recalled or expired one. */
export function featuredBatch(ledger: Ledger, now = Math.floor(Date.now() / 1000)): Batch | undefined {
  const variety = (batch: Batch) => Object.values(countStates(ledger, batch.packs)).filter(Boolean).length;
  return [...ledger.batches.values()]
    .filter((batch) => batch.packs.length > 0 && !batch.recalled && batch.expiry > now)
    .sort((a, b) => variety(b) - variety(a) || b.id - a.id)[0];
}

export const plural = (count: number, word: string, many = `${word}s`): string =>
  `${count.toLocaleString()} ${count === 1 ? word : many}`;

export const medicineName = (metadata: string): string => metadata.split(",")[0]?.trim() || "Medicine";

/** Lives here, not in PackSheet, because server-rendered skeletons call it. */
export const repeatState = <T extends PackState | "empty" | "void">(state: T, count: number): T[] => Array<T>(count).fill(state);
