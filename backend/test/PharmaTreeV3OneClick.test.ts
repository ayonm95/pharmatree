// One-transaction flows used by the wallet-only app: create, send, accept, reject, cancel, sell.
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { deployPharmaTreeV3Fixture, BoxStatus, UnitStatus } from "./fixtures/pharmaTreeV3Fixture";

const NAME = ethers.encodeBytes32String("Paracetamol");
const LOT = ethers.encodeBytes32String("LOT-1");

const hashes = (tag: string, n: number) => Array.from({ length: n }, (_, i) => ethers.id(`${tag}-${i}`));

async function stocked() {
  const ctx = await deployPharmaTreeV3Fixture();
  const units = hashes("OC", 10);
  const expiry = BigInt((await time.latest()) + 365 * 86400);
  await ctx.pharmaTreeV3.connect(ctx.manufacturer).createBatchWithUnits(NAME, LOT, expiry, units);
  return { ...ctx, units, expiry };
}

/** createBox + addUnits + sealBox + shipBox in one transaction. */
function sendCalls(c: any, boxId: bigint, units: string[], to: string) {
  const i = c.interface;
  return [
    i.encodeFunctionData("createBox", [boxId]),
    i.encodeFunctionData("addUnits", [boxId, units]),
    i.encodeFunctionData("sealBox", [boxId]),
    i.encodeFunctionData("shipBox", [boxId, to]),
  ];
}

