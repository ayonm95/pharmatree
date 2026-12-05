import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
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
const gate3BadHtmlPath = path.join(repoRoot, "scripts", "fixtures", "gate3-bad.html");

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
    fetch: (req: Request, env: Record<string, unknown>) => Promise<Response>;
  };
};

async function loadMonitorWorker(): Promise<MonitorWorkerModule> {
  return (await import(pathToFileURL(monitorWorkerPath).href)) as MonitorWorkerModule;
}

function createMemoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    async put(key: string, val: string) {
      store.set(key, String(val));
    },
  };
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

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

// ---------------------------------------------------------------------------
// E2E-F12 Boundaries: External Cloudflare Monitor Worker
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F12 Boundaries: scripts/monitor-worker.mjs", () => {
  test("missing TARGET throws /TARGET is not configured/", async () => {
    const worker = await loadMonitorWorker();
    await expect(worker.runMonitor({}, { sleep: async () => {} })).rejects.toThrow(
      /TARGET is not configured/
    );
    await expect(worker.runMonitor({ TARGET: "" }, { sleep: async () => {} })).rejects.toThrow(
      /TARGET is not configured/
    );
  });

  test("transient 503 on probe 1 followed by 200 on probe 2 is absorbed without alerting", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: [
        { status: 503, body: { ready: false } },
        { status: 200, body: { ready: true } },
      ],
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const sleepCalls: number[] = [];
      const res = await worker.runMonitor(
        {
          TARGET: targetSrv.url,
          ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
          HEARTBEAT_URL: `${targetSrv.url}/heartbeat`,
        },
        {
          sleep: async (ms) => {
            sleepCalls.push(ms);
          },
        }
      );

      expect(res).toEqual({ ok: true, failures: [] });
      expect(sleepCalls).toEqual([5000]);
      expect(targetSrv.requests.ready).toHaveLength(2);
      expect(targetSrv.requests.webhook).toHaveLength(0);
      expect(targetSrv.requests.heartbeat).toHaveLength(1);
    } finally {
      await targetSrv.close();
    }
  });

  test("repeated down within 1h dedupes alerts (0 extra) and >= 1h re-alerts", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 503, body: { ready: false } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const kv = createMemoryKv();
      let nowMs = 1_700_000_000_000;
      const env = {
        TARGET: targetSrv.url,
        ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
        STATE: kv,
      };
      const deps = { sleep: async () => {}, now: () => nowMs };

      // T+0: initial DOWN -> 1 alert
      const r1 = await worker.runMonitor(env, deps);
      expect(r1.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(1);
      expect(targetSrv.requests.webhook[0].rawBody).toMatch(/^DOWN:/);

      // T+30m (< 1h): deduped -> still 1 alert
      nowMs += 30 * 60 * 1000;
      const r2 = await worker.runMonitor(env, deps);
      expect(r2.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(1);

      // T+60m (>= 1h): re-alerts -> 2 alerts
      nowMs += 30 * 60 * 1000;
      const r3 = await worker.runMonitor(env, deps);
      expect(r3.ok).toBe(false);
      expect(targetSrv.requests.webhook).toHaveLength(2);
      expect(targetSrv.requests.webhook[1].rawBody).toMatch(/^DOWN:/);
    } finally {
      await targetSrv.close();
    }
  });

  test("recovery transition (down -> up) emits exactly 1 RECOVERED alert and sets KV status=up", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 503, body: { ready: false } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
    });

    try {
      const kv = createMemoryKv();
      const env = {
        TARGET: targetSrv.url,
        ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
        HEARTBEAT_URL: `${targetSrv.url}/heartbeat`,
        STATE: kv,
      };

      await worker.runMonitor(env, { sleep: async () => {} });
      expect(targetSrv.requests.webhook).toHaveLength(1);
      expect(kv.store.get("status")).toBe("down");

      targetSrv.setReadyResponses({ status: 200, body: { ready: true } });
      const recRes = await worker.runMonitor(env, { sleep: async () => {} });
      expect(recRes).toEqual({ ok: true, failures: [] });
      expect(kv.store.get("status")).toBe("up");
      expect(targetSrv.requests.webhook).toHaveLength(2);
      expect(targetSrv.requests.webhook[1].rawBody).toBe(
        `RECOVERED: ${targetSrv.url} is healthy again`
      );
      expect(targetSrv.requests.heartbeat).toHaveLength(1);
    } finally {
      await targetSrv.close();
    }
  });

  test("broken ALERT_WEBHOOK (HTTP 500 and network failure) does not crash monitor", async () => {
    const worker = await loadMonitorWorker();
    const targetSrv = await createMockMonitorTargetServer({
      ready: { status: 503, body: { ready: false } },
      sell: { status: 401, body: { error: "MISSING_TENANT_KEY" } },
      webhook: { status: 500, body: { error: "WEBHOOK_DOWN" } },
    });

    try {
      const res500 = await worker.runMonitor(
        {
          TARGET: targetSrv.url,
          ALERT_WEBHOOK: `${targetSrv.url}/webhook`,
        },
        { sleep: async () => {} }
      );
      expect(res500.ok).toBe(false);
      expect(res500.failures).toHaveLength(1);

      const deadPort = await getFreePort();
      const resNetErr = await worker.runMonitor(
        {
          TARGET: targetSrv.url,
          ALERT_WEBHOOK: `http://127.0.0.1:${deadPort}/webhook`,
        },
        { sleep: async () => {} }
      );
      expect(resNetErr.ok).toBe(false);
      expect(resNetErr.failures).toHaveLength(1);
    } finally {
      await targetSrv.close();
    }
  });
});

