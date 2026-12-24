// Reads every contract event once, then only new blocks.
import { ethers } from "ethers";
import { CONTRACT_ADDRESS, DEPLOYMENT_BLOCK, iface } from "./config";
import { buildLedger, type ChainEvent, type Ledger } from "./ledger";
import { getLogProviders } from "@/lib/rpc";

// Free public Sepolia RPCs cap eth_getLogs ranges (Tenderly: 1,400 blocks), so read in small chunks.
const CHUNK = 1_400;
/** Recent blocks some endpoints return in one call (PublicNode prunes older logs). */
const RECENT = 9_000;
/** Chunks read at the same time. */
const PARALLEL = 8;
/** Blocks recent enough to be replaced by a reorg are read again each time. */
const UNSETTLED = 12;
/** Settled events are kept in the browser so a second scan only reads new blocks. A snapshot shipped with the deploy covers the first scan. */
const STORAGE_KEY = `pharmatree:ledger:v1:${CONTRACT_ADDRESS.toLowerCase()}:${DEPLOYMENT_BLOCK}`;

type Settled = { events: ChainEvent[]; nextBlock: number };

let settled: Settled = { events: [], nextBlock: DEPLOYMENT_BLOCK };
const blockTimes = new Map<number, number>();
let restoring: Promise<void> | null = null;
let snapshotLoad: Promise<void> | null = null;
/** Last candidate that answered a log read; tried first next time. */
let goodEndpoint = 0;

export function resetLedgerCache(): void {
  settled = { events: [], nextBlock: DEPLOYMENT_BLOCK };
  blockTimes.clear();
  restoring = Promise.resolve();
  snapshotLoad = Promise.resolve();
  goodEndpoint = 0;
  storage()?.removeItem(STORAGE_KEY);
}

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

// bigint is not JSON; tag it so it round-trips.
const toJson = (_: string, v: unknown) => (typeof v === "bigint" ? { $big: v.toString() } : v);
const fromJson = (_: string, v: unknown) =>
  v && typeof v === "object" && "$big" in v && typeof (v as { $big: unknown }).$big === "string"
    ? BigInt((v as { $big: string }).$big)
    : v;

type Snapshot = {
  address: string;
  deploymentBlock: number;
  nextBlock: number;
  logs: { blockNumber: number; index: number; transactionHash: string; topics: string[]; data: string }[];
  times: [number, number][];
};

/** Logs baked into the deploy by scripts/build-ledger-snapshot.mjs; absent in tests and local dev. */
async function fetchSnapshot(): Promise<Snapshot | null> {
  if (typeof window === "undefined" || typeof fetch !== "function") return null;
  try {
    const res = await fetch("/ledger-snapshot.json", { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    const snap = (await res.json()) as Snapshot;
    const matches = snap.address === CONTRACT_ADDRESS.toLowerCase() && snap.deploymentBlock === DEPLOYMENT_BLOCK;
    return matches && Array.isArray(snap.logs) ? snap : null;
  } catch {
    return null;
  }
}

async function restoreSaved(): Promise<void> {
  const raw = storage()?.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const saved = JSON.parse(raw, fromJson) as { settled: Settled; times: [number, number][] };
      if (Array.isArray(saved.settled?.events) && saved.settled.nextBlock > DEPLOYMENT_BLOCK) {
        settled = saved.settled;
        for (const [block, time] of saved.times ?? []) blockTimes.set(block, time);
      }
    } catch {
      storage()?.removeItem(STORAGE_KEY);
    }
  }
}

async function restoreSnapshot(): Promise<void> {
  const snap = await fetchSnapshot();
  if (snap && snap.nextBlock > settled.nextBlock) {
    try {
      settled = { events: toEvents(snap.logs as unknown as ethers.Log[]), nextBlock: snap.nextBlock };
      for (const [block, time] of snap.times) blockTimes.set(block, time);
    } catch {
      // unreadable snapshot (for example an ABI change): read from the chain instead
    }
  }
}

/** Browser cache and deploy snapshot, each read once per page load however many callers ask. */
function restore(): Promise<void> {
  restoring ??= restoreSaved();
  snapshotLoad ??= restoring.then(restoreSnapshot);
  return snapshotLoad;
}

/**
 * The ledger as last saved, without waiting for the blockchain; null if nothing is saved.
 * It can be out of date: good for drawing a page at once, never for a verdict on a pack.
 */
export async function loadSavedLedger(): Promise<Ledger | null> {
  const full = restore();
  await restoring;
  if (settled.nextBlock === DEPLOYMENT_BLOCK) await full;
  return settled.nextBlock === DEPLOYMENT_BLOCK ? null : buildLedger(settled.events, blockTimes);
}

function persist(): void {
  const store = storage();
  if (!store) return;
  const times = settled.events.map((e) => [e.block, blockTimes.get(e.block)] as const).filter(([, t]) => t !== undefined);
  try {
    store.setItem(STORAGE_KEY, JSON.stringify({ settled, times }, toJson));
  } catch {
    // storage full or blocked: reads still work, just without the cache
  }
}

/** A free RPC that rate-limits (HTTP 429) makes ethers retry for a long time; give up on it after `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("RPC timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

const RPC_TIMEOUT = 6_000;

/** Providers to read from: the configured endpoints instead of the shared FallbackProvider, else the given one. */
function readers(provider: ethers.Provider): ethers.Provider[] {
  const endpoints = getLogProviders();
  return provider instanceof ethers.FallbackProvider && endpoints.length ? endpoints : [provider, ...endpoints];
}

