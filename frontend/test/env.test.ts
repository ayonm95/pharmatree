import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resolveAppEnv, getAppEnv } from "@/lib/env";

describe("Unified Environment Management (env.ts)", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.NEXT_PUBLIC_APP_ENV;
    delete process.env.APP_ENV;
    delete process.env.VERCEL_ENV;
    delete (process.env as Record<string, string | undefined>).NODE_ENV;
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it("should prioritize NEXT_PUBLIC_APP_ENV override", () => {
    process.env.NEXT_PUBLIC_APP_ENV = "production";
    process.env.VERCEL_ENV = "preview";
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    expect(resolveAppEnv()).toBe("production");
    expect(getAppEnv()).toBe("production");
  });

  it("should prioritize server APP_ENV override", () => {
    process.env.APP_ENV = "staging";
    process.env.VERCEL_ENV = "production";
    expect(resolveAppEnv()).toBe("staging");
  });

  it("should resolve VERCEL_ENV when no explicit APP_ENV is set", () => {
    process.env.VERCEL_ENV = "production";
    expect(resolveAppEnv()).toBe("production");

    process.env.VERCEL_ENV = "preview";
    expect(resolveAppEnv()).toBe("staging");

    process.env.VERCEL_ENV = "development";
    expect(resolveAppEnv()).toBe("development");
  });

  it("should resolve NODE_ENV when VERCEL_ENV is unset", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    expect(resolveAppEnv()).toBe("test");

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(resolveAppEnv()).toBe("production");

    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    expect(resolveAppEnv()).toBe("development");
  });

  it("should fallback to development on unknown strings", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "custom_unknown";
    expect(resolveAppEnv()).toBe("development");
  });

  it("should handle mixed case and whitespace", () => {
    process.env.APP_ENV = "  STAGING  ";
    expect(resolveAppEnv()).toBe("staging");
  });
});
