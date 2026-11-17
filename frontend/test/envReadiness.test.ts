// frontend/test/envReadiness.test.ts
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  evaluateEnvReadiness,
  REQUIRED_PRODUCTION_ENV,
  type EnvRequirement,
} from "../src/lib/server/envReadiness";

const REQS: readonly EnvRequirement[] = [
  { anyOf: ["DATABASE_URL", "POSTGRES_URL"] },
  { anyOf: ["UPSTASH_REDIS_REST_URL", "KV_REST_API_URL"] },
  { anyOf: ["UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_TOKEN"] },
  { name: "READY_TOKEN" },
];

const GOOD = {
  DATABASE_URL: "postgresql://app:s3cr3t-db-pass@ep-real.neon.tech/prod",
  UPSTASH_REDIS_REST_URL: "https://real-instance.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "AXyzRealUpstashToken123",
  READY_TOKEN: "k9f2-real-ready-token-7731",
};

function without(env: Record<string, string>, ...keys: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !keys.includes(k)));
}

describe("evaluateEnvReadiness", () => {
  it("passes in production when everything is configured", () => {
    const r = evaluateEnvReadiness(GOOD, "production", REQS);
    expect(r.ok).toBe(true);
    expect(r.enforced).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.placeholder).toEqual([]);
  });

  it("fails in production and names the missing Upstash variables", () => {
    const rest = without(GOOD, "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN");
    const r = evaluateEnvReadiness(rest, "production", REQS);
    expect(r.ok).toBe(false);
    expect(r.missing).toContain("UPSTASH_REDIS_REST_URL|KV_REST_API_URL");
    expect(r.missing).toContain("UPSTASH_REDIS_REST_TOKEN|KV_REST_API_TOKEN");
  });

  it("treats empty and whitespace-only values as missing", () => {
    const r = evaluateEnvReadiness(
      { ...GOOD, READY_TOKEN: "   ", UPSTASH_REDIS_REST_URL: "" },
      "production",
      REQS,
    );
    expect(r.ok).toBe(false);
    expect(r.missing).toContain("READY_TOKEN");
    expect(r.missing).toContain("UPSTASH_REDIS_REST_URL|KV_REST_API_URL");
  });

  it("accepts either member of an anyOf group", () => {
    const rest = without(GOOD, "DATABASE_URL");
    const r = evaluateEnvReadiness(
      { ...rest, POSTGRES_URL: GOOD.DATABASE_URL },
      "production",
      REQS,
    );
    expect(r.ok).toBe(true);

    const withKv = without(GOOD, "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN");
    const rKv = evaluateEnvReadiness(
      {
        ...withKv,
        KV_REST_API_URL: "https://real-kv.upstash.io",
        KV_REST_API_TOKEN: "RealKvToken123",
      },
      "production",
      REQS,
    );
    expect(rKv.ok).toBe(true);
  });

  it("reports an unsatisfied anyOf group as a single A|B entry", () => {
    const rest = without(GOOD, "DATABASE_URL");
    const r = evaluateEnvReadiness(rest, "production", REQS);
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(["DATABASE_URL|POSTGRES_URL"]);
  });

  it("flags example values copied from the docs as placeholders", () => {
    const r = evaluateEnvReadiness(
      {
        ...GOOD,
        READY_TOKEN: "your-random-high-entropy-ready-token",
        DATABASE_URL: "postgresql://user:password@endpoint.neon.tech/neondb",
      },
      "production",
      REQS,
    );
    expect(r.ok).toBe(false);
    expect(r.placeholder).toContain("READY_TOKEN");
    expect(r.placeholder).toContain("DATABASE_URL");
    expect(r.missing).toEqual([]);
  });

  it("does not fail outside production but still reports the gaps", () => {
    const r = evaluateEnvReadiness({}, "development", REQS);
    expect(r.enforced).toBe(false);
    expect(r.ok).toBe(true);
    expect(r.missing).toContain("READY_TOKEN");
  });

  it("never includes variable values in its output", () => {
    const realSecret = "AXyzRealUpstashToken123";
    const fakeValue = "your-distinctive-placeholder-value-42";
    const r = evaluateEnvReadiness(
      {
        ...GOOD,
        UPSTASH_REDIS_REST_TOKEN: realSecret,
        READY_TOKEN: fakeValue, // reported as a placeholder, value must not leak
        UPSTASH_REDIS_REST_URL: "   ", // reported as missing, value must not leak
      },
      "production",
      REQS,
    );
    const out = JSON.stringify(r);
    expect(r.placeholder).toEqual(["READY_TOKEN"]);
    expect(out).not.toContain(realSecret);
    expect(out).not.toContain(fakeValue);
    expect(out).not.toContain("s3cr3t-db-pass");
    expect(out).not.toContain("=");
  });
});

describe("REQUIRED_PRODUCTION_ENV stays in sync with PROJECT_DOCUMENTATION.md", () => {
  const docs = readFileSync(
    new URL("../../PROJECT_DOCUMENTATION.md", import.meta.url),
    "utf8",
  );
  const names = REQUIRED_PRODUCTION_ENV.flatMap((r) =>
    "anyOf" in r ? [...r.anyOf] : [r.name],
  );

  for (const name of names) {
    it(`documents ${name}`, () => {
      expect(docs).toContain(`${name}=`);
    });
  }
});
