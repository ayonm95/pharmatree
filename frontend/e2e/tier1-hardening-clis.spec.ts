import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createMockMonitorTargetServer,
  createStaticFixtureServer,
  createTempDir,
  removeTempDir,
} from "./helpers/httpServerHelper";

const repoRoot = path.resolve(__dirname, "../..");
const monitorWorkerPath = path.join(repoRoot, "scripts", "monitor-worker.mjs");
const checkDocCountsPath = path.join(repoRoot, "scripts", "check-doc-counts.mjs");
const auditTestsPath = path.join(repoRoot, "scripts", "audit-tests.mjs");
const verifyGate3Path = path.join(repoRoot, "scripts", "verify-gate3-browser.mjs");
const gate3GoodHtmlPath = path.join(repoRoot, "scripts", "fixtures", "gate3-good.html");

type MonitorWorkerModule = {
  runMonitor: (
    env: Record<string, unknown>,
    deps?: {
      fetch?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    }
  ) => Promise<{ ok: boolean; failures: Array<{ probe: string; reason: string }> }>;
  default: {
    scheduled: (
      event: unknown,
      env: Record<string, unknown>,
      ctx: { waitUntil: (p: Promise<unknown>) => void }
    ) => Promise<void>;
    fetch: (req: Request, env: Record<string, unknown>) => Promise<Response>;
  };
};

async function loadMonitorWorker(): Promise<MonitorWorkerModule> {
  return (await import(pathToFileURL(monitorWorkerPath).href)) as MonitorWorkerModule;
}

function runNodeCli(
  scriptPath: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: opts.cwd ?? repoRoot,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

// ---------------------------------------------------------------------------
// E2E-F12: External Cloudflare Monitor Worker (scripts/monitor-worker.mjs)
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F12: scripts/monitor-worker.mjs", () => {
  test("runMonitor succeeds against healthy /api/ready and /api/pos/sell and pings HEARTBEAT_URL", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 200, body: { ready: true, status: "ready" } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const result = await worker.runMonitor(
        {
          TARGET: `${targetSrv.url}/`,
          ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
          HEARTBEAT_URL: `${targetSrv.url}/heartbeat`,
        },
        { sleep: async () => {} }
      );

      expect(result).toEqual({ ok: true, failures: [] });
      expect(targetSrv.requests.ready).toHaveLength(1);
      expect(targetSrv.requests.sell).toHaveLength(1);
      expect(targetSrv.requests.sell[0].method).toBe("POST");
      expect(targetSrv.requests.sell[0].jsonBody).toEqual({});
      expect(targetSrv.requests.heartbeat).toHaveLength(1);
      expect(targetSrv.requests.webhook).toHaveLength(0);
    } finally {
      await targetSrv.close();
    }
  });

  test("default fetch handler returns HTTP 200 JSON when healthy and HTTP 503 JSON when degraded", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 200, body: { ready: true } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const okRes = await worker.default.fetch(new Request("https://worker.local/"), {
        TARGET: targetSrv.url,
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("content-type")).toBe("application/json");
      const okJson = await okRes.json();
      expect(okJson).toEqual({ ok: true, failures: [] });

      targetSrv.setReadyResponses({ status: 503, body: { ready: false } });
      const badRes = await worker.default.fetch(new Request("https://worker.local/"), {
        TARGET: targetSrv.url,
      });
      expect(badRes.status).toBe(503);
      expect(badRes.headers.get("content-type")).toBe("application/json");
      const badJson = await badRes.json();
      expect(badJson.ok).toBe(false);
      expect(badJson.failures.length).toBeGreaterThanOrEqual(1);
      expect(badJson.failures[0].probe).toBe("ready");
    } finally {
      await targetSrv.close();
    }
  });

  test("default scheduled handler passes probe promise to ctx.waitUntil and resolves cleanly", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 200, body: { ready: true } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const waited: Promise<unknown>[] = [];
      await worker.default.scheduled(
        { cron: "*/5 * * * *" },
        {
          TARGET: targetSrv.url,
          HEARTBEAT_URL: `${targetSrv.url}/heartbeat`,
        },
        {
          waitUntil(p: Promise<unknown>) {
            waited.push(p);
          },
        }
      );

      expect(waited).toHaveLength(1);
      const result = await waited[0];
      expect(result).toEqual({ ok: true, failures: [] });
      expect(targetSrv.requests.heartbeat).toHaveLength(1);
    } finally {
      await targetSrv.close();
    }
  });

  test("ALERT_FORMAT='ntfy' sends plain-text DOWN POST body to ALERT_WEBHOOK", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 503, body: { ready: false } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const result = await worker.runMonitor(
        {
          TARGET: targetSrv.url,
          ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
          ALERT_FORMAT: "ntfy",
        },
        { sleep: async () => {} }
      );

      expect(result.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(1);
      const alertReq = targetSrv.requests.webhook[0];
      expect(alertReq.method).toBe("POST");
      expect(alertReq.headers["content-type"]).not.toBe("application/json");
      expect(alertReq.rawBody).toMatch(/^DOWN: http:\/\/127\.0\.0\.1:\d+ \(ready: HTTP 503, ready=false\)$/);
    } finally {
      await targetSrv.close();
    }
  });

  test("ALERT_FORMAT='discord' sends JSON { content: 'DOWN: ...' } with application/json header", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 200, body: { ready: true } },
      sell: { status: 503, body: { error: "SPONSORED_SALES_DISABLED" } },
    });

    try {
      const result = await worker.runMonitor(
        {
          TARGET: targetSrv.url,
          ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
          ALERT_FORMAT: "discord",
        },
        { sleep: async () => {} }
      );

      expect(result.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(1);
      const alertReq = targetSrv.requests.webhook[0];
      expect(alertReq.method).toBe("POST");
      expect(alertReq.headers["content-type"]).toBe("application/json");
      expect(alertReq.jsonBody).toEqual({
        content: `DOWN: ${targetSrv.url} (sell-auth: HTTP 503, error=SPONSORED_SALES_DISABLED)`,
      });
    } finally {
      await targetSrv.close();
    }
  });
});

