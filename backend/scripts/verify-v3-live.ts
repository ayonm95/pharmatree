import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";

const RECEIVE_BOX_TYPES = {
  ReceiveBox: [
    { name: "boxId", type: "uint128" },
    { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
};

const FORWARD_REQUEST_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

function getArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function loadArtifact(contractName: string): { abi: any[]; bytecode: string } {
  const artifactPath = path.resolve(
    __dirname,
    `../artifacts/contracts/${contractName}.sol/${contractName}.json`
  );
  if (!fs.existsSync(artifactPath)) {
    throw new Error(
      `Artifact not found at ${artifactPath}. Run 'npm --prefix backend run compile' first.`
    );
  }
  return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
}

function computePt1Hash(gtin: string, lot: string, rawSerial: string): string {
  const normSerial = rawSerial.toUpperCase().trim().replace(/[\s-]+/g, "");
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["string", "string", "string", "string"],
      ["PT1", gtin.trim(), lot.trim(), normSerial]
    )
  );
}

function computeExceptionUnitsHash(exceptionUnits: string[]): string {
  if (exceptionUnits.length === 0) return ethers.keccak256("0x");
  return ethers.solidityPackedKeccak256(
    exceptionUnits.map(() => "bytes32"),
    exceptionUnits
  );
}

async function signReceiveBox(
  signer: ethers.Signer,
  chainId: bigint,
  v3Address: string,
  params: {
    boxId: bigint;
    exceptionUnits: string[];
    reason: string;
    nonce: bigint;
    deadline: bigint;
  }
): Promise<string> {
  return signer.signTypedData(
    {
      name: "PharmaTreeV3",
      version: "3",
      chainId,
      verifyingContract: v3Address,
    },
    RECEIVE_BOX_TYPES,
    {
      boxId: params.boxId,
      exceptionUnitsHash: computeExceptionUnitsHash(params.exceptionUnits),
      reasonHash: ethers.keccak256(ethers.toUtf8Bytes(params.reason)),
      nonce: params.nonce,
      deadline: params.deadline,
    }
  );
}

async function buildForwardRequest(
  signer: ethers.Signer,
  forwarder: ethers.Contract,
  chainId: bigint,
  targetAddress: string,
  data: string,
  gas = 1_500_000n
) {
  const from = await signer.getAddress();
  const nonce = BigInt(await forwarder.nonces(from));
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const forwarderAddress = await forwarder.getAddress();
  const signature = await signer.signTypedData(
    {
      name: "PharmaTreeForwarder",
      version: "1",
      chainId,
      verifyingContract: forwarderAddress,
    },
    FORWARD_REQUEST_TYPES,
    {
      from,
      to: targetAddress,
      value: 0n,
      gas,
      nonce,
      deadline,
      data,
    }
  );
  return {
    from,
    to: targetAddress,
    value: 0n,
    gas,
    deadline,
    data,
    signature,
  };
}

function assertEq(actual: unknown, expected: unknown, label: string) {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`Assertion failed (${label}): expected ${expected}, got ${actual}`);
  }
}

