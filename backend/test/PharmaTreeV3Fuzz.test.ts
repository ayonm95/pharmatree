import { expect } from "chai";
import hre, { ethers, network } from "hardhat";
import { spawn } from "child_process";
import os from "os";
import path from "path";
import { deployPharmaTreeV3Fixture } from "./fixtures/pharmaTreeV3Fixture";
import {
  PharmaTreeV3Model,
  ModelError,
  ROLE_MANUFACTURER,
  ROLE_HANDLER,
  ROLE_DISPENSER,
  ROLE_QA,
  normAddr,
} from "./model/PharmaTreeV3Model";

const IS_COVERAGE =
  Boolean((hre as unknown as Record<string, unknown>).__SOLIDITY_COVERAGE_RUNNING) ||
  Boolean((global as Record<string, unknown>).__coverage__) ||
  hre.config.paths.artifacts !== path.join(hre.config.paths.root, "artifacts");
const FUZZ_SEQUENCES = Number(process.env.FUZZ_SEQUENCES || (IS_COVERAGE ? "50" : "20000"));
const STEPS_PER_SEQUENCE = 40;
const SHARD_ACTIVE = process.env.FUZZ_SHARD_ACTIVE === "1";
const SHARD_START = Number(process.env.FUZZ_SHARD_START || "0");
const SHARD_END = Number(process.env.FUZZ_SHARD_END || String(FUZZ_SEQUENCES));

function createRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, maxInclusive: number): number {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

describe("PharmaTreeV3 Differential Fuzz & Invariant Suite (Contract vs Model)", function () {
  // Allow sufficient timeout for 20,000 x 40 = 800,000 steps
  this.timeout(0);

  it(`matches TS reference model & holds Invariants 1–9 across ${
    SHARD_ACTIVE ? `${SHARD_END - SHARD_START} (shard ${SHARD_START}..${SHARD_END})` : FUZZ_SEQUENCES
  } sequences x ${STEPS_PER_SEQUENCE} steps`, async function () {
    if (!SHARD_ACTIVE && FUZZ_SEQUENCES > 400) {
      const concurrency = Math.min(4, Math.max(2, os.cpus().length));
      const shardSize = 200;
      const shards: Array<{ id: number; start: number; end: number }> = [];
      for (let start = 0, id = 0; start < FUZZ_SEQUENCES; start += shardSize, id++) {
        shards.push({ id, start, end: Math.min(FUZZ_SEQUENCES, start + shardSize) });
      }
      const backendDir = path.resolve(__dirname, "..");
      const globalStart = Date.now();
      let aggSteps = 0;
      let aggOk = 0;
      let aggRev = 0;
      let nextIdx = 0;

      const runWorker = async () => {
        while (true) {
          const idx = nextIdx++;
          if (idx >= shards.length) return;
          const shard = shards[idx];
          await new Promise<void>((resolve, reject) => {
            const child = spawn("npx", ["hardhat", "test", "test/PharmaTreeV3Fuzz.test.ts", "--no-compile"], {
              cwd: backendDir,
              env: {
                ...process.env,
                TS_NODE_TRANSPILE_ONLY: "1",
                FUZZ_SHARD_ACTIVE: "1",
                FUZZ_SHARD_START: String(shard.start),
                FUZZ_SHARD_END: String(shard.end),
                FUZZ_SEQUENCES: String(FUZZ_SEQUENCES),
              },
              stdio: ["ignore", "pipe", "pipe"],
            });
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (d) => {
              const s = d.toString();
              stdout += s;
              for (const line of s.split("\n")) {
                if (line.includes("[FUZZ")) console.log(`[S${shard.id}] ${line}`);
              }
            });
            child.stderr.on("data", (d) => {
              stderr += d.toString();
            });
            child.on("close", (code) => {
              if (code !== 0) {
                reject(
                  new Error(`Shard ${shard.id} (${shard.start}..${shard.end}) failed (code ${code}):\n${stdout}\n${stderr}`)
                );
                return;
              }
              const m = stdout.match(/\[FUZZ SUMMARY\] sequences=\d+ steps=(\d+) succeeded=(\d+) reverted=(\d+)/);
              if (m) {
                aggSteps += Number(m[1]);
                aggOk += Number(m[2]);
                aggRev += Number(m[3]);
              }
              resolve();
            });
          });
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
      const totalSec = ((Date.now() - globalStart) / 1000).toFixed(2);
      expect(aggSteps).to.equal(FUZZ_SEQUENCES * STEPS_PER_SEQUENCE);
      console.log(
        `[FUZZ TOTAL] concurrency=${concurrency} shards=${shards.length} sequences=${FUZZ_SEQUENCES} steps=${aggSteps} succeeded=${aggOk} reverted=${aggRev} duration=${totalSec}s`
      );
      return;
    }

    const fix = await deployPharmaTreeV3Fixture();
    const { pharmaTreeV3, v3Address, chainId, safeAdmin, manufacturer, handler1, handler2, qa } = fix;
    const iface = pharmaTreeV3.interface;

    // Derive deterministic Hardhat test private keys for fast synchronous EIP-712 signing
    const mnemonic = ethers.Mnemonic.fromPhrase("test test test test test test test test test test test junk");
    const signingKeys = new Map<string, ethers.SigningKey>();
    for (let i = 0; i < 10; i++) {
      const hd = ethers.HDNodeWallet.fromMnemonic(mnemonic, `m/44'/60'/0'/0/${i}`);
      signingKeys.set(normAddr(hd.address), new ethers.SigningKey(hd.privateKey));
    }

    const domainSeparator = ethers.TypedDataEncoder.hashDomain({
      name: "PharmaTreeV3",
      version: "3",
      chainId,
      verifyingContract: v3Address,
    });
    const RECEIVE_BOX_TYPEHASH = await pharmaTreeV3.RECEIVE_BOX_TYPEHASH();

    function fastSignReceiveBox(
      signerAddr: string,
      boxId: bigint,
      exceptionUnits: string[],
      reason: string,
      nonce: bigint,
      deadline: number
    ): string {
      const key = signingKeys.get(normAddr(signerAddr));
      if (!key) throw new Error(`Missing signing key for ${signerAddr}`);
      const exHash =
        exceptionUnits.length === 0
          ? ethers.keccak256("0x")
          : ethers.solidityPackedKeccak256(
              exceptionUnits.map(() => "bytes32"),
              exceptionUnits
            );
      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes(reason));
      const structHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["bytes32", "uint128", "bytes32", "bytes32", "uint64", "uint256"],
          [RECEIVE_BOX_TYPEHASH, boxId, exHash, reasonHash, nonce, deadline]
        )
      );
      const digest = ethers.keccak256(ethers.solidityPacked(["string", "bytes32", "bytes32"], ["\x19\x01", domainSeparator, structHash]));
      return key.sign(digest).serialized;
    }

    const actors = [manufacturer.address, handler1.address, handler2.address, qa.address, safeAdmin.address];
    const operators = [manufacturer.address, handler1.address, handler2.address];

    const gtinHash = ethers.keccak256(ethers.toUtf8Bytes("03000123456789"));
    const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("FUZZ-REASON"));
    const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("FUZZ-EVIDENCE"));

    const assertEq = (actual: unknown, expected: unknown, label: string) => {
      if (actual !== expected) {
        throw new Error(`Parity mismatch (${label}): expected ${String(expected)}, got ${String(actual)}`);
      }
    };

    async function sendTx(from: string, fnName: string, args: unknown[]): Promise<boolean> {
      const data = iface.encodeFunctionData(fnName, args);
      try {
        await network.provider.request({
          method: "eth_sendTransaction",
          params: [
            {
              from,
              to: v3Address,
              data,
              gas: "0x4c4b40",
              maxFeePerGas: "0x77359400",
              maxPriorityFeePerGas: "0x3b9aca00",
            },
          ],
        });
        return true;
      } catch (e) {
        if (process.env.DEBUG_FUZZ) {
          console.error(`TX REVERT ${fnName}:`, (e as Error).message);
        }
        return false;
      }
    }

    async function callView(fnName: string, args: unknown[]) {
      const data = iface.encodeFunctionData(fnName, args);
      const raw = (await network.provider.request({
        method: "eth_call",
        params: [{ to: v3Address, data }, "latest"],
      })) as string;
      return iface.decodeFunctionResult(fnName, raw);
    }

    const startTime = Date.now();
    let totalSteps = 0;
    let totalSucceeded = 0;
    let totalReverted = 0;

    const initBlock = (await network.provider.request({
      method: "eth_getBlockByNumber",
      params: ["latest", false],
    })) as { timestamp: string };
    let currentTimestamp = Number(BigInt(initBlock.timestamp));
    let globalBatchCounter = 0;

    const seqStart = SHARD_ACTIVE ? SHARD_START : 0;
    const seqEnd = SHARD_ACTIVE ? SHARD_END : FUZZ_SEQUENCES;
    const seqTotal = seqEnd - seqStart;

    for (let seq = seqStart; seq < seqEnd; seq++) {
      const model = new PharmaTreeV3Model(safeAdmin.address);
      model.batchCounter = globalBatchCounter;
      model.grantRole(safeAdmin.address, ROLE_MANUFACTURER, manufacturer.address);
      model.grantRole(safeAdmin.address, ROLE_HANDLER, handler1.address);
      model.grantRole(safeAdmin.address, ROLE_HANDLER, handler2.address);
      model.grantRole(safeAdmin.address, ROLE_DISPENSER, handler2.address);
      model.grantRole(safeAdmin.address, ROLE_QA, qa.address);

      const rng = createRng(seq + 1);
      const trackedBatches: number[] = [];
      const trackedBoxes: bigint[] = [];
      const trackedUnits: string[] = [];
      let unitSeq = 0;
      let boxSeq = 0;

      // Seed initial batch + units + box for faster state exploration
      const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

      for (let step = 0; step < STEPS_PER_SEQUENCE; step++) {
        totalSteps++;
        // 85% state-aware valid-candidate action selection, 15% purely random adversarial action
        let action: number;
        if (step === 0) {
          action = 0;
        } else if (step === 1) {
          action = 1;
        } else if (rng() < 0.85) {
          const openBoxes = trackedBoxes.filter((id) => model.boxes.get(id)?.status === 1);
          const nonEmptyOpenBoxes = openBoxes.filter((id) => (model.boxes.get(id)?.memberCount ?? 0) > 0);
          const shippableBoxes = trackedBoxes.filter((id) => {
            const st = model.boxes.get(id)?.status;
            return st === 2 || st === 4;
          });
          const shippedBoxes = trackedBoxes.filter((id) => model.boxes.get(id)?.status === 3);
          const receivedBoxes = trackedBoxes.filter((id) => model.boxes.get(id)?.status === 4);
          const hasLooseMfrUnits = trackedUnits.some((h) => {
            const u = model.units.get(h);
            return u && u.status === 1 && u.boxId === 0n;
          });
          const hasQuarantined = trackedUnits.some((h) => model.units.get(h)?.status === 3);
          const hasRecalledBatch = trackedBatches.some((b) => model.batches.get(b)?.recalled);
          const hasPendingClear = trackedBatches.some((b) => model.batches.get(b)?.recallClearPending);
          const candidates: number[] = [1, 3];
          if (hasLooseMfrUnits && openBoxes.length > 0) candidates.push(4, 4);
          if (nonEmptyOpenBoxes.length > 0) candidates.push(6, 6);
          if (shippableBoxes.length > 0) candidates.push(7, 7);
          if (shippedBoxes.length > 0) candidates.push(9, 9, 8);
          if (receivedBoxes.length > 0) candidates.push(5, 10, 10);
          if (trackedUnits.length > 0) candidates.push(10, 11);
          if (hasQuarantined) candidates.push(12);
          if (trackedBatches.length > 0 && !hasRecalledBatch) candidates.push(13);
          if (hasRecalledBatch || hasPendingClear) candidates.push(13, 13);
          candidates.push(2);
          action = pick(candidates);
        } else {
          action = randInt(rng, 0, 14);
        }
        const caller =
          action === 0 || action === 1
            ? rng() < 0.85
              ? manufacturer.address
              : pick(actors)
            : action === 10
              ? rng() < 0.75
                ? handler2.address
                : pick(actors)
              : action === 11 || action === 12
                ? rng() < 0.8
                  ? qa.address
                  : pick(actors)
                : rng() < 0.85
                  ? pick(operators)
                  : pick(actors);

        const touchedBatches = new Set<number>();
        const touchedBoxes = new Set<bigint>();
        const touchedUnits = new Set<string>();

        let modelOk = true;
        let contractOk = true;
        // Hardhat automine naturally advances block.timestamp by +1s per mined block unless evm_setNextBlockTimestamp is used
        let nextTimestamp = currentTimestamp + 1;
        let customTimeJump = false;

        try {
          switch (action) {
            case 0: {
              // createBatch
              const lotHash = ethers.keccak256(ethers.toUtf8Bytes(`LOT-${seq}-${step}`));
              const expiry = nextTimestamp + (rng() < 0.9 ? 30 * 86400 : -10);
              const declared = rng() < 0.9 ? randInt(rng, 3, 12) : 0;
              try {
                const bid = model.createBatch(caller, gtinHash, lotHash, expiry, declared, nextTimestamp);
                trackedBatches.push(bid);
                touchedBatches.add(bid);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "createBatch", [gtinHash, lotHash, expiry, declared]);
              break;
            }
            case 1: {
              // registerUnits
              const bid = trackedBatches.length > 0 ? pick(trackedBatches) : 999999;
              const count = randInt(rng, 1, 3);
              const hashes: string[] = [];
              for (let i = 0; i < count; i++) {
                const reuse = trackedUnits.length > 0 && rng() < 0.1;
                hashes.push(
                  reuse
                    ? pick(trackedUnits)
                    : ethers.keccak256(ethers.toUtf8Bytes(`U-${seq}-${step}-${unitSeq++}`))
                );
              }
              try {
                model.registerUnits(caller, bid, hashes);
                for (const h of hashes) {
                  if (!trackedUnits.includes(h)) trackedUnits.push(h);
                  touchedUnits.add(h);
                }
                touchedBatches.add(bid);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "registerUnits", [bid, hashes]);
              break;
            }
            case 2: {
              // closeBatch or reopenBatch
              const bid = trackedBatches.length > 0 ? pick(trackedBatches) : 999999;
              if (rng() < 0.5) {
                try {
                  model.closeBatch(caller, bid);
                  touchedBatches.add(bid);
                } catch (e) {
                  if (!(e instanceof ModelError)) throw e;
                  modelOk = false;
                }
                contractOk = await sendTx(caller, "closeBatch", [bid]);
              } else {
                try {
                  model.reopenBatch(caller, bid, reasonHash);
                  touchedBatches.add(bid);
                } catch (e) {
                  if (!(e instanceof ModelError)) throw e;
                  modelOk = false;
                }
                contractOk = await sendTx(caller, "reopenBatch", [bid, reasonHash]);
              }
              break;
            }
            case 3: {
              // createBox
              const reuseBox = trackedBoxes.length > 0 && rng() < 0.1;
              const boxId = reuseBox ? pick(trackedBoxes) : BigInt((seq + 1) * 1000 + ++boxSeq);
              try {
                model.createBox(caller, boxId);
                if (!trackedBoxes.includes(boxId)) trackedBoxes.push(boxId);
                touchedBoxes.add(boxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "createBox", [boxId]);
              break;
            }
            case 4: {
              // addUnits
              const boxId = trackedBoxes.length > 0 ? pick(trackedBoxes) : 999999n;
              const unitList =
                trackedUnits.length > 0
                  ? Array.from({ length: randInt(rng, 1, Math.min(2, trackedUnits.length)) }, () => pick(trackedUnits))
                  : [ethers.keccak256("0x01")];
              const box = model.boxes.get(boxId);
              const actor = box && rng() < 0.85 ? box.owner : caller;
              try {
                model.addUnits(actor, boxId, unitList, nextTimestamp);
                touchedBoxes.add(boxId);
                unitList.forEach((h) => touchedUnits.add(h));
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(actor, "addUnits", [boxId, unitList]);
              break;
            }
            case 5: {
              // removeUnits
              const boxId = trackedBoxes.length > 0 ? pick(trackedBoxes) : 999999n;
              const box = model.boxes.get(boxId);
              const actor = box && rng() < 0.85 ? box.owner : caller;
              const inBox = trackedUnits.filter((h) => model.units.get(h)?.boxId === boxId);
              const unitList =
                inBox.length > 0
                  ? [pick(inBox)]
                  : trackedUnits.length > 0
                    ? [pick(trackedUnits)]
                    : [ethers.keccak256("0x01")];
              try {
                model.removeUnits(actor, boxId, unitList);
                touchedBoxes.add(boxId);
                unitList.forEach((h) => touchedUnits.add(h));
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(actor, "removeUnits", [boxId, unitList]);
              break;
            }
            case 6: {
              // sealBox
              const boxId = trackedBoxes.length > 0 ? pick(trackedBoxes) : 999999n;
              const box = model.boxes.get(boxId);
              const actor = box && rng() < 0.85 ? box.owner : caller;
              try {
                model.sealBox(actor, boxId);
                touchedBoxes.add(boxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(actor, "sealBox", [boxId]);
              break;
            }
            case 7: {
              // shipBox
              const boxId = trackedBoxes.length > 0 ? pick(trackedBoxes) : 999999n;
              const box = model.boxes.get(boxId);
              const actor = box && rng() < 0.85 ? box.owner : caller;
              const otherOps = operators.filter((o) => o !== actor);
              const receiver = rng() < 0.85 && otherOps.length > 0 ? pick(otherOps) : pick(actors);
              try {
                model.shipBox(actor, boxId, receiver, nextTimestamp);
                touchedBoxes.add(boxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(actor, "shipBox", [boxId, receiver]);
              break;
            }
            case 8: {
              // cancelShipment
              const boxId = trackedBoxes.length > 0 ? pick(trackedBoxes) : 999999n;
              const box = model.boxes.get(boxId);
              const actor = box && rng() < 0.85 ? box.owner : caller;
              try {
                model.cancelShipment(actor, boxId);
                touchedBoxes.add(boxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(actor, "cancelShipment", [boxId]);
              break;
            }
            case 9: {
              // receiveBox
              const boxId = trackedBoxes.length > 0 ? pick(trackedBoxes) : 999999n;
              const box = model.boxes.get(boxId);
              const inBox = trackedUnits.filter((h) => model.units.get(h)?.boxId === boxId);
              const exUnits = inBox.length > 0 && rng() < 0.25 ? [pick(inBox)] : [];
              const reason = exUnits.length > 0 ? "Damaged" : "";
              const deadline = rng() < 0.9 ? nextTimestamp + 3600 : nextTimestamp - 10;
              const signerAddr =
                box && box.intendedReceiver !== ethers.ZeroAddress && rng() < 0.85
                  ? box.intendedReceiver
                  : pick(operators);
              const nonce = box ? box.receiveNonce : 0n;
              const sig = fastSignReceiveBox(signerAddr, boxId, exUnits, reason, nonce, deadline);

              try {
                model.receiveBox(boxId, exUnits, reason, deadline, signerAddr, nextTimestamp);
                touchedBoxes.add(boxId);
                if (box && box.batchId > 0) touchedBatches.add(box.batchId);
                inBox.forEach((h) => touchedUnits.add(h));
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "receiveBox", [boxId, exUnits, reason, deadline, sig]);
              break;
            }
            case 10: {
              // sellUnit
              const uHash = trackedUnits.length > 0 ? pick(trackedUnits) : ethers.keccak256("0x01");
              const uBefore = model.units.get(uHash);
              const prevBoxId = uBefore ? uBefore.boxId : 0n;
              try {
                model.sellUnit(caller, uHash, nextTimestamp);
                touchedUnits.add(uHash);
                if (uBefore) touchedBatches.add(uBefore.batchId);
                if (prevBoxId !== 0n) touchedBoxes.add(prevBoxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "sellUnit", [uHash]);
              break;
            }
            case 11: {
              // quarantine
              const uHash = trackedUnits.length > 0 ? pick(trackedUnits) : ethers.keccak256("0x01");
              const uBefore = model.units.get(uHash);
              const prevBoxId = uBefore ? uBefore.boxId : 0n;
              try {
                model.quarantine(caller, [uHash], reasonHash);
                touchedUnits.add(uHash);
                if (uBefore) touchedBatches.add(uBefore.batchId);
                if (prevBoxId !== 0n) touchedBoxes.add(prevBoxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "quarantine", [[uHash], reasonHash]);
              break;
            }
            case 12: {
              // releaseQuarantine
              const uHash = trackedUnits.length > 0 ? pick(trackedUnits) : ethers.keccak256("0x01");
              const uBefore = model.units.get(uHash);
              try {
                model.releaseQuarantine(caller, [uHash], evidenceHash);
                touchedUnits.add(uHash);
                if (uBefore) touchedBatches.add(uBefore.batchId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              contractOk = await sendTx(caller, "releaseQuarantine", [[uHash], evidenceHash]);
              break;
            }
            case 13: {
              // recallBatch / proposeClearRecall / clearRecall / cancelClearRecall
              const bid = trackedBatches.length > 0 ? pick(trackedBatches) : 999999;
              const sub = randInt(rng, 0, 3);
              if (sub === 0) {
                const actor = rng() < 0.8 ? qa.address : caller;
                try {
                  model.recallBatch(actor, bid, reasonHash);
                  touchedBatches.add(bid);
                } catch (e) {
                  if (!(e instanceof ModelError)) throw e;
                  modelOk = false;
                }
                contractOk = await sendTx(actor, "recallBatch", [bid, reasonHash]);
              } else if (sub === 1) {
                const actor = rng() < 0.8 ? qa.address : caller;
                try {
                  model.proposeClearRecall(actor, bid, evidenceHash, nextTimestamp);
                  touchedBatches.add(bid);
                } catch (e) {
                  if (!(e instanceof ModelError)) throw e;
                  modelOk = false;
                }
                contractOk = await sendTx(actor, "proposeClearRecall", [bid, evidenceHash]);
              } else if (sub === 2) {
                nextTimestamp = currentTimestamp + 86401;
                customTimeJump = true;
                const actor = rng() < 0.85 ? safeAdmin.address : caller;
                try {
                  model.clearRecall(actor, bid, nextTimestamp);
                  touchedBatches.add(bid);
                } catch (e) {
                  if (!(e instanceof ModelError)) throw e;
                  modelOk = false;
                }
                await network.provider.request({ method: "evm_setNextBlockTimestamp", params: [nextTimestamp] });
                contractOk = await sendTx(actor, "clearRecall", [bid]);
              } else {
                const actor = rng() < 0.8 ? qa.address : caller;
                try {
                  model.cancelClearRecall(actor, bid);
                  touchedBatches.add(bid);
                } catch (e) {
                  if (!(e instanceof ModelError)) throw e;
                  modelOk = false;
                }
                contractOk = await sendTx(actor, "cancelClearRecall", [bid]);
              }
              break;
            }
            case 14: {
              // Fast-forward time slightly (0.5 day) and check a random valid/invalid sell or add
              nextTimestamp = currentTimestamp + 43200;
              customTimeJump = true;
              const uHash = trackedUnits.length > 0 ? pick(trackedUnits) : ethers.keccak256("0x01");
              const uBefore = model.units.get(uHash);
              const prevBoxId = uBefore ? uBefore.boxId : 0n;
              try {
                model.sellUnit(handler2.address, uHash, nextTimestamp);
                touchedUnits.add(uHash);
                if (uBefore) touchedBatches.add(uBefore.batchId);
                if (prevBoxId !== 0n) touchedBoxes.add(prevBoxId);
              } catch (e) {
                if (!(e instanceof ModelError)) throw e;
                modelOk = false;
              }
              await network.provider.request({ method: "evm_setNextBlockTimestamp", params: [nextTimestamp] });
              contractOk = await sendTx(handler2.address, "sellUnit", [uHash]);
              break;
            }
          }
        } catch (err) {
          throw new Error(`Unexpected error at seq=${seq} step=${step} action=${action}: ${String(err)}`);
        }

        if (contractOk) {
          totalSucceeded++;
        } else {
          totalReverted++;
        }
        currentTimestamp = nextTimestamp;

        assertEq(
          contractOk,
          modelOk,
          `seq=${seq} step=${step} action=${action} (modelOk=${modelOk}, contractOk=${contractOk})`
        );

        // Invariants 1-9 check after EVERY step
        model.assertInvariants();

        // Exact contract <-> model state parity check on mutated entities after EVERY step
        if (contractOk) {
          await Promise.all([
            ...Array.from(touchedBatches).map(async (bid) => {
              const cB = await callView("batchInfo", [bid]);
              const mB = model.batchInfo(bid);
              assertEq(Number(cB.status), mB.status, `batch ${bid} status`);
              assertEq(cB.recalled, mB.recalled, `batch ${bid} recalled`);
              assertEq(Number(cB.registeredCount), mB.registeredCount, `batch ${bid} registered`);
              assertEq(Number(cB.activeCount), mB.activeCount, `batch ${bid} active`);
              assertEq(Number(cB.soldCount), mB.soldCount, `batch ${bid} sold`);
              assertEq(Number(cB.quarantinedCount), mB.quarantinedCount, `batch ${bid} quarantined`);
              assertEq(cB.recallClearPending, mB.recallClearPending, `batch ${bid} recallClearPending`);
            }),
            ...Array.from(touchedBoxes).map(async (bxId) => {
              const cBox = await callView("boxInfo", [bxId]);
              const mBox = model.boxInfo(bxId);
              assertEq(normAddr(cBox.owner), mBox.owner, `box ${bxId} owner`);
              assertEq(normAddr(cBox.intendedReceiver), mBox.intendedReceiver, `box ${bxId} receiver`);
              assertEq(Number(cBox.batchId), mBox.batchId, `box ${bxId} batchId`);
              assertEq(Number(cBox.memberCount), mBox.memberCount, `box ${bxId} memberCount`);
              assertEq(Number(cBox.status), mBox.status, `box ${bxId} status`);
              assertEq(BigInt(cBox.receiveNonce), mBox.receiveNonce, `box ${bxId} nonce`);
            }),
            ...Array.from(touchedUnits).map(async (uHash) => {
              const cU = await callView("unitInfo", [uHash]);
              const mU = model.unitInfo(uHash);
              assertEq(Number(cU.batchId), mU.batchId, `unit ${uHash} batchId`);
              assertEq(normAddr(cU.owner), mU.owner, `unit ${uHash} owner`);
              assertEq(BigInt(cU.boxId), mU.boxId, `unit ${uHash} boxId`);
              assertEq(Number(cU.status), mU.status, `unit ${uHash} status`);
              assertEq(cU.batchRecalled, mU.batchRecalled, `unit ${uHash} batchRecalled`);
            }),
          ]);
        }
      }

      globalBatchCounter = model.batchCounter;
      const done = seq - seqStart + 1;
      if (done % 500 === 0 || seq + 1 === seqEnd) {
        const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(
          `[FUZZ] seq=${done}/${seqTotal} (${seq + 1}) steps=${totalSteps} ok=${totalSucceeded} rev=${totalReverted} elapsed=${elapsedSec}s`
        );
      }
    }

    const totalSec = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(
      `[FUZZ SUMMARY] sequences=${seqTotal} steps=${totalSteps} succeeded=${totalSucceeded} reverted=${totalReverted} duration=${totalSec}s`
    );
  });
});
