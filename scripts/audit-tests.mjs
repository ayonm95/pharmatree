#!/usr/bin/env node
// scripts/audit-tests.mjs
//
// Audits a Vitest JSON report file by file and separates real tests from
// loop-generated markup checks, so the headline count can be anchored to
// something you can defend in an interview.
//
// usage:
//   node scripts/audit-tests.mjs --report frontend/vitest-report.json \
//        [--top 15] [--max-markup-share 0.2]
//
// exit codes: 0 ok | 1 markup share above --max-markup-share | 2 bad input
//
// Heuristics (read the flagged files before deleting anything):
//   LOOP-GENERATED  executed tests >= 5x the literal it()/test() call sites
//                   and >= 20 tests (a for/forEach/it.each fan-out)
//   MARKUP-ONLY     imports renderToString/renderToStaticMarkup and shows no
//                   behaviour signal (events, fake timers, fetch, DB, browser)
//   MISNAMED-E2E    lives under an e2e/ folder but never drives a browser,
//                   HTTP server, chain or subprocess
//   MARKUP-FOLDER   lives under a markup/ folder (normalized markup checks)
//   WEAK-ASSERT     30%+ of expect() calls are toBeTruthy/toBeDefined/etc.
//   LOW-ASSERT      fewer expect() calls than literal test call sites
//   DUP-TITLES      the same full test name appears more than once
//   NO-SOURCE       the test file was not found on disk (source flags skipped)
//
// A file counts as "markup" (excluded from the behavioural count) when it
// is both LOOP-GENERATED and MARKUP-ONLY, or resides in a normalized markup/ folder.
import { existsSync, readFileSync } from "node:fs";
import { relative } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const reportPath = opt("--report");
const top = Number(opt("--top", "15"));
const maxShareRaw = opt("--max-markup-share");
const maxShare = maxShareRaw === null ? null : Number(maxShareRaw);

if (!reportPath || !existsSync(reportPath)) {
  console.error("usage: audit-tests.mjs --report <vitest-json> [--top N] [--max-markup-share 0.2]");
  process.exit(2);
}

let report;
try {
  report = JSON.parse(readFileSync(reportPath, "utf8"));
} catch (e) {
  console.error(`cannot parse ${reportPath}: ${e.message}`);
  process.exit(2);
}
if (!Array.isArray(report.testResults)) {
  console.error("report has no testResults[] (is it a Vitest JSON report?)");
  process.exit(2);
}

const count = (text, re) => (text.match(re) || []).length;
const BEHAVIOUR =
  /(userEvent|fireEvent|\bact\(|useFakeTimers|\bpage\.|supertest|\bfetch\(|new Pool|\bPool\(|\bethers\b|hardhat|spawn\(|execa|createServer)/;
const E2E_SIGNAL =
  /(playwright|puppeteer|cypress|supertest|\bfetch\(|spawn\(|execa|hardhat|\bethers\b|createServer)/i;
const WEAK = /\.(toBeTruthy|toBeDefined)\(\)|\.not\.toBeNull\(\)|expect\(true\)/g;

const rows = report.testResults.map((tr) => {
  const results = tr.assertionResults ?? [];
  const tests = results.length;
  const passed = results.filter((r) => r.status === "passed").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const skipped = tests - passed - failed;

  const names = results.map((r) => r.fullName ?? r.title);
  const dups = names.length - new Set(names).size;

  const flags = [];
  let calls = 0;
  if (existsSync(tr.name)) {
    const src = readFileSync(tr.name, "utf8");
    calls =
      count(src, /\b(?:it|test)(?:\.(?:skip|only|concurrent|todo|fails))?\s*\(/g) +
      count(src, /\b(?:it|test)\.each\b/g);
    const expects = count(src, /\bexpect\s*\(/g);
    const weak = count(src, WEAK);
    const markupish = /renderToString|renderToStaticMarkup/.test(src) && !BEHAVIOUR.test(src);

    if (tests >= 20 && calls > 0 && tests / calls >= 5) flags.push("LOOP-GENERATED");
    if (markupish) flags.push("MARKUP-ONLY");
    if (/(^|[\\/])e2e([\\/]|$)/.test(tr.name) && !E2E_SIGNAL.test(src)) flags.push("MISNAMED-E2E");
    if (/(^|[\\/])markup([\\/]|$)/.test(tr.name)) flags.push("MARKUP-FOLDER");
    if (expects >= 5 && weak / expects >= 0.3) flags.push("WEAK-ASSERT");
    if (calls > 0 && expects < calls) flags.push("LOW-ASSERT");
  } else {
    flags.push("NO-SOURCE");
  }
  if (dups > 0) flags.push("DUP-TITLES");

  const markup =
    (flags.includes("LOOP-GENERATED") && flags.includes("MARKUP-ONLY")) ||
    flags.includes("MARKUP-FOLDER");
  return { file: tr.name, tests, passed, failed, skipped, calls, flags, markup };
});

const total = rows.reduce((a, r) => a + r.tests, 0);
const passed = rows.reduce((a, r) => a + r.passed, 0);
const failed = rows.reduce((a, r) => a + r.failed, 0);
const skipped = rows.reduce((a, r) => a + r.skipped, 0);
const markupTests = rows.filter((r) => r.markup).reduce((a, r) => a + r.tests, 0);
const share = total === 0 ? 0 : markupTests / total;

const rel = (f) => (f.startsWith("/") ? relative(process.cwd(), f) : f);
const pad = (v, n) => String(v).padStart(n);

console.log("Per-file audit (largest first)");
console.log(`${pad("tests", 6)} ${pad("calls", 6)} ${pad("expand", 8)}  flags / file`);
for (const r of [...rows].sort((a, b) => b.tests - a.tests).slice(0, top)) {
  const expand = r.calls > 0 ? `${(r.tests / r.calls).toFixed(1)}x` : "-";
  console.log(`${pad(r.tests, 6)} ${pad(r.calls, 6)} ${pad(expand, 8)}  ${r.flags.join(" ") || "ok"}  ${rel(r.file)}`);
}

const flagged = rows.filter((r) => r.flags.length > 0 && !r.flags.every((f) => f === "NO-SOURCE"));
console.log(`\nFiles with any flag: ${flagged.length} of ${rows.length}`);
console.log(`Total tests:          ${total} (passed ${passed}, skipped ${skipped}, failed ${failed})`);
console.log(`Loop-generated markup: ${markupTests} (${(share * 100).toFixed(1)}%)`);
console.log(`Behavioural estimate:  ${total - markupTests}`);
console.log(`\nMarker fragment (add hardhat/oracle yourself):`);
console.log(`  vitest=${total} markup=${markupTests}`);
console.log(`Headline to use: "${total - markupTests} behavioural Vitest tests + ${markupTests} markup checks".`);

if (maxShare !== null && share > maxShare) {
  console.error(`\nFAIL: markup share ${(share * 100).toFixed(1)}% exceeds ${(maxShare * 100).toFixed(1)}%`);
  process.exit(1);
}
process.exit(0);
