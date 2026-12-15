// Reads every contract event once, then only new blocks.
import { ethers } from "ethers";
import { CONTRACT_ADDRESS, DEPLOYMENT_BLOCK, iface } from "./config";
import { buildLedger, type ChainEvent, type Ledger } from "./ledger";
import { getLogProviders } from "@/lib/rpc";

// Free public Sepolia RPCs cap eth_getLogs ranges (Tenderly: 1,400 blocks), so read in small chunks.
const CHUNK = 1_000;
/** Blocks recent enough to be replaced by a reorg are read again each time. */
const UNSETTLED = 12;

let settled: { events: ChainEvent[]; nextBlock: number } = { events: [], nextBlock: DEPLOYMENT_BLOCK };
const blockTimes = new Map<number, number>();

export function resetLedgerCache(): void {
  settled = { events: [], nextBlock: DEPLOYMENT_BLOCK };
  blockTimes.clear();
}

/** Tries the given provider, then each public endpoint, so one pruned or capped node cannot break reads. */
async function getLogs(provider: ethers.Provider, filter: ethers.Filter): Promise<ethers.Log[]> {
  try {
    return await provider.getLogs(filter);
  } catch (first) {
    for (const fallback of getLogProviders()) {
      try {
        return await fallback.getLogs(filter);
      } catch {
        // try the next endpoint
      }
    }
    throw first;
  }
}

async function readEvents(provider: ethers.Provider, from: number, to: number): Promise<ChainEvent[]> {
  const events: ChainEvent[] = [];
  for (let start = from; start <= to; start += CHUNK) {
    const logs = await getLogs(provider, {
      address: CONTRACT_ADDRESS,
      fromBlock: start,
      toBlock: Math.min(to, start + CHUNK - 1),
    });
    for (const raw of logs) {
      const parsed = iface.parseLog(raw);
      if (!parsed) continue;
      events.push({
        name: parsed.name,
        args: parsed.args.toObject(),
        block: raw.blockNumber,
        logIndex: raw.index,
        txHash: raw.transactionHash,
      });
    }
  }
  // Event arrays come back as ethers Result objects; make them plain arrays.
  for (const ev of events) {
    for (const [key, value] of Object.entries(ev.args)) {
      if (Array.isArray(value)) ev.args[key] = [...value];
    }
  }
  return events;
}

async function fillBlockTimes(provider: ethers.Provider, events: ChainEvent[]): Promise<void> {
  const missing = [...new Set(events.map((e) => e.block))].filter((b) => !blockTimes.has(b));
  for (let i = 0; i < missing.length; i += 6) {
    await Promise.all(
      missing.slice(i, i + 6).map(async (number) => {
        const block = await provider.getBlock(number).catch(() => null);
        if (block) blockTimes.set(number, block.timestamp);
      })
    );
  }
}

/** @param minBlock wait for the RPC to reach this block (the one holding your transaction). */
export async function loadLedger(provider: ethers.Provider, minBlock = 0): Promise<Ledger> {
  let latest = await provider.getBlockNumber();
  for (let attempt = 0; latest < minBlock && attempt < 20; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    latest = await provider.getBlockNumber();
  }
  latest = Math.max(latest, minBlock);

  const fresh = await readEvents(provider, settled.nextBlock, latest);
  const all = [...settled.events, ...fresh];
  const settledUpTo = latest - UNSETTLED;
  if (settledUpTo >= settled.nextBlock) {
    settled = { events: all.filter((e) => e.block <= settledUpTo), nextBlock: settledUpTo + 1 };
  }
  await fillBlockTimes(provider, all);
  return buildLedger(all, blockTimes);
}