describe("PharmaTreeV3 one-transaction flows", function () {
  it("creates a batch and its units in one transaction", async function () {
    const { pharmaTreeV3, manufacturer, units } = await loadFixture(stocked);
    const info = await pharmaTreeV3.batchInfo(1);
    expect(info.registeredCount).to.equal(10);
    expect(info.declaredCount).to.equal(10);
    expect(await pharmaTreeV3.effectiveOwner(units[0])).to.equal(manufacturer.address);
  });

  it("only lets a manufacturer create, with 1 to 100 units", async function () {
    const { pharmaTreeV3, manufacturer, handler1, expiry } = await loadFixture(stocked);
    await expect(
      pharmaTreeV3.connect(handler1).createBatchWithUnits(NAME, LOT, expiry, hashes("X", 1))
    ).to.be.revertedWithCustomError(pharmaTreeV3, "AccessControlUnauthorizedAccount");
    await expect(
      pharmaTreeV3.connect(manufacturer).createBatchWithUnits(NAME, LOT, expiry, [])
    ).to.be.revertedWithCustomError(pharmaTreeV3, "InvalidCount");
    await expect(
      pharmaTreeV3.connect(manufacturer).createBatchWithUnits(NAME, LOT, expiry, hashes("Y", 101))
    ).to.be.revertedWithCustomError(pharmaTreeV3, "ChunkSizeInvalid");
  });

  it("sends in one transaction and the receiver accepts in one", async function () {
    const { pharmaTreeV3: c, manufacturer, handler1, units } = await loadFixture(stocked);
    await c.connect(manufacturer).multicall(sendCalls(c, 7n, units.slice(0, 4), handler1.address));
    await c.connect(handler1).confirmReceipt(7n, 0n, [], "");
    expect((await c.boxInfo(7n)).status).to.equal(BoxStatus.Received);
    expect(await c.effectiveOwner(units[0])).to.equal(handler1.address);
    expect(await c.effectiveOwner(units[4])).to.equal(manufacturer.address);
  });

  it("rejecting returns the units to the sender, quarantined", async function () {
    const { pharmaTreeV3: c, manufacturer, handler1, qa, units } = await loadFixture(stocked);
    const sent = units.slice(0, 3);
    await c.connect(manufacturer).multicall(sendCalls(c, 7n, sent, handler1.address));
    await c.connect(handler1).confirmReceipt(7n, 0n, sent, "damaged");
    expect((await c.boxInfo(7n)).status).to.equal(BoxStatus.Closed);
    expect((await c.unitInfo(sent[0])).status).to.equal(UnitStatus.Quarantined);
    expect(await c.effectiveOwner(sent[0])).to.equal(manufacturer.address);
    await c.connect(qa).releaseQuarantine(sent, ethers.id("inspected"));
    expect((await c.unitInfo(sent[0])).status).to.equal(UnitStatus.Active);
  });

  it("refuses confirmation from anyone but the intended receiver", async function () {
    const { pharmaTreeV3: c, manufacturer, handler1, handler2, units } = await loadFixture(stocked);
    await c.connect(manufacturer).multicall(sendCalls(c, 7n, units.slice(0, 2), handler1.address));
    for (const other of [handler2, manufacturer]) {
      await expect(c.connect(other).confirmReceipt(7n, 0n, [], "")).to.be.revertedWithCustomError(
        c,
        "UnauthorizedCaller"
      );
    }
  });

  it("refuses a confirmation made for a cancelled, then changed, shipment", async function () {
    const { pharmaTreeV3: c, manufacturer, handler1, units } = await loadFixture(stocked);
    await c.connect(manufacturer).multicall(sendCalls(c, 7n, units.slice(0, 3), handler1.address));
    await c.connect(manufacturer).cancelShipment(7n);
    await c.connect(manufacturer).removeUnits(7n, [units[0]]);
    await c.connect(manufacturer).shipBox(7n, handler1.address);
    await expect(c.connect(handler1).confirmReceipt(7n, 0n, [], "")).to.be.revertedWithCustomError(
      c,
      "StaleShipment"
    );
    await c.connect(handler1).confirmReceipt(7n, 1n, [], "");
  });

  it("lets the sender split and re-send a cancelled box", async function () {
    const { pharmaTreeV3: c, manufacturer, handler1, units } = await loadFixture(stocked);
    await c.connect(manufacturer).multicall(sendCalls(c, 7n, units.slice(0, 3), handler1.address));
    await c.connect(manufacturer).cancelShipment(7n);
    const i = c.interface;
    await c
      .connect(manufacturer)
      .multicall([
        i.encodeFunctionData("removeUnits", [7n, [units[0]]]),
        ...sendCalls(c, 8n, [units[0]], handler1.address),
      ]);
    await c.connect(handler1).confirmReceipt(8n, 0n, [], "");
    expect(await c.effectiveOwner(units[0])).to.equal(handler1.address);
    expect(await c.effectiveOwner(units[1])).to.equal(manufacturer.address);
  });

  it("sells several units in one transaction, once", async function () {
    const { pharmaTreeV3: c, manufacturer, handler1, handler2, units } = await loadFixture(stocked);
    const sent = units.slice(0, 3);
    await c.connect(manufacturer).multicall(sendCalls(c, 7n, sent, handler2.address));
    await c.connect(handler2).confirmReceipt(7n, 0n, [], "");
    const sell = sent.map((u) => c.interface.encodeFunctionData("sellUnit", [u]));
    await expect(c.connect(handler1).multicall(sell)).to.be.reverted;
    await c.connect(handler2).multicall(sell);
    expect((await c.unitInfo(sent[2])).status).to.equal(UnitStatus.Sold);
    await expect(c.connect(handler2).multicall(sell)).to.be.reverted;
  });

  it("undoes every step when one step of a multicall fails", async function () {
    const { pharmaTreeV3: c, manufacturer, unauthorized, units } = await loadFixture(stocked);
    await expect(
      c.connect(manufacturer).multicall(sendCalls(c, 7n, units.slice(0, 2), unauthorized.address))
    ).to.be.revertedWithCustomError(c, "InvalidReceiver");
    expect((await c.boxInfo(7n)).status).to.equal(BoxStatus.None);
  });

  it("keeps role checks inside multicall", async function () {
    const { pharmaTreeV3: c, unauthorized, roles } = await loadFixture(stocked);
    const grant = c.interface.encodeFunctionData("grantRole", [roles.HANDLER_ROLE, unauthorized.address]);
    await expect(c.connect(unauthorized).multicall([grant])).to.be.revertedWithCustomError(
      c,
      "AccessControlUnauthorizedAccount"
    );
  });
});
