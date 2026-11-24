#!/usr/bin/env node
// scripts/check-doc-counts.mjs
// Fails when the test-count marker differs between docs (key order is ignored),
// when the numbers do not add up, or when the Vitest total differs from a real
// Vitest JSON report.
//
// Marker (one per file, anywhere in the markdown):
//   <!-- test-counts: total=843 pr=780 vitest=687 hardhat=93 oracle=63 markup=283 -->
// "markup" is optional: loop-generated markup checks already included in
// "vitest". When present it must not exceed vitest, and docs should headline
// (total - markup) as the behavioural count.
//
// usage: node scripts/check-doc-counts.mjs [--vitest-json PATH] FILE.md [FILE.md ...]
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const jIdx = args.indexOf("--vitest-json");
const jsonPath = jIdx >= 0 ? args.splice(jIdx, 2)[1] : null;
const files = args;
if (files.length === 0) { console.error("no markdown files given"); process.exit(2); }

const REQUIRED = ["total", "pr", "vitest", "hardhat", "oracle"];
const parse = (text) => {
  const m = text.match(/<!--\s*test-counts:\s*([^>]*?)\s*-->/);
  if (!m) return null;
  return Object.fromEntries(
    m[1].trim().split(/\s+/).map((kv) => kv.split("=")).map(([k, v]) => [k, Number(v)]),
  );
};
const canon = (c) => JSON.stringify(Object.keys(c).sort().map((k) => [k, c[k]]));

let failed = false;
const seen = new Map();
for (const f of files) {
  const c = parse(readFileSync(f, "utf8"));
  if (!c) { console.error(`FAIL ${f}: no test-counts marker`); failed = true; continue; }
  const missing = REQUIRED.filter((k) => !Number.isFinite(c[k]));
  if (missing.length) { console.error(`FAIL ${f}: marker missing/invalid ${missing.join(",")}`); failed = true; continue; }
  if (c.hardhat + c.vitest !== c.pr) { console.error(`FAIL ${f}: hardhat+vitest != pr`); failed = true; }
  if (c.pr + c.oracle !== c.total) { console.error(`FAIL ${f}: pr+oracle != total`); failed = true; }
  if (c.markup !== undefined && !(c.markup >= 0 && c.markup <= c.vitest)) {
    console.error(`FAIL ${f}: markup must be between 0 and vitest`); failed = true;
  }
  seen.set(f, c);
}
const [first, ...rest] = [...seen.entries()];
for (const [f, c] of rest) {
  if (canon(c) !== canon(first[1])) {
    console.error(`FAIL ${f}: marker differs from ${first[0]}`); failed = true;
  }
}
if (jsonPath && first) {
  const total = JSON.parse(readFileSync(jsonPath, "utf8")).numTotalTests;
  if (total !== first[1].vitest) {
    console.error(`FAIL vitest report has ${total} tests, docs say ${first[1].vitest}`); failed = true;
  }
}
console.log(failed ? "doc counts: DRIFT" : `doc counts: OK (${seen.size} files)`);
process.exit(failed ? 1 : 0);
