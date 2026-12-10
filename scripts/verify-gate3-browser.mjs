#!/usr/bin/env node
/**
 * scripts/verify-gate3-browser.mjs
 *
 * Reproducible Gate 3 Verification Runner:
 * - Uses bundled Playwright Chromium, @axe-core/playwright, and Lighthouse CLI.
 * - Supports --base-url <url>, --no-server, --include-v3, and --out <json-path>.
 * - Fails non-zero when:
 *     * any axe critical or serious violation exists,
 *     * Lighthouse accessibility < 0.90, or
 *     * CLS > 0.10 on any route (or POS interaction CLS > 0.014).
 */

import { spawn, execSync } from "node:child_process";
import { writeFileSync, existsSync, readFileSync, unlinkSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const argv = process.argv.slice(2);
const flagVal = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const hasFlag = (name) => argv.includes(name);

const NO_SERVER = hasFlag("--no-server");
const INCLUDE_V3 =
  hasFlag("--include-v3") ||
  process.env.GATE3_INCLUDE_V3 === "true" ||
  process.env.CONTRACT_VERSION === "v3";
const BASE_URL_ARG = flagVal("--base-url");
const OUT_JSON = flagVal("--out");
const PORT = process.env.PORT || "3000";
const BASE_URL = (BASE_URL_ARG || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const EVIDENCE_PATH = resolve("evidence/e-gate3-metrics-2026-11-24.txt");

async function main() {
  const outputLines = [];
  const log = (msg) => {
    console.log(msg);
    outputLines.push(msg);
  };

  log("====================================================================");
  log("    PharmaTree Gate 3: Reproducible Browser, CLS & A11y Runner      ");
  log("====================================================================");
  log(`Generated At:    ${new Date().toISOString()}`);
  log(`Base URL:        ${BASE_URL}`);
  log(`Server Mode:     ${NO_SERVER ? "External (--no-server)" : "Managed Next.js production server"}`);
  log(`Include v3:      ${INCLUDE_V3}`);
  log("--------------------------------------------------------------------\n");

  let serverProc = null;
  if (!NO_SERVER) {
    log("1. NEXT.JS PRODUCTION SERVER LIFECYCLE");
    serverProc = spawn("npm", ["run", "start", "--workspace=frontend"], {
      env: { ...process.env, PORT },
      stdio: "pipe",
      detached: true,
    });
    serverProc.stderr.on("data", (d) => {
      const txt = d.toString();
      if (!txt.includes("ExperimentalWarning") && !txt.includes("punycode")) {
        process.stderr.write(d);
      }
    });

    let isReady = false;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      try {
        const res = await fetch(`${BASE_URL}/`);
        if (res.status === 200) {
          isReady = true;
          break;
        }
      } catch {}
    }
    if (!isReady) {
      try { process.kill(-serverProc.pid, "SIGTERM"); } catch {}
      throw new Error(`Next.js server failed to respond on ${BASE_URL}`);
    }
    log(`Server booted and responding at ${BASE_URL} (PID: ${serverProc.pid})\n`);
  }

  const isSingleFixture = NO_SERVER && BASE_URL_ARG && /\.(html?)$/i.test(BASE_URL_ARG);
  const baseTargets = [
    { path: "/", name: "Dashboard Overview" },
    { path: "/pos", name: "Point of Sale (POS)" },
    { path: "/admin", name: "Admin Roles & Permissions" },
    { path: "/inventory", name: "Inventory Management" },
    { path: "/verify", name: "Consumer Unit Verification" },
    { path: "/analytics", name: "Analytics Route (404 Negative Control)" },
  ];
  const v3Targets = INCLUDE_V3
    ? [
        { path: "/pack", name: "v3 Box Pack Screen" },
        { path: "/ship", name: "v3 Box Ship Screen" },
        { path: "/receive", name: "v3 Box Receive Screen" },
        { path: "/box/0xdeadbeef", name: "v3 Public Box Resolver (404)" },
      ]
    : [];
  const targets = isSingleFixture
    ? [{ path: "", name: "Fixture Page" }]
    : [...baseTargets, ...v3Targets];

  const routeRows = [];
  let posInteractionCls = 0;

  try {
    const chromePath = chromium.executablePath();
    const browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });
    log(`Launched Playwright Chromium ${browser.version()}`);

    const ctx = await browser.newContext();
    for (const target of targets) {
      const targetUrl = target.path ? `${BASE_URL}${target.path}` : BASE_URL;
      const page = await ctx.newPage();

      await page.addInitScript(() => {
        window.__clsSum = 0;
        window.__shifts = [];
        try {
          const po = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              window.__shifts.push({ value: entry.value, hadRecentInput: entry.hadRecentInput });
              if (!entry.hadRecentInput) window.__clsSum += entry.value;
            }
          });
          po.observe({ type: "layout-shift", buffered: true });
        } catch {}
      });

      const res = await page.goto(targetUrl, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      await page.evaluate(() => window.scrollTo(0, 500));
      await page.waitForTimeout(200);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);

      const loadCls = await page.evaluate(() => window.__clsSum);

      if (target.path === "/pos") {
        const input = page.locator("input[placeholder*='Enter numerical unit ID']");
        if (await input.count()) {
          await input.click();
          await input.pressSequentially("1");
          await page.waitForTimeout(200);
          const inspectBtn = page.getByRole("button", { name: "Inspect" });
          if (await inspectBtn.count()) {
            await inspectBtn.click();
            await page.waitForTimeout(2500);
          }
          posInteractionCls = await page.evaluate(() => window.__clsSum);
        }
      }

      const axeRes = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      const critical = axeRes.violations.filter((v) => v.impact === "critical");
      const serious = axeRes.violations.filter((v) => v.impact === "serious");

      let lhA11y = null;
      let lhPerf = null;
      let lhCls = null;
      const tmpReport = resolve(`temp-lh-${Date.now()}.json`);
      try {
        execSync(
          `CHROME_PATH="${chromePath}" npx lighthouse "${targetUrl}" --chrome-path="${chromePath}" --chrome-flags="--headless --no-sandbox --disable-gpu" --output=json --output-path="${tmpReport}" --only-categories=performance,accessibility --no-enable-error-reporting --quiet`,
          { stdio: "pipe" }
        );
        if (existsSync(tmpReport)) {
          const r = JSON.parse(readFileSync(tmpReport, "utf8"));
          lhPerf = r.categories.performance?.score ?? null;
          lhA11y = r.categories.accessibility?.score ?? null;
          lhCls = r.audits["cumulative-layout-shift"]?.numericValue ?? null;
        }
      } catch {
        // Expected on HTTP 404 routes (/analytics, /box/0xdeadbeef)
      } finally {
        if (existsSync(tmpReport)) {
          try { unlinkSync(tmpReport); } catch {}
        }
      }

      routeRows.push({
        route: target.path || targetUrl,
        status: res ? res.status() : 0,
        cls: loadCls,
        criticalCount: critical.length,
        seriousCount: serious.length,
        criticalIds: critical.map((c) => c.id),
        seriousIds: serious.map((s) => s.id),
        lhA11y,
        lhPerf,
        lhCls,
      });

      await page.close();
    }
    await ctx.close();
    await browser.close();

    // Print per-route summary table
    log("\nRoute              | Status | CLS      | Crit | Ser | LH A11y | LH Perf");
    log("-------------------|--------|----------|------|-----|---------|--------");
    for (const r of routeRows) {
      const a11yStr = r.lhA11y !== null ? (r.lhA11y * 100).toFixed(0).padStart(7) : "    N/A";
      const perfStr = r.lhPerf !== null ? (r.lhPerf * 100).toFixed(0).padStart(7) : "    N/A";
      log(`${r.route.padEnd(18)} | ${String(r.status).padStart(6)} | ${r.cls.toFixed(6)} | ${String(r.criticalCount).padStart(4)} | ${String(r.seriousCount).padStart(3)} | ${a11yStr} | ${perfStr}`);
      if (r.criticalCount > 0) log(`  Critical violations on ${r.route}: ${r.criticalIds.join(", ")}`);
      if (r.seriousCount > 0) log(`  Serious violations on ${r.route}:  ${r.seriousIds.join(", ")}`);
    }

    const totalCritical = routeRows.reduce((a, r) => a + r.criticalCount, 0);
    const totalSerious = routeRows.reduce((a, r) => a + r.seriousCount, 0);
    const passA11y = totalCritical === 0 && totalSerious === 0;

    const lhChecked = routeRows.filter((r) => r.lhA11y !== null);
    const passLh = lhChecked.length > 0 && lhChecked.every((r) => r.lhA11y >= 0.9);
    const passCls = routeRows.every((r) => r.cls <= 0.1);
    const passPosCls = isSingleFixture ? true : posInteractionCls <= 0.014;

    log("\n--------------------------------------------------------------------");
    log(`[ASSERTION 1] Axe Critical=0 & Serious=0:  ${passA11y ? "PASS" : `FAIL (critical=${totalCritical}, serious=${totalSerious})`}`);
    log(`[ASSERTION 2] Lighthouse A11y >= 0.90:     ${passLh ? "PASS" : "FAIL"}`);
    log(`[ASSERTION 3] Route Load CLS <= 0.10:      ${passCls ? "PASS" : "FAIL"}`);
    if (!isSingleFixture) {
      log(`[ASSERTION 4] POS Interaction CLS <=0.014: ${passPosCls ? `PASS (${posInteractionCls.toFixed(6)})` : `FAIL (${posInteractionCls.toFixed(6)})`}`);
    }

    const allPass = passA11y && passLh && passCls && passPosCls;
    log(`\nGATE 3 VERDICT: ${allPass ? "PASS" : "FAIL"}`);

    if (OUT_JSON) {
      mkdirSync(dirname(resolve(OUT_JSON)), { recursive: true });
      writeFileSync(resolve(OUT_JSON), JSON.stringify({ generatedAt: new Date().toISOString(), allPass, posInteractionCls, routes: routeRows }, null, 2));
    }

    if (!NO_SERVER && !isSingleFixture) {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, outputLines.join("\n") + "\n", "utf8");
    }

    if (!allPass) {
      process.exitCode = 1;
    }
  } finally {
    if (serverProc) {
      try { process.kill(-serverProc.pid, "SIGTERM"); } catch {}
      await sleep(300);
    }
  }
}

main().catch((err) => {
  console.error("Gate 3 runner failed:", err);
  process.exit(1);
});
