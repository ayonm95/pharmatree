// Runs the app's own chain layer against a real contract on a local Hardhat node.
//   cd backend && npx hardhat node            (terminal 1)
//   cd frontend && CHAIN_INT=1 npx vitest run test/chainFlows.int.test.ts
import { beforeAll, describe, expect, it } from "vitest";
import { ethers } from "ethers";
import fs from "node:fs";
import path from "node:path";

const RPC = process.env.CHAIN_INT_RPC || "http://127.0.0.1:8545";
const artifact = (name: string) =>
  JSON.parse(
    fs.readFileSync(path.resolve(__dirname, `../../backend/artifacts/contracts/${name}.sol/${name}.json`), "utf8")
  );

describe.runIf(process.env.CHAIN_INT === "1")("wallet-only flows on a local chain", () => {
  let provider: ethers.JsonRpcProvider;
  let admin: ethers.JsonRpcSigner;
  let maker: ethers.JsonRpcSigner;
  let handler: ethers.JsonRpcSigner;
  let pharmacy: ethers.JsonRpcSigner;
  let qa: ethers.JsonRpcSigner;
  let outsider: ethers.JsonRpcSigner;
  let address: string;
  let lib: {
    config: typeof import("@/lib/chain/config");
    ids: typeof import("@/lib/chain/ids");
    load: typeof import("@/lib/chain/load");
    rows: typeof import("@/lib/chain/rows");
    plan: typeof import("@/lib/chain/plan");
    errors: typeof import("@/lib/chain/errors");
  };

  /** Same path the app uses: one call goes direct, several go through multicall. */
  const send = async (signer: ethers.Signer, calls: string[]) => {
    const data = calls.length === 1 ? calls[0] : lib.config.iface.encodeFunctionData("multicall", [calls]);
    const tx = await signer.sendTransaction({ to: address, data });
    return (await tx.wait())!;
  };

  const state = async () => {
    const ledger = await lib.load.loadLedger(provider);
    const set = lib.rows.buildRows(ledger);
    const unit = (id: string) => set.units.find((u) => u.id === id);
    return { ledger, ...set, unit };
  };

  const create = async (name: string, count: number) => {
    const codes = Array.from({ length: count }, () => lib.ids.newPackCode());
    const expiry = (await provider.getBlock("latest"))!.timestamp + 365 * 86400;
    await send(maker, [
      lib.config.iface.encodeFunctionData("createBatchWithUnits", [
        lib.ids.textToBytes32(name),
        lib.ids.textToBytes32("LOT-1"),
        expiry,
        codes,
      ]),
    ]);
    return codes;
  };

  beforeAll(async () => {
    provider = new ethers.JsonRpcProvider(RPC, undefined, { cacheTimeout: -1 });
    [admin, maker, handler, pharmacy, qa, outsider] = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((i) => provider.getSigner(i))
    );
    const deploy = async (name: string, args: unknown[]) => {
      const a = artifact(name);
      const contract = await new ethers.ContractFactory(a.abi, a.bytecode, admin).deploy(...args);
      await contract.waitForDeployment();
      return contract.getAddress();
    };
    const forwarder = await deploy("PharmaTreeForwarder", ["PharmaTreeForwarder"]);
    address = await deploy("PharmaTreeV3", [forwarder, admin.address]);

    process.env.NEXT_PUBLIC_CHAIN_ID = "31337";
    process.env.NEXT_PUBLIC_LOCAL_CONTRACT = address;
    lib = {
      config: await import("@/lib/chain/config"),
      ids: await import("@/lib/chain/ids"),
      load: await import("@/lib/chain/load"),
      rows: await import("@/lib/chain/rows"),
      plan: await import("@/lib/chain/plan"),
      errors: await import("@/lib/chain/errors"),
    };

    const { ROLES, iface } = lib.config;
    const grant = (role: string, who: string) => iface.encodeFunctionData("grantRole", [role, who]);
    await send(admin, [
      grant(ROLES.manufacturer, maker.address),
      grant(ROLES.handler, handler.address),
      grant(ROLES.handler, pharmacy.address),
      grant(ROLES.dispenser, pharmacy.address),
      grant(ROLES.qa, qa.address),
    ]);
  }, 60_000);

  it("reads role grants from events", async () => {
    const { ledger } = await state();
    expect(ledger.roles.manufacturer.has(maker.address)).toBe(true);
    expect(ledger.roles.dispenser.has(pharmacy.address)).toBe(true);
    expect(ledger.roles.handler.has(outsider.address)).toBe(false);
  });

  it("create → send part → accept → send on → sell", async () => {
    await create("Paracetamol", 20);
    let s = await state();
    expect(s.unit("1")).toMatchObject({ quantity: "20", status: 0, metadata: "Paracetamol,LOT-1" });

    await send(maker, lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get("1")!, 8), handler.address, lib.ids.newBoxId()));
    s = await state();
    expect(s.unit("1")!.quantity).toBe("12");
    expect(s.unit("1-T1")).toMatchObject({ quantity: "8", status: 1, pendingReceiver: handler.address });

    await send(handler, lib.plan.receiveCalls(s.ledger, s.rows.get("1-T1")!.boxId!));
    s = await state();
    const handlerRow = `1-H${handler.address.slice(2, 6).toLowerCase()}`;
    expect(s.unit(handlerRow)).toMatchObject({ quantity: "8", status: 0, currentOwner: handler.address });
    expect(s.unit("1-T1")).toBeUndefined();

    await send(handler, lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get(handlerRow)!, 5), pharmacy.address, lib.ids.newBoxId()));
    s = await state();
    await send(pharmacy, lib.plan.receiveCalls(s.ledger, s.rows.get("1-T2")!.boxId!));
    s = await state();
    const pharmacyRow = `1-H${pharmacy.address.slice(2, 6).toLowerCase()}`;
    expect(s.unit(pharmacyRow)!.quantity).toBe("5");

    await send(pharmacy, lib.plan.sellCalls(s.ledger, lib.plan.takeFromRow(s.rows.get(pharmacyRow)!, 2)));
    s = await state();
    expect(s.unit(pharmacyRow)!.quantity).toBe("3");
    expect(s.unit(`1-S${pharmacy.address.slice(2, 6).toLowerCase()}`)).toMatchObject({ quantity: "2", status: 2 });

    const total = s.units.filter((u) => u.id === "1" || u.rootId === "1").reduce((n, u) => n + Number(u.quantity), 0);
    expect(total).toBe(20);
    expect(s.ledger.history.map((h) => h.type)).toContain("TransferCompleted");

    // The ledger rebuilt from events agrees with the contract for every pack.
    const contract = new ethers.Contract(address, lib.config.ABI, provider);
    for (const pack of s.ledger.packs.values()) {
      const info = await contract.unitInfo(pack.code);
      expect(info.owner).toBe(pack.boxId ? s.ledger.boxes.get(pack.boxId)!.owner : pack.owner);
      expect(Number(info.status)).toBe({ active: 1, sold: 2, quarantined: 3 }[pack.status]);
    }
  }, 60_000);

  it("reject puts packs on hold with the sender until QA releases them", async () => {
    await create("Ibuprofen", 6);
    let s = await state();
    await send(maker, lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get("2")!, 4), handler.address, lib.ids.newBoxId()));
    s = await state();
    await send(handler, lib.plan.receiveCalls(s.ledger, s.rows.get("2-T1")!.boxId!, "Damaged"));
    s = await state();
    const hold = `2-Q${maker.address.slice(2, 6).toLowerCase()}`;
    expect(s.unit(hold)).toMatchObject({ quantity: "4", status: 3, currentOwner: maker.address, rejectedBy: handler.address });
    expect(s.unit("2")!.quantity).toBe("2");

    await send(qa, [lib.config.iface.encodeFunctionData("releaseQuarantine", [s.rows.get(hold)!.packs, ethers.id("checked")])]);
    s = await state();
    expect(s.unit(hold)).toBeUndefined();
    expect(s.unit("2")!.quantity).toBe("6");
  }, 60_000);

  it("cancel returns the shipment; it can then be split, re-sent or sold", async () => {
    await create("Cetirizine", 5);
    let s = await state();
    await send(maker, lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get("3")!, 5), handler.address, lib.ids.newBoxId()));
    s = await state();
    await send(maker, lib.plan.cancelCalls(s.rows.get("3-T1")!.boxId!));
    s = await state();
    expect(s.unit("3")).toMatchObject({ quantity: "5", status: 0 });

    // part of the sealed box
    await send(maker, lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get("3")!, 2), pharmacy.address, lib.ids.newBoxId()));
    s = await state();
    expect(s.unit("3")!.quantity).toBe("3");
    expect(s.unit("3-T2")!.quantity).toBe("2");

    // exactly the rest of the box: re-ships that box in a single call
    const calls = lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get("3")!, 3), handler.address, lib.ids.newBoxId());
    expect(calls).toHaveLength(1);
    await send(maker, calls);
    s = await state();
    expect(s.unit("3")!.quantity).toBe("0");
  }, 60_000);

  it("explains refusals in plain words", async () => {
    await create("Aspirin", 2);
    const s = await state();
    const codes = lib.plan.takeFromRow(s.rows.get("4")!, 1);
    const refusal = async (signer: ethers.Signer, calls: string[]) =>
      send(signer, calls).then(
        () => "accepted",
        (error) => lib.errors.describeError(error)
      );

    expect(await refusal(maker, lib.plan.sellCalls(s.ledger, codes))).toMatch(/role/);
    expect(await refusal(pharmacy, lib.plan.sellCalls(s.ledger, codes))).toMatch(/does not hold/);
    expect(await refusal(maker, lib.plan.sendCalls(s.ledger, codes, outsider.address, lib.ids.newBoxId()))).toMatch(
      /cannot receive/
    );
    expect(() => lib.plan.takeFromRow(s.rows.get("4")!, 3)).toThrow("Only 2 available.");

    await send(qa, [lib.config.iface.encodeFunctionData("recallBatch", [4, ethers.id("recall")])]);
    const after = await state();
    expect(after.unit("4")!.isRecalled).toBe(true);
    expect(await refusal(maker, lib.plan.sendCalls(after.ledger, codes, handler.address, lib.ids.newBoxId()))).toMatch(
      /recalled/
    );
  }, 60_000);

  it("handles a full batch of 100 packs in single transactions", async () => {
    await create("Metformin", 100);
    let s = await state();
    const sent = await send(
      maker,
      lib.plan.sendCalls(s.ledger, lib.plan.takeFromRow(s.rows.get("5")!, 100), pharmacy.address, lib.ids.newBoxId())
    );
    s = await state();
    await send(pharmacy, lib.plan.receiveCalls(s.ledger, s.rows.get("5-T1")!.boxId!));
    s = await state();
    const row = s.rows.get(`5-H${pharmacy.address.slice(2, 6).toLowerCase()}`)!;
    const sold = await send(pharmacy, lib.plan.sellCalls(s.ledger, lib.plan.takeFromRow(row, 100)));
    // Both must fit comfortably inside one Sepolia block.
    expect(Number(sent.gasUsed)).toBeLessThan(10_000_000);
    expect(Number(sold.gasUsed)).toBeLessThan(10_000_000);
  }, 60_000);
});
