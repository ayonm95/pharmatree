import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import {
  deployPharmaTreeV3Fixture,
  signReceiveBox,
  BoxStatus,
} from "./fixtures/pharmaTreeV3Fixture";

describe("PharmaTreeV3 Critic Regression & Boundary Probes", function () {
  const gtinHash = ethers.keccak256(ethers.toUtf8Bytes("03000123456789"));
  const lotHash = ethers.keccak256(ethers.toUtf8Bytes("LOT-REG-1"));
  const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("REG-REASON"));
  const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("REG-EVIDENCE"));

  function makeUnitHashes(prefix: string, count: number): string[] {
    return Array.from({ length: count }, (_, i) =>
      ethers.keccak256(ethers.toUtf8Bytes(`${prefix}-${i}`))
    );
  }

  it("REGRESSION (Finding 3): cancelShipment must invalidate in-flight ReceiveBox signature before re-ship", async function () {
    const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, handler2 } =
      await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;

    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
    const units = makeUnitHashes("CANCEL-REPLAY", 3);
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

    const boxId = 7001n;
    await pharmaTreeV3.connect(manufacturer).createBox(boxId);
    await pharmaTreeV3.connect(manufacturer).addUnits(boxId, units);
    await pharmaTreeV3.connect(manufacturer).sealBox(boxId);
    await pharmaTreeV3.connect(manufacturer).shipBox(boxId, handler1.address);

    const dl1 = BigInt((await time.latest()) + 3600);
    const sig1 = await signReceiveBox(handler1, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline: dl1,
    });
    await pharmaTreeV3.connect(handler1).receiveBox(boxId, [], "", dl1, sig1);

    // handler1 ships 3-unit box to handler2 (nonce == 1)
    await pharmaTreeV3.connect(handler1).shipBox(boxId, handler2.address);
    const dl2 = BigInt((await time.latest()) + 3600);
    const sigForFirstShipment = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 1n,
      deadline: dl2,
    });

    // Malicious sender front-runs: cancels shipment, removes 2 units, re-ships 1-unit box to handler2
    await pharmaTreeV3.connect(handler1).cancelShipment(boxId);
    await pharmaTreeV3.connect(handler1).removeUnits(boxId, [units[0], units[1]]);
    await pharmaTreeV3.connect(handler1).shipBox(boxId, handler2.address);

    // Replaying the cancelled shipment's receipt signature on the modified second shipment must revert
    await expect(
      pharmaTreeV3.connect(handler1).receiveBox(boxId, [], "", dl2, sigForFirstShipment)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidReceiverSignature");
  });

  it("enforces duplicate unit checks, zero box/unit bounds, UTF-8 reason byte limit, and exact deadline", async function () {
    const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, qa } =
      await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;

    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
    const units = makeUnitHashes("BND", 4);
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

    await expect(pharmaTreeV3.connect(manufacturer).addUnits(0n, [units[0]])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxId"
    );
    await expect(pharmaTreeV3.connect(manufacturer).removeUnits(0n, [units[0]])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxId"
    );
    await expect(pharmaTreeV3.connect(qa).quarantine([ethers.ZeroHash], reasonHash)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "UnitNotFound"
    );

    await pharmaTreeV3.connect(manufacturer).createBox(10n);
    await expect(
      pharmaTreeV3.connect(manufacturer).addUnits(10n, [units[0], units[0]])
    ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitAlreadyBoxed");

    await pharmaTreeV3.connect(manufacturer).addUnits(10n, [units[0], units[1]]);
    await expect(
      pharmaTreeV3.connect(qa).quarantine([units[0], units[0]], reasonHash)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotActive");

    await pharmaTreeV3.connect(qa).quarantine([units[3]], reasonHash);
    await expect(
      pharmaTreeV3.connect(qa).releaseQuarantine([units[3], units[3]], evidenceHash)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotQuarantined");
    await pharmaTreeV3.connect(qa).releaseQuarantine([units[3]], evidenceHash);

    await pharmaTreeV3.connect(manufacturer).sealBox(10n);
    await pharmaTreeV3.connect(manufacturer).shipBox(10n, handler1.address);

    // 256 UTF-8 bytes allowed, 258 UTF-8 bytes (86 x 3-byte char) rejected
    const okUtf8 = "€".repeat(85) + "a";
    const tooLongUtf8 = "€".repeat(86);
    const dl = BigInt((await time.latest()) + 100);

    const sigBad = await signReceiveBox(handler1, v3Address, chainId, {
      boxId: 10n,
      exceptionUnits: [],
      reason: tooLongUtf8,
      nonce: 0n,
      deadline: dl,
    });
    await expect(
      pharmaTreeV3.connect(handler1).receiveBox(10n, [], tooLongUtf8, dl, sigBad)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "ReasonTooLong");

    const sigDupEx = await signReceiveBox(handler1, v3Address, chainId, {
      boxId: 10n,
      exceptionUnits: [units[0], units[0]],
      reason: okUtf8,
      nonce: 0n,
      deadline: dl,
    });
    await expect(
      pharmaTreeV3.connect(handler1).receiveBox(10n, [units[0], units[0]], okUtf8, dl, sigDupEx)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotInBox");

    // Exact deadline timestamp (block.timestamp == deadline) succeeds
    const sigExact = await signReceiveBox(handler1, v3Address, chainId, {
      boxId: 10n,
      exceptionUnits: [],
      reason: okUtf8,
      nonce: 0n,
      deadline: dl,
    });
    await time.setNextBlockTimestamp(dl);
    await pharmaTreeV3.connect(handler1).receiveBox(10n, [], okUtf8, dl, sigExact);
    expect((await pharmaTreeV3.boxInfo(10n)).status).to.equal(BoxStatus.Received);

    await expect(
      pharmaTreeV3.connect(handler1).removeUnits(10n, [units[0], units[0]])
    ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotInBox");
  });

  it("handles mid-transit sender role revocation and recall/admin delay boundaries", async function () {
    const { pharmaTreeV3, v3Address, chainId, safeAdmin, manufacturer, handler1, qa, roles } =
      await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;

    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 5);
    const units = makeUnitHashes("ROLE-MID", 2);
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);
    await pharmaTreeV3.connect(manufacturer).createBox(20n);
    await pharmaTreeV3.connect(manufacturer).addUnits(20n, units);
    await pharmaTreeV3.connect(manufacturer).sealBox(20n);
    await pharmaTreeV3.connect(manufacturer).shipBox(20n, handler1.address);

    // Revoke sender (manufacturer) mid-transit; active intendedReceiver can still receive
    await pharmaTreeV3.connect(safeAdmin).revokeRole(roles.MANUFACTURER_ROLE, manufacturer.address);
    const dl = BigInt((await time.latest()) + 3600);
    const sig = await signReceiveBox(handler1, v3Address, chainId, {
      boxId: 20n,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline: dl,
    });
    await pharmaTreeV3.connect(handler1).receiveBox(20n, [], "", dl, sig);
    expect((await pharmaTreeV3.boxInfo(20n)).owner).to.equal(handler1.address);

    // Admin delay floor: 3 days - 1s reverts, exact 3 days succeeds
    await expect(
      pharmaTreeV3.connect(safeAdmin).changeDefaultAdminDelay(3 * 86400 - 1)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "DelayBelowMinimum");
    await expect(pharmaTreeV3.connect(safeAdmin).changeDefaultAdminDelay(3 * 86400)).to.emit(
      pharmaTreeV3,
      "DefaultAdminDelayChangeScheduled"
    );

    // Recall timelock boundary & re-recall reset
    await pharmaTreeV3.connect(qa).recallBatch(1, reasonHash);
    await pharmaTreeV3.connect(qa).proposeClearRecall(1, evidenceHash);
    const b = await pharmaTreeV3.batchInfo(1);
    await time.setNextBlockTimestamp(Number(b.recallClearAfter) - 1);
    await expect(pharmaTreeV3.connect(safeAdmin).clearRecall(1)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "RecallClearTimelockActive"
    );
    await time.setNextBlockTimestamp(Number(b.recallClearAfter));
    await pharmaTreeV3.connect(safeAdmin).clearRecall(1);

    await pharmaTreeV3.connect(qa).recallBatch(1, reasonHash);
    await expect(pharmaTreeV3.connect(safeAdmin).clearRecall(1)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "RecallClearNotPending"
    );
  });
});
