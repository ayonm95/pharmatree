import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ethers } from "ethers";
import { navItems } from "@/components/wallet/nav";
import { CONTRACT_ADDRESS, DEPLOYMENT_BLOCK, iface, ROLES } from "@/lib/chain/config";

const keys = (isAdmin: boolean, active: "overview" | "admin" = "overview") => navItems(active, false, false, isAdmin).map((i) => i.key);

describe("Roles in the menu", () => {
  it("is listed for the admin only, even when the page is already open", () => {
    expect(keys(true)).toContain("admin");
    expect(keys(false)).not.toContain("admin");
    expect(keys(false, "admin")).not.toContain("admin");
  });
});

describe("saved ledger", () => {
  const holder = ethers.getAddress(`0x${"11".repeat(20)}`);
  const { topics, data } = iface.encodeEventLog("RoleGranted", [ROLES.qa, holder, holder]);
  const nextBlock = DEPLOYMENT_BLOCK + 20_000;
  const log = { blockNumber: DEPLOYMENT_BLOCK + 1, index: 0, transactionHash: ethers.ZeroHash, topics, data };
  const snapshot = { address: CONTRACT_ADDRESS.toLowerCase(), deploymentBlock: DEPLOYMENT_BLOCK, nextBlock, logs: [log], times: [[log.blockNumber, 1]] };

  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("window", {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("comes from the snapshot without any blockchain call", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => snapshot })));
    const { loadSavedLedger } = await import("@/lib/chain/load");
    expect((await loadSavedLedger())!.roles.qa.has(holder)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("is null when nothing is saved", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
    const { loadSavedLedger } = await import("@/lib/chain/load");
    expect(await loadSavedLedger()).toBeNull();
  });

  it("the live read covers every block after the snapshot when wide reads are refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => snapshot })));
    const latest = nextBlock + 30_000;
    const read: [number, number][] = [];
    const provider = {
      getBlockNumber: async () => latest,
      getBlock: async () => ({ timestamp: 1 }),
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: number; toBlock: number }) => {
        if (toBlock - fromBlock + 1 > 1_400) throw new Error("range too large");
        read.push([fromBlock, toBlock]);
        return [];
      },
    } as unknown as ethers.Provider;
    vi.doMock("@/lib/rpc", () => ({ getLogProviders: () => [] }));
    const { loadLedger } = await import("@/lib/chain/load");
    expect((await loadLedger(provider)).roles.qa.has(holder)).toBe(true);
    read.sort((a, b) => a[0] - b[0]);
    expect(read[0][0]).toBe(nextBlock);
    expect(read.at(-1)![1]).toBe(latest);
    for (let i = 1; i < read.length; i++) expect(read[i][0]).toBe(read[i - 1][1] + 1);
  });
});
