import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import {
  PHARMA_TREE_ABI,
  PHARMA_TREE_CONTRACT,
  PHARMA_TREE_FORWARDER_CONTRACT,
  getLegacyBareHashMaxUnitId,
} from "@/lib/pharmaTree";
import { getReadonlyProvider } from "@/lib/rpc";
import { getAppEnv } from "@/lib/env";
import { evaluateEnvReadiness } from "@/lib/server/envReadiness";

export const dynamic = "force-dynamic";

export const REQUIRED_MIGRATIONS = [
  "001_initial_schema.sql",
  "002_composite_key_seal_secrets.sql",
];

export const KNOWN_MIGRATIONS = [
  "001_initial_schema.sql",
  "002_composite_key_seal_secrets.sql",
  "003_drop_serial_column_safe.sql",
];

interface CachedReadiness {
  timestamp: number;
  statusCode: number;
  commitSha: string;
  publicBody: {
    ready: boolean;
    status: "ready" | "not_ready";
    commitSha: string;
  };
  gatedTelemetry: {
    checks: Record<string, "ok" | "warn" | "fail">;
    pendingMigrations: string[];
    missingEnv: string[];
    placeholderEnv: string[];
    details: Record<string, any>;
  };
}

// 10-second in-memory cache to prevent connection pool starvation (Neon pool max: 2)
let cache: CachedReadiness | null = null;
const CACHE_TTL_MS = 10_000;

