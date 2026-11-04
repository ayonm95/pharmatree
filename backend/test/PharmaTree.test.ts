import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import {
  deployPharmaTreeFixture,
  UnitLevel,
  Status,
} from "./fixtures/pharmaTreeFixture";

describe("PharmaTree Smart Contract", function () {
  let pharmaTree: any;
  let admin: any;
  let manufacturer: any;
  let distributor: any;
  let pharmacy: any;
  let unauthorized: any;

  const defaultExpiry = Math.floor(Date.now() / 1000) + 730 * 86400; // 2 years future
  let serialCounter = 1;

  function nextSerialHash(prefix = "TEST-SN"): string {
    return ethers.keccak256(ethers.toUtf8Bytes(`${prefix}-${serialCounter++}-${Date.now()}`));
  }

  function getSerialHashes(count: number, prefix = "CHILD-SN"): string[] {
    const hashes: string[] = [];
    for (let i = 0; i < count; i++) {
      hashes.push(nextSerialHash(prefix));
    }
    return hashes;
  }

  beforeEach(async function () {
    const fixture = await loadFixture(deployPharmaTreeFixture);
    pharmaTree = fixture.pharmaTree;
    admin = fixture.admin;
    manufacturer = fixture.manufacturer;
    distributor = fixture.distributor;
    pharmacy = fixture.pharmacy;
    unauthorized = fixture.unauthorized;
  });

  describe("Admin & Role Authorization", function () {
    it("Should properly assign admin on deployment", async function () {
      expect(await pharmaTree.admin()).to.equal(admin.address);
    });

    it("Should allow admin to add manufacturers and handlers", async function () {
      expect(await pharmaTree.isManufacturer(manufacturer.address)).to.be.true;
      expect(await pharmaTree.isHandler(distributor.address)).to.be.true;
    });

    it("Should prevent non-admins from adding roles", async function () {
      await expect(
        pharmaTree.connect(unauthorized).addManufacturer(unauthorized.address)
      ).to.be.revertedWith("Not admin");

      await expect(
        pharmaTree.connect(unauthorized).addHandler(unauthorized.address)
      ).to.be.revertedWith("Not admin");
    });
  });

  describe("Hierarchical Creation", function () {
    it("Should allow an authorized manufacturer to create a root unit with serialHash and expiry", async function () {
      const sHash = nextSerialHash("CONTAINER");
      const tx = await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "IPFS_CID_CONTAINER_METADATA",
        1,
        sHash,
        defaultExpiry
      );

      await expect(tx)
        .to.emit(pharmaTree, "UnitCreated")
        .withArgs(1, 0, UnitLevel.Container, manufacturer.address);

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.parentId).to.equal(0);
      expect(unit.level).to.equal(UnitLevel.Container);
      expect(unit.manufacturer).to.equal(manufacturer.address);
      expect(unit.currentOwner).to.equal(manufacturer.address);
      expect(unit.status).to.equal(Status.Active);
      expect(unit.serialHash).to.equal(sHash);
      expect(unit.expiry).to.equal(defaultExpiry);
    });

    it("Should prevent unauthorized users from creating root units", async function () {
      await expect(
        pharmaTree.connect(unauthorized).createRootUnit(
          UnitLevel.Container,
          "Meta",
          1,
          nextSerialHash(),
          defaultExpiry
        )
      ).to.be.revertedWith("Only manufacturers can create root units");
    });

    it("Should revert on zero serial hash", async function () {
      await expect(
        pharmaTree.connect(manufacturer).createRootUnit(
          UnitLevel.Container,
          "Meta",
          1,
          ethers.ZeroHash,
          defaultExpiry
        )
      ).to.be.revertedWith("Serial hash required");
    });

    it("Should revert on past or current expiry", async function () {
      const pastExpiry = Math.floor(Date.now() / 1000) - 100;
      await expect(
        pharmaTree.connect(manufacturer).createRootUnit(
          UnitLevel.Container,
          "Meta",
          1,
          nextSerialHash(),
          pastExpiry
        )
      ).to.be.revertedWith("Expiry must be in the future");
    });

    it("Should revert on duplicate serial hash", async function () {
      const sHash = nextSerialHash("DUP");
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Meta 1",
        1,
        sHash,
        defaultExpiry
      );

      await expect(
        pharmaTree.connect(manufacturer).createRootUnit(
          UnitLevel.Container,
          "Meta 2",
          1,
          sHash,
          defaultExpiry
        )
      ).to.be.revertedWith("Serial hash already used");
    });

    it("Should preserve the sender remainder when transferring a partial quantity", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Paracetamol",
        100,
        nextSerialHash(),
        defaultExpiry
      );

      await pharmaTree.connect(manufacturer).initiatePartialTransfer(1, distributor.address, 40);

      const source = await pharmaTree.getUnitDetails(1);
      const split = await pharmaTree.getUnitDetails(2);
      expect(source.quantity).to.equal(60);
      expect(source.status).to.equal(Status.Active);
      expect(split.quantity).to.equal(40);
      expect(split.parentId).to.equal(1);
      expect(split.rootId).to.equal(1);
      expect(split.status).to.equal(Status.PendingTransfer);
      expect(split.expiry).to.equal(source.expiry); // Inherits expiry

      await pharmaTree.connect(distributor).acceptTransfer(2);
      const received = await pharmaTree.getUnitDetails(2);
      expect(received.currentOwner).to.equal(distributor.address);
      expect(received.quantity).to.equal(40);
      expect(received.status).to.equal(Status.Active);
      expect(source.quantity).to.equal(60);
      expect(split.quantity).to.equal(40);
      expect(source.metadata).to.equal("Paracetamol");
      expect(split.metadata).to.equal("Paracetamol");
    });

    it("Should allow packing child units under a parent unit with child serial hashes and inherited expiry", async function () {
      // 1. Create Parent Container (ID 1)
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Container-01",
        50,
        nextSerialHash(),
        defaultExpiry
      );

      // 2. Pack 5 Boxes (Child units) under Parent ID 1
      const childHashes = getSerialHashes(5, "BOX");
      const childQtys = [10, 10, 10, 10, 10];
      await pharmaTree.connect(manufacturer).createChildUnitsBatch(
        1,
        UnitLevel.Box,
        "Box-Metadata",
        childHashes,
        childQtys
      );

      expect(await pharmaTree.unitCounter()).to.equal(6); // 1 Parent + 5 Children

      const childUnit = await pharmaTree.getUnitDetails(2);
      expect(childUnit.parentId).to.equal(1);
      expect(childUnit.level).to.equal(UnitLevel.Box);
      expect(childUnit.manufacturer).to.equal(manufacturer.address);
      expect(childUnit.currentOwner).to.equal(manufacturer.address);
      expect(childUnit.serialHash).to.equal(childHashes[0]);
      expect(childUnit.expiry).to.equal(defaultExpiry); // Strictly inherited from parent
      expect(childUnit.quantity).to.equal(10);

      const parentUnit = await pharmaTree.getUnitDetails(1);
      expect(parentUnit.quantity).to.equal(0);
    });

    it("Should prevent non-owners from packing children under a parent", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Container-01",
        10,
        nextSerialHash(),
        defaultExpiry
      );

      const hashes = getSerialHashes(2);
      await expect(
        pharmaTree.connect(unauthorized).createChildUnitsBatch(1, UnitLevel.Box, "Meta", hashes, [1, 1])
      ).to.be.revertedWith("Must own the parent to pack children");
    });

    it("Should prevent packing children at an inverted or equal hierarchy level", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Box,
        "Box-01",
        10,
        nextSerialHash(),
        defaultExpiry
      );

      const hashes = getSerialHashes(1);
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Container, "Container-Meta", hashes, [1])
      ).to.be.revertedWith("Child level must be strictly lower in hierarchy");
    });

    it("Should revert if packing child count exceeds batch limit (>25) or is 0", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Container-01",
        500,
        nextSerialHash(),
        defaultExpiry
      );

      // 0 count
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Box-Meta", [], [])
      ).to.be.revertedWith("Batch count must be between 1 and 25");

      // 26 count (exceeds MAX_CHILD_BATCH = 25)
      const tooManyHashes = getSerialHashes(26);
      const tooManyQtys = new Array(26).fill(1);
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Box-Meta", tooManyHashes, tooManyQtys)
      ).to.be.revertedWith("Batch count must be between 1 and 25");

      // Length mismatch
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Box-Meta", getSerialHashes(2), [1])
      ).to.be.revertedWith("Quantities length mismatch");

      // Quantity exceeds parent
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Box-Meta", getSerialHashes(1), [600])
      ).to.be.revertedWith("Total child quantity exceeds parent quantity");
    });
  });

  describe("Two-Party Transfer Handshake", function () {
    beforeEach(async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Batch-001",
        1,
        nextSerialHash(),
        defaultExpiry
      );
    });

    it("Should successfully initiate and accept a transfer", async function () {
      await expect(pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address))
        .to.emit(pharmaTree, "TransferInitiated")
        .withArgs(1, manufacturer.address, distributor.address);

      let unit = await pharmaTree.getUnitDetails(1);
      expect(unit.status).to.equal(Status.PendingTransfer);
      expect(unit.pendingReceiver).to.equal(distributor.address);

      await expect(pharmaTree.connect(distributor).acceptTransfer(1))
        .to.emit(pharmaTree, "TransferCompleted")
        .withArgs(1, manufacturer.address, distributor.address);

      unit = await pharmaTree.getUnitDetails(1);
      expect(unit.currentOwner).to.equal(distributor.address);
      expect(unit.pendingReceiver).to.equal(ethers.ZeroAddress);
      expect(unit.status).to.equal(Status.Active);
    });

    it("Should prevent non-owners from initiating a transfer", async function () {
      await expect(
        pharmaTree.connect(unauthorized).initiateTransfer(1, distributor.address)
      ).to.be.revertedWith("Not the current owner");
    });

    it("Should prevent transfers to unauthorized receivers", async function () {
      await expect(
        pharmaTree.connect(manufacturer).initiateTransfer(1, unauthorized.address)
      ).to.be.revertedWith("Receiver is not authorized");
    });

    it("Should prevent wrong accounts from accepting a transfer", async function () {
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);

      await expect(
        pharmaTree.connect(pharmacy).acceptTransfer(1)
      ).to.be.revertedWith("You are not the pending receiver");
    });

    it("Should allow the pending receiver to reject a compromised transfer", async function () {
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);

      await expect(pharmaTree.connect(distributor).rejectTransfer(1))
        .to.emit(pharmaTree, "TransferRejected")
        .withArgs(1, manufacturer.address, distributor.address);

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.status).to.equal(Status.Rejected);
      expect(unit.pendingReceiver).to.equal(ethers.ZeroAddress);
    });

    it("Should allow the owner to cancel a pending transfer", async function () {
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await expect(pharmaTree.connect(manufacturer).cancelTransfer(1))
        .to.emit(pharmaTree, "TransferCancelled")
        .withArgs(1, manufacturer.address);

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.status).to.equal(Status.Active);
      expect(unit.pendingReceiver).to.equal(ethers.ZeroAddress);
    });

    it("Should allow authorized QA to clear a rejected unit with evidence hash and prevent unprivileged sender", async function () {
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).rejectTransfer(1);

      const dummyHash = ethers.keccak256(ethers.toUtf8Bytes("QA-INSPECTION-PASS-DOC-42"));
      await expect(
        pharmaTree.connect(manufacturer).clearRejected(1, dummyHash)
      ).to.be.revertedWith("Caller is not authorized QA");

      await expect(pharmaTree.connect(admin).clearRejected(1, dummyHash))
        .to.emit(pharmaTree, "RejectedCleared")
        .withArgs(1, admin.address, dummyHash);

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.status).to.equal(Status.Active);
    });
  });

  describe("Final Sale & Inventory Detachment", function () {
    beforeEach(async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.IndividualItem,
        "Pill-01",
        1,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, pharmacy.address);
      await pharmaTree.connect(pharmacy).acceptTransfer(1);
    });

    it("Should allow authorized dispenser to mark an item as sold", async function () {
      await expect(pharmaTree.connect(pharmacy).markAsSold(1))
        .to.emit(pharmaTree, "UnitSold")
        .withArgs(1, pharmacy.address);

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.status).to.equal(Status.Sold);
    });

    it("Should prevent initiating a transfer on a sold unit", async function () {
      await pharmaTree.connect(pharmacy).markAsSold(1);

      await expect(
        pharmaTree.connect(pharmacy).initiateTransfer(1, distributor.address)
      ).to.be.revertedWith("Unit not active");
    });
  });

  describe("Partial Sales (sellQuantityWithSerialHash) & Dynamic Metadata", function () {
    beforeEach(async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Ibuprofen 400mg, 100 tablets",
        100,
        nextSerialHash(),
        defaultExpiry
      );
    });

    it("Should allow the owner to sell a partial quantity and split inventory with unique child serial hash", async function () {
      const childHash = nextSerialHash("CHILD-DISPENSED");
      await expect(pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 30, childHash))
        .to.emit(pharmaTree, "UnitSold")
        .withArgs(2, manufacturer.address);

      const parentUnit = await pharmaTree.getUnitDetails(1);
      const soldUnit = await pharmaTree.getUnitDetails(2);

      expect(parentUnit.quantity).to.equal(70);
      expect(parentUnit.status).to.equal(Status.Active);
      expect(parentUnit.metadata).to.equal("Ibuprofen 400mg, 100 tablets");

      expect(soldUnit.quantity).to.equal(30);
      expect(soldUnit.status).to.equal(Status.Sold);
      expect(soldUnit.parentId).to.equal(1);
      expect(soldUnit.rootId).to.equal(1);
      expect(soldUnit.serialHash).to.equal(childHash);
      expect(soldUnit.expiry).to.equal(parentUnit.expiry);
      expect(soldUnit.metadata).to.equal("Ibuprofen 400mg, 100 tablets");
    });

    it("Should revert if child serial hash is zero for partial sale", async function () {
      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 30, ethers.ZeroHash)
      ).to.be.revertedWith("Child serial hash required for partial dispensing");
    });

    it("Should revert if child serial hash was already used", async function () {
      const dupHash = nextSerialHash("DUP-CHILD");
      await pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 20, dupHash);

      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 20, dupHash)
      ).to.be.revertedWith("Child serial hash already used");
    });

    it("Should mark the entire unit as sold if selling the full available quantity", async function () {
      await expect(pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 100, ethers.ZeroHash))
        .to.emit(pharmaTree, "UnitSold")
        .withArgs(1, manufacturer.address);

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.quantity).to.equal(100);
      expect(unit.status).to.equal(Status.Sold);
    });

    it("Should revert if selling 0 quantity", async function () {
      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 0, ethers.ZeroHash)
      ).to.be.revertedWith("Invalid sale quantity");
    });

    it("Should revert if selling more than available quantity", async function () {
      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 101, ethers.ZeroHash)
      ).to.be.revertedWith("Invalid sale quantity");
    });

    it("Should prevent non-owners from selling units", async function () {
      await expect(
        pharmaTree.connect(unauthorized).sellQuantityWithSerialHash(1, 20, nextSerialHash())
      ).to.be.revertedWith("Not the current owner");
    });

    it("Should prevent selling an already sold unit", async function () {
      await pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 100, ethers.ZeroHash);

      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 1, nextSerialHash())
      ).to.be.revertedWith("Unit is not active");
    });
  });

  describe("Security Hardening: RBAC, Revocation, Expiry & Recalls", function () {
    it("Should prevent a Handler without Dispenser role from selling", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.IndividualItem,
        "Item 1",
        1,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);

      await expect(
        pharmaTree.connect(distributor).markAsSold(1)
      ).to.be.revertedWith("Caller is not an authorized dispenser");

      await expect(
        pharmaTree.connect(distributor).sellQuantityWithSerialHash(1, 1, ethers.ZeroHash)
      ).to.be.revertedWith("Caller is not an authorized dispenser");
    });

    it("Should allow admin to revoke roles and cut off compromised actors", async function () {
      await pharmaTree.connect(admin).removeHandler(distributor.address);
      expect(await pharmaTree.isHandler(distributor.address)).to.be.false;

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.IndividualItem,
        "Item 2",
        1,
        nextSerialHash(),
        defaultExpiry
      );
      await expect(
        pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address)
      ).to.be.revertedWith("Receiver is not authorized");

      await pharmaTree.connect(admin).removeDispenser(pharmacy.address);
      expect(await pharmaTree.isDispenser(pharmacy.address)).to.be.false;
      await pharmaTree.connect(manufacturer).initiateTransfer(1, pharmacy.address);
      await pharmaTree.connect(pharmacy).acceptTransfer(1);

      await expect(
        pharmaTree.connect(pharmacy).markAsSold(1)
      ).to.be.revertedWith("Caller is not an authorized dispenser");

      const [, , , , , , qaUser] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qaUser.address);
      expect(await pharmaTree.isQA(qaUser.address)).to.be.true;
      await pharmaTree.connect(admin).removeQA(qaUser.address);
      expect(await pharmaTree.isQA(qaUser.address)).to.be.false;

      const dummyHash = ethers.keccak256(ethers.toUtf8Bytes("EVIDENCE-HASH"));
      await expect(
        pharmaTree.connect(qaUser).clearRejected(1, dummyHash)
      ).to.be.revertedWith("Caller is not authorized QA");
    });

    it("Should verify serial numbers against stored serialHash and prevent cloned QR codes", async function () {
      const rawSerial = "SN-2026-XYZ-998877";
      const sHash = ethers.keccak256(ethers.toUtf8Bytes(rawSerial));

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Box,
        "Box with Secure Serial",
        10,
        sHash,
        defaultExpiry
      );

      const unit = await pharmaTree.getUnitDetails(1);
      expect(unit.serialHash).to.equal(sHash);

      // Verify mapping unitBySerialHash allows lookup without exposing plaintext serial to RPC
      expect(await pharmaTree.unitBySerialHash(sHash)).to.equal(1);
      const forgedHash = ethers.keccak256(ethers.toUtf8Bytes("WRONG-SERIAL-FORGED"));
      expect(await pharmaTree.unitBySerialHash(forgedHash)).to.equal(0);
    });

    it("Should enforce recall freeze and prevent dispensing recalled roots", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Batch Under Investigation",
        50,
        nextSerialHash(),
        defaultExpiry
      );

      const recallReason = ethers.keccak256(ethers.toUtf8Bytes("INVESTIGATION_BATCH_01"));
      // Recall root
      await expect(pharmaTree.connect(manufacturer).recallRoot(1, recallReason))
        .to.emit(pharmaTree, "RootRecalled")
        .withArgs(1, manufacturer.address, recallReason);

      expect(await pharmaTree.recalledRoots(1)).to.be.true;

      // Sale must revert
      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 10, nextSerialHash())
      ).to.be.revertedWith("Batch is recalled");

      await expect(
        pharmaTree.connect(manufacturer).markAsSold(1)
      ).to.be.revertedWith("Batch is recalled");

      // Non-privileged cannot unrecall
      await expect(
        pharmaTree.connect(unauthorized).unrecallRoot(1, recallReason)
      ).to.be.revertedWith("Only QA or Admin can unrecall this batch");

      // Manufacturer CANNOT unrecall (only QA or Admin can unrecall)
      await expect(
        pharmaTree.connect(manufacturer).unrecallRoot(1, recallReason)
      ).to.be.revertedWith("Only QA or Admin can unrecall this batch");

      // Authorized QA unrecalls after investigation
      const unrecallReason = ethers.keccak256(ethers.toUtf8Bytes("LAB_CLEARED_PASS"));
      await expect(pharmaTree.connect(qa).unrecallRoot(1, unrecallReason))
        .to.emit(pharmaTree, "RootUnrecalled")
        .withArgs(1, qa.address, unrecallReason);

      expect(await pharmaTree.recalledRoots(1)).to.be.false;

      // Sale succeeds once un-recalled
      await expect(pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 10, nextSerialHash()))
        .to.emit(pharmaTree, "UnitSold");
    });

    it("Should restrict recall and unrecall strictly to root manufacturer, QA, or admin", async function () {
      const [, , , otherMfr, , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addManufacturer(otherMfr.address);
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Root Batch Mfr 1",
        20,
        nextSerialHash(),
        defaultExpiry
      );

      const reason = ethers.keccak256(ethers.toUtf8Bytes("RECALL_MFR_1"));

      // Other manufacturer cannot recall root #1
      await expect(
        pharmaTree.connect(otherMfr).recallRoot(1, reason)
      ).to.be.revertedWith("Manufacturer can only recall own batches");

      // Nonexistent root ID reverts
      await expect(
        pharmaTree.connect(manufacturer).recallRoot(999, reason)
      ).to.be.revertedWith("Invalid root ID");

      // Zero root ID reverts
      await expect(
        pharmaTree.connect(manufacturer).recallRoot(0, reason)
      ).to.be.revertedWith("Invalid root ID");

      // Non-authorized account (distributor without QA/admin) reverts
      await expect(
        pharmaTree.connect(distributor).recallRoot(1, reason)
      ).to.be.revertedWith("Not authorized to recall this batch");

      // Pack child unit #2 to verify non-root cannot be recalled directly
      await pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Child Box", [nextSerialHash()], [5]);
      await expect(
        pharmaTree.connect(manufacturer).recallRoot(2, reason)
      ).to.be.revertedWith("Can only recall root unit directly");

      // Unrecall on non-recalled root reverts
      await expect(
        pharmaTree.connect(qa).unrecallRoot(1, reason)
      ).to.be.revertedWith("Root is not recalled");

      // Original root manufacturer can recall
      await expect(pharmaTree.connect(manufacturer).recallRoot(1, reason))
        .to.emit(pharmaTree, "RootRecalled")
        .withArgs(1, manufacturer.address, reason);

      // Re-recalling already recalled root reverts
      await expect(
        pharmaTree.connect(manufacturer).recallRoot(1, reason)
      ).to.be.revertedWith("Root already recalled");

      // Manufacturer cannot unrecall
      await expect(
        pharmaTree.connect(manufacturer).unrecallRoot(1, reason)
      ).to.be.revertedWith("Only QA or Admin can unrecall this batch");

      // Non-root unit passed to unrecall reverts
      await expect(
        pharmaTree.connect(qa).unrecallRoot(2, reason)
      ).to.be.revertedWith("Can only unrecall root unit directly");

      // QA can unrecall
      await expect(pharmaTree.connect(qa).unrecallRoot(1, reason))
        .to.emit(pharmaTree, "RootUnrecalled")
        .withArgs(1, qa.address, reason);
    });

    it("Should permit returns only to root manufacturer or QA during recall and block downstream transfers", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Recalled Batch Returns Test",
        30,
        nextSerialHash(),
        defaultExpiry
      );

      // Transfer to distributor before recall
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);

      // Manufacturer recalls root
      const reason = ethers.keccak256(ethers.toUtf8Bytes("RECALL_DOWNSTREAM"));
      await pharmaTree.connect(manufacturer).recallRoot(1, reason);

      // Distributor tries to transfer downstream to pharmacy -> reverts
      await expect(
        pharmaTree.connect(distributor).initiateTransfer(1, pharmacy.address)
      ).to.be.revertedWith("Recalled units can only be returned to manufacturer or QA");

      // Distributor returns upstream to original manufacturer -> succeeds
      await expect(
        pharmaTree.connect(distributor).initiateTransfer(1, manufacturer.address)
      ).to.emit(pharmaTree, "TransferInitiated").withArgs(1, distributor.address, manufacturer.address);

      await pharmaTree.connect(manufacturer).acceptTransfer(1);
      const returnedUnit = await pharmaTree.getUnitDetails(1);
      expect(returnedUnit.currentOwner).to.equal(manufacturer.address);
    });

    it("Should prevent selling an expired unit", async function () {
      const latestBlock = await ethers.provider.getBlock("latest");
      const currentBlockTime = latestBlock ? latestBlock.timestamp : Math.floor(Date.now() / 1000);
      const quickExpiry = currentBlockTime + 100;

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.IndividualItem,
        "Fast-Expiring Unit",
        1,
        nextSerialHash(),
        quickExpiry
      );

      // Warp time past expiry
      await ethers.provider.send("evm_increaseTime", [200]);
      await ethers.provider.send("evm_mine", []);

      await expect(
        pharmaTree.connect(manufacturer).markAsSold(1)
      ).to.be.revertedWith("Unit is expired");

      await expect(
        pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 1, ethers.ZeroHash)
      ).to.be.revertedWith("Unit is expired");
    });

    it("Should verify that legacy deleted functions no longer exist on contract", async function () {
      expect((pharmaTree as any).createChildUnits).to.be.undefined;
      expect((pharmaTree as any).sellQuantity).to.be.undefined;

      // Low-level call verification that old function selectors fail / revert
      const contractAddress = await pharmaTree.getAddress();

      // Old createRootUnit(uint8,string,uint256)
      const oldCreateIface = new ethers.Interface([
        "function createRootUnit(uint8 _level, string memory _metadata, uint256 _quantity) external returns (uint256)"
      ]);
      const oldCreateCalldata = oldCreateIface.encodeFunctionData("createRootUnit", [0, "Legacy Unit", 10]);
      await expect(
        manufacturer.sendTransaction({ to: contractAddress, data: oldCreateCalldata })
      ).to.be.reverted;

      // Old sellQuantity(uint256,uint256)
      const oldSellIface = new ethers.Interface([
        "function sellQuantity(uint256 _id, uint256 _qty) external returns (uint256)"
      ]);
      const oldSellCalldata = oldSellIface.encodeFunctionData("sellQuantity", [1, 1]);
      await expect(
        pharmacy.sendTransaction({ to: contractAddress, data: oldSellCalldata })
      ).to.be.reverted;
    });

    it("Should inherit expiry across child packaging, partial transfers, and partial retail sales", async function () {
      // 1. Root unit with defaultExpiry
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Parent Container Batch",
        100,
        nextSerialHash(),
        defaultExpiry
      );
      const rootUnit = await pharmaTree.getUnitDetails(1);
      expect(rootUnit.expiry).to.equal(defaultExpiry);

      // 2. Child packed via createChildUnitsBatch inherits expiry
      const childHashes = getSerialHashes(2);
      await pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Child Box", childHashes, [20, 20]);
      const packedChild = await pharmaTree.getUnitDetails(2);
      expect(packedChild.expiry).to.equal(defaultExpiry);

      // 3. Child detached via partial transfer inherits expiry
      const partialTransferChildId = await pharmaTree.connect(manufacturer).initiatePartialTransfer.staticCall(
        1,
        distributor.address,
        20
      );
      await pharmaTree.connect(manufacturer).initiatePartialTransfer(1, distributor.address, 20);
      const transferChild = await pharmaTree.getUnitDetails(partialTransferChildId);
      expect(transferChild.expiry).to.equal(defaultExpiry);

      // 4. Sold child detached via sellQuantityWithSerialHash inherits expiry
      const childSerialHash = nextSerialHash();
      const soldChildId = await pharmaTree.connect(manufacturer).sellQuantityWithSerialHash.staticCall(
        1,
        5,
        childSerialHash
      );
      await pharmaTree.connect(manufacturer).sellQuantityWithSerialHash(1, 5, childSerialHash);
      const soldChild = await pharmaTree.getUnitDetails(soldChildId);
      expect(soldChild.expiry).to.equal(defaultExpiry);
      expect(soldChild.status).to.equal(Status.Sold);
    });

    it("Should enforce recall permissions and emit RootRecalled / RootUnrecalled events", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Batch to recall",
        50,
        nextSerialHash(),
        defaultExpiry
      );

      const reason = ethers.keccak256(ethers.toUtf8Bytes("RECALL_EVENT_TEST"));

      // Revert if non-manufacturer / non-QA / non-admin attempts recall
      await expect(
        pharmaTree.connect(unauthorized).recallRoot(1, reason)
      ).to.be.revertedWith("Not authorized to recall this batch");

      // Successful recall by manufacturer emits RootRecalled
      await expect(
        pharmaTree.connect(manufacturer).recallRoot(1, reason)
      ).to.emit(pharmaTree, "RootRecalled").withArgs(1, manufacturer.address, reason);

      expect(await pharmaTree.recalledRoots(1)).to.be.true;

      // Revert if unauthorized tries to unrecall
      await expect(
        pharmaTree.connect(unauthorized).unrecallRoot(1, reason)
      ).to.be.revertedWith("Only QA or Admin can unrecall this batch");

      // Manufacturer cannot unrecall (only QA or Admin)
      await expect(
        pharmaTree.connect(manufacturer).unrecallRoot(1, reason)
      ).to.be.revertedWith("Only QA or Admin can unrecall this batch");

      // Successful unrecall by QA emits RootUnrecalled
      await expect(
        pharmaTree.connect(qa).unrecallRoot(1, reason)
      ).to.emit(pharmaTree, "RootUnrecalled").withArgs(1, qa.address, reason);

      expect(await pharmaTree.recalledRoots(1)).to.be.false;
    });

    it("Should correctly handle two-step custody reassignment when owner is revoked", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Custody Reassignment Batch",
        40,
        nextSerialHash(),
        defaultExpiry
      );

      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);

      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("COMPROMISED_CREDENTIALS_RECOVERY"));

      // 1. Revert if current owner has not been revoked
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, reasonHash)
      ).to.be.revertedWith("Current owner has not been revoked");

      // 2. Revoke distributor
      await pharmaTree.connect(admin).removeHandler(distributor.address);

      // 3. Revert if caller is not QA
      await expect(
        pharmaTree.connect(unauthorized).proposeReassignment(1, pharmacy.address, reasonHash)
      ).to.be.revertedWith("Caller is not authorized QA");

      // 4. Revert if new custodian is not an authorized handler
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, unauthorized.address, reasonHash)
      ).to.be.revertedWith("New custodian must be an authorized handler");

      // 5. Revert if new custodian is address(0)
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, ethers.ZeroAddress, reasonHash)
      ).to.be.revertedWith("Invalid custodian");

      // 6. Revert if reason hash is zero
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, ethers.ZeroHash)
      ).to.be.revertedWith("Reason hash required");

      // 7. Revert if new custodian is Admin or proposing QA
      await pharmaTree.connect(admin).addHandler(admin.address);
      await pharmaTree.connect(admin).addHandler(qa.address);
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, admin.address, reasonHash)
      ).to.be.revertedWith("Custodian cannot be Admin or proposing QA");
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, qa.address, reasonHash)
      ).to.be.revertedWith("Custodian cannot be Admin or proposing QA");

      // 8. Revert if unit does not exist
      await expect(
        pharmaTree.connect(qa).proposeReassignment(99999, pharmacy.address, reasonHash)
      ).to.be.revertedWith("Unit does not exist");

      // 9. Revert if unit is already Sold
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.IndividualItem,
        "Sold Item",
        1,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).markAsSold(2);
      await pharmaTree.connect(admin).removeManufacturer(manufacturer.address);
      await expect(
        pharmaTree.connect(qa).proposeReassignment(2, pharmacy.address, reasonHash)
      ).to.be.revertedWith("Cannot reassign sold unit");
      await pharmaTree.connect(admin).addManufacturer(manufacturer.address);

      // 10. QA proposes reassignment
      await expect(
        pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, reasonHash)
      )
        .to.emit(pharmaTree, "ReassignmentProposed")
        .withArgs(1, qa.address, pharmacy.address, reasonHash);

      // 11. Admin executing immediately reverts due to timelock (1 hour)
      await expect(
        pharmaTree.connect(admin).executeReassignment(1)
      ).to.be.revertedWith("Reassignment timelock active");

      // 12. Advance time past 1 hour (3601s)
      await ethers.provider.send("evm_increaseTime", [3601]);
      await ethers.provider.send("evm_mine", []);

      // 13. Non-admin cannot execute reassignment
      await expect(
        pharmaTree.connect(unauthorized).executeReassignment(1)
      ).to.be.revertedWith("Not admin");

      // 14. Admin executes reassignment
      await expect(
        pharmaTree.connect(admin).executeReassignment(1)
      )
        .to.emit(pharmaTree, "CustodyReassignmentInitiated")
        .withArgs(1, distributor.address, pharmacy.address, reasonHash);

      const pendingUnit = await pharmaTree.getUnitDetails(1);
      expect(pendingUnit.status).to.equal(Status.PendingTransfer);
      expect(pendingUnit.pendingReceiver).to.equal(pharmacy.address);

      // 15. New custodian accepts custody
      await expect(
        pharmaTree.connect(pharmacy).acceptTransfer(1)
      ).to.emit(pharmaTree, "TransferCompleted").withArgs(1, distributor.address, pharmacy.address);

      const finalized = await pharmaTree.getUnitDetails(1);
      expect(finalized.currentOwner).to.equal(pharmacy.address);
      expect(finalized.status).to.equal(Status.Active);
    });

    it("Should manage two-step admin transfer securely", async function () {
      const [, , , , , , , newAdmin] = await ethers.getSigners();

      // Unauthorized cannot propose new admin
      await expect(
        pharmaTree.connect(unauthorized).proposeNewAdmin(newAdmin.address)
      ).to.be.revertedWith("Not admin");

      // Admin proposes new admin
      await expect(pharmaTree.connect(admin).proposeNewAdmin(newAdmin.address))
        .to.emit(pharmaTree, "AdminTransferProposed")
        .withArgs(admin.address, newAdmin.address);

      expect(await pharmaTree.pendingAdmin()).to.equal(newAdmin.address);

      // Unauthorized cannot accept admin
      await expect(
        pharmaTree.connect(unauthorized).acceptAdmin()
      ).to.be.revertedWith("Not pending admin");

      // Pending admin accepts admin role
      await expect(pharmaTree.connect(newAdmin).acceptAdmin())
        .to.emit(pharmaTree, "AdminTransferCompleted")
        .withArgs(admin.address, newAdmin.address);

      expect(await pharmaTree.admin()).to.equal(newAdmin.address);
      expect(await pharmaTree.pendingAdmin()).to.equal(ethers.ZeroAddress);
      expect(await pharmaTree.hasRole(await pharmaTree.DEFAULT_ADMIN_ROLE(), newAdmin.address)).to.be.true;
    });

    it("Should allow admin to cancel a pending admin transfer", async function () {
      const [, , , , , , , newAdmin] = await ethers.getSigners();

      await pharmaTree.connect(admin).proposeNewAdmin(newAdmin.address);
      expect(await pharmaTree.pendingAdmin()).to.equal(newAdmin.address);

      // Unauthorized cannot cancel admin transfer
      await expect(
        pharmaTree.connect(unauthorized).cancelAdminTransfer()
      ).to.be.revertedWith("Not admin");

      // Admin cancels
      await expect(pharmaTree.connect(admin).cancelAdminTransfer())
        .to.emit(pharmaTree, "AdminTransferCancelled")
        .withArgs(newAdmin.address);

      expect(await pharmaTree.pendingAdmin()).to.equal(ethers.ZeroAddress);

      // Pending admin can no longer accept
      await expect(
        pharmaTree.connect(newAdmin).acceptAdmin()
      ).to.be.revertedWith("Not pending admin");
    });

    it("Should allow QA or Admin to cancel a reassignment proposal", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Cancel Reassignment Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);
      await pharmaTree.connect(admin).removeHandler(distributor.address);

      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("CANCEL_REASSIGNMENT_TEST"));
      await pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, reasonHash);

      // Unauthorized cannot cancel
      await expect(
        pharmaTree.connect(unauthorized).cancelReassignment(1)
      ).to.be.revertedWith("Only proposing QA or Admin can cancel");

      // QA can cancel
      await expect(pharmaTree.connect(qa).cancelReassignment(1))
        .to.emit(pharmaTree, "ReassignmentCancelled")
        .withArgs(1, qa.address);

      // Admin cannot execute deleted proposal
      await ethers.provider.send("evm_increaseTime", [3601]);
      await ethers.provider.send("evm_mine", []);
      await expect(
        pharmaTree.connect(admin).executeReassignment(1)
      ).to.be.revertedWith("No active reassignment proposal");
    });

    it("Should revert reassignment execution if proposal has expired (> 7 days)", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Expired Reassignment Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);
      await pharmaTree.connect(admin).removeHandler(distributor.address);

      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("EXPIRY_REASSIGNMENT_TEST"));
      await pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, reasonHash);

      // Warp time past 7 days (7 * 86400 + 1)
      await ethers.provider.send("evm_increaseTime", [7 * 86400 + 1]);
      await ethers.provider.send("evm_mine", []);

      await expect(
        pharmaTree.connect(admin).executeReassignment(1)
      ).to.be.revertedWith("Reassignment proposal expired");
    });

    it("Should revert reassignment execution if target custodian was revoked before execution", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Revoked Custodian Reassignment Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);
      await pharmaTree.connect(admin).removeHandler(distributor.address);

      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("REVOKED_TARGET_TEST"));
      await pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, reasonHash);

      // Revoke pharmacy before admin executes
      await pharmaTree.connect(admin).removeHandler(pharmacy.address);

      // Advance past timelock
      await ethers.provider.send("evm_increaseTime", [3601]);
      await ethers.provider.send("evm_mine", []);

      await expect(
        pharmaTree.connect(admin).executeReassignment(1)
      ).to.be.revertedWith("New custodian no longer holds required role");
    });

    it("Should enforce auditor independence in clearRejected", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);
      await pharmaTree.connect(admin).addHandler(qa.address);

      // Create unit owned by QA
      await pharmaTree.connect(admin).addManufacturer(qa.address);
      await pharmaTree.connect(qa).createRootUnit(
        UnitLevel.Batch,
        "Self Owned QA Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );

      // Initiate transfer to pharmacy and have pharmacy reject it -> status Rejected
      await pharmaTree.connect(qa).initiateTransfer(1, pharmacy.address);
      await pharmaTree.connect(pharmacy).rejectTransfer(1);

      const rejectedUnit = await pharmaTree.getUnitDetails(1);
      expect(rejectedUnit.status).to.equal(Status.Rejected);
      expect(rejectedUnit.currentOwner).to.equal(qa.address);

      const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("AUDIT_PASS_EVIDENCE"));

      // QA who owns the inventory CANNOT clear their own rejected inventory
      await expect(
        pharmaTree.connect(qa).clearRejected(1, evidenceHash)
      ).to.be.revertedWith("Auditor cannot clear self-owned inventory");

      // A different QA auditor CAN clear it
      const [, , , , , , , , otherQa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(otherQa.address);

      await expect(
        pharmaTree.connect(otherQa).clearRejected(1, evidenceHash)
      )
        .to.emit(pharmaTree, "RejectedCleared")
        .withArgs(1, otherQa.address, evidenceHash);

      const clearedUnit = await pharmaTree.getUnitDetails(1);
      expect(clearedUnit.status).to.equal(Status.Active);
    });

    it("Should enforce metadata length cap (<= 128 bytes)", async function () {
      const longMetadata = "A".repeat(129);
      await expect(
        pharmaTree.connect(manufacturer).createRootUnit(
          UnitLevel.Batch,
          longMetadata,
          10,
          nextSerialHash(),
          defaultExpiry
        )
      ).to.be.revertedWith("Metadata exceeds max length");
    });

    it("SEC-P1-01: Should prevent revoked custodian from canceling an administrative reassignment via cancelTransfer", async function () {
      const [, , , , , , qa] = await ethers.getSigners();
      await pharmaTree.connect(admin).addQA(qa.address);

      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Timelock Recovery Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);

      // Admin revokes rogue handler
      await pharmaTree.connect(admin).removeHandler(distributor.address);

      // QA proposes reassignment to pharmacy
      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("ROGUE_HANDLER_RECOVERY"));
      await pharmaTree.connect(qa).proposeReassignment(1, pharmacy.address, reasonHash);

      // Fast forward past timelock (24 hours + 1 second)
      await ethers.provider.send("evm_increaseTime", [86401]);
      await ethers.provider.send("evm_mine", []);

      // Admin executes reassignment -> Unit is now PendingTransfer with isAdministrativeReassignment = true
      await pharmaTree.connect(admin).executeReassignment(1);
      expect(await pharmaTree.isAdministrativeReassignment(1)).to.be.true;

      // Revoked custodian attempts to cancel transfer
      await expect(
        pharmaTree.connect(distributor).cancelTransfer(1)
      ).to.be.revertedWith("PharmaTree: cannot cancel administrative custody reassignment");

      // Honest new custodian can accept transfer and clear flag
      await pharmaTree.connect(pharmacy).acceptTransfer(1);
      expect(await pharmaTree.isAdministrativeReassignment(1)).to.be.false;
      const finalized = await pharmaTree.getUnitDetails(1);
      expect(finalized.currentOwner).to.equal(pharmacy.address);
      expect(finalized.status).to.equal(Status.Active);
    });

    it("SEC-P1-02: Should prevent revoked handler from creating child units via createChildUnitsBatch", async function () {
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Revoked Child Pack Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );
      await pharmaTree.connect(manufacturer).initiateTransfer(1, distributor.address);
      await pharmaTree.connect(distributor).acceptTransfer(1);

      // Revoke distributor
      await pharmaTree.connect(admin).removeHandler(distributor.address);

      const hashes = getSerialHashes(2);
      await expect(
        pharmaTree.connect(distributor).createChildUnitsBatch(1, UnitLevel.Box, "Boxes", hashes, [1, 1])
      ).to.be.revertedWith("PharmaTree: caller role revoked");
    });

    it("SEC-P1-03: Should reject child unit creation if parent unit is expired or batch is recalled", async function () {
      // 1. Recalled batch test
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Recalled Parent Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );
      const recallReason = ethers.keccak256(ethers.toUtf8Bytes("CONTAMINATION_DETECTED"));
      await pharmaTree.connect(manufacturer).recallRoot(1, recallReason);

      const hashes = getSerialHashes(1);
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(1, UnitLevel.Box, "Boxes", hashes, [1])
      ).to.be.revertedWith("PharmaTree: parent batch is recalled");

      // 2. Expired parent test
      const currentBlock = await ethers.provider.getBlock("latest");
      const shortExpiry = (currentBlock?.timestamp || Math.floor(Date.now() / 1000)) + 100;
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Container,
        "Expiring Batch",
        10,
        nextSerialHash(),
        shortExpiry
      );

      // Fast forward past expiry
      await ethers.provider.send("evm_increaseTime", [200]);
      await ethers.provider.send("evm_mine", []);

      const hashes2 = getSerialHashes(1);
      await expect(
        pharmaTree.connect(manufacturer).createChildUnitsBatch(2, UnitLevel.Box, "Boxes", hashes2, [1])
      ).to.be.revertedWith("PharmaTree: parent unit is expired");
    });

    it("SEC-P1-05: Should allow Admin with MANUFACTURER_ROLE to recall competitor batches", async function () {
      // Manufacturer creates root unit #1
      await pharmaTree.connect(manufacturer).createRootUnit(
        UnitLevel.Batch,
        "Competitor Batch",
        10,
        nextSerialHash(),
        defaultExpiry
      );

      // Deployer admin is granted both DEFAULT_ADMIN_ROLE and MANUFACTURER_ROLE
      // Admin should be able to recall manufacturer's batch
      const recallHash = ethers.keccak256(ethers.toUtf8Bytes("REGULATORY_EMERGENCY_RECALL"));
      await expect(
        pharmaTree.connect(admin).recallRoot(1, recallHash)
      ).to.emit(pharmaTree, "RootRecalled").withArgs(1, admin.address, recallHash);

      expect(await pharmaTree.recalledRoots(1)).to.be.true;
    });
  });
});
