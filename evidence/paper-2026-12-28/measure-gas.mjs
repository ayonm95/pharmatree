// Gas of each app action for the paper (Table III and Fig. 5), built the way the app builds it.
//   local   - a Hardhat node on this computer
//   sepolia - eth_simulateV1 against the deployed contract and live state. Nothing is sent.
// Run:  cd backend && npx hardhat compile && npx hardhat node
//       node evidence/paper-2026-12-28/measure-gas.mjs
import { ethers } from "ethers";
import fs from "node:fs";

const read = (path) => JSON.parse(fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const artifact = read("backend/artifacts/contracts/PharmaTreeV3.sol/PharmaTreeV3.json");
const forwarderArtifact = read("backend/artifacts/contracts/PharmaTreeForwarder.sol/PharmaTreeForwarder.json");
const manifest = read("frontend/src/deployments/sepolia.json");
const localRpc = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const i = new ethers.Interface(artifact.abi);
const enc = (f, a) => i.encodeFunctionData(f, a);
const multi = (calls) => (calls.length === 1 ? calls[0] : enc("multicall", [calls]));
const role = (n) => ethers.id(n + "_ROLE");
const text = (t) => ethers.encodeBytes32String(t);
const codes = (n) => Array.from({ length: n }, () => ethers.hexlify(ethers.randomBytes(32)));
const box = () => BigInt(ethers.hexlify(ethers.randomBytes(16)));
const sendNew = (b, u, to) => multi([enc("createBox", [b]), enc("addUnits", [b, u]), enc("sealBox", [b]), enc("shipBox", [b, to])]);

/** Steps as [label, packs, from, data, timeJump]. Each is one transaction. */
function plan(w, firstBatch, expiry) {
  const s = [];
  let batch = firstBatch;
  const add = (label, n, from, data, jump = 0) => s.push({ label, n, from, data, jump });
  const create = (n) => {
    const u = codes(n);
    add("create", n, w.maker, enc("createBatchWithUnits", [text("Paracetamol"), text("LOT-20261228-ABCD"), expiry, u]));
    return { u, id: batch++ };
  };
  // Warm-up so no measured step includes a wallet's one-time registration.
  const w0 = create(4);
  const wb = box();
  add("warm", 2, w.maker, sendNew(wb, w0.u.slice(0, 2), w.shop));
  add("warm", 2, w.shop, enc("confirmReceipt", [wb, 0, [], ""]));
  const wb2 = box();
  add("warm", 2, w.maker, sendNew(wb2, w0.u.slice(2, 4), w.dist));
  add("warm", 2, w.dist, enc("confirmReceipt", [wb2, 0, [], ""]));

  for (const n of [1, 2, 5, 6, 10, 25, 50, 100]) {
    const c = create(n);
    if (![1, 10, 100].includes(n)) continue;
    // maker -> distributor (new box), distributor -> pharmacy (same box), pharmacy sells
    const b = box();
    add("send new box", n, w.maker, sendNew(b, c.u, w.dist));
    add("accept", n, w.dist, enc("confirmReceipt", [b, 0, [], ""]));
    add("send same box on", n, w.dist, enc("shipBox", [b, w.shop]));
    add("accept again", n, w.shop, enc("confirmReceipt", [b, 1, [], ""]));
    if (n === 10) {
      add("sell", 1, w.shop, enc("sellUnit", [c.u[0]]));
      add("sell", 1, w.shop, enc("sellUnit", [c.u[1]]));
      add("sell", 5, w.shop, multi(c.u.slice(2, 7).map((x) => enc("sellUnit", [x]))));
      add("hold", 1, w.qa, enc("quarantine", [[c.u[8]], ethers.id("qa-hold")]));
      add("release", 1, w.qa, enc("releaseQuarantine", [[c.u[8]], ethers.id("released")]));
    }
  }
  const r = create(10);
  const rb = box();
  add("send new box", 10, w.maker, sendNew(rb, r.u, w.shop));
  add("cancel", 10, w.maker, enc("cancelShipment", [rb]));
  add("send same box on", 10, w.maker, enc("shipBox", [rb, w.shop]));
  add("reject all", 10, w.shop, enc("confirmReceipt", [rb, 1, r.u, "Rejected by receiver"]));
  add("recall", 10, w.qa, enc("recallBatch", [r.id, ethers.id("recall")]));
  add("propose clear", 10, w.qa, enc("proposeClearRecall", [r.id, ethers.id("cleared")]));
  add("confirm clear", 10, w.admin, enc("clearRecall", [r.id]), 86400 + 60);
  return s;
}

async function local() {
  const p = new ethers.JsonRpcProvider(localRpc, undefined, { cacheTimeout: -1 });
  const [admin, maker, dist, shop, qa] = await Promise.all([0, 1, 2, 3, 4].map((k) => p.getSigner(k)));
  const signers = Object.fromEntries([admin, maker, dist, shop, qa].map((x) => [x.address, x]));
  const f = await new ethers.ContractFactory(forwarderArtifact.abi, forwarderArtifact.bytecode, admin).deploy("PharmaTreeForwarder");
  await f.waitForDeployment();
  const c = await new ethers.ContractFactory(artifact.abi, artifact.bytecode, admin).deploy(await f.getAddress(), admin.address);
  const deploy = (await c.deploymentTransaction().wait()).gasUsed;
  const to = await c.getAddress();
  const grant = async (r, who) => (await (await admin.sendTransaction({ to, data: enc("grantRole", [role(r), who]) })).wait()).gasUsed;
  const g = await grant("MANUFACTURER", maker.address);
  for (const [r, who] of [["HANDLER", dist], ["HANDLER", shop], ["DISPENSER", shop], ["QA", qa]]) await grant(r, who.address);
  const now = (await p.getBlock("latest")).timestamp;
  const steps = plan({ admin: admin.address, maker: maker.address, dist: dist.address, shop: shop.address, qa: qa.address }, 1, now + 400 * 86400);
  const out = [{ label: "deploy", n: 0, gas: Number(deploy) }, { label: "grant role", n: 0, gas: Number(g) }];
  for (const s of steps) {
    if (s.jump) { await p.send("evm_increaseTime", [s.jump]); await p.send("evm_mine", []); }
    const rc = await (await signers[s.from].sendTransaction({ to, data: s.data })).wait();
    if (rc.status !== 1) throw new Error("reverted: " + s.label);
    out.push({ label: s.label, n: s.n, gas: Number(rc.gasUsed) });
  }
  return out;
}

async function sepolia() {
  const urls = ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.drpc.org"];
  const rpc = async (method, params) => {
    let last;
    for (const u of urls) {
      try {
        const res = await fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000) });
        const j = await res.json();
        if (j.result !== undefined && j.result !== null) return j.result;
        last = new Error(u + " " + JSON.stringify(j.error).slice(0, 300));
      } catch (e) { last = e; }
    }
    throw last;
  };
  const to = manifest.contracts.PharmaTreeV3.address;
  const admin = manifest.v3DefaultAdmin;
  const count = Number(BigInt(await rpc("eth_call", [{ to, data: enc("batchCounter", []) }, "latest"])));
  const head = await rpc("eth_getBlockByNumber", ["latest", false]);
  const now = Number(BigInt(head.timestamp));
  // The distributor is a made-up address, granted the role inside the simulation only.
  const dist = "0x00000000000000000000000000000000000d1570";
  const w = { admin, maker: manifest.manufacturer, dist, shop: manifest.pharmacy, qa: manifest.qaAuditor };
  const steps = [{ label: "grant role", n: 0, from: admin, data: enc("grantRole", [role("HANDLER"), dist]), jump: 0 }, ...plan(w, count + 1, now + 400 * 86400)];
  const from = [...new Set(steps.map((s) => s.from))];
  const stateOverrides = Object.fromEntries(from.map((a) => [a, { balance: "0x56bc75e2d63100000" }]));
  let t = now;
  const blockStateCalls = steps.map((s, k) => {
    t += 12 + s.jump;
    return { blockOverrides: { time: ethers.toQuantity(t) }, ...(k === 0 ? { stateOverrides } : {}), calls: [{ from: s.from, to, data: s.data }] };
  });
  const out = [];
  const res = await rpc("eth_simulateV1", [{ blockStateCalls, validation: false }, head.number]);
  const blocks = res.filter((b) => b.calls?.length);
  if (blocks.length !== steps.length) throw new Error(`expected ${steps.length} blocks, got ${blocks.length}`);
  blocks.forEach((b, k) => {
    const c = b.calls[0];
    if (c.status !== "0x1") throw new Error(`${steps[k].label} failed: ${JSON.stringify(c.error)}`);
    out.push({ label: steps[k].label, n: steps[k].n, gas: Number(BigInt(c.gasUsed)) });
  });
  return { block: Number(BigInt(head.number)), out };
}

const [l, s] = await Promise.all([local(), sepolia().catch((e) => ({ error: String(e) }))]);
const pad = (x, n) => String(x).padStart(n);
console.log("sepolia:", s.error ?? "simulated at block " + s.block);
// Deployment is not simulated: this is the gas of the real transaction 0x2709c420…90dbac.
const so = s.out ? [{ label: "deploy", n: 0, gas: 31270158 }, ...s.out] : [];
l.forEach((x, k) => {
  const y = so[k];
  if (x.label === "warm") return;
  console.log(x.label.padEnd(18), pad(x.n, 4), "local", pad(x.gas.toLocaleString(), 10), " sepolia", pad(y && y.label === x.label ? y.gas.toLocaleString() : "?", 11));
});
