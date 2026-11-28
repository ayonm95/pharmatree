import { describe, it, expect, afterEach } from "vitest";
import { initializeDatabasePool, AnyPgPool } from "../src/lib/db";
import { Pool as NeonPool } from "@neondatabase/serverless";
import { Pool as PgPool } from "pg";

describe("Milestone M2: Database Driver Selection (initializeDatabasePool)", () => {
  const poolsToClose: AnyPgPool[] = [];

  afterEach(async () => {
    while (poolsToClose.length > 0) {
      const pool = poolsToClose.pop();
      if (pool && typeof pool.end === "function") {
        await pool.end().catch(() => {});
      }
    }
  });

  it("selects @neondatabase/serverless NeonPool for neon.tech URLs", () => {
    const neonUrl = "postgresql://user:pass@ep-cool-123456.us-east-2.aws.neon.tech/neondb?sslmode=require";
    const pool = initializeDatabasePool(neonUrl);

    expect(pool).not.toBeNull();
    poolsToClose.push(pool);

    expect(pool instanceof NeonPool).toBe(true);
    expect(pool instanceof PgPool).toBe(false);
  });

  it("selects pg.Pool for local/CI PostgreSQL URLs", () => {
    const localUrl = "postgresql://postgres:testpassword@127.0.0.1:5432/pharmatree_test";
    const pool = initializeDatabasePool(localUrl);

    expect(pool).not.toBeNull();
    poolsToClose.push(pool);

    expect(pool instanceof PgPool).toBe(true);
    expect(pool instanceof NeonPool).toBe(false);
  });

  it("returns null when given an empty string", () => {
    const pool = initializeDatabasePool("");
    expect(pool).toBeNull();
  });

  it("returns null when called with undefined and no env vars set", () => {
    const origDb = process.env.DATABASE_URL;
    const origPostgres = process.env.POSTGRES_URL;
    try {
      delete process.env.DATABASE_URL;
      delete process.env.POSTGRES_URL;
      const pool = initializeDatabasePool(undefined);
      expect(pool).toBeNull();
    } finally {
      if (origDb !== undefined) process.env.DATABASE_URL = origDb;
      if (origPostgres !== undefined) process.env.POSTGRES_URL = origPostgres;
    }
  });

  it("attaches an idle error listener to NeonPool and handles error events safely", () => {
    const neonUrl = "postgresql://user:pass@ep-cool-123456.us-east-2.aws.neon.tech/neondb?sslmode=require";
    const pool = initializeDatabasePool(neonUrl);

    expect(pool).not.toBeNull();
    poolsToClose.push(pool);

    expect(pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
    expect(() => pool.emit("error", new Error("Simulated idle Neon disconnect"))).not.toThrow();
  });

  it("attaches an idle error listener to PgPool and handles error events safely", () => {
    const localUrl = "postgresql://postgres:testpassword@127.0.0.1:5432/pharmatree_test";
    const pool = initializeDatabasePool(localUrl);

    expect(pool).not.toBeNull();
    poolsToClose.push(pool);

    expect(pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
    expect(() => pool.emit("error", new Error("Simulated idle PgPool disconnect"))).not.toThrow();
  });
});
