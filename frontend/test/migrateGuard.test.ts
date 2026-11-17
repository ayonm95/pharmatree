import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  extractHostFromConnectionString,
  isLocalDatabaseHost,
  runMigrations,
} from "../../database/migrate";

describe("Database Migration Runner Host Guard (database/migrate.ts)", () => {
  describe("extractHostFromConnectionString", () => {
    it("extracts hostname from standard postgres connection strings", () => {
      expect(
        extractHostFromConnectionString("postgresql://postgres:pass@localhost:5432/pharmatree")
      ).toBe("localhost");
      expect(
        extractHostFromConnectionString("postgresql://postgres:pass@127.0.0.1:5432/pharmatree_test")
      ).toBe("127.0.0.1");
      expect(
        extractHostFromConnectionString("postgresql://postgres:pass@[::1]:5432/pharmatree_test")
      ).toBe("::1");
    });

    it("extracts hostname from remote cloud Neon and AWS connection strings", () => {
      const neonUrl =
        "postgresql://neondb_owner:npg_12345@ep-falling-silence-azhqvky8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
      expect(extractHostFromConnectionString(neonUrl)).toBe(
        "ep-falling-silence-azhqvky8-pooler.c-3.ap-southeast-1.aws.neon.tech"
      );

      const rdsUrl = "postgresql://admin:secret@prod-db.us-east-1.rds.amazonaws.com:5432/pharma";
      expect(extractHostFromConnectionString(rdsUrl)).toBe(
        "prod-db.us-east-1.rds.amazonaws.com"
      );
    });

    it("falls back gracefully on non-standard connection string formats", () => {
      expect(extractHostFromConnectionString("postgres://user:pass@custom-host/db")).toBe(
        "custom-host"
      );
    });
  });

  describe("isLocalDatabaseHost", () => {
    it("returns true for allowed local test hosts", () => {
      expect(isLocalDatabaseHost("localhost")).toBe(true);
      expect(isLocalDatabaseHost("127.0.0.1")).toBe(true);
      expect(isLocalDatabaseHost("::1")).toBe(true);
      expect(isLocalDatabaseHost("[::1]")).toBe(true);
      expect(isLocalDatabaseHost("0.0.0.0")).toBe(true);
      expect(isLocalDatabaseHost("postgres")).toBe(true);
      expect(isLocalDatabaseHost("test-postgres")).toBe(true);
      expect(isLocalDatabaseHost("docker.local")).toBe(true);
      expect(isLocalDatabaseHost("cluster.internal")).toBe(true);
    });

    it("returns false for non-local remote cloud database hosts", () => {
      expect(
        isLocalDatabaseHost("ep-falling-silence-azhqvky8-pooler.c-3.ap-southeast-1.aws.neon.tech")
      ).toBe(false);
      expect(isLocalDatabaseHost("neon.tech")).toBe(false);
      expect(isLocalDatabaseHost("prod-db.us-east-1.rds.amazonaws.com")).toBe(false);
      expect(isLocalDatabaseHost("db.supabase.co")).toBe(false);
      expect(isLocalDatabaseHost("192.168.1.100")).toBe(false);
    });
  });

  describe("runMigrations Host Safety Guard", () => {
    const mockQuery = vi.fn().mockResolvedValue({ rows: [] });
    const mockClient = {
      query: mockQuery,
      release: vi.fn(),
    };
    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
      end: vi.fn().mockResolvedValue(undefined),
    };

    beforeEach(() => {
      vi.clearAllMocks();
      delete process.env.CONFIRM_MIGRATE_HOST;
    });

    it("refuses to execute on non-local host without --confirm-host flag", async () => {
      const remoteUrl =
        "postgresql://user:pass@ep-falling-silence.aws.neon.tech/neondb?sslmode=require";

      await expect(
        runMigrations({
          connectionString: remoteUrl,
          confirmHost: false,
        })
      ).rejects.toThrow(/Refusing to run migrations on non-local database host/);
    });

    it("permits execution on non-local host when confirmHost: true is explicitly passed", async () => {
      const remoteUrl =
        "postgresql://user:pass@ep-falling-silence.aws.neon.tech/neondb?sslmode=require";

      // Pass mockPool so it doesn't attempt real network connection
      const result = await runMigrations({
        connectionString: remoteUrl,
        confirmHost: true,
        pool: mockPool,
      });

      expect(result).toBeDefined();
      expect(result.applied).toBeDefined();
    });

    it("permits execution on localhost without confirmHost flag", async () => {
      const localUrl = "postgresql://postgres:pass@localhost:5432/pharmatree_test";

      const result = await runMigrations({
        connectionString: localUrl,
        pool: mockPool,
      });

      expect(result).toBeDefined();
      expect(result.applied).toBeDefined();
    });
  });
});