export async function GET(req: NextRequest) {
  const now = Date.now();
  const commitSha =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
    "local-dev";

  // Inspect auth token for gated diagnostic disclosure
  const readyToken = process.env.READY_TOKEN?.trim();
  const authHeader = req.headers.get("x-ready-token") || req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const isAuthorized = Boolean(readyToken && authHeader && authHeader === readyToken);

  // Serve from cache if fresh (< 10 seconds)
  if (cache && now - cache.timestamp < CACHE_TTL_MS) {
    const body = isAuthorized
      ? {
          ...cache.publicBody,
          checks: cache.gatedTelemetry.checks,
          pendingMigrations: cache.gatedTelemetry.pendingMigrations,
          missingEnv: cache.gatedTelemetry.missingEnv,
          placeholderEnv: cache.gatedTelemetry.placeholderEnv,
          details: cache.gatedTelemetry.details,
          cached: true,
        }
      : { ...cache.publicBody, cached: true };
    return NextResponse.json(body, {
      status: cache.statusCode,
      headers: {
        "Cache-Control": "private, max-age=10",
        "X-Deployment-Sha": cache.commitSha,
      },
    });
  }

  const appEnv = getAppEnv();
  const envCheck = evaluateEnvReadiness(process.env as Record<string, string | undefined>, appEnv);

  const checks: Record<string, "ok" | "warn" | "fail"> = {
    rpc: "fail",
    database: "fail",
    redis: "fail",
    relayer: "fail",
    env: envCheck.ok ? "ok" : "fail",
  };
  const details: Record<string, any> = {
    env: {
      enforced: envCheck.enforced,
      missingEnv: envCheck.missing,
      placeholderEnv: envCheck.placeholder,
    },
  };
  let pendingMigrations: string[] = [];

  const timeoutMs = 10_000;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const deadlinePromise = new Promise<{ timeout: true }>((resolve) => {
    timeoutHandle = setTimeout(() => resolve({ timeout: true }), timeoutMs);
  });

  const provider = getReadonlyProvider();
  const configuredChainId = Number(process.env.SEPOLIA_CHAIN_ID || 11155111);
  const minRelayerEth = Number(process.env.RELAYER_MIN_ETH || "0.01");
  const warnRelayerEth = 0.05;

  // 1. Probe RPC & Smart Contract Integrity
  const rpcProbe = (async () => {
    try {
      const t0 = Date.now();
      const network = await provider.getNetwork();
      if (Number(network.chainId) !== configuredChainId) {
        throw new Error(`Chain ID mismatch: expected ${configuredChainId}, got ${network.chainId}`);
      }

      const [contractCode, forwarderCode] = await Promise.all([
        provider.getCode(PHARMA_TREE_CONTRACT),
        provider.getCode(PHARMA_TREE_FORWARDER_CONTRACT),
      ]);

      if (!contractCode || contractCode.length <= 2) {
        throw new Error("PharmaTree contract bytecode not found on RPC");
      }
      if (!forwarderCode || forwarderCode.length <= 2) {
        throw new Error("Forwarder contract bytecode not found on RPC");
      }

      const contract = new ethers.Contract(PHARMA_TREE_CONTRACT, PHARMA_TREE_ABI, provider);
      const unitCounter = await contract.unitCounter();
      const legacyCutoff = BigInt(getLegacyBareHashMaxUnitId());
      if (unitCounter < legacyCutoff) {
        throw new Error(`On-chain unitCounter (${unitCounter}) is below legacy cutoff (${legacyCutoff})`);
      }
      const latency = Date.now() - t0;

      if (latency > 1500) {
        checks.rpc = "warn";
      } else {
        checks.rpc = "ok";
      }

      details.rpc = {
        latencyMs: latency,
        chainId: Number(network.chainId),
        totalUnits: Number(unitCounter),
      };
    } catch (err: any) {
      details.rpc = { error: err?.message || String(err) };
    }
  })();

  // 2. Probe Database (seal_secrets & composite schema)
  const dbProbe = (async () => {
    try {
      const t0 = Date.now();
      const { neonPool } = await import("@/lib/db");
      if (!neonPool) {
        const env = getAppEnv();
        if (env === "production" || env === "staging") {
          throw new Error("Neon pool not configured in live environment");
        }
        checks.database = "ok";
        details.database = { mode: "in-memory" };
        return;
      }

      await neonPool.query("SELECT 1;");

      const migrationRes = await neonPool.query("SELECT name FROM schema_migrations;");
      const appliedMigrations = (migrationRes.rows || []).map((r: any) => String(r.name));
      const appliedSet = new Set(appliedMigrations);

      pendingMigrations = KNOWN_MIGRATIONS.filter((m) => !appliedSet.has(m));

      const missingRequired = REQUIRED_MIGRATIONS.filter((m) => !appliedSet.has(m));
      if (missingRequired.length > 0) {
        throw new Error(
          `Schema migration behind: missing required migration(s): ${missingRequired.join(", ")}`
        );
      }

      const res = await neonPool.query("SELECT 1 FROM seal_secrets LIMIT 1;");
      const latency = Date.now() - t0;
      checks.database = "ok";
      details.database = {
        latencyMs: latency,
        connected: true,
        rowCount: res.rowCount,
        appliedMigrations,
        pendingMigrations,
        requiredMigrations: REQUIRED_MIGRATIONS,
      };
    } catch (err: any) {
      checks.database = "fail";
      details.database = { error: err?.message || String(err) };
    }
  })();

  // 3. Probe Upstash Redis (rate limiting & state store)
  const redisProbe = (async () => {
    const { isUpstashConfigured } = await import("@/lib/rateLimit");
    const env = getAppEnv();

    if (isUpstashConfigured()) {
      const { Redis } = await import("@upstash/redis");
      const redis = Redis.fromEnv();
      const t0 = Date.now();
      const pong = await redis.ping();
      const latency = Date.now() - t0;

      if (pong === "PONG") {
        checks.redis = "ok";
        details.redis = { latencyMs: latency, status: "operational" };
      } else {
        throw new Error("Redis ping returned non-PONG reply");
      }
    } else {
      if (env === "production") {
        checks.redis = "fail";
        details.redis = { status: "unconfigured_in_production" };
      } else {
        checks.redis = "ok";
        details.redis = { status: "in-memory-fallback" };
      }
    }
  })();

  // 4. Probe Relayer Solvency
  const relayerProbe = (async () => {
    try {
      const relayerKey = process.env.RELAYER_PRIVATE_KEY?.trim();
      if (!relayerKey) {
        throw new Error("Relayer key not configured");
      }
      const cleanKey = relayerKey.startsWith("0x") ? relayerKey : `0x${relayerKey}`;
      const wallet = new ethers.Wallet(cleanKey, provider);
      const balanceWei = await provider.getBalance(wallet.address);
      const balanceEth = Number(ethers.formatEther(balanceWei));

      details.relayer = {
        address: wallet.address,
        balanceEth: balanceEth.toFixed(4),
      };

      if (balanceEth < minRelayerEth) {
        checks.relayer = "fail";
      } else if (balanceEth < warnRelayerEth) {
        checks.relayer = "warn";
      } else {
        checks.relayer = "ok";
      }
    } catch (err: any) {
      details.relayer = { error: err?.message || String(err) };
    }
  })();

  // Execute all probes concurrently bounded by timeout
  try {
    await Promise.race([
      Promise.allSettled([rpcProbe, dbProbe, redisProbe, relayerProbe]),
      deadlinePromise,
    ]);
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }

  const allPassed =
    (checks.rpc === "ok" || checks.rpc === "warn") &&
    checks.database === "ok" &&
    checks.redis === "ok" &&
    (checks.relayer === "ok" || checks.relayer === "warn") &&
    checks.env === "ok";

  const statusCode = allPassed ? 200 : 503;

  const publicBody = {
    ready: allPassed,
    status: (allPassed ? "ready" : "not_ready") as "ready" | "not_ready",
    commitSha,
  };

  const gatedTelemetry = {
    checks,
    pendingMigrations,
    missingEnv: envCheck.missing,
    placeholderEnv: envCheck.placeholder,
    details,
  };

  // Cache only positive readiness; never cache 503 not_ready so cold-start retries re-probe Neon
  if (publicBody.ready) {
    cache = {
      timestamp: now,
      statusCode,
      commitSha,
      publicBody,
      gatedTelemetry,
    };
  } else {
    cache = null;
  }

  const responseBody = isAuthorized
    ? { ...publicBody, ...gatedTelemetry, cached: false }
    : { ...publicBody, cached: false };

  return NextResponse.json(responseBody, {
    status: statusCode,
    headers: {
      "Cache-Control": publicBody.ready ? "private, max-age=10" : "no-store",
      "X-Deployment-Sha": commitSha,
    },
  });
}
