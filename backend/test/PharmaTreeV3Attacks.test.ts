import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import {
  deployPharmaTreeV3Fixture,
  signReceiveBox,
  UnitStatus,
  BoxStatus,
} from "./fixtures/pharmaTreeV3Fixture";

describe("PharmaTreeV3 Attack & Defence Suite (§3.6 & §5E)", function () {
  const gtinHash = ethers.keccak256(ethers.toUtf8Bytes("03000123456789"));
  const lotHash = ethers.keccak256(ethers.toUtf8Bytes("LOT-ATK-1"));
  const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("ATK-REASON"));
  const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("ATK-EVIDENCE"));

  function unitHash(label: string): string {
    return ethers.keccak256(ethers.toUtf8Bytes(`ATK-${label}`));
  }

  async function setupShippedBox() {
    const fix = await loadFixture(deployPharmaTreeV3Fixture);
    const { pharmaTreeV3, manufacturer, handler2 } = fix;
    const expiry = (await time.latest()) + 365 * 86400;

    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
    const units = [unitHash("U1"), unitHash("U2"), unitHash("U3"), unitHash("FOREIGN")];
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

    const boxId = 0xabcdef1234567890abcdef1234567890n;
    await pharmaTreeV3.connect(manufacturer).createBox(boxId);
    await pharmaTreeV3.connect(manufacturer).addUnits(boxId, [units[0], units[1]]);
    await pharmaTreeV3.connect(manufacturer).sealBox(boxId);
    await pharmaTreeV3.connect(manufacturer).shipBox(boxId, handler2.address);

    return { ...fix, boxId, units, expiry };
  }

  it("Attack 1 (§3.6): Photo of box QR — single-use + named receiver blocks third party & second use", async function () {
    const { pharmaTreeV3, v3Address, chainId, handler1, handler2, unauthorized, boxId } =
      await setupShippedBox();
    const deadline = BigInt((await time.latest()) + 3600);

    // Attacker (or another handler) photographs box QR and signs a receive attempt
    const attackerSig = await signReceiveBox(unauthorized, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await expect(
      pharmaTreeV3.connect(unauthorized).receiveBox(boxId, [], "", deadline, attackerSig)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidReceiverSignature");

    const otherHandlerSig = await signReceiveBox(handler1, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await expect(
      pharmaTreeV3.connect(handler1).receiveBox(boxId, [], "", deadline, otherHandlerSig)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidReceiverSignature");

    // Legitimate receiver accepts once
    const validSig = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, validSig);

    // Box QR shows Received and cannot be received again
    expect((await pharmaTreeV3.boxInfo(boxId)).status).to.equal(BoxStatus.Received);
    await expect(
      pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, validSig)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidBoxState");
  });

  it("Attack 2 (§3.6): Photocopied unit QR — first-sale-wins & Sold is terminal", async function () {
    const { pharmaTreeV3, v3Address, chainId, handler2, boxId, units } = await setupShippedBox();
    const deadline = BigInt((await time.latest()) + 3600);
    const sig = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sig);

    // First sale succeeds
    await pharmaTreeV3.connect(handler2).sellUnit(units[0]);
    expect((await pharmaTreeV3.unitInfo(units[0])).status).to.equal(UnitStatus.Sold);

    // Second sale of photocopied QR reverts
    await expect(pharmaTreeV3.connect(handler2).sellUnit(units[0]))
      .to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotActive")
      .withArgs(units[0], UnitStatus.Sold);
  });

  it("Attack 3 (§3.6 & §5E): Swapped unit inside shipped box — verified receive flags missing member & rejects non-member exception", async function () {
    const { pharmaTreeV3, v3Address, chainId, manufacturer, handler2, boxId, units } =
      await setupShippedBox();
    const deadline = BigInt((await time.latest()) + 3600);

    // If caller tries to pass swapped foreign unit in exceptionUnits, contract rejects UnitNotInBox
    const badExSig = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [units[3]],
      reason: "Swapped foreign unit",
      nonce: 0n,
      deadline,
    });
    await expect(
      pharmaTreeV3.connect(handler2).receiveBox(boxId, [units[3]], "Swapped foreign unit", deadline, badExSig)
    )
      .to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotInBox")
      .withArgs(units[3], boxId);

    // Receiver reports actual missing member units[1] as exception
    const goodExSig = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [units[1]],
      reason: "Missing unit replaced by foreign pack",
      nonce: 0n,
      deadline,
    });
    await expect(
      pharmaTreeV3
        .connect(handler2)
        .receiveBox(boxId, [units[1]], "Missing unit replaced by foreign pack", deadline, goodExSig)
    )
      .to.emit(pharmaTreeV3, "ExceptionsReported")
      .withArgs(boxId, manufacturer.address, handler2.address, [units[1]], "Missing unit replaced by foreign pack");

    expect((await pharmaTreeV3.unitInfo(units[1])).status).to.equal(UnitStatus.Quarantined);
    expect((await pharmaTreeV3.unitInfo(units[1])).owner).to.equal(manufacturer.address);
    expect((await pharmaTreeV3.boxInfo(boxId)).memberCount).to.equal(1);
  });

  it("Attack 4 (§3.6): Manufacturer registers extra units beyond declaredCount or after closeBatch", async function () {
    const { pharmaTreeV3, manufacturer, qa } = await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;
    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 2);

    await pharmaTreeV3.connect(manufacturer).registerUnits(1, [unitHash("M1")]);
    await expect(
      pharmaTreeV3.connect(manufacturer).registerUnits(1, [unitHash("M2"), unitHash("M3")])
    ).to.be.revertedWithCustomError(pharmaTreeV3, "ExceedsDeclaredCount");

    await pharmaTreeV3.connect(manufacturer).closeBatch(1);
    await expect(
      pharmaTreeV3.connect(manufacturer).registerUnits(1, [unitHash("M2")])
    ).to.be.revertedWithCustomError(pharmaTreeV3, "BatchNotOpen");

    // Manufacturer cannot reopen own batch — requires QA_ROLE
    await expect(pharmaTreeV3.connect(manufacturer).reopenBatch(1, reasonHash)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "AccessControlUnauthorizedAccount"
    );

    await pharmaTreeV3.connect(qa).reopenBatch(1, reasonHash);
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, [unitHash("M2")]);
    expect((await pharmaTreeV3.batchInfo(1)).registeredCount).to.equal(2);
  });

  it("Attack 5 (§3.6): Selling a unit you do not own reverts NotEffectiveOwner", async function () {
    const { pharmaTreeV3, safeAdmin, manufacturer, handler1, handler2, roles, units, boxId, v3Address, chainId } =
      await setupShippedBox();

    // Grant DISPENSER_ROLE to handler1 to isolate ownership check from role check
    await pharmaTreeV3.connect(safeAdmin).grantRole(roles.DISPENSER_ROLE, handler1.address);

    // Loose unit owned by manufacturer cannot be sold by handler2 or handler1
    await expect(pharmaTreeV3.connect(handler2).sellUnit(units[2])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "NotEffectiveOwner"
    );

    // Receive box to handler2, then handler1 tries to sell unit inside box owned by handler2
    const deadline = BigInt((await time.latest()) + 3600);
    const sig = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sig);

    await expect(pharmaTreeV3.connect(handler1).sellUnit(units[0])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "NotEffectiveOwner"
    );
  });

  it("Attack 6 (§3.6): Double sale race — second sell reverts", async function () {
    const { pharmaTreeV3, safeAdmin, manufacturer, handler2, roles } =
      await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;
    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 2);
    const u = unitHash("RACE");
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, [u]);

    // Ship and receive to handler2
    await pharmaTreeV3.connect(manufacturer).createBox(77n);
    await pharmaTreeV3.connect(manufacturer).addUnits(77n, [u]);
    await pharmaTreeV3.connect(manufacturer).sealBox(77n);
    await pharmaTreeV3.connect(manufacturer).shipBox(77n, handler2.address);
    const deadline = BigInt((await time.latest()) + 3600);
    const sig = await signReceiveBox(handler2, await pharmaTreeV3.getAddress(), (await ethers.provider.getNetwork()).chainId, {
      boxId: 77n,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(77n, [], "", deadline, sig);

    // Grant DISPENSER_ROLE to safeAdmin/extra? Just call twice from handler2 (first wins, second reverts)
    await pharmaTreeV3.connect(handler2).sellUnit(u);
    await expect(pharmaTreeV3.connect(handler2).sellUnit(u))
      .to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotActive")
      .withArgs(u, UnitStatus.Sold);
  });

  it("Attack 7 (§3.6): Replayed receipt signature across re-shipment or expired deadline", async function () {
    const { pharmaTreeV3, v3Address, chainId, handler1, handler2, boxId } = await setupShippedBox();
    const deadline = BigInt((await time.latest()) + 100);
    const sigNonce0 = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sigNonce0);
    expect((await pharmaTreeV3.boxInfo(boxId)).receiveNonce).to.equal(1n);

    // Re-ship handler2 -> handler1 -> handler2, then replay old sigNonce0 -> reverts InvalidReceiverSignature
    await pharmaTreeV3.connect(handler2).shipBox(boxId, handler1.address);
    const sigH1 = await signReceiveBox(handler1, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 1n,
      deadline,
    });
    await pharmaTreeV3.connect(handler1).receiveBox(boxId, [], "", deadline, sigH1);
    await pharmaTreeV3.connect(handler1).shipBox(boxId, handler2.address);

    await expect(
      pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sigNonce0)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidReceiverSignature");

    // Valid nonce=2 signature after deadline passes reverts SignatureExpired
    const sigNonce2 = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 2n,
      deadline,
    });
    await time.increase(200);
    await expect(
      pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sigNonce2)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "SignatureExpired");
  });

  it("Attack 8 (§3.6): Guessing random box or unit IDs fails uniformly", async function () {
    const { pharmaTreeV3, handler2 } = await setupShippedBox();
    const unknownUnit = ethers.keccak256(ethers.toUtf8Bytes("GUESS-UNIT-123"));
    const unknownBox = 0xdeadbeefcafebabe1234567890abcdefn;

    const uInfo = await pharmaTreeV3.unitInfo(unknownUnit);
    expect(uInfo.batchId).to.equal(0);
    expect(uInfo.owner).to.equal(ethers.ZeroAddress);
    expect(uInfo.status).to.equal(UnitStatus.None);

    const bInfo = await pharmaTreeV3.boxInfo(unknownBox);
    expect(bInfo.owner).to.equal(ethers.ZeroAddress);
    expect(bInfo.status).to.equal(BoxStatus.None);

    await expect(pharmaTreeV3.connect(handler2).sellUnit(unknownUnit)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "UnitNotFound"
    );
    await expect(pharmaTreeV3.connect(handler2).sealBox(unknownBox)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "BoxNotFound"
    );
  });

  it("Attack 9 (§3.6 & §5E): Recalled lot blocked on addUnits, shipBox, receiveBox, and sellUnit until QA+Safe clear", async function () {
    const { pharmaTreeV3, safeAdmin, v3Address, chainId, manufacturer, handler1, handler2, qa, boxId, units } =
      await setupShippedBox();

    // Recall batch while box is Shipped -> blocks receiveBox!
    await pharmaTreeV3.connect(qa).recallBatch(1, reasonHash);
    const deadline = BigInt((await time.latest()) + 200000);
    const sig = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await expect(
      pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sig)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "BatchIsRecalled");

    // Blocks addUnits
    await pharmaTreeV3.connect(manufacturer).createBox(999n);
    await expect(
      pharmaTreeV3.connect(manufacturer).addUnits(999n, [units[2]])
    ).to.be.revertedWithCustomError(pharmaTreeV3, "BatchIsRecalled");

    // Cancel shipment -> box back to Sealed -> shipBox blocked while recalled
    await pharmaTreeV3.connect(manufacturer).cancelShipment(boxId);
    await expect(
      pharmaTreeV3.connect(manufacturer).shipBox(boxId, handler2.address)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "BatchIsRecalled");

    // Even if manufacturer gives unit to handler2 before recall, sellUnit blocked
    await pharmaTreeV3.connect(qa).proposeClearRecall(1, evidenceHash);
    await time.increase(86400);
    await pharmaTreeV3.connect(safeAdmin).clearRecall(1);

    await pharmaTreeV3.connect(manufacturer).shipBox(boxId, handler2.address);
    const sigCleared = await signReceiveBox(handler2, v3Address, chainId, {
      boxId,
      exceptionUnits: [],
      reason: "",
      nonce: 1n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sigCleared);

    // Re-recall after receipt -> sellUnit and re-ship blocked
    await pharmaTreeV3.connect(qa).recallBatch(1, reasonHash);
    await expect(pharmaTreeV3.connect(handler2).sellUnit(units[0])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "BatchIsRecalled"
    );
    await expect(pharmaTreeV3.connect(handler2).shipBox(boxId, handler1.address)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "BatchIsRecalled"
    );
  });

  it("Attack 10 (§3.6): Wrong receiver named — sender cancels before receipt & re-ships", async function () {
    const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, handler2 } =
      await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;
    const u0 = unitHash("WRONG-RX");
    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 2);
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, [u0]);
    await pharmaTreeV3.connect(manufacturer).createBox(50n);
    await pharmaTreeV3.connect(manufacturer).addUnits(50n, [u0]);
    await pharmaTreeV3.connect(manufacturer).sealBox(50n);

    // Accidentally shipped to handler1 instead of handler2
    await pharmaTreeV3.connect(manufacturer).shipBox(50n, handler1.address);
    await pharmaTreeV3.connect(manufacturer).cancelShipment(50n);

    // handler1 can no longer receive after cancel
    const deadline = BigInt((await time.latest()) + 3600);
    const sig1 = await signReceiveBox(handler1, v3Address, chainId, {
      boxId: 50n,
      exceptionUnits: [],
      reason: "",
      nonce: 0n,
      deadline,
    });
    await expect(
      pharmaTreeV3.connect(handler1).receiveBox(50n, [], "", deadline, sig1)
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidBoxState");

    // Re-ship to intended handler2 (nonce incremented to 1 after cancelShipment)
    await pharmaTreeV3.connect(manufacturer).shipBox(50n, handler2.address);
    const sig2 = await signReceiveBox(handler2, v3Address, chainId, {
      boxId: 50n,
      exceptionUnits: [],
      reason: "",
      nonce: 1n,
      deadline,
    });
    await pharmaTreeV3.connect(handler2).receiveBox(50n, [], "", deadline, sig2);
    expect((await pharmaTreeV3.boxInfo(50n)).owner).to.equal(handler2.address);
  });

  it("Attack 11–14 (§5E): Sell from Open/Sealed/Shipped box, ship during add / add while Shipped, sell quarantined unit", async function () {
    const { pharmaTreeV3, safeAdmin, manufacturer, handler2, qa, roles } =
      await loadFixture(deployPharmaTreeV3Fixture);
    const expiry = (await time.latest()) + 365 * 86400;
    await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 5);
    const units = [unitHash("S1"), unitHash("S2"), unitHash("S3")];
    await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

    // Grant DISPENSER_ROLE to manufacturer temporarily to prove box state blocks sale even for effective owner
    await pharmaTreeV3.connect(safeAdmin).grantRole(roles.DISPENSER_ROLE, manufacturer.address);

    await pharmaTreeV3.connect(manufacturer).createBox(88n);
    await pharmaTreeV3.connect(manufacturer).addUnits(88n, [units[0]]);

    // Cannot ship while Open (during add)
    await expect(pharmaTreeV3.connect(manufacturer).shipBox(88n, handler2.address)).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxState"
    );
    // Cannot sell from Open box
    await expect(pharmaTreeV3.connect(manufacturer).sellUnit(units[0])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxState"
    );

    // Seal -> cannot sell from Sealed box
    await pharmaTreeV3.connect(manufacturer).sealBox(88n);
    await expect(pharmaTreeV3.connect(manufacturer).sellUnit(units[0])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxState"
    );

    // Ship -> cannot addUnits while Shipped, cannot sell from Shipped box
    await pharmaTreeV3.connect(manufacturer).shipBox(88n, handler2.address);
    await expect(pharmaTreeV3.connect(manufacturer).addUnits(88n, [units[1]])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxState"
    );
    await expect(pharmaTreeV3.connect(manufacturer).sellUnit(units[0])).to.be.revertedWithCustomError(
      pharmaTreeV3,
      "InvalidBoxState"
    );

    // Quarantine loose unit -> cannot sell quarantined unit, cannot add to box & ship
    await pharmaTreeV3.connect(qa).quarantine([units[2]], reasonHash);
    await expect(pharmaTreeV3.connect(manufacturer).sellUnit(units[2]))
      .to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotActive")
      .withArgs(units[2], UnitStatus.Quarantined);
    await pharmaTreeV3.connect(manufacturer).createBox(89n);
    await expect(pharmaTreeV3.connect(manufacturer).addUnits(89n, [units[2]]))
      .to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotActive")
      .withArgs(units[2], UnitStatus.Quarantined);

    // Receive box 88, sell units[0], and verify Sold cannot transition back to Active via releaseQuarantine
    const deadline = BigInt((await time.latest()) + 3600);
    const sig = await signReceiveBox(
      handler2,
      await pharmaTreeV3.getAddress(),
      (await ethers.provider.getNetwork()).chainId,
      {
        boxId: 88n,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      }
    );
    await pharmaTreeV3.connect(handler2).receiveBox(88n, [], "", deadline, sig);
    await pharmaTreeV3.connect(handler2).sellUnit(units[0]);
    await expect(pharmaTreeV3.connect(qa).releaseQuarantine([units[0]], evidenceHash))
      .to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotQuarantined")
      .withArgs(units[0]);
  });
});