// ---------------------------------------------------------------------------
// E2E-F13 Boundaries: Doc-Count Checker v3 & Test-Suite Audit
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F13 Boundaries: check-doc-counts.mjs & audit-tests.mjs", () => {
  test("check-doc-counts.mjs with no file arguments exits 2", async () => {
    const res = await runNodeCli(checkDocCountsPath, []);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("no markdown files given");
  });

  test("check-doc-counts.mjs exits 1 when test-counts marker is missing or incomplete", async () => {
    const tmpDir = createTempDir("pharmatree-doc-missing-t2-");
    try {
      const noMarker = path.join(tmpDir, "NO_MARKER.md");
      fs.writeFileSync(noMarker, "# README\nNo marker present.\n");
      const res1 = await runNodeCli(checkDocCountsPath, [noMarker]);
      expect(res1.code).toBe(1);
      expect(res1.stderr).toContain("no test-counts marker");

      const badMarker = path.join(tmpDir, "BAD_MARKER.md");
      fs.writeFileSync(badMarker, "<!-- test-counts: total=913 pr=850 -->\n");
      const res2 = await runNodeCli(checkDocCountsPath, [badMarker]);
      expect(res2.code).toBe(1);
      expect(res2.stderr).toContain("marker missing/invalid");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("check-doc-counts.mjs exits 1 on arithmetic mismatch or cross-file marker drift", async () => {
    const tmpDir = createTempDir("pharmatree-doc-drift-t2-");
    try {
      const badSum = path.join(tmpDir, "BAD_SUM.md");
      fs.writeFileSync(
        badSum,
        "<!-- test-counts: total=913 pr=850 vitest=700 hardhat=93 oracle=63 -->\n"
      );
      const sumRes = await runNodeCli(checkDocCountsPath, [badSum]);
      expect(sumRes.code).toBe(1);
      expect(sumRes.stderr).toContain("hardhat+vitest != pr");

      const docA = path.join(tmpDir, "A.md");
      const docB = path.join(tmpDir, "B.md");
      fs.writeFileSync(
        docA,
        "<!-- test-counts: total=913 pr=850 vitest=757 hardhat=93 oracle=63 -->\n"
      );
      fs.writeFileSync(
        docB,
        "<!-- test-counts: total=914 pr=851 vitest=758 hardhat=93 oracle=63 -->\n"
      );
      const driftRes = await runNodeCli(checkDocCountsPath, [docA, docB]);
      expect(driftRes.code).toBe(1);
      expect(driftRes.stderr).toContain("marker differs from");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("check-doc-counts.mjs exits 1 when prose contradicts marker without <!-- history --> before Chronological heading", async () => {
    const tmpDir = createTempDir("pharmatree-doc-prose-t2-");
    try {
      const badTotal = path.join(tmpDir, "PROSE_TOTAL.md");
      fs.writeFileSync(
        badTotal,
        [
          "<!-- test-counts: total=913 pr=850 vitest=757 hardhat=93 oracle=63 markup=283 -->",
          "Summary claims 999 total automated tests in the current release.",
          "## Chronological Log",
          "Old entry.",
        ].join("\n")
      );
      const res1 = await runNodeCli(checkDocCountsPath, [badTotal]);
      expect(res1.code).toBe(1);
      expect(res1.stderr).toContain("says 999 total automated tests, marker says 913");

      const badVitest = path.join(tmpDir, "PROSE_VITEST.md");
      fs.writeFileSync(
        badVitest,
        [
          "<!-- test-counts: total=913 pr=850 vitest=757 hardhat=93 oracle=63 markup=283 -->",
          "Summary claims 999 tests across 40 files.",
        ].join("\n")
      );
      const res2 = await runNodeCli(checkDocCountsPath, [badVitest]);
      expect(res2.code).toBe(1);
      expect(res2.stderr).toContain("says 999 tests across (vitest), marker says 757");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("audit-tests.mjs exits 1 when markup share exceeds --max-markup-share and flags MISNAMED-E2E", async () => {
    const tmpDir = createTempDir("pharmatree-audit-t2-");
    try {
      const e2eMisnamed = path.join(tmpDir, "e2e", "fake.spec.ts");
      const loopMarkup = path.join(tmpDir, "loopMarkup.test.ts");
      const behav = path.join(tmpDir, "behav.test.ts");
      fs.mkdirSync(path.dirname(e2eMisnamed), { recursive: true });

      fs.writeFileSync(
        e2eMisnamed,
        'test("not really e2e", () => { expect(1 + 1).toBe(2); });\n'
      );
      fs.writeFileSync(
        loopMarkup,
        'it("renders card", () => { renderToString("x"); expect(1).toBe(1); });\n'
      );
      fs.writeFileSync(
        behav,
        'it("fetches", async () => { await fetch("http://x"); expect(1).toBe(1); });\n'
      );

      const reportPath = path.join(tmpDir, "vitest-report.json");
      fs.writeFileSync(
        reportPath,
        JSON.stringify({
          numTotalTests: 30,
          testResults: [
            {
              name: loopMarkup,
              assertionResults: Array.from({ length: 20 }, (_, i) => ({
                fullName: `markup ${i}`,
                status: "passed",
              })),
            },
            {
              name: e2eMisnamed,
              assertionResults: [{ fullName: "fake e2e", status: "passed" }],
            },
            {
              name: behav,
              assertionResults: Array.from({ length: 9 }, (_, i) => ({
                fullName: `behav ${i}`,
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
      expect(res.code).toBe(1);
      expect(res.stdout).toContain("MISNAMED-E2E");
      expect(res.stdout).toContain("LOOP-GENERATED MARKUP-ONLY");
      expect(res.stderr).toContain("FAIL: markup share 66.7% exceeds 39.0%");
    } finally {
      removeTempDir(tmpDir);
    }
  });
});

// ---------------------------------------------------------------------------
// E2E-F14 Boundaries: Reproducible Gate 3 Browser Audit CLI
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F14 Boundaries: scripts/verify-gate3-browser.mjs", () => {
  const cliEnv = () => ({
    ...process.env,
    PATH: `${path.join(repoRoot, "node_modules", ".bin")}:${process.env.PATH || ""}`,
  });

  test("gate3-bad.html exits 1 detecting Axe critical image-alt + serious color-contrast and CLS > 0.1", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-bad-t2-");
    const badHtml = fs.readFileSync(gate3BadHtmlPath, "utf8");
    const srv = await createStaticFixtureServer({ "/gate3-bad.html": badHtml });

    try {
      const outPath = path.join(tmpDir, "bad-report.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/gate3-bad.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(1);
      expect(res.stdout).toContain("GATE 3 VERDICT: FAIL");

      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(false);
      expect(report.routes[0].criticalCount).toBeGreaterThanOrEqual(1);
      expect(report.routes[0].seriousCount).toBeGreaterThanOrEqual(1);
      expect(report.routes[0].criticalIds).toContain("image-alt");
      expect(report.routes[0].seriousIds).toContain("color-contrast");
      expect(report.routes[0].cls).toBeGreaterThan(0);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("missing alt image-only fixture exits 1 with Axe critical image-alt violation", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-alt-t2-");
    const missingAltHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Missing Alt Canary</title>
  <style>body { background: #ffffff; color: #111827; font-family: system-ui, sans-serif; }</style>
</head>
<body>
  <main>
    <h1>Missing Alt Canary</h1>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" width="120" height="60">
  </main>
</body>
</html>`;
    const srv = await createStaticFixtureServer({ "/missing-alt.html": missingAltHtml });

    try {
      const outPath = path.join(tmpDir, "alt-report.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/missing-alt.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(1);
      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(false);
      expect(report.routes[0].criticalCount).toBeGreaterThanOrEqual(1);
      expect(report.routes[0].criticalIds).toContain("image-alt");
      expect(report.routes[0].cls).toBeLessThanOrEqual(0.1);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("low-contrast-only fixture exits 1 with Axe serious color-contrast violation", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-contrast-t2-");
    const lowContrastHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Low Contrast Canary</title>
  <style>body { background: #ffffff; color: #cccccc; font-family: system-ui, sans-serif; }</style>
</head>
<body>
  <main>
    <h1>Low Contrast Canary</h1>
    <p>Text below WCAG AA contrast threshold.</p>
  </main>
</body>
</html>`;
    const srv = await createStaticFixtureServer({ "/low-contrast.html": lowContrastHtml });

    try {
      const outPath = path.join(tmpDir, "contrast-report.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/low-contrast.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(1);
      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(false);
      expect(report.routes[0].seriousIds).toContain("color-contrast");
      expect(report.routes[0].cls).toBeLessThanOrEqual(0.1);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("delayed 400px layout-shift-only fixture exits 1 with CLS > 0.1 and zero Axe violations", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-cls-t2-");
    const clsHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>CLS Canary</title>
  <style>body { background: #ffffff; color: #111827; font-family: system-ui, sans-serif; margin: 0; }</style>
</head>
<body>
  <main>
    <h1>Accessible Layout Shift Canary</h1>
    <p>High contrast and valid landmarks, but delayed 400px shift triggers CLS failure.</p>
  </main>
  <script>
    setTimeout(() => {
      document.body.insertAdjacentHTML("afterbegin", "<div style='height:400px;background:#f3f4f6'></div>");
    }, 200);
  </script>
</body>
</html>`;
    const srv = await createStaticFixtureServer({ "/cls-shift.html": clsHtml });

    try {
      const outPath = path.join(tmpDir, "cls-report.json");
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `${srv.url}/cls-shift.html`, "--no-server", "--out", outPath],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(1);
      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(false);
      expect(report.routes[0].criticalCount).toBe(0);
      expect(report.routes[0].seriousCount).toBe(0);
      expect(report.routes[0].cls).toBeGreaterThan(0.1);
    } finally {
      await srv.close();
      removeTempDir(tmpDir);
    }
  });

  test("unreachable --base-url with --no-server exits 1", async () => {
    const tmpDir = createTempDir("pharmatree-gate3-unreachable-t2-");
    try {
      const deadPort = await getFreePort();
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", `http://127.0.0.1:${deadPort}/unreachable.html`, "--no-server"],
        { cwd: tmpDir, env: cliEnv() }
      );
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("Gate 3 runner failed:");
    } finally {
      removeTempDir(tmpDir);
    }
  });
});
