import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import {
  deployPharmaTreeV3Fixture,
  signReceiveBox,
  buildForwardRequest,
  UnitStatus,
  BatchStatus,
  BoxStatus,
} from "./fixtures/pharmaTreeV3Fixture";

describe("PharmaTreeV3 Smart Contract", function () {
  const gtinHash = ethers.keccak256(ethers.toUtf8Bytes("03000123456789"));
  const lotHash = ethers.keccak256(ethers.toUtf8Bytes("LOT-2026-A"));
  const lotHash2 = ethers.keccak256(ethers.toUtf8Bytes("LOT-2026-B"));
  const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("QA-REASON-1"));
  const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("QA-EVIDENCE-1"));

  function makeUnitHashes(prefix: string, count: number): string[] {
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      out.push(ethers.keccak256(ethers.toUtf8Bytes(`${prefix}-${i}`)));
    }
    return out;
  }

  async function futureExpiry(days = 365): Promise<number> {
    const latest = await time.latest();
    return latest + days * 86400;
  }

  describe("Deployment, Roles & 3-Day DefaultAdminRules Governance", function () {
    it("sets forwarder, Safe defaultAdmin, 3-day delay, and initial roles", async function () {
      const { pharmaTreeV3, forwarderAddress, safeAdmin, manufacturer, handler1, handler2, qa, relayer, roles } =
        await loadFixture(deployPharmaTreeV3Fixture);

      expect(await pharmaTreeV3.trustedForwarder()).to.equal(forwarderAddress);
      expect(await pharmaTreeV3.isTrustedForwarder(forwarderAddress)).to.be.true;
      expect(await pharmaTreeV3.defaultAdmin()).to.equal(safeAdmin.address);
      expect(await pharmaTreeV3.defaultAdminDelay()).to.equal(3 * 86400);
      expect(await pharmaTreeV3.ownerAt(0)).to.equal(ethers.ZeroAddress);
      expect(await pharmaTreeV3.ownerAt(999)).to.equal(ethers.ZeroAddress);

      expect(await pharmaTreeV3.hasRole(roles.DEFAULT_ADMIN_ROLE, safeAdmin.address)).to.be.true;
      expect(await pharmaTreeV3.hasRole(roles.MANUFACTURER_ROLE, manufacturer.address)).to.be.true;
      expect(await pharmaTreeV3.hasRole(roles.HANDLER_ROLE, handler1.address)).to.be.true;
      expect(await pharmaTreeV3.hasRole(roles.HANDLER_ROLE, handler2.address)).to.be.true;
      expect(await pharmaTreeV3.hasRole(roles.DISPENSER_ROLE, handler2.address)).to.be.true;
      expect(await pharmaTreeV3.hasRole(roles.QA_ROLE, qa.address)).to.be.true;
      expect(await pharmaTreeV3.hasRole(roles.HANDLER_ROLE, relayer.address)).to.be.false;
    });

    it("reverts constructor on zero forwarder or zero initial admin", async function () {
      const { forwarderAddress, deployer } = await loadFixture(deployPharmaTreeV3Fixture);
      const V3Factory = await ethers.getContractFactory("PharmaTreeV3", deployer);
      await expect(V3Factory.deploy(ethers.ZeroAddress, deployer.address)).to.be.revertedWithCustomError(
        V3Factory,
        "ZeroAddress"
      );
      await expect(V3Factory.deploy(forwarderAddress, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        V3Factory,
        "AccessControlInvalidDefaultAdmin"
      );
    });

    it("blocks direct grantRole/revokeRole on DEFAULT_ADMIN_ROLE and enforces >= 3 day delay floor", async function () {
      const { pharmaTreeV3, safeAdmin, extraAccount, roles } = await loadFixture(deployPharmaTreeV3Fixture);

      await expect(
        pharmaTreeV3.connect(safeAdmin).grantRole(roles.DEFAULT_ADMIN_ROLE, extraAccount.address)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "AccessControlEnforcedDefaultAdminRules");

      await expect(
        pharmaTreeV3.connect(safeAdmin).revokeRole(roles.DEFAULT_ADMIN_ROLE, safeAdmin.address)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "AccessControlEnforcedDefaultAdminRules");

      await expect(pharmaTreeV3.connect(safeAdmin).changeDefaultAdminDelay(2 * 86400))
        .to.be.revertedWithCustomError(pharmaTreeV3, "DelayBelowMinimum")
        .withArgs(2 * 86400, 3 * 86400);

      // Increasing delay above 3 days is allowed
      await expect(pharmaTreeV3.connect(safeAdmin).changeDefaultAdminDelay(4 * 86400)).to.emit(
        pharmaTreeV3,
        "DefaultAdminDelayChangeScheduled"
      );
    });

    it("enforces 3-day timelock for default admin transfer and supports cancellation", async function () {
      const { pharmaTreeV3, safeAdmin, extraAccount } = await loadFixture(deployPharmaTreeV3Fixture);

      await pharmaTreeV3.connect(safeAdmin).beginDefaultAdminTransfer(extraAccount.address);
      const [, schedule] = await pharmaTreeV3.pendingDefaultAdmin();
      expect(schedule).to.be.gt(0);

      // Cannot accept immediately or at exact schedule (OZ checks schedule < block.timestamp)
      await expect(pharmaTreeV3.connect(extraAccount).acceptDefaultAdminTransfer()).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "AccessControlEnforcedDefaultAdminDelay"
      );

      await pharmaTreeV3.connect(safeAdmin).cancelDefaultAdminTransfer();
      const [cancelledAddr] = await pharmaTreeV3.pendingDefaultAdmin();
      expect(cancelledAddr).to.equal(ethers.ZeroAddress);

      // Re-initiate and wait > 3 days
      await pharmaTreeV3.connect(safeAdmin).beginDefaultAdminTransfer(extraAccount.address);
      await time.increase(3 * 86400 + 2);
      await pharmaTreeV3.connect(extraAccount).acceptDefaultAdminTransfer();
      expect(await pharmaTreeV3.defaultAdmin()).to.equal(extraAccount.address);
    });

    it("immediately locks out revoked roles from mutating actions", async function () {
      const { pharmaTreeV3, safeAdmin, manufacturer, handler1, handler2, qa, roles } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
      const u = makeUnitHashes("REVOKE", 2);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, u);
      await pharmaTreeV3.connect(manufacturer).createBox(101n);
      await pharmaTreeV3.connect(manufacturer).addUnits(101n, [u[0]]);
      await pharmaTreeV3.connect(manufacturer).sealBox(101n);
      await pharmaTreeV3.connect(manufacturer).shipBox(101n, handler1.address);

      // Revoke handler1 while box is in transit -> receiveBox must fail
      await pharmaTreeV3.connect(safeAdmin).revokeRole(roles.HANDLER_ROLE, handler1.address);
      const nonce = (await pharmaTreeV3.boxInfo(101n)).receiveNonce;
      const deadline = BigInt((await time.latest()) + 3600);
      const sig = await signReceiveBox(handler1, await pharmaTreeV3.getAddress(), (await ethers.provider.getNetwork()).chainId, {
        boxId: 101n,
        exceptionUnits: [],
        reason: "",
        nonce,
        deadline,
      });
      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(101n, [], "", deadline, sig)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "UnauthorizedCaller");

      // Re-grant handler1, revoke manufacturer -> manufacturer cannot createBatch or cancelShipment
      await pharmaTreeV3.connect(safeAdmin).grantRole(roles.HANDLER_ROLE, handler1.address);
      await pharmaTreeV3.connect(safeAdmin).revokeRole(roles.MANUFACTURER_ROLE, manufacturer.address);
      await expect(pharmaTreeV3.connect(manufacturer).cancelShipment(101n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnauthorizedCaller"
      );

      // Revoke dispenser -> handler2 cannot sellUnit
      await pharmaTreeV3.connect(safeAdmin).revokeRole(roles.DISPENSER_ROLE, handler2.address);
      await expect(pharmaTreeV3.connect(handler2).sellUnit(u[1])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "AccessControlUnauthorizedAccount"
      );

      // Revoke QA -> qa cannot quarantine
      await pharmaTreeV3.connect(safeAdmin).revokeRole(roles.QA_ROLE, qa.address);
      await expect(pharmaTreeV3.connect(qa).quarantine([u[1]], reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "AccessControlUnauthorizedAccount"
      );
    });
  });

  describe("Batch Lifecycle (createBatch, registerUnits, closeBatch, reopenBatch)", function () {
    it("creates batch, registers units, closes and reopens batch with exact events and views", async function () {
      const { pharmaTreeV3, manufacturer, qa } = await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await expect(pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 5))
        .to.emit(pharmaTreeV3, "BatchCreated")
        .withArgs(1, manufacturer.address, gtinHash, lotHash, expiry, 5);

      const units = makeUnitHashes("BATCH1", 3);
      await expect(pharmaTreeV3.connect(manufacturer).registerUnits(1, units))
        .to.emit(pharmaTreeV3, "UnitsRegistered")
        .withArgs(1, manufacturer.address, units);

      const bInfo = await pharmaTreeV3.batchInfo(1);
      expect(bInfo.declaredCount).to.equal(5);
      expect(bInfo.registeredCount).to.equal(3);
      expect(bInfo.activeCount).to.equal(3);
      expect(bInfo.status).to.equal(BatchStatus.Open);

      const uInfo = await pharmaTreeV3.unitInfo(units[0]);
      expect(uInfo.batchId).to.equal(1);
      expect(uInfo.owner).to.equal(manufacturer.address);
      expect(uInfo.boxId).to.equal(0n);
      expect(uInfo.status).to.equal(UnitStatus.Active);
      expect(uInfo.batchRecalled).to.equal(false);
      expect(uInfo.expiry).to.equal(expiry);

      // Unknown unit returns zeroed view
      const unknown = await pharmaTreeV3.unitInfo(ethers.keccak256(ethers.toUtf8Bytes("UNKNOWN")));
      expect(unknown.batchId).to.equal(0);
      expect(unknown.owner).to.equal(ethers.ZeroAddress);
      expect(unknown.status).to.equal(UnitStatus.None);

      await expect(pharmaTreeV3.connect(manufacturer).closeBatch(1))
        .to.emit(pharmaTreeV3, "BatchClosed")
        .withArgs(1, manufacturer.address);

      await expect(pharmaTreeV3.connect(manufacturer).registerUnits(1, makeUnitHashes("EXTRA", 1)))
        .to.be.revertedWithCustomError(pharmaTreeV3, "BatchNotOpen")
        .withArgs(1);

      await expect(pharmaTreeV3.connect(qa).reopenBatch(1, reasonHash))
        .to.emit(pharmaTreeV3, "BatchReopened")
        .withArgs(1, qa.address, reasonHash);

      // Register remaining 2 units
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, makeUnitHashes("BATCH1-REST", 2));
      await pharmaTreeV3.connect(qa).closeBatch(1);

      // Reopen fails when registeredCount == declaredCount
      await expect(pharmaTreeV3.connect(qa).reopenBatch(1, reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ExceedsDeclaredCount"
      );
    });

    it("enforces all batch validation custom errors", async function () {
      const { pharmaTreeV3, safeAdmin, manufacturer, handler1, qa, unauthorized, roles } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await expect(pharmaTreeV3.connect(handler1).createBatch(gtinHash, lotHash, expiry, 5)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "AccessControlUnauthorizedAccount"
      );
      await expect(
        pharmaTreeV3.connect(manufacturer).createBatch(ethers.ZeroHash, lotHash, expiry, 5)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ZeroHash");
      await expect(
        pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, ethers.ZeroHash, expiry, 5)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ZeroHash");
      await expect(
        pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, (await time.latest()) - 1, 5)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidExpiry");
      await expect(pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 0)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidCount"
      );

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 2);

      await expect(pharmaTreeV3.connect(manufacturer).registerUnits(99, makeUnitHashes("X", 1)))
        .to.be.revertedWithCustomError(pharmaTreeV3, "BatchNotFound")
        .withArgs(99);

      // Different manufacturer cannot register in batch 1
      await pharmaTreeV3.connect(safeAdmin).grantRole(roles.MANUFACTURER_ROLE, unauthorized.address);
      await expect(
        pharmaTreeV3.connect(unauthorized).registerUnits(1, makeUnitHashes("X", 1))
      ).to.be.revertedWithCustomError(pharmaTreeV3, "UnauthorizedCaller");

      await expect(pharmaTreeV3.connect(manufacturer).registerUnits(1, [])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ChunkSizeInvalid"
      );
      await expect(
        pharmaTreeV3.connect(manufacturer).registerUnits(1, makeUnitHashes("TOO-MANY", 101))
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ChunkSizeInvalid");
      await expect(
        pharmaTreeV3.connect(manufacturer).registerUnits(1, makeUnitHashes("OVER", 3))
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ExceedsDeclaredCount");
      await expect(
        pharmaTreeV3.connect(manufacturer).registerUnits(1, [ethers.ZeroHash])
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ZeroHash");

      const u = makeUnitHashes("DUP", 1);
      await expect(
        pharmaTreeV3.connect(manufacturer).registerUnits(1, [u[0], u[0]])
      ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitAlreadyRegistered");

      await pharmaTreeV3.connect(manufacturer).registerUnits(1, u);
      await expect(pharmaTreeV3.connect(manufacturer).registerUnits(1, u)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitAlreadyRegistered"
      );

      await expect(pharmaTreeV3.connect(handler1).closeBatch(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnauthorizedCaller"
      );
      await expect(pharmaTreeV3.connect(qa).reopenBatch(1, reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BatchNotOpen"
      );

      await pharmaTreeV3.connect(safeAdmin).closeBatch(1);
      await expect(pharmaTreeV3.connect(safeAdmin).closeBatch(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BatchAlreadyClosed"
      );
      await expect(pharmaTreeV3.connect(qa).reopenBatch(1, ethers.ZeroHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ZeroHash"
      );
    });
  });

  describe("Box Lifecycle, Custody Transfer, Receive Exceptions & Selling", function () {
    it("executes full create -> add -> seal -> ship -> receive -> re-ship -> remove -> sell flow", async function () {
      const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, handler2 } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
      const units = makeUnitHashes("FLOW", 4);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

      const boxId = 0x123456789abcdef0123456789abcdef0n;
      await expect(pharmaTreeV3.connect(manufacturer).createBox(boxId))
        .to.emit(pharmaTreeV3, "BoxCreated")
        .withArgs(boxId, manufacturer.address, 0);

      await expect(pharmaTreeV3.connect(manufacturer).addUnits(boxId, units))
        .to.emit(pharmaTreeV3, "UnitsAdded")
        .withArgs(boxId, manufacturer.address, units);

      // Effective owner is box owner
      expect(await pharmaTreeV3.effectiveOwner(units[0])).to.equal(manufacturer.address);

      await expect(pharmaTreeV3.connect(manufacturer).sealBox(boxId))
        .to.emit(pharmaTreeV3, "BoxSealed")
        .withArgs(boxId, manufacturer.address);

      await expect(pharmaTreeV3.connect(manufacturer).shipBox(boxId, handler1.address))
        .to.emit(pharmaTreeV3, "BoxShipped")
        .withArgs(boxId, manufacturer.address, handler1.address, BoxStatus.Sealed);

      // Receive with 1 exception (units[3])
      const deadline = BigInt((await time.latest()) + 3600);
      const sig1 = await signReceiveBox(handler1, v3Address, chainId, {
        boxId,
        exceptionUnits: [units[3]],
        reason: "Missing tamper seal",
        nonce: 0n,
        deadline,
      });

      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(boxId, [units[3]], "Missing tamper seal", deadline, sig1)
      )
        .to.emit(pharmaTreeV3, "ExceptionsReported")
        .withArgs(boxId, manufacturer.address, handler1.address, [units[3]], "Missing tamper seal")
        .and.to.emit(pharmaTreeV3, "BoxReceived")
        .withArgs(boxId, manufacturer.address, handler1.address, 3, 0);

      // Exception unit stays with sender (manufacturer) and is Quarantined & unboxed
      const exInfo = await pharmaTreeV3.unitInfo(units[3]);
      expect(exInfo.status).to.equal(UnitStatus.Quarantined);
      expect(exInfo.owner).to.equal(manufacturer.address);
      expect(exInfo.boxId).to.equal(0n);

      // Remaining units follow handler1 with O(1) box owner change
      expect(await pharmaTreeV3.effectiveOwner(units[0])).to.equal(handler1.address);
      expect(await pharmaTreeV3.effectiveOwner(units[1])).to.equal(handler1.address);
      expect(await pharmaTreeV3.effectiveOwner(units[2])).to.equal(handler1.address);

      // handler1 forwards Received box intact to handler2 (pharmacy)
      await expect(pharmaTreeV3.connect(handler1).shipBox(boxId, handler2.address))
        .to.emit(pharmaTreeV3, "BoxShipped")
        .withArgs(boxId, handler1.address, handler2.address, BoxStatus.Received);

      const sig2 = await signReceiveBox(handler2, v3Address, chainId, {
        boxId,
        exceptionUnits: [],
        reason: "",
        nonce: 1n,
        deadline,
      });
      await expect(pharmaTreeV3.connect(handler2).receiveBox(boxId, [], "", deadline, sig2))
        .to.emit(pharmaTreeV3, "BoxReceived")
        .withArgs(boxId, handler1.address, handler2.address, 3, 1);

      // Sell 1 unit directly from Received box -> memberCount goes 3 -> 2
      await expect(pharmaTreeV3.connect(handler2).sellUnit(units[0]))
        .to.emit(pharmaTreeV3, "UnitSold")
        .withArgs(units[0], 1, handler2.address, boxId);
      expect((await pharmaTreeV3.boxInfo(boxId)).memberCount).to.equal(2);
      expect((await pharmaTreeV3.unitInfo(units[0])).boxId).to.equal(0n);
      expect((await pharmaTreeV3.unitInfo(units[0])).status).to.equal(UnitStatus.Sold);

      // Remove 1 unit -> memberCount goes 2 -> 1, still Received, then sell removed loose unit
      await expect(pharmaTreeV3.connect(handler2).removeUnits(boxId, [units[1]]))
        .to.emit(pharmaTreeV3, "UnitsRemoved")
        .withArgs(boxId, handler2.address, [units[1]]);
      await expect(pharmaTreeV3.connect(handler2).sellUnit(units[1]))
        .to.emit(pharmaTreeV3, "UnitSold")
        .withArgs(units[1], 1, handler2.address, 0n);

      // Sell last unit from box -> automatically closes box
      await expect(pharmaTreeV3.connect(handler2).sellUnit(units[2]))
        .to.emit(pharmaTreeV3, "BoxClosed")
        .withArgs(boxId)
        .and.to.emit(pharmaTreeV3, "UnitSold")
        .withArgs(units[2], 1, handler2.address, boxId);
      expect((await pharmaTreeV3.boxInfo(boxId)).status).to.equal(BoxStatus.Closed);
      expect((await pharmaTreeV3.boxInfo(boxId)).memberCount).to.equal(0);

      // Batch counters check
      const b = await pharmaTreeV3.batchInfo(1);
      expect(b.registeredCount).to.equal(4);
      expect(b.activeCount).to.equal(0);
      expect(b.soldCount).to.equal(3);
      expect(b.quarantinedCount).to.equal(1);
    });

    it("removeUnits closing box when last unit removed & receiveBox closing box when all units excepted", async function () {
      const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1 } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 4);
      const units = makeUnitHashes("CLOSEBOX", 2);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

      await pharmaTreeV3.connect(manufacturer).createBox(1n);
      await pharmaTreeV3.connect(manufacturer).addUnits(1n, [units[0]]);
      await pharmaTreeV3.connect(manufacturer).sealBox(1n);
      await pharmaTreeV3.connect(manufacturer).shipBox(1n, handler1.address);

      const deadline = BigInt((await time.latest()) + 3600);
      const sig1 = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 1n,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      });
      await pharmaTreeV3.connect(handler1).receiveBox(1n, [], "", deadline, sig1);
      await expect(pharmaTreeV3.connect(handler1).removeUnits(1n, [units[0]]))
        .to.emit(pharmaTreeV3, "BoxClosed")
        .withArgs(1n);
      expect((await pharmaTreeV3.boxInfo(1n)).status).to.equal(BoxStatus.Closed);

      // Box 2: all units excepted at receipt -> transitions directly to Closed
      await pharmaTreeV3.connect(manufacturer).createBox(2n);
      await pharmaTreeV3.connect(manufacturer).addUnits(2n, [units[1]]);
      await pharmaTreeV3.connect(manufacturer).sealBox(2n);
      await pharmaTreeV3.connect(manufacturer).shipBox(2n, handler1.address);
      const sig2 = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 2n,
        exceptionUnits: [units[1]],
        reason: "Damaged on arrival",
        nonce: 0n,
        deadline,
      });
      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(2n, [units[1]], "Damaged on arrival", deadline, sig2)
      )
        .to.emit(pharmaTreeV3, "BoxReceived")
        .withArgs(2n, manufacturer.address, handler1.address, 0, 0)
        .and.to.emit(pharmaTreeV3, "BoxClosed")
        .withArgs(2n);
      expect((await pharmaTreeV3.boxInfo(2n)).status).to.equal(BoxStatus.Closed);
    });

    it("cancelShipment restores Sealed vs Received preShipStatus cleanly", async function () {
      const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, handler2 } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 2);
      const units = makeUnitHashes("CANCEL", 2);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);
      await pharmaTreeV3.connect(manufacturer).createBox(10n);
      await pharmaTreeV3.connect(manufacturer).addUnits(10n, units);
      await expect(pharmaTreeV3.connect(manufacturer).cancelShipment(10n))
        .to.be.revertedWithCustomError(pharmaTreeV3, "InvalidBoxState")
        .withArgs(10n, BoxStatus.Shipped, BoxStatus.Open);

      await pharmaTreeV3.connect(manufacturer).sealBox(10n);
      await expect(pharmaTreeV3.connect(manufacturer).cancelShipment(10n))
        .to.be.revertedWithCustomError(pharmaTreeV3, "InvalidBoxState")
        .withArgs(10n, BoxStatus.Shipped, BoxStatus.Sealed);

      // Ship from Sealed -> cancel -> restores Sealed
      await pharmaTreeV3.connect(manufacturer).shipBox(10n, handler1.address);
      await expect(pharmaTreeV3.connect(manufacturer).cancelShipment(10n))
        .to.emit(pharmaTreeV3, "ShipmentCancelled")
        .withArgs(10n, manufacturer.address, BoxStatus.Sealed);
      expect((await pharmaTreeV3.boxInfo(10n)).status).to.equal(BoxStatus.Sealed);
      expect((await pharmaTreeV3.boxInfo(10n)).intendedReceiver).to.equal(ethers.ZeroAddress);

      // Re-ship and receive -> cannot cancelShipment while Received -> then ship from Received -> cancel -> restores Received
      await pharmaTreeV3.connect(manufacturer).shipBox(10n, handler1.address);
      const deadline = BigInt((await time.latest()) + 3600);
      const sig = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 10n,
        exceptionUnits: [],
        reason: "",
        nonce: 1n,
        deadline,
      });
      await pharmaTreeV3.connect(handler1).receiveBox(10n, [], "", deadline, sig);
      await expect(pharmaTreeV3.connect(handler1).cancelShipment(10n))
        .to.be.revertedWithCustomError(pharmaTreeV3, "InvalidBoxState")
        .withArgs(10n, BoxStatus.Shipped, BoxStatus.Received);

      await pharmaTreeV3.connect(handler1).shipBox(10n, handler2.address);
      await expect(pharmaTreeV3.connect(handler1).cancelShipment(10n))
        .to.emit(pharmaTreeV3, "ShipmentCancelled")
        .withArgs(10n, handler1.address, BoxStatus.Received);
      expect((await pharmaTreeV3.boxInfo(10n)).status).to.equal(BoxStatus.Received);
      await expect(pharmaTreeV3.connect(handler1).cancelShipment(10n))
        .to.be.revertedWithCustomError(pharmaTreeV3, "InvalidBoxState")
        .withArgs(10n, BoxStatus.Shipped, BoxStatus.Received);
    });
  });

  describe("QA Quarantine, Box Emptying, Recall & Delayed Recall Clear", function () {
    it("quarantine handles Open (resets batchId=0), Sealed (Closed), Received (Closed), and rejects Shipped", async function () {
      const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, qa } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash2, expiry, 10);
      const b1Units = makeUnitHashes("Q1", 4);
      const b2Units = makeUnitHashes("Q2", 1);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, b1Units);
      await pharmaTreeV3.connect(manufacturer).registerUnits(2, b2Units);

      // Open box emptied by quarantine -> stays Open with batchId=0 and can accept batch 2
      await pharmaTreeV3.connect(manufacturer).createBox(1n);
      await pharmaTreeV3.connect(manufacturer).addUnits(1n, [b1Units[0]]);
      await expect(pharmaTreeV3.connect(qa).quarantine([b1Units[0]], reasonHash))
        .to.emit(pharmaTreeV3, "UnitQuarantined")
        .withArgs(b1Units[0], 1, qa.address, reasonHash, 1n);
      const box1After = await pharmaTreeV3.boxInfo(1n);
      expect(box1After.status).to.equal(BoxStatus.Open);
      expect(box1After.batchId).to.equal(0);
      expect(box1After.memberCount).to.equal(0);

      // Reusable for batch 2!
      await pharmaTreeV3.connect(manufacturer).addUnits(1n, [b2Units[0]]);
      expect((await pharmaTreeV3.boxInfo(1n)).batchId).to.equal(2);

      // Sealed box emptied by quarantine -> becomes Closed
      await pharmaTreeV3.connect(manufacturer).createBox(2n);
      await pharmaTreeV3.connect(manufacturer).addUnits(2n, [b1Units[1]]);
      await pharmaTreeV3.connect(manufacturer).sealBox(2n);
      await expect(pharmaTreeV3.connect(qa).quarantine([b1Units[1]], reasonHash))
        .to.emit(pharmaTreeV3, "BoxClosed")
        .withArgs(2n);
      expect((await pharmaTreeV3.boxInfo(2n)).status).to.equal(BoxStatus.Closed);

      // Shipped box rejects quarantine (Invariant 5)
      await pharmaTreeV3.connect(manufacturer).createBox(3n);
      await pharmaTreeV3.connect(manufacturer).addUnits(3n, [b1Units[2]]);
      await pharmaTreeV3.connect(manufacturer).sealBox(3n);
      await pharmaTreeV3.connect(manufacturer).shipBox(3n, handler1.address);
      await expect(pharmaTreeV3.connect(qa).quarantine([b1Units[2]], reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidBoxState"
      );

      // Received box emptied by quarantine -> becomes Closed
      const deadline = BigInt((await time.latest()) + 3600);
      const sig = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 3n,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      });
      await pharmaTreeV3.connect(handler1).receiveBox(3n, [], "", deadline, sig);
      await expect(pharmaTreeV3.connect(qa).quarantine([b1Units[2]], reasonHash))
        .to.emit(pharmaTreeV3, "BoxClosed")
        .withArgs(3n);
      expect((await pharmaTreeV3.boxInfo(3n)).status).to.equal(BoxStatus.Closed);

      // Release quarantine restores Active status & counts
      await expect(pharmaTreeV3.connect(qa).releaseQuarantine([b1Units[0]], evidenceHash))
        .to.emit(pharmaTreeV3, "UnitReleased")
        .withArgs(b1Units[0], 1, qa.address, evidenceHash);
      expect((await pharmaTreeV3.unitInfo(b1Units[0])).status).to.equal(UnitStatus.Active);
    });

    it("enforces recallBatch + proposeClearRecall (QA) + 1-day delay + clearRecall (Safe) + cancelClearRecall", async function () {
      const { pharmaTreeV3, safeAdmin, manufacturer, handler1, qa } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 5);
      const units = makeUnitHashes("RECALL", 2);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, units);

      await expect(pharmaTreeV3.connect(qa).proposeClearRecall(1, evidenceHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BatchNotRecalled"
      );
      await expect(pharmaTreeV3.connect(safeAdmin).clearRecall(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BatchNotRecalled"
      );

      await expect(pharmaTreeV3.connect(manufacturer).recallBatch(1, reasonHash))
        .to.emit(pharmaTreeV3, "BatchRecalled")
        .withArgs(1, manufacturer.address, reasonHash);

      await expect(pharmaTreeV3.connect(qa).recallBatch(1, reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BatchAlreadyRecalled"
      );

      // Clear fails before propose
      await expect(pharmaTreeV3.connect(safeAdmin).clearRecall(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "RecallClearNotPending"
      );
      await expect(pharmaTreeV3.connect(qa).cancelClearRecall(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "RecallClearNotPending"
      );

      // QA proposes clear
      const txProp = await pharmaTreeV3.connect(qa).proposeClearRecall(1, evidenceHash);
      const block = await ethers.provider.getBlock(txProp.blockNumber!);
      const expectedAfter = block!.timestamp + 86400;
      await expect(txProp)
        .to.emit(pharmaTreeV3, "RecallClearProposed")
        .withArgs(1, qa.address, evidenceHash, expectedAfter);

      // Cancel by Safe
      await expect(pharmaTreeV3.connect(safeAdmin).cancelClearRecall(1))
        .to.emit(pharmaTreeV3, "RecallClearCancelled")
        .withArgs(1, safeAdmin.address);
      expect((await pharmaTreeV3.batchInfo(1)).recallClearPending).to.equal(false);

      // Re-propose by QA, cannot clear early, QA cannot clear directly, Safe confirms after 1 day
      await pharmaTreeV3.connect(qa).proposeClearRecall(1, evidenceHash);
      await expect(pharmaTreeV3.connect(safeAdmin).clearRecall(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "RecallClearTimelockActive"
      );
      await expect(pharmaTreeV3.connect(qa).clearRecall(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "AccessControlUnauthorizedAccount"
      );

      await time.increase(86400);
      await expect(pharmaTreeV3.connect(safeAdmin).clearRecall(1))
        .to.emit(pharmaTreeV3, "BatchRecallCleared")
        .withArgs(1, safeAdmin.address, evidenceHash);
      expect((await pharmaTreeV3.batchInfo(1)).recalled).to.equal(false);

      // Unauthorized recall/cancelClearRecall revert
      await expect(pharmaTreeV3.connect(handler1).recallBatch(1, reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnauthorizedCaller"
      );
      await expect(pharmaTreeV3.connect(handler1).cancelClearRecall(1)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnauthorizedCaller"
      );
    });
  });

  describe("Comprehensive Revert Paths & ERC-2771 Meta-Transactions", function () {
    it("exercises remaining revert paths (box errors, expiry, mismatch, signatures, reason length)", async function () {
      const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, handler2, qa, unauthorized } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry(10);

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 10);
      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash2, expiry, 10);
      const u1 = makeUnitHashes("ERR1", 3);
      const u2 = makeUnitHashes("ERR2", 2);
      await pharmaTreeV3.connect(manufacturer).registerUnits(1, u1);
      await pharmaTreeV3.connect(manufacturer).registerUnits(2, u2);

      await expect(pharmaTreeV3.connect(unauthorized).createBox(1n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnauthorizedCaller"
      );
      await expect(pharmaTreeV3.connect(manufacturer).createBox(0n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidBoxId"
      );
      await pharmaTreeV3.connect(manufacturer).createBox(1n);
      await expect(pharmaTreeV3.connect(manufacturer).createBox(1n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BoxAlreadyExists"
      );
      await expect(pharmaTreeV3.connect(manufacturer).sealBox(999n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "BoxNotFound"
      );
      await expect(pharmaTreeV3.connect(manufacturer).sealBox(1n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "EmptyBox"
      );
      await expect(pharmaTreeV3.connect(handler1).sealBox(1n)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "NotBoxOwner"
      );

      // addUnits errors
      await expect(pharmaTreeV3.connect(manufacturer).addUnits(1n, [])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ChunkSizeInvalid"
      );
      await expect(
        pharmaTreeV3.connect(manufacturer).addUnits(1n, [ethers.keccak256(ethers.toUtf8Bytes("MISSING"))])
      ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotFound");
      await expect(
        pharmaTreeV3.connect(manufacturer).addUnits(1n, [u1[0], u2[0]])
      ).to.be.revertedWithCustomError(pharmaTreeV3, "BatchMismatch");

      // handler1 creates box 2 and tries to add manufacturer's unit -> NotEffectiveOwner
      await pharmaTreeV3.connect(handler1).createBox(2n);
      await expect(pharmaTreeV3.connect(handler1).addUnits(2n, [u1[0]])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "NotEffectiveOwner"
      );

      // Manufacturer adds u1[0..1], seals, ships
      await pharmaTreeV3.connect(manufacturer).addUnits(1n, [u1[0], u1[1]]);
      await expect(pharmaTreeV3.connect(manufacturer).addUnits(1n, [u1[0]])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitAlreadyBoxed"
      );
      await expect(pharmaTreeV3.connect(manufacturer).shipBox(1n, handler1.address)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidBoxState"
      );
      await pharmaTreeV3.connect(manufacturer).sealBox(1n);
      await expect(pharmaTreeV3.connect(manufacturer).shipBox(1n, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidReceiver"
      );
      await expect(pharmaTreeV3.connect(manufacturer).shipBox(1n, manufacturer.address)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidReceiver"
      );
      await expect(pharmaTreeV3.connect(manufacturer).shipBox(1n, unauthorized.address)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "InvalidReceiver"
      );

      await pharmaTreeV3.connect(manufacturer).shipBox(1n, handler1.address);

      // receiveBox errors
      const deadline = BigInt((await time.latest()) + 3600);
      const badReason = "a".repeat(257);
      const goodSig = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 1n,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      });
      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(1n, [], badReason, deadline, goodSig)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ReasonTooLong");

      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(1n, makeUnitHashes("EX101", 101), "", deadline, goodSig)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "ChunkSizeInvalid");

      // Expired signature
      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(1n, [], "", BigInt((await time.latest()) - 1), goodSig)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "SignatureExpired");

      // Malformed / wrong signature
      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(1n, [], "", deadline, "0x1234")
      ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidReceiverSignature");

      // Exception unit not in box
      const exNotInBoxSig = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 1n,
        exceptionUnits: [u1[2]],
        reason: "Not inside",
        nonce: 0n,
        deadline,
      });
      await expect(
        pharmaTreeV3.connect(handler1).receiveBox(1n, [u1[2]], "Not inside", deadline, exNotInBoxSig)
      ).to.be.revertedWithCustomError(pharmaTreeV3, "UnitNotInBox");

      // Receive cleanly, test removeUnits & sellUnit errors
      await pharmaTreeV3.connect(handler1).receiveBox(1n, [], "", deadline, goodSig);
      await expect(pharmaTreeV3.connect(handler1).removeUnits(1n, [u1[2]])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitNotInBox"
      );
      await expect(pharmaTreeV3.connect(handler2).sellUnit(u1[0])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "NotEffectiveOwner"
      );

      // Quarantine & release errors
      await pharmaTreeV3.connect(qa).quarantine([u1[2]], reasonHash);
      await expect(pharmaTreeV3.connect(qa).quarantine([u1[2]], reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitNotActive"
      );
      await expect(pharmaTreeV3.connect(qa).releaseQuarantine([u1[0]], evidenceHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitNotQuarantined"
      );
      await expect(pharmaTreeV3.connect(qa).quarantine([], reasonHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ChunkSizeInvalid"
      );
      await expect(pharmaTreeV3.connect(qa).quarantine([u1[0]], ethers.ZeroHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ZeroHash"
      );
      await expect(pharmaTreeV3.connect(qa).releaseQuarantine([], evidenceHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ChunkSizeInvalid"
      );
      await expect(pharmaTreeV3.connect(qa).releaseQuarantine([u1[2]], ethers.ZeroHash)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "ZeroHash"
      );

      // Expiry blocks addUnits, shipBox, sellUnit
      await pharmaTreeV3.connect(handler1).shipBox(1n, handler2.address);
      const sigH2 = await signReceiveBox(handler2, v3Address, chainId, {
        boxId: 1n,
        exceptionUnits: [],
        reason: "",
        nonce: 1n,
        deadline,
      });
      await pharmaTreeV3.connect(handler2).receiveBox(1n, [], "", deadline, sigH2);
      await time.increase(11 * 86400);

      await expect(pharmaTreeV3.connect(handler2).sellUnit(u1[0])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitExpired"
      );
      await expect(pharmaTreeV3.connect(handler2).shipBox(1n, handler1.address)).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitExpired"
      );
      await pharmaTreeV3.connect(manufacturer).createBox(99n);
      await expect(pharmaTreeV3.connect(manufacturer).addUnits(99n, [u2[0]])).to.be.revertedWithCustomError(
        pharmaTreeV3,
        "UnitExpired"
      );
    });

    it("supports gasless ERC-2771 meta-transactions via PharmaTreeForwarder by zero-role relayer, refusing forged senders", async function () {
      const { pharmaTreeV3, v3Address, forwarder, chainId, manufacturer, handler2, relayer, unauthorized, roles } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      // Relayer submits createBatch on behalf of manufacturer via Forwarder
      const createData = pharmaTreeV3.interface.encodeFunctionData("createBatch", [gtinHash, lotHash, expiry, 5]);
      const req1 = await buildForwardRequest(manufacturer, forwarder, v3Address, createData);
      await expect(forwarder.connect(relayer).execute(req1))
        .to.emit(pharmaTreeV3, "BatchCreated")
        .withArgs(1, manufacturer.address, gtinHash, lotHash, expiry, 5);

      const units = makeUnitHashes("META", 2);
      const regData = pharmaTreeV3.interface.encodeFunctionData("registerUnits", [1, units]);
      await forwarder.connect(relayer).execute(await buildForwardRequest(manufacturer, forwarder, v3Address, regData));

      const boxId = 555n;
      await forwarder
        .connect(relayer)
        .execute(
          await buildForwardRequest(
            manufacturer,
            forwarder,
            v3Address,
            pharmaTreeV3.interface.encodeFunctionData("createBox", [boxId])
          )
        );
      await forwarder
        .connect(relayer)
        .execute(
          await buildForwardRequest(
            manufacturer,
            forwarder,
            v3Address,
            pharmaTreeV3.interface.encodeFunctionData("addUnits", [boxId, units])
          )
        );
      await forwarder
        .connect(relayer)
        .execute(
          await buildForwardRequest(
            manufacturer,
            forwarder,
            v3Address,
            pharmaTreeV3.interface.encodeFunctionData("sealBox", [boxId])
          )
        );
      await forwarder
        .connect(relayer)
        .execute(
          await buildForwardRequest(
            manufacturer,
            forwarder,
            v3Address,
            pharmaTreeV3.interface.encodeFunctionData("shipBox", [boxId, handler2.address])
          )
        );

      // Relayer submits receiveBox with receiver EIP-712 sig
      const deadline = BigInt((await time.latest()) + 3600);
      const sig = await signReceiveBox(handler2, v3Address, chainId, {
        boxId,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      });
      await expect(pharmaTreeV3.connect(relayer).receiveBox(boxId, [], "", deadline, sig))
        .to.emit(pharmaTreeV3, "BoxReceived")
        .withArgs(boxId, manufacturer.address, handler2.address, 2, 0);

      // Relayer submits sellUnit for handler2 via Forwarder
      const sellData = pharmaTreeV3.interface.encodeFunctionData("sellUnit", [units[0]]);
      await expect(forwarder.connect(relayer).execute(await buildForwardRequest(handler2, forwarder, v3Address, sellData)))
        .to.emit(pharmaTreeV3, "UnitSold")
        .withArgs(units[0], 1, handler2.address, boxId);

      // The forwarder refuses a request signed by anyone but the sender it names
      const sellNext = pharmaTreeV3.interface.encodeFunctionData("sellUnit", [units[1]]);
      const signedByOther = await buildForwardRequest(unauthorized, forwarder, v3Address, sellNext);
      await expect(
        forwarder.connect(relayer).execute({ ...signedByOther, from: handler2.address })
      ).to.be.revertedWithCustomError(forwarder, "ERC2771ForwarderInvalidSigner");

      // Called directly, the contract ignores a sender address appended to the call data
      await expect(unauthorized.sendTransaction({ to: v3Address, data: ethers.concat([sellNext, handler2.address]) }))
        .to.be.revertedWithCustomError(pharmaTreeV3, "AccessControlUnauthorizedAccount")
        .withArgs(unauthorized.address, roles.DISPENSER_ROLE);
    });
  });

  describe("Gas Assertions (SPEC §4.7)", function () {
    it("meets registerUnits(100) < 3M, receiveBox(10 vs 100) < 5% diff, and sellUnit < 120k", async function () {
      const { pharmaTreeV3, v3Address, chainId, manufacturer, handler1, handler2 } =
        await loadFixture(deployPharmaTreeV3Fixture);
      const expiry = await futureExpiry();

      await pharmaTreeV3.connect(manufacturer).createBatch(gtinHash, lotHash, expiry, 200);
      const units100 = makeUnitHashes("GAS100", 100);
      const units10 = makeUnitHashes("GAS10", 10);

      const regTx = await pharmaTreeV3.connect(manufacturer).registerUnits(1, units100);
      const regReceipt = await regTx.wait();
      const regGas = regReceipt!.gasUsed;
      expect(regGas).to.be.lt(3_000_000n);

      await pharmaTreeV3.connect(manufacturer).registerUnits(1, units10);

      // Box 1: 100 units
      await pharmaTreeV3.connect(manufacturer).createBox(100n);
      await pharmaTreeV3.connect(manufacturer).addUnits(100n, units100);
      await pharmaTreeV3.connect(manufacturer).sealBox(100n);
      await pharmaTreeV3.connect(manufacturer).shipBox(100n, handler2.address);

      // Box 2: 10 units
      await pharmaTreeV3.connect(manufacturer).createBox(10n);
      await pharmaTreeV3.connect(manufacturer).addUnits(10n, units10);
      await pharmaTreeV3.connect(manufacturer).sealBox(10n);
      await pharmaTreeV3.connect(manufacturer).shipBox(10n, handler1.address);

      const deadline = BigInt((await time.latest()) + 3600);
      const sig10 = await signReceiveBox(handler1, v3Address, chainId, {
        boxId: 10n,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      });
      const sig100 = await signReceiveBox(handler2, v3Address, chainId, {
        boxId: 100n,
        exceptionUnits: [],
        reason: "",
        nonce: 0n,
        deadline,
      });

      const rx10 = await (await pharmaTreeV3.connect(handler1).receiveBox(10n, [], "", deadline, sig10)).wait();
      const rx100 = await (await pharmaTreeV3.connect(handler2).receiveBox(100n, [], "", deadline, sig100)).wait();

      const gas10 = Number(rx10!.gasUsed);
      const gas100 = Number(rx100!.gasUsed);
      const diffPct = (Math.abs(gas100 - gas10) / gas10) * 100;
      expect(diffPct).to.be.lt(5);

      const sellTx = await pharmaTreeV3.connect(handler2).sellUnit(units100[0]);
      const sellReceipt = await sellTx.wait();
      const sellGas = sellReceipt!.gasUsed;
      expect(sellGas).to.be.lt(120_000n);

      console.log(
        `[V3 GAS] registerUnits(100)=${regGas} | receiveBox(10)=${gas10} | receiveBox(100)=${gas100} (diff=${diffPct.toFixed(
          4
        )}%) | sellUnit=${sellGas}`
      );
    });
  });
});
