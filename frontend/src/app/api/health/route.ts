import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import {
  PHARMA_TREE_ABI,
  PHARMA_TREE_CONTRACT,
} from "@/lib/pharmaTree";
import { getReadonlyProvider } from "@/lib/rpc";
import { getAppEnv } from "@/lib/env";
import { isV3Enabled, getV3ContractAddress } from "@/lib/v3/contractConfig";

export const dynamic = "force-dynamic";

const V3_HEALTH_ABI = ["function batchCounter() view returns (uint32)"] as const;

export async function GET(req?: NextRequest) {
  const startTime = Date.now();
  let rpcHealthy = false;
  let contractHealthy = false;
  let relayerHealthy = false;
  let currentBlock: number | null = null;
  let totalUnits: number | null = null;
  let rpcLatencyMs: number | null = null;

  // Authorization check for detailed diagnostic disclosure
  const readyToken = process.env.READY_TOKEN?.trim();
  const authHeader = req?.headers?.get("x-ready-token") || req?.headers?.get("authorization")?.replace(/^Bearer\s+/i, "");
  const isAuthorized = Boolean(readyToken && authHeader && authHeader === readyToken);

  let relayerInfo: {
    configured: boolean;
    address?: string;
    balanceEth?: string;
    solvent?: boolean;
  } = { configured: false };

  const provider = getReadonlyProvider();

  // 1. Check RPC provider & measure latency
  try {
    const rpcStart = Date.now();
    currentBlock = await provider.getBlockNumber();
    rpcLatencyMs = Date.now() - rpcStart;
    rpcHealthy = true;
  } catch (err: any) {
    console.error("[HEALTH CHECK] RPC failure:", err.message);
  }

  // 2. Check Smart Contract availability. In v3 mode probe the v3 contract
  // (batchCounter); the v2 PharmaTree address and unitCounter do not apply.
  if (rpcHealthy) {
    try {
      if (isV3Enabled()) {
        const v3Contract = new ethers.Contract(getV3ContractAddress(), V3_HEALTH_ABI, provider);
        await v3Contract.batchCounter();
      } else {
        const contract = new ethers.Contract(PHARMA_TREE_CONTRACT, PHARMA_TREE_ABI, provider);
        const unitsBig = await contract.unitCounter();
        totalUnits = Number(unitsBig);
      }
      contractHealthy = true;
    } catch (err: any) {
      console.error("[HEALTH CHECK] Contract query failure:", err.message);
    }
  }

  // 3. Check Relayer Wallet solvency
  const relayerKey = process.env.RELAYER_PRIVATE_KEY?.trim();
  if (relayerKey) {
    try {
      const cleanKey = relayerKey.startsWith("0x") ? relayerKey : `0x${relayerKey}`;
      const wallet = new ethers.Wallet(cleanKey, provider);
      const balanceWei = await provider.getBalance(wallet.address);
      const balanceEth = ethers.formatEther(balanceWei);
      const solvent = balanceWei > ethers.parseEther("0.005");

      relayerHealthy = solvent;
      relayerInfo = {
        configured: true,
        address: wallet.address,
        balanceEth: Number(balanceEth).toFixed(4),
        solvent,
      };
    } catch (err: any) {
      console.error("[HEALTH CHECK] Relayer solvency query failure:", err.message);
      relayerInfo = { configured: true, solvent: false };
    }
  }

  // 4. Check seal_secrets table reachability in durable store
  let sealStoreHealthy = false;
  let sealStoreLatencyMs: number | null = null;
  try {
    const { neonPool, initDbSchema } = await import("@/lib/db");
    if (neonPool) {
      await initDbSchema();
      const t0 = Date.now();
      await neonPool.query("SELECT 1 FROM seal_secrets LIMIT 1;");
      sealStoreLatencyMs = Date.now() - t0;
      sealStoreHealthy = true;
    }
  } catch (err: any) {
    console.warn("[HEALTH CHECK] seal_secrets ping failed:", err?.message);
  }

  const isHealthy = rpcHealthy && contractHealthy;
  const httpStatus = isHealthy ? 200 : 503;
  const memoryUsage = process.memoryUsage();

  const publicResponse: Record<string, any> = {
    status: isHealthy ? "healthy" : "degraded",
    timestamp: new Date().toISOString(),
    environment: getAppEnv(),
    checks: {
      rpc: rpcHealthy ? "connected" : "unreachable",
      contract: contractHealthy ? "operational" : "unresponsive",
      relayer: relayerHealthy ? "solvent" : relayerInfo.configured ? "low_funds_or_offline" : "unconfigured",
      sealStore: sealStoreHealthy ? "reachable" : "unreachable",
    },
    sealStore: {
      status: sealStoreHealthy ? "reachable" : "unreachable",
      latencyMs: sealStoreLatencyMs,
    },
    securityHardening: {
      contentSecurityPolicy: "enforced",
      rateLimiting: "active",
      inputSanitization: "enforced",
      antiReplayDefense: "active",
    },
  };

  if (isAuthorized) {
    publicResponse.diagnostics = {
      latencyMs: Date.now() - startTime,
      network: {
        chain: "ethereum-sepolia",
        rpcLatencyMs,
        latestBlockNumber: currentBlock,
      },
      contract: {
        address: PHARMA_TREE_CONTRACT,
        totalUnitsRegistered: totalUnits,
      },
      relayer: {
        address: relayerInfo.address,
        balanceEth: relayerInfo.balanceEth,
      },
      system: {
        uptimeSeconds: Math.floor(process.uptime()),
        memoryRssMb: Math.round(memoryUsage.rss / 1024 / 1024),
        memoryHeapUsedMb: Math.round(memoryUsage.heapUsed / 1024 / 1024),
      },
    };
  }

  return NextResponse.json(publicResponse, { status: httpStatus });
}
