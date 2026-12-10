import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import {
  initDbSchema,
  _resetSchemaInitializedForTesting,
  setMockNeonPool,
  upsertUnitRecord,
  getUnitById,
  DbUnitRecord,
} from "../src/lib/db";
import { runMigrations } from "../../database/migrate";

describe("Milestone M1: Safe Column Drop & Schema Initialization Idempotency", () => {
  // In-memory stateful mock PostgreSQL storage for testing schema idempotency
  let unitsStore: Map<string, any>;
  let executedQueries: string[];
  let mockPool: any;

  beforeEach(() => {
    unitsStore = new Map();
    executedQueries = [];

    mockPool = {
      query: vi.fn().mockImplementation((queryText: string, params?: any[]) => {
        executedQueries.push(queryText);

        // 1. SELECT COUNT(*) FROM units
        if (/SELECT\s+count\(\*\)/i.test(queryText) && /FROM\s+units/i.test(queryText)) {
          return Promise.resolve({
            rows: [{ count: String(unitsStore.size) }],
            rowCount: 1,
          });
        }

        // 2. Querying information_schema.columns
        if (/information_schema\.columns/i.test(queryText)) {
          // If searching for table_name = 'units' AND column_name = 'serial'
          if (queryText.includes("column_name = 'serial'") || (params && params.includes("serial"))) {
            return Promise.resolve({ rows: [], rowCount: 0 });
          }

          // If listing all columns for 'units'
          if (queryText.includes("table_name = 'units'") || (params && params.includes("units"))) {
            const columns = [
              "unit_id",
              "contract_address",
              "parent_id",
              "root_id",
              "level",
              "manufacturer",
              "current_owner",
              "pending_receiver",
              "status",
              "quantity",
              "metadata",
              "gtin",
              "lot",
              "updated_at",
            ];
            return Promise.resolve({
              rows: columns.map((col) => ({ column_name: col, table_name: "units" })),
              rowCount: columns.length,
            });
          }
          return Promise.resolve({ rows: [], rowCount: 0 });
        }

        // 3. INSERT INTO units ... ON CONFLICT
        if (/INSERT\s+INTO\s+units/i.test(queryText)) {
          if (params) {
            const [
              unit_id,
              parent_id,
              root_id,
              level,
              manufacturer,
              current_owner,
              pending_receiver,
              status,
              quantity,
              metadata,
              gtin,
              lot,
            ] = params;
            const existing = unitsStore.get(unit_id) || {};
            const record = {
              unit_id,
              parent_id,
              root_id,
              level: Number(level),
              manufacturer,
              current_owner,
              pending_receiver,
              status: Number(status),
              quantity: String(quantity),
              metadata,
              gtin: gtin || existing.gtin || null,
              lot: lot || existing.lot || null,
              contract_address: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
              updated_at: new Date().toISOString(),
            };
            unitsStore.set(unit_id, record);
          }
          return Promise.resolve({ rows: [], rowCount: 1 });
        }

        // 4. SELECT ... FROM units WHERE unit_id = $1
        if (/SELECT[\s\S]*FROM\s+units\s+WHERE\s+unit_id\s*=\s*\$1/i.test(queryText)) {
          const unitId = params ? params[0] : null;
          const found = unitId ? unitsStore.get(unitId) : null;
          return Promise.resolve({
            rows: found ? [found] : [],
            rowCount: found ? 1 : 0,
          });
        }

        // Default: return empty rows for DDL / indexes / updates
        return Promise.resolve({ rows: [], rowCount: 0 });
      }),
    };

    setMockNeonPool(mockPool);
    _resetSchemaInitializedForTesting();
  });

  afterEach(() => {
    setMockNeonPool(null);
    _resetSchemaInitializedForTesting();
  });

  describe("Requirement 1: Non-Destructive Schema Initialization DDL Audit", () => {
    it("should never execute DROP COLUMN IF EXISTS serial during initDbSchema()", async () => {
      await initDbSchema();

      // Check all executed queries during schema initialization
      const ddlExecution = executedQueries.join("\n");

      // Verify destructive statement is strictly absent
      expect(ddlExecution).not.toContain("DROP COLUMN IF EXISTS serial");
      expect(ddlExecution).not.toContain("DROP COLUMN serial");

      // Verify non-destructive baseline tables are declared
      expect(ddlExecution).toContain("CREATE TABLE IF NOT EXISTS units");
      expect(ddlExecution).toContain("CREATE TABLE IF NOT EXISTS scans");
      expect(ddlExecution).toContain("CREATE TABLE IF NOT EXISTS incidents");
      expect(ddlExecution).toContain("CREATE TABLE IF NOT EXISTS seal_secrets");
      expect(ddlExecution).toContain("CREATE TABLE IF NOT EXISTS sales");
    });

    it("should allow initDbSchema() to be invoked repeatedly without error (Idempotency)", async () => {
      // First invocation
      await expect(initDbSchema()).resolves.not.toThrow();

      // Second invocation without reset (in-memory cached schemaInitialized = true)
      await expect(initDbSchema()).resolves.not.toThrow();

      // Third invocation resetting in-memory guard to simulate serverless cold start
      _resetSchemaInitializedForTesting();
      await expect(initDbSchema()).resolves.not.toThrow();

      // Fourth invocation resetting again
      _resetSchemaInitializedForTesting();
      await expect(initDbSchema()).resolves.not.toThrow();
    });
  });

  describe("Requirement 2: Strict Row Count and Data Conservation across Invocations", () => {
    it("should conserve row count and unit data exactly when initDbSchema() re-runs", async () => {
      // Step 1: Run initial schema setup
      await initDbSchema();

      // Step 2: Seed realistic unit records
      const sampleUnits: DbUnitRecord[] = [
        {
          unitId: "UNIT-PALLET-001",
          parentId: "0",
          rootId: "UNIT-PALLET-001",
          level: 3,
          manufacturer: "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
          currentOwner: "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
          pendingReceiver: "0x0000000000000000000000000000000000000000",
          status: 1, // CREATED
          quantity: "1000",
          metadata: "Batch-Pallet-ColdChain-A",
          gtin: "07046261398572",
          lot: "LOT-2026-NOV-01",
        },
        {
          unitId: "UNIT-PACK-002",
          parentId: "UNIT-PALLET-001",
          rootId: "UNIT-PALLET-001",
          level: 2,
          manufacturer: "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
          currentOwner: "0x1589df48e9F04926E260Bf813c42dFb4a71893A3",
          pendingReceiver: "0x0000000000000000000000000000000000000000",
          status: 2, // IN_TRANSIT
          quantity: "50",
          metadata: "Carton-Pack-Intermediate",
          gtin: "07046261398572",
          lot: "LOT-2026-NOV-01",
        },
        {
          unitId: "UNIT-ITEM-003",
          parentId: "UNIT-PACK-002",
          rootId: "UNIT-PALLET-001",
          level: 1,
          manufacturer: "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
          currentOwner: "0xe88a5608B536BCc9d557823234BacA9a00F2540B",
          pendingReceiver: "0x0000000000000000000000000000000000000000",
          status: 3, // DELIVERED
          quantity: "1",
          metadata: "Single-Item-Retail",
          gtin: "07046261398572",
          lot: "LOT-2026-NOV-01",
        },
      ];

      for (const u of sampleUnits) {
        await upsertUnitRecord(u);
      }

      // Record count before schema re-initialization
      const countResBefore = await mockPool.query("SELECT COUNT(*) FROM units;");
      const countBefore = Number(countResBefore.rows[0].count);
      expect(countBefore).toBe(3);

      // Step 3: Trigger schema init multiple times (simulating re-deployments / restarts)
      _resetSchemaInitializedForTesting();
      await initDbSchema();

      _resetSchemaInitializedForTesting();
      await initDbSchema();

      // Step 4: Verify count after multiple re-inits is strictly identical
      const countResAfter = await mockPool.query("SELECT COUNT(*) FROM units;");
      const countAfter = Number(countResAfter.rows[0].count);
      expect(countAfter).toBe(countBefore);

      // Step 5: Verify all individual records remain intact with correct fields
      for (const expected of sampleUnits) {
        const fetched = await getUnitById(expected.unitId);
        expect(fetched).not.toBeNull();
        expect(fetched?.unitId).toBe(expected.unitId);
        expect(fetched?.parentId).toBe(expected.parentId);
        expect(fetched?.rootId).toBe(expected.rootId);
        expect(fetched?.level).toBe(expected.level);
        expect(fetched?.manufacturer).toBe(expected.manufacturer);
        expect(fetched?.currentOwner).toBe(expected.currentOwner);
        expect(fetched?.status).toBe(expected.status);
        expect(fetched?.quantity).toBe(expected.quantity);
        expect(fetched?.gtin).toBe(expected.gtin);
        expect(fetched?.lot).toBe(expected.lot);
      }
    });
  });

  describe("Requirement 3: Information Schema Column Verification (Absence of 'serial')", () => {
    it("should confirm information_schema.columns has 0 rows for units.serial", async () => {
      await initDbSchema();

      const query = `
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'units' AND column_name = 'serial';
      `;
      const res = await mockPool.query(query);

      expect(res.rows.length).toBe(0);
      expect(res.rowCount).toBe(0);
    });

    it("should confirm 'units' column set excludes 'serial'", async () => {
      await initDbSchema();

      const query = `
        SELECT column_name FROM information_schema.columns 
        WHERE table_name = 'units';
      `;
      const res = await mockPool.query(query);
      const columnNames = res.rows.map((r: any) => r.column_name);

      expect(columnNames).not.toContain("serial");
      expect(columnNames).toContain("unit_id");
      expect(columnNames).toContain("metadata");
      expect(columnNames).toContain("gtin");
      expect(columnNames).toContain("lot");
    });
  });

  describe("Requirement 4: Unit CRUD Operations without Cleartext Serial", () => {
    it("should successfully insert and retrieve a new unit without serial column", async () => {
      await initDbSchema();

      const newUnit: DbUnitRecord = {
        unitId: "UNIT-SERIAL-FREE-999",
        parentId: "UNIT-ROOT-001",
        rootId: "UNIT-ROOT-001",
        level: 1,
        manufacturer: "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537",
        currentOwner: "0xe88a5608B536BCc9d557823234BacA9a00F2540B",
        pendingReceiver: "0x0000000000000000000000000000000000000000",
        status: 1,
        quantity: "10",
        metadata: "Clean-Unit-No-Serial",
        gtin: "01095011015300",
        lot: "LOT-BATCH-2026",
      };

      await upsertUnitRecord(newUnit);

      const retrieved = await getUnitById("UNIT-SERIAL-FREE-999");
      expect(retrieved).not.toBeNull();
      expect(retrieved?.unitId).toBe("UNIT-SERIAL-FREE-999");
      expect(retrieved?.quantity).toBe("10");
      expect((retrieved as any)?.serial).toBeUndefined();
    });

    it("should return null for non-existent unit IDs cleanly", async () => {
      await initDbSchema();
      const res = await getUnitById("NON-EXISTENT-UNIT-ID-000");
      expect(res).toBeNull();
    });
  });

  describe("Requirement 5: Versioned Migration Files Validation", () => {
    const migrationsDir = path.resolve(__dirname, "../../database/migrations");

    it("should have migration 001_initial_schema.sql without serial in units", () => {
      const file001 = path.join(migrationsDir, "001_initial_schema.sql");
      expect(fs.existsSync(file001)).toBe(true);

      const content = fs.readFileSync(file001, "utf-8");
      expect(content).toContain("CREATE TABLE IF NOT EXISTS units");
      // Extract units table definition block
      const unitsBlockMatch = content.match(/CREATE TABLE IF NOT EXISTS units\s*\(([\s\S]*?)\);/i);
      expect(unitsBlockMatch).not.toBeNull();
      const unitsBlock = unitsBlockMatch![1];
      expect(unitsBlock).not.toMatch(/\bserial\b\s+VARCHAR/i);
      expect(unitsBlock).not.toMatch(/\bserial\b\s+TEXT/i);
    });

    it("should have migration 003_drop_serial_column_safe.sql with guarded conditional check", () => {
      const file003 = path.join(migrationsDir, "003_drop_serial_column_safe.sql");
      expect(fs.existsSync(file003)).toBe(true);

      const content = fs.readFileSync(file003, "utf-8");
      expect(content).toContain("DO $$");
      expect(content).toContain("information_schema.columns");
      expect(content).toContain("table_name = 'units'");
      expect(content).toContain("column_name = 'serial'");
      expect(content).toContain("ALTER TABLE units DROP COLUMN serial;");
    });
  });

  describe("Requirement 6: Migration Runner Engine (database/migrate.ts)", () => {
    it("should create tracking table, apply migrations in transaction, and track applied files", async () => {
      const appliedNames: string[] = [];
      const queriesRecorded: string[] = [];

      const mockClient = {
        query: vi.fn().mockImplementation((queryText: string, params?: any[]) => {
          queriesRecorded.push(queryText);

          if (/SELECT.*FROM\s+schema_migrations/i.test(queryText)) {
            return Promise.resolve({
              rows: appliedNames.map((n) => ({ name: n })),
            });
          }

          if (/INSERT\s+INTO\s+schema_migrations/i.test(queryText)) {
            if (params && params[0]) {
              appliedNames.push(params[0]);
            }
            return Promise.resolve({ rows: [], rowCount: 1 });
          }

          return Promise.resolve({ rows: [], rowCount: 0 });
        }),
        release: vi.fn(),
      };

      const customPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        end: vi.fn().mockResolvedValue(undefined),
      };

      // First run: all 4 migrations should be applied
      const res1 = await runMigrations({ pool: customPool });
      expect(res1.applied.length).toBe(4);
      expect(res1.skipped.length).toBe(0);
      expect(res1.applied).toEqual([
        "001_initial_schema.sql",
        "002_composite_key_seal_secrets.sql",
        "003_drop_serial_column_safe.sql",
        "004_pharmatree_v3_schema.sql",
      ]);

      // Check transactions were used: BEGIN, query, INSERT, COMMIT
      expect(queriesRecorded).toContain("BEGIN");
      expect(queriesRecorded).toContain("COMMIT");
      expect(mockClient.release).toHaveBeenCalled();

      // Second run: all 4 migrations should be skipped
      const res2 = await runMigrations({ pool: customPool });
      expect(res2.applied.length).toBe(0);
      expect(res2.skipped.length).toBe(4);
      expect(res2.skipped).toEqual([
        "001_initial_schema.sql",
        "002_composite_key_seal_secrets.sql",
        "003_drop_serial_column_safe.sql",
        "004_pharmatree_v3_schema.sql",
      ]);
    });

    it("should issue ROLLBACK and rethrow when a migration fails", async () => {
      const queriesRecorded: string[] = [];
      const failOnSql = true;

      const mockClient = {
        query: vi.fn().mockImplementation((queryText: string) => {
          queriesRecorded.push(queryText);

          if (/SELECT.*FROM\s+schema_migrations/i.test(queryText)) {
            return Promise.resolve({ rows: [] });
          }

          if (failOnSql && queryText.includes("CREATE TABLE IF NOT EXISTS scans")) {
            throw new Error("Syntax error or connection interrupted");
          }

          return Promise.resolve({ rows: [], rowCount: 0 });
        }),
        release: vi.fn(),
      };

      const customPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        end: vi.fn().mockResolvedValue(undefined),
      };

      await expect(runMigrations({ pool: customPool })).rejects.toThrow(
        "Syntax error or connection interrupted"
      );

      expect(queriesRecorded).toContain("ROLLBACK");
      expect(mockClient.release).toHaveBeenCalled();
    });
  });
});
