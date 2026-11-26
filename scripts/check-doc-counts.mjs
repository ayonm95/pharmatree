#!/usr/bin/env node
// scripts/check-doc-counts.mjs   (v3)
// Fails when
//   - the test-count marker differs between docs (key order ignored),
//   - the marker numbers do not add up,
//   - the Vitest total differs from a real Vitest JSON report, or
//   - PROSE contradicts the marker. v2 only checked the marker, so a file could
//     pass while its text still said "878 total automated tests".
//
// Marker (one per file, anywhere in the markdown):
//   <!-- test-counts: total=843 pr=780 vitest=687 hardhat=93 oracle=63 markup=283 -->
// "markup" is optional: loop-generated markup checks already included in "vitest".
//
// Prose phrases checked (digits may contain commas):
//   "<N> total automated tests"  must equal total
//   "<N> tests across"           must equal vitest
//   "<N> markup checks"          must equal markup   (only when markup is set)
// Historical numbers are allowed: put <!-- history --> on the same line, or place
// them after a heading that contains the word "Chronological" (scanning stops there).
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
const num = (s) => Number(s.replace(/,/g, ""));

let failed = false;
const fail = (msg) => { console.error(msg); failed = true; };
const seen = new Map();
const texts = new Map();

for (const f of files) {
  const text = readFileSync(f, "utf8");
  texts.set(f, text);
  const c = parse(text);
  if (!c) { fail(`FAIL ${f}: no test-counts marker`); continue; }
  const missing = REQUIRED.filter((k) => !Number.isFinite(c[k]));
  if (missing.length) { fail(`FAIL ${f}: marker missing/invalid ${missing.join(",")}`); continue; }
  if (c.hardhat + c.vitest !== c.pr) fail(`FAIL ${f}: hardhat+vitest != pr`);
  if (c.pr + c.oracle !== c.total) fail(`FAIL ${f}: pr+oracle != total`);
  if (c.markup !== undefined && !(c.markup >= 0 && c.markup <= c.vitest)) {
    fail(`FAIL ${f}: markup must be between 0 and vitest`);
  }
  seen.set(f, c);
}

const [first, ...rest] = [...seen.entries()];
for (const [f, c] of rest) {
  if (canon(c) !== canon(first[1])) fail(`FAIL ${f}: marker differs from ${first[0]}`);
}

if (jsonPath && first) {
  const total = JSON.parse(readFileSync(jsonPath, "utf8")).numTotalTests;
  if (total !== first[1].vitest) fail(`FAIL vitest report has ${total} tests, docs say ${first[1].vitest}`);
}

// prose scan
for (const [f, c] of seen) {
  const rules = [
    { re: /\b(\d[\d,]*)\s+total automated tests\b/gi, want: c.total, label: "total automated tests" },
    { re: /\b(\d[\d,]*)\s+tests across\b/gi, want: c.vitest, label: "tests across (vitest)" },
  ];
  if (c.markup !== undefined) {
    rules.push({ re: /\b(\d[\d,]*)\s+markup checks\b/gi, want: c.markup, label: "markup checks" });
  }
  const lines = texts.get(f).split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^#{1,6}\s.*chronolog/i.test(lines[i])) break;       // history section: stop
    if (lines[i].includes("<!-- history -->")) continue;
    for (const { re, want, label } of rules) {
      for (const m of lines[i].matchAll(re)) {
        if (num(m[1]) !== want) fail(`FAIL ${f}:${i + 1}: says ${m[1]} ${label}, marker says ${want}`);
      }
    }
  }
}

console.log(failed ? "doc counts: DRIFT" : `doc counts: OK (${seen.size} files)`);
process.exit(failed ? 1 : 0);
