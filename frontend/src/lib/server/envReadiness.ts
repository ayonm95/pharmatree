// frontend/src/lib/server/envReadiness.ts
//
// Pure, side-effect-free check that production has every required environment
// variable configured. It reports variable NAMES only, never values, so its
// result is safe to log and (behind READY_TOKEN) to return from /api/ready.
//
// Why a pure function: it can be unit-tested without touching process.env, and
// it never throws, so a missing variable degrades /api/ready instead of taking
// down the whole app (including /api/health) at import time.

export type EnvRequirement =
  | { name: string }
  // satisfied when at least one listed variable is set to a real value
  | { anyOf: readonly string[] };

// Names below come from PROJECT_DOCUMENTATION.md §13. Before merging, confirm
// each one is truly required by the code, and remove any that has a safe
// default. The docs-drift test keeps this list and §13 in sync.
export const REQUIRED_PRODUCTION_ENV: readonly EnvRequirement[] = [
  { anyOf: ["DATABASE_URL", "POSTGRES_URL"] },
  { anyOf: ["UPSTASH_REDIS_REST_URL", "KV_REST_API_URL"] },
  { anyOf: ["UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_TOKEN"] },
  { anyOf: ["SEPOLIA_RPC_URL", "NEXT_PUBLIC_RPC_URL"] },
  { anyOf: ["SEPOLIA_CONTRACT_ADDRESS", "NEXT_PUBLIC_PHARMA_TREE_CONTRACT"] },
  { name: "RELAYER_PRIVATE_KEY" },
];

export const V3_REQUIRED_PRODUCTION_ENV: readonly EnvRequirement[] = [
  { name: "NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT" },
  { name: "SIGNER_ENCRYPTION_KEY" },
];

export interface EnvReadiness {
  /** true when env is acceptable (always true outside production) */
  ok: boolean;
  /** whether missing/placeholder values actually fail readiness */
  enforced: boolean;
  /** names of unset or empty variables; anyOf groups appear as "A|B" */
  missing: string[];
  /** names whose value looks copied from an example (e.g. "your-...") */
  placeholder: string[];
}

const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^(your[-_]|changeme|change-me|example|placeholder|xxx)/i,
  /user:password@/i, // the sample connection string in the docs
];

function isSet(value: string | undefined): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function looksLikePlaceholder(value: string): boolean {
  const v = value.trim();
  return PLACEHOLDER_PATTERNS.some((p) => p.test(v));
}

export function evaluateEnvReadiness(
  env: Readonly<Record<string, string | undefined>>,
  appEnv: string,
  requirements: readonly EnvRequirement[] = REQUIRED_PRODUCTION_ENV,
): EnvReadiness {
  const isV3 =
    typeof env.CONTRACT_VERSION === "string" &&
    env.CONTRACT_VERSION.trim().toLowerCase() === "v3";
  const effectiveRequirements =
    requirements === REQUIRED_PRODUCTION_ENV && isV3
      ? [...requirements, ...V3_REQUIRED_PRODUCTION_ENV]
      : requirements;

  const missing: string[] = [];
  const placeholder: string[] = [];

  for (const req of effectiveRequirements) {
    const names = "anyOf" in req ? req.anyOf : [req.name];
    const real = names.filter((n) => isSet(env[n]) && !looksLikePlaceholder(env[n] as string));
    if (real.length > 0) continue;

    const fake = names.filter((n) => isSet(env[n]));
    if (fake.length > 0) {
      placeholder.push(...fake);
    } else {
      missing.push(names.join("|"));
    }
  }

  const enforced = appEnv === "production";
  return {
    ok: !enforced || (missing.length === 0 && placeholder.length === 0),
    enforced,
    missing,
    placeholder,
  };
}