// ---------------------------------------------------------------------------
// E2E-F13: Doc-Count Checker v3 & Test-Suite Isolation
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F13: check-doc-counts.mjs & audit-tests.mjs", () => {
  test("check-doc-counts.mjs exits 0 on real repository documentation files", async () => {
    const res = await runNodeCli(checkDocCountsPath, [
      "README.md",
      "PROJECT_DOCUMENTATION.md",
      "PROGRESS_TRACKER.md",
      "PROGRESS.md",
    ]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("doc counts: OK (4 files)");
  });

  test("check-doc-counts.mjs accepts canonical-identical markers regardless of key order and comma-formatted prose", async () => {
    const tmpDir = createTempDir("pharmatree-doc-counts-t1-");
    try {
      const docA = path.join(tmpDir, "DOC_A.md");
      const docB = path.join(tmpDir, "DOC_B.md");
      fs.writeFileSync(
        docA,
        [
          "<!-- test-counts: total=1000 pr=900 vitest=800 hardhat=100 oracle=100 markup=200 -->",
          "Suite has 1,000 total automated tests and 800 tests across 20 files (200 markup checks).",
        ].join("\n")
      );
      fs.writeFileSync(
        docB,
        [
          "<!-- test-counts: markup=200 oracle=100 hardhat=100 vitest=800 pr=900 total=1000 -->",
          "Docs report 1,000 total automated tests, 800 tests across modules, and 200 markup checks.",
        ].join("\n")
      );

      const res = await runNodeCli(checkDocCountsPath, [docA, docB]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("doc counts: OK (2 files)");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("check-doc-counts.mjs skips <!-- history --> lines and stops prose scanning at Chronological heading", async () => {
    const tmpDir = createTempDir("pharmatree-doc-history-t1-");
    try {
      const doc = path.join(tmpDir, "PROGRESS.md");
      fs.writeFileSync(
        doc,
        [
          "<!-- test-counts: total=913 pr=850 vitest=757 hardhat=93 oracle=63 markup=283 -->",
          "Current suite: 913 total automated tests (757 tests across 40 files, 283 markup checks).",
          "Prior sprint had 687 total automated tests before expansion. <!-- history -->",
          "",
          "## Chronological Log",
          "2026-11-01: Legacy snapshot had 500 total automated tests and 400 tests across 10 files.",
        ].join("\n")
      );

      const res = await runNodeCli(checkDocCountsPath, [doc]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("doc counts: OK (1 files)");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("audit-tests.mjs exits 0 on a synthetic valid Vitest JSON report under --max-markup-share 0.39", async () => {
    const tmpDir = createTempDir("pharmatree-audit-t1-");
    try {
      const behavFile = path.join(tmpDir, "behav.test.ts");
      const markupFile = path.join(tmpDir, "markup", "views.test.ts");
      fs.mkdirSync(path.dirname(markupFile), { recursive: true });
      fs.writeFileSync(
        behavFile,
        [
          'it("calls fetch", async () => { await fetch("http://x"); expect(1).toBe(1); });',
          'it("uses ethers", () => { expect(2).toBe(2); });',
          'it("fires event", () => { fireEvent.click(btn); expect(3).toBe(3); });',
        ].join("\n")
      );
      fs.writeFileSync(
        markupFile,
        'it("renders static", () => { renderToString("x"); expect(1).toBe(1); });'
      );

      const reportPath = path.join(tmpDir, "vitest-report.json");
      fs.writeFileSync(
        reportPath,
        JSON.stringify({
          numTotalTests: 10,
          testResults: [
            {
              name: behavFile,
              assertionResults: Array.from({ length: 7 }, (_, i) => ({
                fullName: `behav ${i}`,
                status: "passed",
              })),
            },
            {
              name: markupFile,
              assertionResults: Array.from({ length: 3 }, (_, i) => ({
                fullName: `markup ${i}`,
                status: "passed",
              })),
            },
          ],
        })
      );

      const res = await runNodeCli(auditTestsPath, [
        "--report",
        reportPath,
        "--max-markup-share",
        "0.39",
      ]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("Total tests:          10");
      expect(res.stdout).toContain("Loop-generated markup: 3 (30.0%)");
      expect(res.stdout).toContain("Behavioural estimate:  7");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("check-doc-counts.mjs --vitest-json validates numTotalTests === marker.vitest", async () => {
    const tmpDir = createTempDir("pharmatree-vitest-json-t1-");
    try {
      const doc = path.join(tmpDir, "DOC.md");
      const reportPath = path.join(tmpDir, "vitest-report.json");
      fs.writeFileSync(
        doc,
        "<!-- test-counts: total=913 pr=850 vitest=757 hardhat=93 oracle=63 markup=283 -->\n"
      );
      fs.writeFileSync(reportPath, JSON.stringify({ numTotalTests: 757 }));

      const res = await runNodeCli(checkDocCountsPath, [
        "--vitest-json",
        reportPath,
        doc,
      ]);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("doc counts: OK (1 files)");
    } finally {
      removeTempDir(tmpDir);
    }
  });
});

// ---------------------------------------------------------------------------
// E2E-F14: Reproducible Gate 3 Browser Audit CLI (scripts/verify-gate3-browser.mjs)
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F14: scripts/verify-gate3-browser.mjs", () => {
  const cliEnv = () => ({
    ...process.env,
    PATH: `${path.join(repoRoot, "node_modules", ".bin")}:${process.env.PATH || ""}`,
  });

  test("exits 0 and writes JSON with allPass=true for scripts/fixtures/gate3-good.html", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-good-t1-");
    const goodHtml = fs.readFileSync(gate3GoodHtmlPath, "utf8");
    const srv = await createStaticFixtureServer({ "/gate3-good.html": goodHtml });

    try {
      const outPath = path.join(tmpDir, "report.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-good.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(0);
      expect(fs.existsSync(outPath)).toBe(true);
      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(true);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("JSON report contains generatedAt, allPass, and routes metrics meeting Gate 3 thresholds", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-schema-t1-");
    const goodHtml = fs.readFileSync(gate3GoodHtmlPath, "utf8");
    const srv = await createStaticFixtureServer({ "/gate3-good.html": goodHtml });

    try {
      const outPath = path.join(tmpDir, "metrics.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-good.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(0);

      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(typeof report.generatedAt).toBe("string");
      expect(Number.isNaN(Date.parse(report.generatedAt))).toBe(false);
      expect(report.allPass).toBe(true);
      expect(Array.isArray(report.routes)).toBe(true);
      expect(report.routes).toHaveLength(1);

      const row = report.routes[0];
      expect(row.status).toBe(200);
      expect(row.criticalCount).toBe(0);
      expect(row.seriousCount).toBe(0);
      expect(row.lhA11y).toBeGreaterThanOrEqual(0.9);
      expect(row.cls).toBeLessThanOrEqual(0.1);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("console stdout includes per-route summary table and GATE 3 VERDICT: PASS", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-stdout-t1-");
    const goodHtml = fs.readFileSync(gate3GoodHtmlPath, "utf8");
    const srv = await createStaticFixtureServer({ "/gate3-good.html": goodHtml });

    try {
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-good.html`, "--no-server"],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("Route              | Status | CLS      | Crit | Ser | LH A11y | LH Perf");
      expect(res.stdout).toContain("[ASSERTION 1] Axe Critical=0 & Serious=0:  PASS");
      expect(res.stdout).toContain("[ASSERTION 2] Lighthouse A11y >= 0.90:     PASS");
      expect(res.stdout).toContain("[ASSERTION 3] Route Load CLS <= 0.10:      PASS");
      expect(res.stdout).toContain("GATE 3 VERDICT: PASS");
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("custom clean HTML fixture with lang, main landmark, high contrast, alt img, and static layout exits 0", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-custom-t1-");
    const customHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Custom Clean Canary</title>
  <style>
    body { background: #ffffff; color: #0f172a; font-family: system-ui, sans-serif; margin: 20px; }
    img { width: 100px; height: 50px; display: block; }
  </style>
</head>
<body>
  <main>
    <h1>Verified Batch Portal</h1>
    <p>Accessible static status panel with WCAG AA contrast.</p>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" alt="Verified status seal" width="100" height="50">
  </main>
</body>
</html>`;
    const srv = await createStaticFixtureServer({ "/custom-clean.html": customHtml });

    try {
      const outPath = path.join(tmpDir, "custom.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/custom-clean.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(0);
      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(true);
      expect(report.routes[0].criticalCount).toBe(0);
      expect(report.routes[0].seriousCount).toBe(0);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("--out creates nested parent directories automatically when missing", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-mkdir-t1-");
    const goodHtml = fs.readFileSync(gate3GoodHtmlPath, "utf8");
    const srv = await createStaticFixtureServer({ "/gate3-good.html": goodHtml });

    try {
      const nestedOut = path.join(tmpDir, "nested", "reports", "gate3", "out.json");
      expect(fs.existsSync(path.dirname(nestedOut))).toBe(false);

      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-good.html`, "--no-server", "--out", nestedOut],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(0);
      expect(fs.existsSync(nestedOut)).toBe(true);
      const report = JSON.parse(fs.readFileSync(nestedOut, "utf8"));
      expect(report.allPass).toBe(true);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });
});
