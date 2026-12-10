import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

// Regression: POST /api/v3/manufacturer/batches builds targetId as
// `${actor}:${gtinHash}:${lotHash}` (42 + 1 + 66 + 1 + 66 = 176 chars).
// migration 004 declared v3_operations.target_id as VARCHAR(128), so every
// batch creation failed with "value too long for type character varying(128)".
const MIGRATION = path.resolve(__dirname, "../../database/migrations/004_pharmatree_v3_schema.sql");

function declaredWidth(sql: string, table: string, column: string): number {
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS ${table} (`);
  expect(start, `table ${table} must exist in migration 004`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf(");", start);
  const block = sql.slice(start, end);
  const m = block.match(new RegExp(`${column}\\s+VARCHAR\\((\\d+)\\)`));
  expect(m, `${table}.${column} must be VARCHAR(n)`).not.toBeNull();
  return Number(m![1]);
}

describe("v3 target_id column width covers batch targetId", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");
  const actor = "0x" + "a".repeat(40); // 42 chars
  const gtinHash = "0x" + "b".repeat(64); // 66 chars
  const lotHash = "0x" + "c".repeat(64); // 66 chars
  const batchTargetId = `${actor}:${gtinHash}:${lotHash}`;

  it("builds a batch targetId of 176 characters (sanity check on the fixture)", () => {
    expect(batchTargetId.length).toBe(176);
  });

  it("v3_operations.target_id can hold the longest batch targetId", () => {
    const width = declaredWidth(sql, "v3_operations", "target_id");
    expect(width).toBeGreaterThanOrEqual(batchTargetId.length);
  });
});