/** Endpoints that must agree on the chain: the public ones for the shared reader, else only the provider given (wallet or local chain). */
function sameChain(provider: ethers.Provider): ethers.Provider[] {
  return provider instanceof ethers.FallbackProvider && getLogProviders().length ? getLogProviders() : [provider];
}

/** Latest block from whichever endpoint answers first. */
async function latestBlock(provider: ethers.Provider): Promise<number> {
  return Promise.any(sameChain(provider).map((p) => withTimeout(p.getBlockNumber(), RPC_TIMEOUT)));
}

/**
 * Tries the endpoint that worked last first. Candidates are the given provider, then each configured RPC.
 * A pruned or range-capped node then costs one failed call, not one per chunk.
 * The shared FallbackProvider is skipped: it returns the first endpoint's error for eth_getLogs
 * and leaves rejected background requests when called in parallel.
 */
async function getLogs(provider: ethers.Provider, filter: ethers.Filter): Promise<ethers.Log[]> {
  const candidates = readers(provider);
  let firstError: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const index = (goodEndpoint + i) % candidates.length;
    try {
      const logs = await withTimeout(candidates[index].getLogs(filter), RPC_TIMEOUT);
      goodEndpoint = index;
      return logs;
    } catch (error) {
      firstError ??= error;
    }
  }
  throw firstError;
}

function toEvents(logs: ethers.Log[]): ChainEvent[] {
  const events: ChainEvent[] = [];
  for (const raw of logs) {
    const parsed = iface.parseLog(raw);
    if (!parsed) continue;
    const args = parsed.args.toObject();
    // Event arrays come back as ethers Result objects; make them plain arrays.
    for (const [key, value] of Object.entries(args)) {
      if (Array.isArray(value)) args[key] = [...value];
    }
    events.push({ name: parsed.name, args, block: raw.blockNumber, logIndex: raw.index, txHash: raw.transactionHash });
  }
  return events;
}

/** The newest blocks in one call, from whichever endpoint allows it; null if none does. */
async function readRecent(provider: ethers.Provider, from: number, to: number): Promise<ChainEvent[] | null> {
  const filter = { address: CONTRACT_ADDRESS, fromBlock: from, toBlock: to };
  return Promise.any(readers(provider).map((p) => withTimeout(p.getLogs(filter), RPC_TIMEOUT))).then(toEvents, () => null);
}

async function readEvents(provider: ethers.Provider, from: number, to: number): Promise<ChainEvent[]> {
  if (from > to) return [];
  const split = Math.max(from, to - RECENT + 1);
  const [older, recent] = await Promise.all([
    readChunks(provider, from, split - 1),
    readRecent(provider, split, to).then((events) => events ?? readChunks(provider, split, to)),
  ]);
  return [...older, ...recent];
}

async function readChunks(provider: ethers.Provider, from: number, to: number): Promise<ChainEvent[]> {
  const ranges: [number, number][] = [];
  for (let start = from; start <= to; start += CHUNK) ranges.push([start, Math.min(to, start + CHUNK - 1)]);
  const results: ChainEvent[][] = new Array(ranges.length);
  let next = 0;
  const worker = async () => {
    while (next < ranges.length) {
      const i = next++;
      const [fromBlock, toBlock] = ranges[i];
      results[i] = toEvents(await getLogs(provider, { address: CONTRACT_ADDRESS, fromBlock, toBlock }));
    }
  };
  // The first chunk finds a working endpoint; the rest then go in parallel.
  if (ranges.length) {
    const [fromBlock, toBlock] = ranges[0];
    results[0] = toEvents(await getLogs(provider, { address: CONTRACT_ADDRESS, fromBlock, toBlock }));
    next = 1;
    await Promise.all(Array.from({ length: Math.min(PARALLEL, ranges.length - 1) }, worker));
  }
  return results.flat().sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}

async function fillBlockTimes(provider: ethers.Provider, events: ChainEvent[]): Promise<void> {
  const missing = [...new Set(events.map((e) => e.block))].filter((b) => !blockTimes.has(b));
  for (let i = 0; i < missing.length; i += PARALLEL) {
    await Promise.all(
      missing.slice(i, i + PARALLEL).map(async (number) => {
        const block = await Promise.any(
          sameChain(provider).map((p) => withTimeout(p.getBlock(number), RPC_TIMEOUT).then((b) => b ?? Promise.reject(new Error("no block"))))
        ).catch(() => null);
        if (block) blockTimes.set(number, block.timestamp);
      })
    );
  }
}

/** Free RPCs fail now and then (rate limits, timeouts); try a whole read up to three times before giving up. */
export async function loadLedger(provider: ethers.Provider, minBlock = 0): Promise<Ledger> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await loadLedgerOnce(provider, minBlock);
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
    }
  }
}

/** @param minBlock wait for the RPC to reach this block (the one holding your transaction). */
async function loadLedgerOnce(provider: ethers.Provider, minBlock: number): Promise<Ledger> {
  let [latest] = await Promise.all([latestBlock(provider), restore()]);
  for (let attempt = 0; latest < minBlock && attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    latest = await latestBlock(provider);
  }
  latest = Math.max(latest, minBlock);

  const fresh = await readEvents(provider, settled.nextBlock, latest);
  const all = [...settled.events, ...fresh];
  await fillBlockTimes(provider, all);
  const settledUpTo = latest - UNSETTLED;
  if (settledUpTo >= settled.nextBlock) {
    settled = { events: all.filter((e) => e.block <= settledUpTo), nextBlock: settledUpTo + 1 };
    persist();
  }
  return buildLedger(all, blockTimes);
}
