// Writes public/ledger-snapshot.json: every contract log up to a settled block, plus block times.
// The app loads it first, so a phone only reads blocks newer than the deploy from the RPC.
// Runs before `next build` on Vercel (VERCEL=1) or with SNAPSHOT=1. Never fails the build:
// without a snapshot the app falls back to reading the whole history.
import { ethers } from "ethers";
import { readFile, writeFile, rm } from "node:fs/promises";

const OUT = new URL("../public/ledger-snapshot.json", import.meta.url);
const CHUNK = 1_000;
const UNSETTLED = 12;
const ENDPOINTS = [
  process.env.SEPOLIA_RPC_URL,
  process.env.NEXT_PUBLIC_RPC_URL,
  "https://sepolia.gateway.tenderly.co",
  "https://gateway.tenderly.co/public/sepolia",
  "https://ethereum-sepolia-rpc.publicnode.com",
].filter((u) => u && u.startsWith("http"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (process.env.VERCEL !== "1" && process.env.SNAPSHOT !== "1") {
    console.log("ledger snapshot: skipped (set SNAPSHOT=1 to build one locally)");
    return;
  }
  const manifest = JSON.parse(await readFile(new URL("../src/deployments/sepolia.json", import.meta.url), "utf8"));
  const { address, deploymentBlock } = manifest.contracts.PharmaTreeV3;
  const providers = ENDPOINTS.map((u) => new ethers.JsonRpcProvider(u, 11155111, { staticNetwork: true, batchMaxCount: 1 }));

  let good = 0;
  async function call(fn) {
    for (let attempt = 0; attempt < providers.length * 3; attempt++) {
      const p = providers[(good + attempt) % providers.length];
      try {
        const out = await fn(p);
        good = (good + attempt) % providers.length;
        return out;
      } catch {
        if (attempt >= providers.length) await sleep(400 * attempt);
      }
    }
    throw new Error("all RPC endpoints failed");
  }

  const latest = (await call((p) => p.getBlockNumber())) - UNSETTLED;
  const logs = [];
  for (let from = deploymentBlock; from <= latest; from += CHUNK) {
    const to = Math.min(latest, from + CHUNK - 1);
    for (const l of await call((p) => p.getLogs({ address, fromBlock: from, toBlock: to }))) {
      logs.push({ blockNumber: l.blockNumber, index: l.index, transactionHash: l.transactionHash, topics: l.topics, data: l.data });
    }
  }
  const times = [];
  for (const block of [...new Set(logs.map((l) => l.blockNumber))]) {
    const b = await call((p) => p.getBlock(block));
    if (b) times.push([block, b.timestamp]);
  }
  await writeFile(OUT, JSON.stringify({ address: address.toLowerCase(), deploymentBlock, nextBlock: latest + 1, logs, times }));
  console.log(`ledger snapshot: ${logs.length} logs up to block ${latest}`);
}

main().catch(async (error) => {
  await rm(OUT, { force: true });
  console.warn(`ledger snapshot: skipped (${error.message})`);
});
