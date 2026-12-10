import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const probe = vi.hoisted(() => ({
  calls: [] as Array<{ address: string; method: string }>,
  // Which methods the fake contract is allowed to answer, per test.
  answers: new Set<string>(["unitCounter", "batchCounter"]),
}));

vi.mock("ethers", async (importOriginal) => {
  const actual: any = await importOriginal();
  class FakeContract {
    constructor(address: string, abi: unknown[]) {
      const abiText = abi.map((f) => (typeof f === "string" ? f : JSON.stringify(f))).join("\n");
      for (const method of ["unitCounter", "batchCounter"]) {
        if (!abiText.includes(`${method}(`)) continue;
        (this as any)[method] = async () => {
          probe.calls.push({ address, method });
          if (!probe.answers.has(method)) throw new Error(`execution reverted: no ${method}`);
          return 1n;
        };
      }
    }
  }
  return { ...actual, ethers: { ...actual.ethers, Contract: FakeContract } };
});

vi.mock("@/lib/rpc", () => ({
  getReadonlyProvider: () => ({
    getBlockNumber: async () => 100,
    getBalance: async () => 0n,
  }),
}));

vi.mock("@/lib/db", () => ({
  neonPool: null,
  initDbSchema: async () => {},
}));

import { GET as healthGet } from "@/app/api/health/route";

const V3_ADDRESS = "0x1111111111111111111111111111111111111111";
const V2_ADDRESS = "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";

describe("health route contract version awareness (v3 harness regression)", () => {
  const saved: Record<string, string | undefined> = {};
  const keys = [
    "CONTRACT_VERSION",
    "NEXT_PUBLIC_CONTRACT_VERSION",
    "NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT",
    "NEXT_PUBLIC_PHARMA_TREE_CONTRACT",
    "RELAYER_PRIVATE_KEY",
  ];

  beforeEach(() => {
    for (const k of keys) saved[k] = process.env[k];
    probe.calls.length = 0;
    probe.answers = new Set(["unitCounter", "batchCounter"]);
    delete process.env.CONTRACT_VERSION;
    delete process.env.NEXT_PUBLIC_CONTRACT_VERSION;
    delete process.env.RELAYER_PRIVATE_KEY;
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = V2_ADDRESS;
    process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT = V3_ADDRESS;
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("v3 mode probes the v3 contract with batchCounter and reports healthy", async () => {
    process.env.CONTRACT_VERSION = "v3";

    const res = await healthGet();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("healthy");
    expect(probe.calls).toEqual([{ address: V3_ADDRESS, method: "batchCounter" }]);
  });

  it("v3 mode never probes the v2 contract address or unitCounter", async () => {
    process.env.CONTRACT_VERSION = "v3";

    await healthGet();

    expect(probe.calls.some((c) => c.address === V2_ADDRESS)).toBe(false);
    expect(probe.calls.some((c) => c.method === "unitCounter")).toBe(false);
  });

  it("v3 mode reports unhealthy (503) when the v3 probe fails", async () => {
    process.env.CONTRACT_VERSION = "v3";
    probe.answers = new Set(["unitCounter"]); // v3 contract cannot answer batchCounter

    const res = await healthGet();
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.status).toBe("degraded");
  });

  it("default (v2) mode still probes unitCounter on the v2 address", async () => {
    const res = await healthGet();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("healthy");
    expect(probe.calls).toEqual([{ address: V2_ADDRESS, method: "unitCounter" }]);
  });
});
