import { describe, expect, it } from "vitest";
import { MAX_QA_UNITS_PER_CALL, parseUnitHashes } from "@/lib/v3/qaUnitHashes";

const A = "0x" + "a".repeat(64);
const B = "0x" + "b".repeat(64);

describe("parseUnitHashes", () => {
  it("accepts one hash per line, commas and spaces, and lowercases", () => {
    const result = parseUnitHashes(`${A.toUpperCase().replace("0X", "0x")}\n${B}, ${A}`);
    expect(result).toEqual({ hashes: [A, B] });
  });

  it("rejects empty input", () => {
    expect(parseUnitHashes("   \n ")).toEqual({ error: "Paste at least one unit hash." });
  });

  it("rejects a value that is not 32-byte hex", () => {
    const result = parseUnitHashes(`${A}\n0x1234`);
    expect("error" in result && result.error).toContain("0x1234");
  });

  it("rejects more than the per-call limit", () => {
    const many = Array.from({ length: MAX_QA_UNITS_PER_CALL + 1 }, (_, i) =>
      "0x" + i.toString(16).padStart(64, "0")
    ).join("\n");
    expect(parseUnitHashes(many)).toEqual({
      error: `Use at most ${MAX_QA_UNITS_PER_CALL} unit hashes per action.`,
    });
  });
});