export async function runVerifyV3Live() {
  const dryRun = process.argv.includes("--dry-run");
  const localMode = process.argv.includes("--local") || Boolean(process.env.HARDHAT_NETWORK);
  const outArg = getArgValue("--out");
  const defaultLiveOut = path.resolve(__dirname, "../../evidence/v3-sepolia-live-proof.txt");

  const v3Artifact = loadArtifact("PharmaTreeV3");
  const fwdArtifact = loadArtifact("PharmaTreeForwarder");

  const lines: string[] = [];
  const log = (msg: string) => {
    console.log(msg);
    lines.push(msg);
  };

  if (dryRun) {
    const configuredV3 =
      process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT ||
      process.env.SEPOLIA_V3_CONTRACT_ADDRESS ||
      "<UNSET_SEPOLIA_V3_CONTRACT>";
    const configuredForwarder =
      process.env.NEXT_PUBLIC_TRUSTED_FORWARDER ||
      process.env.TRUSTED_FORWARDER ||
      "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c";

    log("================================================================================");
    log("          PharmaTreeV3 Live Proof Scenario (§5E) — DRY RUN");
    log("================================================================================");
    log(`PharmaTreeV3 ABI functions : ${v3Artifact.abi.filter((x) => x.type === "function").length}`);
    log(`Target V3 Contract         : ${configuredV3}`);
    log(`Trusted Forwarder          : ${configuredForwarder}`);
    log(`Target Transcript Path     : ${outArg ? path.resolve(outArg) : defaultLiveOut}`);
    log("Steps verified in scenario :");
    log("  1. Verify defaultAdmin(), trustedForwarder, and role grants");
    log("  2. createBatch + registerUnits (10 PT1 units)");
    log("  3. createBox + addUnits + sealBox for Box 1 (5 units) and Box 2 (5 units)");
    log("  4. shipBox(Box 1 -> receiver) + EIP-712 ReceiveBox VERIFIED receipt (0 exceptions)");
    log("  5. shipBox(Box 2 -> receiver) + EIP-712 ReceiveBox with 1 exception unit -> Quarantined");
    log("  6. ForwardRequest sellUnit(Box 1 unit[0]) -> Sold terminal state & effectiveOwner check");
    log("  7. Verify batchInfo, boxInfo, unitInfo, and emitted event logs");
    log("DRY RUN COMPLETE (no live transactions broadcast).");
    return;
  }

  let provider: ethers.Provider;
  let manufacturer: ethers.Signer;
  let receiver: ethers.Signer;
  let relayer: ethers.Signer;
  let v3Address: string;
  let forwarderAddress: string;
  let chainId: bigint;

  if (localMode) {
    if (process.env.HARDHAT_NETWORK) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const hre = require("hardhat");
      provider = hre.ethers.provider;
      const signers = await hre.ethers.getSigners();
      const [deployer, safeAdmin, mfr, handler2, _qa, relayerSigner] = signers;
      manufacturer = mfr;
      receiver = handler2;
      relayer = relayerSigner;

      const fwdFactory = new hre.ethers.ContractFactory(fwdArtifact.abi, fwdArtifact.bytecode, deployer);
      const fwd = await fwdFactory.deploy("PharmaTreeForwarder");
      await fwd.waitForDeployment();
      forwarderAddress = await fwd.getAddress();

      const v3Factory = new hre.ethers.ContractFactory(v3Artifact.abi, v3Artifact.bytecode, deployer);
      const v3 = await v3Factory.deploy(forwarderAddress, safeAdmin.address);
      await v3.waitForDeployment();
      v3Address = await v3.getAddress();

      const v3Admin = new ethers.Contract(v3Address, v3Artifact.abi, safeAdmin);
      await (await v3Admin.grantRole(ethers.id("MANUFACTURER_ROLE"), mfr.address)).wait();
      await (await v3Admin.grantRole(ethers.id("HANDLER_ROLE"), handler2.address)).wait();
      await (await v3Admin.grantRole(ethers.id("DISPENSER_ROLE"), handler2.address)).wait();

      chainId = (await provider.getNetwork()).chainId;
    } else {
      const rpcUrl = process.env.RPC_URL || "http://127.0.0.1:8545";
      provider = new ethers.JsonRpcProvider(rpcUrl);
      const deployer = new ethers.Wallet(
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
        provider
      );
      manufacturer = new ethers.Wallet(
        "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
        provider
      );
      receiver = new ethers.Wallet(
        "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
        provider
      );
      relayer = new ethers.Wallet(
        "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
        provider
      );

      let nonce = await provider.getTransactionCount(deployer.address, "latest");
      const fwdFactory = new ethers.ContractFactory(fwdArtifact.abi, fwdArtifact.bytecode, deployer);
      const fwd = await fwdFactory.deploy("PharmaTreeForwarder", { nonce: nonce++ });
      await fwd.waitForDeployment();
      forwarderAddress = await fwd.getAddress();

      const v3Factory = new ethers.ContractFactory(v3Artifact.abi, v3Artifact.bytecode, deployer);
      const v3 = await v3Factory.deploy(forwarderAddress, deployer.address, { nonce: nonce++ });
      await v3.waitForDeployment();
      v3Address = await v3.getAddress();

      const v3Admin = new ethers.Contract(v3Address, v3Artifact.abi, deployer);
      await (await v3Admin.grantRole(ethers.id("MANUFACTURER_ROLE"), await manufacturer.getAddress(), { nonce: nonce++ })).wait();
      await (await v3Admin.grantRole(ethers.id("HANDLER_ROLE"), await receiver.getAddress(), { nonce: nonce++ })).wait();
      await (await v3Admin.grantRole(ethers.id("DISPENSER_ROLE"), await receiver.getAddress(), { nonce: nonce++ })).wait();

      chainId = (await provider.getNetwork()).chainId;
    }
  } else {
    const rpcUrl = (process.env.SEPOLIA_RPC_URL || process.env.RPC_URL || "").trim();
    v3Address = (
      process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT ||
      process.env.SEPOLIA_V3_CONTRACT_ADDRESS ||
      ""
    ).trim();
    forwarderAddress = (
      process.env.NEXT_PUBLIC_TRUSTED_FORWARDER ||
      process.env.TRUSTED_FORWARDER ||
      "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c"
    ).trim();

    const mfrKey = (process.env.SEPOLIA_PRIVATE_KEY_MANUFACTURER || "").trim();
    const rxKey = (
      process.env.SEPOLIA_PRIVATE_KEY_PHARMACY ||
      process.env.SEPOLIA_PRIVATE_KEY_HANDLER ||
      process.env.SEPOLIA_PRIVATE_KEY_DISTRIBUTOR ||
      ""
    ).trim();
    const relayerKey = (process.env.RELAYER_PRIVATE_KEY || mfrKey).trim();

    if (!rpcUrl || !v3Address || !ethers.isAddress(v3Address)) {
      throw new Error(
        "Live Sepolia mode requires SEPOLIA_RPC_URL and NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT (or SEPOLIA_V3_CONTRACT_ADDRESS). Use --dry-run or --local otherwise."
      );
    }
    if (!mfrKey || !rxKey) {
      throw new Error(
        "Live Sepolia mode requires SEPOLIA_PRIVATE_KEY_MANUFACTURER and SEPOLIA_PRIVATE_KEY_PHARMACY (or SEPOLIA_PRIVATE_KEY_HANDLER)."
      );
    }

    provider = new ethers.JsonRpcProvider(rpcUrl);
    manufacturer = new ethers.Wallet(mfrKey.startsWith("0x") ? mfrKey : `0x${mfrKey}`, provider);
    receiver = new ethers.Wallet(rxKey.startsWith("0x") ? rxKey : `0x${rxKey}`, provider);
    relayer = new ethers.Wallet(relayerKey.startsWith("0x") ? relayerKey : `0x${relayerKey}`, provider);
    chainId = (await provider.getNetwork()).chainId;
  }

  const mfrAddr = await manufacturer.getAddress();
  const rxAddr = await receiver.getAddress();
  const relayerAddr = await relayer.getAddress();

  const v3 = new ethers.Contract(v3Address, v3Artifact.abi, provider);
  const v3Iface = new ethers.Interface(v3Artifact.abi);
  const forwarder = new ethers.Contract(forwarderAddress, fwdArtifact.abi, relayer);

  log("================================================================================");
  log("          PharmaTreeV3 On-Chain Proof Transcript (§5E)");
  log("================================================================================");
  log(`Timestamp          : ${new Date().toISOString()}`);
  log(`Chain ID           : ${chainId.toString()}`);
  log(`PharmaTreeV3       : ${v3Address}`);
  log(`Trusted Forwarder  : ${forwarderAddress}`);
  log(`Default Admin      : ${await v3.defaultAdmin()}`);
  log(`Admin Delay (sec)  : ${(await v3.defaultAdminDelay()).toString()}`);
  log(`Manufacturer       : ${mfrAddr}`);
  log(`Receiver/Dispenser : ${rxAddr}`);
  log(`Gasless Relayer    : ${relayerAddr}`);

  // 1. Verify roles
  const hasMfr = await v3.hasRole(ethers.id("MANUFACTURER_ROLE"), mfrAddr);
  const hasRxHandler = await v3.hasRole(ethers.id("HANDLER_ROLE"), rxAddr);
  const hasRxDispenser = await v3.hasRole(ethers.id("DISPENSER_ROLE"), rxAddr);
  if (!hasMfr || !hasRxHandler || !hasRxDispenser) {
    throw new Error(
      `Missing on-chain roles (mfr=${hasMfr}, rxHandler=${hasRxHandler}, rxDispenser=${hasRxDispenser})`
    );
  }
  log("✓ Verified MANUFACTURER_ROLE, HANDLER_ROLE, and DISPENSER_ROLE grants");

  // 2. Create batch + register 10 PT1 units via ERC-2771 forwarder
  const gtin = "00300123456785";
  const lot = `V3-LIVE-${Date.now()}`;
  const gtinHash = ethers.keccak256(ethers.toUtf8Bytes(gtin));
  const lotHash = ethers.keccak256(ethers.toUtf8Bytes(lot));
  const expiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;

  const createBatchData = v3Iface.encodeFunctionData("createBatch", [gtinHash, lotHash, expiry, 10]);
  const fwdCreateBatch = await buildForwardRequest(manufacturer, forwarder, chainId, v3Address, createBatchData);
  const createBatchTx = await forwarder.execute(fwdCreateBatch);
  const createBatchRec = await createBatchTx.wait();
  const batchId = Number(await v3.batchCounter());
  log(`✓ Batch #${batchId} created via Forwarder (tx=${createBatchRec.hash})`);

  const unitHashes = Array.from({ length: 10 }, (_, i) =>
    computePt1Hash(gtin, lot, `LIVE-SN-${lot}-${String(i + 1).padStart(3, "0")}`)
  );
  const regData = v3Iface.encodeFunctionData("registerUnits", [batchId, unitHashes]);
  const fwdReg = await buildForwardRequest(manufacturer, forwarder, chainId, v3Address, regData, 3_500_000n);
  const regTx = await forwarder.execute(fwdReg);
  const regRec = await regTx.wait();
  log(`✓ Registered 10 PT1 units into Batch #${batchId} (tx=${regRec.hash})`);

  // 3. Create 2 boxes of 5 units each, pack & seal
  const box1Id = BigInt("0x" + crypto.randomBytes(16).toString("hex"));
  const box2Id = BigInt("0x" + crypto.randomBytes(16).toString("hex"));

  for (const [label, bId, slice] of [
    ["Box 1", box1Id, unitHashes.slice(0, 5)],
    ["Box 2", box2Id, unitHashes.slice(5, 10)],
  ] as const) {
    const cReq = await buildForwardRequest(
      manufacturer,
      forwarder,
      chainId,
      v3Address,
      v3Iface.encodeFunctionData("createBox", [bId])
    );
    await (await forwarder.execute(cReq)).wait();

    const aReq = await buildForwardRequest(
      manufacturer,
      forwarder,
      chainId,
      v3Address,
      v3Iface.encodeFunctionData("addUnits", [bId, [...slice]]),
      2_000_000n
    );
    await (await forwarder.execute(aReq)).wait();

    const sReq = await buildForwardRequest(
      manufacturer,
      forwarder,
      chainId,
      v3Address,
      v3Iface.encodeFunctionData("sealBox", [bId])
    );
    const sRec = await (await forwarder.execute(sReq)).wait();
    log(`✓ ${label} (${bId}) created, packed (5 units), and sealed (tx=${sRec.hash})`);
  }

  // 4. Ship & Receive Box 1 in VERIFIED mode (0 exceptions)
  const ship1Req = await buildForwardRequest(
    manufacturer,
    forwarder,
    chainId,
    v3Address,
    v3Iface.encodeFunctionData("shipBox", [box1Id, rxAddr])
  );
  const ship1Rec = await (await forwarder.execute(ship1Req)).wait();
  log(`✓ Box 1 shipped to ${rxAddr} (tx=${ship1Rec.hash})`);

  const box1Pre = await v3.boxInfo(box1Id);
  const dl1 = BigInt(Math.floor(Date.now() / 1000) + 600);
  const sig1 = await signReceiveBox(receiver, chainId, v3Address, {
    boxId: box1Id,
    exceptionUnits: [],
    reason: "",
    nonce: box1Pre.receiveNonce,
    deadline: dl1,
  });
  const v3Relayer = v3.connect(relayer) as ethers.Contract;
  const rx1Tx = await v3Relayer.receiveBox(box1Id, [], "", dl1, sig1);
  const rx1Rec = await rx1Tx.wait();
  log(`✓ Box 1 received in VERIFIED mode via EIP-712 ReceiveBox (tx=${rx1Rec.hash})`);

  assertEq(await v3.effectiveOwner(unitHashes[0]), rxAddr, "Box 1 unit[0] effectiveOwner after receiveBox");

  // 5. Ship & Receive Box 2 with 1 exception unit -> Quarantined & owned by manufacturer
  const ship2Req = await buildForwardRequest(
    manufacturer,
    forwarder,
    chainId,
    v3Address,
    v3Iface.encodeFunctionData("shipBox", [box2Id, rxAddr])
  );
  await (await forwarder.execute(ship2Req)).wait();

  const box2Pre = await v3.boxInfo(box2Id);
  const exceptedUnit = unitHashes[9];
  const exReason = "Missing unit during live verification";
  const dl2 = BigInt(Math.floor(Date.now() / 1000) + 600);
  const sig2 = await signReceiveBox(receiver, chainId, v3Address, {
    boxId: box2Id,
    exceptionUnits: [exceptedUnit],
    reason: exReason,
    nonce: box2Pre.receiveNonce,
    deadline: dl2,
  });
  const rx2Tx = await v3Relayer.receiveBox(box2Id, [exceptedUnit], exReason, dl2, sig2);
  const rx2Rec = await rx2Tx.wait();
  log(`✓ Box 2 received with 1 exception unit (tx=${rx2Rec.hash})`);

  const exInfo = await v3.unitInfo(exceptedUnit);
  assertEq(Number(exInfo.status), 3, "Excepted unit status == Quarantined (3)");
  assertEq(exInfo.owner, mfrAddr, "Excepted unit owner == manufacturer");
  assertEq(exInfo.boxId, 0, "Excepted unit detached from box");

  // 6. Sell 1 unit from Box 1 via ForwardRequest
  const soldUnit = unitHashes[0];
  const sellReq = await buildForwardRequest(
    receiver,
    forwarder,
    chainId,
    v3Address,
    v3Iface.encodeFunctionData("sellUnit", [soldUnit])
  );
  const sellRec = await (await forwarder.execute(sellReq)).wait();
  log(`✓ Sold unit ${soldUnit} from Box 1 via Forwarder (tx=${sellRec.hash})`);

  const soldInfo = await v3.unitInfo(soldUnit);
  assertEq(Number(soldInfo.status), 2, "Sold unit status == Sold (2)");
  assertEq(soldInfo.boxId, 0, "Sold unit detached from box");

  const box1Post = await v3.boxInfo(box1Id);
  assertEq(Number(box1Post.memberCount), 4, "Box 1 memberCount decremented to 4");

  const batchPost = await v3.batchInfo(batchId);
  assertEq(Number(batchPost.registeredCount), 10, "Batch registeredCount == 10");
  assertEq(Number(batchPost.activeCount), 8, "Batch activeCount == 8");
  assertEq(Number(batchPost.soldCount), 1, "Batch soldCount == 1");
  assertEq(Number(batchPost.quarantinedCount), 1, "Batch quarantinedCount == 1");

  log("✓ Batch & Box conservation invariants verified on-chain!");
  log("================================================================================");

  if (outArg || !localMode) {
    const outPath = outArg ? path.resolve(outArg) : defaultLiveOut;
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, lines.join("\n") + "\n", "utf8");
    console.log(`[verify-v3-live] Transcript written to ${outPath}`);
  }
}

if (require.main === module || (process.argv[1] && process.argv[1].endsWith("verify-v3-live.ts"))) {
  runVerifyV3Live()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[verify-v3-live] Error:", err?.message || err);
      process.exit(1);
    });
}
