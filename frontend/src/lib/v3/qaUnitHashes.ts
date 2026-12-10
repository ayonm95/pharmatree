import { isBytes32Hex } from "@/components/v3/v3Client";

export const MAX_QA_UNITS_PER_CALL = 100;

// Splits pasted text into unit hashes (one per line; commas or spaces also allowed).
// Duplicates are removed case-insensitively. Returns an error message when the input is empty,
// over the per-call limit, or contains a value that is not a 32-byte hex string.
export function parseUnitHashes(raw: string): { hashes: string[] } | { error: string } {
  const tokens = raw
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return { error: "Paste at least one unit hash." };
  if (tokens.length > MAX_QA_UNITS_PER_CALL) {
    return { error: `Use at most ${MAX_QA_UNITS_PER_CALL} unit hashes per action.` };
  }
  const bad = tokens.find((t) => !isBytes32Hex(t));
  if (bad) return { error: `Not a 32-byte hex unit hash: ${bad.slice(0, 18)}…` };
  const unique = Array.from(new Set(tokens.map((t) => t.toLowerCase())));
  return { hashes: unique };
}
