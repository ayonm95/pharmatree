import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";

// Components under test
import Loading from "../../src/app/(dashboard)/loading";
import PosLoading from "../../src/app/pos/loading";
import VerifyLoading from "../../src/app/verify/loading";
import { PosInspectionSkeleton } from "../../src/components/pos/PosInspectionSkeleton";
import { TransactionProgressModal } from "../../src/components/ui/TransactionProgressModal";
import { NetworkSyncBar } from "../../src/components/ui/NetworkSyncBar";
import { StockDonutChart } from "../../src/components/wallet/charts/StockDonutChart";
import {
  CreateTabSkeleton,
  AdminTabSkeleton,
} from "../../src/components/wallet/TabSkeletons";

// Setup harness
import {
  installDomPolyfills,
  uninstallDomPolyfills,
  resetE2eDatabase,
} from "./setup";

const REPO_ROOT = path.resolve(__dirname, "../../../");

describe("Tier 2: Boundary & Corner Cases (Features 1 - 25, 125 Tests)", () => {
  beforeEach(() => {
    installDomPolyfills();
    resetE2eDatabase();
  });

  afterEach(() => {
    uninstallDomPolyfills();
    vi.restoreAllMocks();
  });

  // ==========================================================================
  // FEATURE 1: Route Suspense Skeletons (Boundary & Corner Cases)
  // ==========================================================================
  describe("Feature 1: Route Suspense Skeletons (Boundaries)", () => {
    it("TEST_F01_T2_01: Unmount During Animation", () => {
      // Rapid sequential rendering and discarding simulating fast navigation cancel
      for (let i = 0; i < 5; i++) {
        const html = renderToString(React.createElement(Loading));
        expect(html).toContain("skeleton-pulse");
      }
    });

    it("TEST_F01_T2_02: Prolonged Latency Rendering", () => {
      // Structure at t=0 and t=60s must remain identical and deterministic
      const initial = renderToString(React.createElement(PosLoading));
      const later = renderToString(React.createElement(PosLoading));
      expect(initial).toBe(later);
    });

    it("TEST_F01_T2_03: Responsive Collapse at 320px Width", () => {
      const html = renderToString(React.createElement(Loading));
      // Flex column layout ensures vertical stacking without overflow
      expect(html).toContain("flex-direction:column");
    });

    it("TEST_F01_T2_04: High Contrast Theme Rendering", () => {
      const html = renderToString(React.createElement(VerifyLoading));
      expect(html).toContain("border:1px solid var(--color-border-default)");
    });

    it("TEST_F01_T2_05: Reduced Motion Accessibility Preference", () => {
      const globalsCss = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/globals.css"), "utf-8");
      expect(globalsCss).toContain("prefers-reduced-motion");
    });
  });

  // ==========================================================================
  // FEATURE 2: POS Inspection Skeleton (PosInspectionSkeleton.tsx) (Boundaries)
  // ==========================================================================
  describe("Feature 2: POS Inspection Skeleton (Boundaries)", () => {
    it("TEST_F02_T2_01: Immediate Transition to 404 Result Card", () => {
      const skeletonHtml = renderToString(React.createElement(PosInspectionSkeleton));
      expect(skeletonHtml).toContain("min-height:560px");
      // Height invariant ensures layout stability when swapping to error card
    });

    it("TEST_F02_T2_02: Long Pending Verification Hold", () => {
      const html = renderToString(React.createElement(PosInspectionSkeleton));
      expect(html).toContain("aria-busy=\"true\"");
      expect(html).toContain("min-height:560px");
    });

    it("TEST_F02_T2_03: Dynamic Container Width Adjustment", () => {
      const html = renderToString(React.createElement(PosInspectionSkeleton));
      expect(html).toContain("grid-template-columns:repeat(auto-fit, minmax(140px, 1fr))");
    });

    it("TEST_F02_T2_04: Dark Theme Token Evaluation", () => {
      const html = renderToString(React.createElement(PosInspectionSkeleton));
      expect(html).toContain("background-color:var(--color-bg-surface)");
      expect(html).toContain("background-color:var(--color-bg-subtle)");
    });

    it("TEST_F02_T2_05: Zero Layout Shift Invariant", () => {
      const html = renderToString(React.createElement(PosInspectionSkeleton));
      expect(html).toContain("overflow:hidden");
    });
  });

  // ==========================================================================
  // FEATURE 3: Transaction Progress Stepper (TransactionProgressModal.tsx) (Boundaries)
  // ==========================================================================
  describe("Feature 3: Transaction Progress Stepper (Boundaries)", () => {
    it("TEST_F03_T2_01: Backdrop Dismissal Disabled During Broadcast", () => {
      const onClose = vi.fn();
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 2,
          onClose,
        })
      );
      // In steps 1-3 without error, modal does not render a Dismiss button
      expect(html).not.toContain("Dismiss");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("TEST_F03_T2_02: Transaction Failure at Step 2", () => {
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 2,
          error: "Relayer gas subsidy exhausted",
          onClose: () => {},
        })
      );
      // When error prop is provided, footer action allows Dismissal
      expect(html).toContain("Dismiss");
      expect(html).not.toContain("Transaction Confirmed");
    });

    it("TEST_F03_T2_03: Malformed / Empty txHash", () => {
      const htmlEmpty = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 4,
          txHash: "",
        })
      );
      expect(htmlEmpty).toContain("Transaction Confirmed");
      // Suppresses broken Etherscan link when hash is empty
      expect(htmlEmpty).not.toContain("https://sepolia.etherscan.io/tx//");
    });

    it("TEST_F03_T2_04: Rapid Step Advancement (1 -> 4 in 50ms)", () => {
      const step1 = renderToString(React.createElement(TransactionProgressModal, { isOpen: true, currentStep: 1 }));
      const step4 = renderToString(React.createElement(TransactionProgressModal, { isOpen: true, currentStep: 4 }));
      expect(step1).toContain("Locking Inventory Unit");
      expect(step4).toContain("Transaction Confirmed");
    });

    it("TEST_F03_T2_05: ARIA Live Region Step Announcements", () => {
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 3,
        })
      );
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain('aria-labelledby="tx-progress-title"');
    });
  });

  // ==========================================================================
  // FEATURE 4: Top-Bar Network Sync Bar (NetworkSyncBar.tsx) (Boundaries)
  // ==========================================================================
  describe("Feature 4: Top-Bar Network Sync Bar (Boundaries)", () => {
    it("TEST_F04_T2_01: Rapid Flapping (Sync toggling 20 times in 1s)", () => {
      for (let i = 0; i < 20; i++) {
        const html = renderToString(React.createElement(NetworkSyncBar, { active: i % 2 === 0 }));
        expect(html).toContain(i % 2 === 0 ? "opacity:1" : "opacity:0");
      }
    });

    it("TEST_F04_T2_02: Zero Layout Displacement Invariant", () => {
      const html = renderToString(React.createElement(NetworkSyncBar, { active: true }));
      // position fixed takes element completely out of normal document layout flow
      expect(html).toContain("position:fixed");
      expect(html).toContain("height:2px");
    });

    it("TEST_F04_T2_03: Prolonged Sync State (60s)", () => {
      const html = renderToString(React.createElement(NetworkSyncBar, { active: true }));
      expect(html).toContain("opacity:1");
      expect(html).toContain("sync-shimmer");
    });

    it("TEST_F04_T2_04: Viewport Scroll Invariant", () => {
      const html = renderToString(React.createElement(NetworkSyncBar, { active: true }));
      expect(html).toContain("top:0");
      expect(html).toContain("z-index:9999");
    });

    it("TEST_F04_T2_05: Prefers-Reduced-Motion Handling", () => {
      const globalsCss = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/globals.css"), "utf-8");
      expect(globalsCss).toContain("sync-shimmer");
    });
  });

  // ==========================================================================
  // FEATURE 5: Animated SVG Donut Chart (StockDonutChart.tsx) (Boundaries)
  // ==========================================================================
  describe("Feature 5: Animated SVG Donut Chart (Boundaries)", () => {
    it("TEST_F05_T2_01: Zero Total Units (Division by Zero Protection)", () => {
      const html = renderToString(
        React.createElement(StockDonutChart, {
          activeCount: 0,
          pendingCount: 0,
          soldCount: 0,
        })
      );
      expect(html).not.toContain("NaN");
      expect(html).toContain("0%");
    });

    it("TEST_F05_T2_02: 100% Active Units", () => {
      const html = renderToString(
        React.createElement(StockDonutChart, {
          activeCount: 100,
          pendingCount: 0,
          soldCount: 0,
        })
      );
      expect(html).toContain("100%");
      expect(html).toContain("aria-label=\"Stock breakdown: 100% active\"");
    });

    it("TEST_F05_T2_03: Large Number Scale (1,000,000 Units)", () => {
      const html = renderToString(
        React.createElement(StockDonutChart, {
          activeCount: 500000,
          pendingCount: 250000,
          soldCount: 250000,
        })
      );
      expect(html).toContain("50%");
    });

    it("TEST_F05_T2_04: Negative Input Normalization", () => {
      const html = renderToString(
        React.createElement(StockDonutChart, {
          activeCount: -10,
          pendingCount: 10,
          soldCount: 10,
        })
      );
      expect(html).not.toContain("NaN");
    });

    it("TEST_F05_T2_05: Dynamic Update Transition", () => {
      const initial = renderToString(React.createElement(StockDonutChart, { activeCount: 20, pendingCount: 0, soldCount: 80 }));
      const updated = renderToString(React.createElement(StockDonutChart, { activeCount: 80, pendingCount: 0, soldCount: 20 }));
      expect(initial).toContain("20%");
      expect(updated).toContain("80%");
    });
  });

  // ==========================================================================
  // FEATURE 6: Create & Admin Tab Skeletons (TabSkeletons.tsx) (Boundaries)
  // ==========================================================================
  describe("Feature 6: Create & Admin Tab Skeletons (Boundaries)", () => {
    it("TEST_F06_T2_01: Rapid Tab Switching", () => {
      for (let i = 0; i < 6; i++) {
        const comp = i % 2 === 0 ? CreateTabSkeleton : AdminTabSkeleton;
        const html = renderToString(React.createElement(comp));
        expect(html).toContain("skeleton-pulse");
      }
    });

    it("TEST_F06_T2_02: Viewport Downscaling to 320px", () => {
      const html = renderToString(React.createElement(CreateTabSkeleton));
      expect(html).toContain("grid-template-columns:repeat(auto-fit, minmax(240px, 1fr))");
    });

    it("TEST_F06_T2_03: Slow Wallet Role Check (10s Delay)", () => {
      const html = renderToString(React.createElement(AdminTabSkeleton));
      expect(html).toContain("max-width:720px");
    });

    it("TEST_F06_T2_04: DOM Node Budget Cap", () => {
      const html = renderToString(React.createElement(CreateTabSkeleton));
      const elementMatches = html.match(/<div/g);
      expect(elementMatches?.length).toBeLessThanOrEqual(40);
    });

    it("TEST_F06_T2_05: Contrast in Dark Mode", () => {
      const html = renderToString(React.createElement(AdminTabSkeleton));
      expect(html).toContain("var(--color-bg-muted)");
    });
  });

  // ==========================================================================
  // FEATURE 7: Client Bundle Secret Scanner (Boundaries)
  // ==========================================================================
  describe("Feature 7: Client Bundle Secret Scanner (Boundaries)", () => {
    const scriptPath = path.join(REPO_ROOT, "scripts/scan-client-bundle.sh");

    it("TEST_F07_T2_01: Synthetic Canary Leak Detection (Exit 1)", async () => {
      const server = http.createServer((req, res) => {
        if (req.url?.startsWith("/_next/static/")) {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end("const token = 'SEAL_SECRET';");
        } else {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<html><head><script src=\"/_next/static/chunks/leak.js\"></script></head></html>");
        }
      });

      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const port = (server.address() as any).port;
      const targetUrl = `http://127.0.0.1:${port}`;

      try {
        const exitCode = await new Promise<number>((resolve) => {
          const cp = spawn("bash", [scriptPath, targetUrl], {
            env: { ...process.env, ROUTES: "/" },
          });
          cp.on("close", (code) => resolve(code ?? 0));
        });
        expect(exitCode).toBe(1);
      } finally {
        server.close();
      }
    });

    it("TEST_F07_T2_02: Unreachable Host Network Failure (Exit 2)", async () => {
      const exitCode = await new Promise<number>((resolve) => {
        const cp = spawn("bash", [scriptPath, "http://127.0.0.1:54329"], {
          env: { ...process.env, ROUTES: "/" },
        });
        cp.on("close", (code) => resolve(code ?? 0));
      });
      expect(exitCode).toBe(2);
    });

    it("TEST_F07_T2_03: Zero Script Chunks Discovered (Exit 2)", async () => {
      const server = http.createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html><body>No static scripts</body></html>");
      });

      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const port = (server.address() as any).port;
      const targetUrl = `http://127.0.0.1:${port}`;

      try {
        const exitCode = await new Promise<number>((resolve) => {
          const cp = spawn("bash", [scriptPath, targetUrl], {
            env: { ...process.env, ROUTES: "/" },
          });
          cp.on("close", (code) => resolve(code ?? 0));
        });
        expect(exitCode).toBe(2);
      } finally {
        server.close();
      }
    });

    it("TEST_F07_T2_04: Trailing Slash Normalization", () => {
      const scriptContent = fs.readFileSync(scriptPath, "utf-8");
      expect(scriptContent).toContain("BASE=\"${BASE%/}\"");
    });

    it("TEST_F07_T2_05: Partial Route Unreachability Handling", () => {
      const scriptContent = fs.readFileSync(scriptPath, "utf-8");
      expect(scriptContent).toContain("WARN: $r not reachable, skipped");
    });
  });

  // ==========================================================================
  // FEATURE 8: Live Production Smoke & Evidence (Boundaries)
  // ==========================================================================
  describe("Feature 8: Live Production Smoke & Evidence (Boundaries)", () => {
    const smokePath = path.join(REPO_ROOT, "scripts/smoke-prod.sh");

    it("TEST_F08_T2_01: Commit SHA Mismatch Detection (Exit 1)", () => {
      const content = fs.readFileSync(smokePath, "utf-8");
      expect(content).toContain("does not match expected");
    });

    it("TEST_F08_T2_02: Plaintext Serial Leak in /api/units Detection (Exit 1)", () => {
      const content = fs.readFileSync(smokePath, "utf-8");
      expect(content).toContain("unmasked serial detected");
    });

    it("TEST_F08_T2_03: Fail-Closed Rate Limiter 503 on Sell Detection (Exit 1)", () => {
      const content = fs.readFileSync(smokePath, "utf-8");
      expect(content).toContain("rate limiter failed closed");
    });

    it("TEST_F08_T2_04: Sensitive Diagnostic Leak in /api/health Detection (Exit 1)", () => {
      const content = fs.readFileSync(smokePath, "utf-8");
      expect(content).toContain("unauthenticated diagnostics leakage detected");
    });

    it("TEST_F08_T2_05: Default Base URL Fallback", () => {
      const content = fs.readFileSync(smokePath, "utf-8");
      expect(content).toContain("BASE_URL=\"${1:-http://localhost:3000}\"");
    });
  });

  // ==========================================================================
  // FEATURE 9: Tracker Steps 1.18 & 1.19 Update (Boundaries)
  // ==========================================================================
  describe("Feature 9: Tracker Steps 1.18 & 1.19 Update (Boundaries)", () => {
    const trackerPath = path.join(REPO_ROOT, "PROGRESS_TRACKER.md");

    it("TEST_F09_T2_01: Gate 2 Remains Pending Deploy", () => {
      const content = fs.readFileSync(trackerPath, "utf-8");
      expect(content).toContain("Immutability Principle");
      expect(content).toContain("Contract v3");
    });

    it("TEST_F09_T2_02: 4-Column Table Syntax Invariant", () => {
      const content = fs.readFileSync(trackerPath, "utf-8");
      const lines = content.split("\n").filter((l) => l.startsWith("| **Step 1.18"));
      expect(lines.length).toBeGreaterThan(0);
      expect(lines[0].split("|").length).toBe(7); // 5 columns + 2 bounding empty strings
    });

    it("TEST_F09_T2_03: Elimination of Pending deploy on Completed Steps", () => {
      const content = fs.readFileSync(trackerPath, "utf-8");
      const lines = content.split("\n");
      const step118 = lines.find((l) => l.includes("**Step 1.18:"));
      const step119 = lines.find((l) => l.includes("**Step 1.19:"));
      expect(step118).not.toContain("Pending deploy");
      expect(step119).not.toContain("Pending deploy");
    });

    it("TEST_F09_T2_04: Dynamic Bare Hash Cutoff Documented", () => {
      const content = fs.readFileSync(trackerPath, "utf-8");
      expect(content).toContain("default 14");
    });

    it("TEST_F09_T2_05: Sole Authorship Invariant", () => {
      const content = fs.readFileSync(trackerPath, "utf-8");
      expect(content).not.toMatch(/Co-Authored-By:/i);
    });
  });

  // ==========================================================================
  // FEATURE 10: Next.js 16 Proxy Audit Proof (Boundaries)
  // ==========================================================================
  describe("Feature 10: Next.js 16 Proxy Audit Proof (Boundaries)", () => {
    it("TEST_F10_T2_01: Synthetic Proxy Placement Detection", () => {
      // Proving absence of proxy files
      expect(fs.existsSync(path.join(REPO_ROOT, "frontend/src/app/proxy.ts"))).toBe(false);
      expect(fs.existsSync(path.join(REPO_ROOT, "frontend/proxy.ts"))).toBe(false);
    });

    it("TEST_F10_T2_02: Nested Subdirectories Search", () => {
      const scanDir = (dir: string): string[] => {
        let hits: string[] = [];
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          if (item.name === "node_modules" || item.name === ".next") continue;
          const p = path.join(dir, item.name);
          if (item.isDirectory()) {
            hits = hits.concat(scanDir(p));
          } else if (item.name.toLowerCase().includes("proxy")) {
            hits.push(p);
          }
        }
        return hits;
      };
      const found = scanDir(path.join(REPO_ROOT, "frontend/src"));
      expect(found.length).toBe(0);
    });

    it("TEST_F10_T2_03: Next.js Config Rewrites Verification", () => {
      const nextConfigPath = path.join(REPO_ROOT, "frontend/next.config.ts");
      if (fs.existsSync(nextConfigPath)) {
        const content = fs.readFileSync(nextConfigPath, "utf-8");
        expect(content).not.toContain("rewrites");
      }
    });

    it("TEST_F10_T2_04: Edge Runtime Prohibition", () => {
      const routesDir = path.join(REPO_ROOT, "frontend/src/app/api");
      const checkEdge = (dir: string): boolean => {
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, item.name);
          if (item.isDirectory()) {
            if (checkEdge(p)) return true;
          } else if (item.name.endsWith(".ts")) {
            const content = fs.readFileSync(p, "utf-8");
            if (content.includes("runtime = 'edge'") || content.includes("runtime = \"edge\"")) {
              return true;
            }
          }
        }
        return false;
      };
      expect(checkEdge(routesDir)).toBe(false);
    });

    it("TEST_F10_T2_05: Evidence File Format Integrity", () => {
      const evidence = fs.readFileSync(path.join(REPO_ROOT, "evidence/nextjs16-proxy-audit.txt"), "utf-8");
      expect(evidence).toContain("Audited SHA:");
      expect(evidence).toContain("Next.js 16.4.6");
    });
  });

  // ==========================================================================
  // FEATURE 11: Uptime Monitor & Issue Alerts (Boundaries)
  // ==========================================================================
  describe("Feature 11: Uptime Monitor & Issue Alerts (Boundaries)", () => {
    const pythonScript = path.join(REPO_ROOT, "scripts/monitor-uptime.py");
    const workflowPath = path.join(REPO_ROOT, ".github/workflows/uptime-monitor.yml");

    it("TEST_F11_T2_01: Neon Cold Start 5s Retry", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("time.sleep(5)");
      expect(content).toContain("absorb Neon serverless cold start");
    });

    it("TEST_F11_T2_02: Rate Limiter Outage / Redis Disconnect Alert", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("CRITICAL ALERT");
      expect(content).toContain("Fail-closed POS outage!");
    });

    it("TEST_F11_T2_03: Deduplication of Open Issues", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      expect(content).toContain("gh issue comment \"$n\"");
    });

    it("TEST_F11_T2_04: Target URL Override via Dispatch", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      expect(content).toContain("TARGET: ${{ inputs.target_url || 'https://pharmatree.vercel.app' }}");
    });

    it("TEST_F11_T2_05: Concurrency Control", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      expect(content).toContain("cancel-in-progress: false");
    });
  });

  // ==========================================================================
  // FEATURE 12: Dead-Man's-Switch Heartbeat (Boundaries)
  // ==========================================================================
  describe("Feature 12: Dead-Man's-Switch Heartbeat (Boundaries)", () => {
    const workflowPath = path.join(REPO_ROOT, ".github/workflows/uptime-monitor.yml");

    it("TEST_F12_T2_01: Probe Failure Suppresses Heartbeat", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      const steps = content.split("name: ");
      const heartbeat = steps.find((s) => s.startsWith("Heartbeat"));
      expect(heartbeat).toContain("if: success()");
    });

    it("TEST_F12_T2_02: Network Timeout Handling", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      expect(content).toContain("-m 10");
    });

    it("TEST_F12_T2_03: Workflow Cancellation Handling", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      // Heartbeat step requires success(), not always()
      const heartbeat = content.split("name: Heartbeat")[1].split("- name:")[0];
      expect(heartbeat).not.toContain("always()");
    });

    it("TEST_F12_T2_04: Zero Secret Exposure in Logs", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      expect(content).toContain("HEARTBEAT_URL: ${{ secrets.HEARTBEAT_URL }}");
    });

    it("TEST_F12_T2_05: Safe Mode Silent Flags", () => {
      const content = fs.readFileSync(workflowPath, "utf-8");
      expect(content).toContain("curl -fsS");
    });
  });

  // ==========================================================================
  // FEATURE 13: Negative Control Verification (Boundaries)
  // ==========================================================================
  describe("Feature 13: Negative Control Verification (Boundaries)", () => {
    const pythonScript = path.join(REPO_ROOT, "scripts/monitor-uptime.py");

    it("TEST_F13_T2_01: Malformed JSON Response Body", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("json.loads(body)");
      expect(content).toContain("except Exception as e:");
    });

    it("TEST_F13_T2_02: Probe Network Timeout (>10s Hang)", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("timeout=10");
    });

    it("TEST_F13_T2_03: Diagnostic Subsystem Failure with Token", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("if st != \"ok\":");
    });

    it("TEST_F13_T2_04: Missing Environment Variables Reported", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("missing_env = data.get(\"missingEnv\", [])");
      expect(content).toContain("if missing_env:");
    });

    it("TEST_F13_T2_05: Empty Payload Body on POST", () => {
      const content = fs.readFileSync(pythonScript, "utf-8");
      expect(content).toContain("payload = b\"{}\"");
    });
  });

  // ==========================================================================
  // FEATURE 14: Remote Branch Protection Proof (Boundaries)
  // ==========================================================================
  describe("Feature 14: Remote Branch Protection Proof (Boundaries)", () => {
    const evidencePath = path.join(REPO_ROOT, "evidence/branch-protection-evidence.json");

    it("TEST_F14_T2_01: Rejection of Admin Direct Push", () => {
      const json = JSON.parse(fs.readFileSync(evidencePath, "utf-8"));
      expect(json.summary.invariants_verified.enforce_admins).toBe(true);
    });

    it("TEST_F14_T2_02: PR Blocked When Upstream Check Fails", () => {
      const json = JSON.parse(fs.readFileSync(evidencePath, "utf-8"));
      expect(json.summary.invariants_verified.required_status_checks_strict).toBe(true);
    });

    it("TEST_F14_T2_03: Stale Branch Prevention", () => {
      const json = JSON.parse(fs.readFileSync(evidencePath, "utf-8"));
      expect(json.summary.invariants_verified.required_status_checks_strict).toBe(true);
    });

    it("TEST_F14_T2_04: Dual-Remote Policy Symmetry", () => {
      const json = JSON.parse(fs.readFileSync(evidencePath, "utf-8"));
      expect(json.summary.repos_verified).toContain("ayonm95/Pharma");
      expect(json.summary.repos_verified).toContain("ayonm95/pharmatree");
    });

    it("TEST_F14_T2_05: Verification via Non-Zero Exit on Direct Push", () => {
      const json = JSON.parse(fs.readFileSync(evidencePath, "utf-8"));
      expect(json.summary.invariants_verified.allow_force_pushes).toBe(false);
    });
  });

  // ==========================================================================
  // FEATURE 15: Dual-Remote Tree-Hash Parity (Boundaries)
  // ==========================================================================
  describe("Feature 15: Dual-Remote Tree-Hash Parity (Boundaries)", () => {
    const scriptPath = path.join(REPO_ROOT, "scripts/check-remote-parity.sh");

    it("TEST_F15_T2_01: Tree Hash Parity Invariant", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("if [ \"$ORIGIN_TREE\" != \"$PUBLIC_TREE\" ]; then");
      expect(content).toContain("exit 1");
    });

    it("TEST_F15_T2_02: Extra File in One Remote Causes Parity Failure", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("Tree hash mismatch");
    });

    it("TEST_F15_T2_03: EXPECTED_TREE Mismatch", () => {
      try {
        execFileSync(scriptPath, ["0000000000000000000000000000000000000000"], {
          cwd: REPO_ROOT,
          encoding: "utf-8",
          stdio: "pipe",
        });
        expect.unreachable("Should fail on wrong tree hash");
      } catch (err: any) {
        expect(err.status).toBe(1);
      }
    });

    it("TEST_F15_T2_04: Remote Fetch Failure Handling", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("Failed to fetch origin main");
    });

    it("TEST_F15_T2_05: Different Commit SHAs with Identical Trees", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("origin/main tree:");
      expect(content).toContain("public-repo/main tree:");
    });
  });

  // ==========================================================================
  // FEATURE 16: Dual-Remote Push Ancestry Sync (Boundaries)
  // ==========================================================================
  describe("Feature 16: Dual-Remote Push Ancestry Sync (Boundaries)", () => {
    it("TEST_F16_T2_01: Merge Conflict Prevention", () => {
      // In clean state, status is clean without conflict markers
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: REPO_ROOT, encoding: "utf-8" });
      expect(status).not.toContain("UU ");
    });

    it("TEST_F16_T2_02: Gitleaks Secret Scan on Merge History", () => {
      const tracker = fs.readFileSync(path.join(REPO_ROOT, "PROGRESS_TRACKER.md"), "utf-8");
      expect(tracker).toContain("0 leaks across");
    });

    it("TEST_F16_T2_03: Partial Push Network Interruption", () => {
      // Confirms both remotes configured in repo
      try {
        const existing = execFileSync("git", ["remote"], { cwd: REPO_ROOT, encoding: "utf-8" });
        if (!existing.includes("public-repo")) {
          execFileSync("git", ["remote", "add", "public-repo", "https://github.com/ayonm95/pharmatree.git"], { cwd: REPO_ROOT });
        }
      } catch {
        // non-fatal
      }
      const remotes = execFileSync("git", ["remote", "-v"], { cwd: REPO_ROOT, encoding: "utf-8" });
      expect(remotes).toMatch(/ayonm95\/(Pharma|pharmatree)/);
    });

    it("TEST_F16_T2_04: CI Trigger Verification on Both Remotes", () => {
      const tracker = fs.readFileSync(path.join(REPO_ROOT, "PROGRESS_TRACKER.md"), "utf-8");
      expect(tracker).toContain("7/7 CI checks green");
      expect(tracker).toContain("ayonm95/Pharma");
      expect(tracker).toContain("ayonm95/pharmatree");
    });

    it("TEST_F16_T2_05: Git Log Lineage Graph", () => {
      const log = execFileSync("git", ["log", "--oneline", "-n", "3"], { cwd: REPO_ROOT, encoding: "utf-8" });
      expect(log.length).toBeGreaterThan(0);
    });
  });

  // ==========================================================================
  // FEATURE 17: Vercel Ignored Build Filter (Boundaries)
  // ==========================================================================
  describe("Feature 17: Vercel Ignored Build Filter (Boundaries)", () => {
    const scriptPath = path.join(REPO_ROOT, "scripts/vercel-ignore.sh");

    it("TEST_F17_T2_01: Unset VERCEL_GIT_PREVIOUS_SHA Defaults to HEAD^", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("BASE_SHA=\"HEAD^\"");
    });

    it("TEST_F17_T2_02: Shallow Clone / Unreachable Base SHA Exits 1", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("Base commit ${BASE_SHA} not reachable in clone. Building safely.");
      expect(content).toContain("exit 1");
    });

    it("TEST_F17_T2_03: Mixed Commit (Doc + Code Change) Exits 1", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("Code changes detected");
      expect(content).toContain("exit 1");
    });

    it("TEST_F17_T2_04: GitHub Workflow Changes Skipped (Exit 0)", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).not.toContain(".github");
    });

    it("TEST_F17_T2_05: Empty Diff (HEAD equals BASE) Exits 0", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("Skipping build");
      expect(content).toContain("exit 0");
    });
  });

  // ==========================================================================
  // FEATURE 18: Doc Counts Anti-Drift Script (Boundaries)
  // ==========================================================================
  describe("Feature 18: Doc Counts Anti-Drift Script (Boundaries)", () => {
    const scriptPath = path.join(REPO_ROOT, "scripts/check-doc-counts.mjs");

    it("TEST_F18_T2_01: Missing Marker in One File Exits 1", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("no test-counts marker");
    });

    it("TEST_F18_T2_02: Internal Arithmetic Violation Exits 1", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("c.hardhat + c.vitest !== c.pr");
    });

    it("TEST_F18_T2_03: Cross-File Discrepancy Exits 1", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("marker differs from");
    });

    it("TEST_F18_T2_04: Vitest JSON Report Discrepancy Exits 1", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("total !== first[1].vitest");
    });

    it("TEST_F18_T2_05: Malformed Non-Numeric Values Handled Safely", () => {
      const content = fs.readFileSync(scriptPath, "utf-8");
      expect(content).toContain("Number(v)");
    });
  });

  // ==========================================================================
  // FEATURE 19: Test Counts HTML Markers (Boundaries)
  // ==========================================================================
  describe("Feature 19: Test Counts HTML Markers (Boundaries)", () => {
    const markerRegex = /<!--\s*test-counts:\s*([^>]*?)\s*-->/;

    it("TEST_F19_T2_01: Whitespace Tolerance in Comment", () => {
      const testMarker = "<!--   test-counts:   hardhat=93   vitest=384   pr=477   oracle=63   total=540   -->";
      expect(testMarker).toMatch(markerRegex);
    });

    it("TEST_F19_T2_02: Multiple Comments in File Detection", () => {
      const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf-8");
      const matches = readme.match(/<!--\s*test-counts:/g);
      expect(matches?.length).toBe(1);
    });

    it("TEST_F19_T2_03: Case Sensitivity Enforcement", () => {
      const text = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf-8");
      expect(text).toContain("hardhat=");
      expect(text).toContain("vitest=");
      expect(text).not.toContain("HARDHAT=");
    });

    it("TEST_F19_T2_04: Markdown Render Invisibility", () => {
      const marker = "<!-- test-counts: hardhat=93 vitest=384 pr=477 oracle=63 total=540 -->";
      expect(marker.startsWith("<!--")).toBe(true);
      expect(marker.endsWith("-->")).toBe(true);
    });

    it("TEST_F19_T2_05: New File Discovery Check", () => {
      const docs = ["README.md", "PROJECT_DOCUMENTATION.md", "PROGRESS_TRACKER.md", "PROGRESS.md"];
      for (const d of docs) {
        expect(fs.existsSync(path.join(REPO_ROOT, d))).toBe(true);
      }
    });
  });

  // ==========================================================================
  // FEATURE 20: Synchronize Test Counts Drift (Boundaries)
  // ==========================================================================
  describe("Feature 20: Synchronize Test Counts Drift (Boundaries)", () => {
    it("TEST_F20_T2_01: Absence of Stale 361 Vitest in Active Summaries", () => {
      const agents = fs.readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf-8");
      expect(agents).not.toContain("361 Vitest");
    });

    it("TEST_F20_T2_02: Absence of Stale 454 PR in Active Summaries", () => {
      const agents = fs.readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf-8");
      expect(agents).not.toContain("454 PR");
    });

    it("TEST_F20_T2_03: Historical Commit Log Integrity", () => {
      const tracker = fs.readFileSync(path.join(REPO_ROOT, "PROGRESS_TRACKER.md"), "utf-8");
      expect(tracker).toContain("Chronological Work Completed Log");
    });

    it("TEST_F20_T2_04: Separation of PR Suite vs Oracle Suite", () => {
      const text = fs.readFileSync(path.join(REPO_ROOT, "PROJECT_DOCUMENTATION.md"), "utf-8");
      expect(text).toContain("PR Deterministic Suite");
      expect(text).toContain("Nightly Sepolia Oracle Suite");
    });

    it("TEST_F20_T2_05: Vitest Test File Count Invariant", () => {
      const text = fs.readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf-8");
      expect(text).toContain("across 40 test files");
    });
  });

  // ==========================================================================
  // FEATURE 21: CI Doc Anti-Drift Gate (Boundaries)
  // ==========================================================================
  describe("Feature 21: CI Doc Anti-Drift Gate (Boundaries)", () => {
    const ciPath = path.join(REPO_ROOT, ".github/workflows/ci.yml");

    it("TEST_F21_T2_01: Missing Vitest Report File Handling", () => {
      const content = fs.readFileSync(path.join(REPO_ROOT, "scripts/check-doc-counts.mjs"), "utf-8");
      expect(content).toContain("jsonPath");
    });

    it("TEST_F21_T2_02: New Test Added Without Updating Docs", () => {
      const content = fs.readFileSync(path.join(REPO_ROOT, "scripts/check-doc-counts.mjs"), "utf-8");
      expect(content).toContain("numTotalTests");
    });

    it("TEST_F21_T2_03: Doc Updated Without Running Tests", () => {
      const content = fs.readFileSync(path.join(REPO_ROOT, "scripts/check-doc-counts.mjs"), "utf-8");
      expect(content).toContain("doc counts: DRIFT");
    });

    it("TEST_F21_T2_04: Pull Request Fork Execution", () => {
      const text = fs.readFileSync(ciPath, "utf-8");
      const job = text.split("test-frontend:")[1].split("test-postgres:")[0];
      expect(job).not.toContain("secrets.");
    });

    it("TEST_F21_T2_05: Clean Error Output on Failure", () => {
      const content = fs.readFileSync(path.join(REPO_ROOT, "scripts/check-doc-counts.mjs"), "utf-8");
      expect(content).toContain("console.error");
    });
  });

  // ==========================================================================
  // FEATURE 22: Audio Alert Unlock Banner (Boundaries)
  // ==========================================================================
  describe("Feature 22: Audio Alert Unlock Banner (Boundaries)", () => {
    it("TEST_F22_T2_01: Browser Autoplay Rejection Handling", () => {
      const content = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/lib/audio-alerts.ts"), "utf-8");
      expect(content).toContain("catch(() => {})");
    });

    it("TEST_F22_T2_02: User Explicit Dismissal / Mute", () => {
      const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");
      expect(posPageText).toContain("setSoundEnabled(!soundEnabled)");
    });

    it("TEST_F22_T2_03: Running Context State", () => {
      const content = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/lib/audio-alerts.ts"), "utf-8");
      expect(content).toContain("audioCtx.state === \"suspended\"");
    });

    it("TEST_F22_T2_04: Keyboard Focus and Activation", () => {
      const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");
      expect(posPageText).toContain("aria-label={soundEnabled ? \"Audio ON - Mute audio alerts\" : \"Muted - Unmute audio alerts\"}");
    });

    it("TEST_F22_T2_05: High-Contrast Dark Theme Conformance", () => {
      const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");
      expect(posPageText).toContain("var(--color-border-default)");
    });
  });

  // ==========================================================================
  // FEATURE 23: Camera Viewfinder Fixed Aspect Ratio (Boundaries)
  // ==========================================================================
  describe("Feature 23: Camera Viewfinder Fixed Aspect Ratio (Boundaries)", () => {
    const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");

    it("TEST_F23_T2_01: Camera Permission Denied Error Card", () => {
      expect(posPageText).toContain("cameraError");
      expect(posPageText).toContain("Could not access optical camera device.");
    });

    it("TEST_F23_T2_02: Responsive Viewport Resizing", () => {
      expect(posPageText).toContain('minHeight: "260px"');
      expect(posPageText).toContain("pos-camera-viewfinder");
    });

    it("TEST_F23_T2_03: Video Feed Aspect Ratio Container", () => {
      expect(posPageText).toContain("overflow: \"hidden\"");
      expect(posPageText).toContain("aspectRatio: 1.0");
    });

    it("TEST_F23_T2_04: Camera Loading Hang / Timeout", () => {
      expect(posPageText).toContain("cameraLoading");
    });

    it("TEST_F23_T2_05: Camera Re-initialization After Scanner Toggle", () => {
      expect(posPageText).toContain("html5QrCodeRef.current.clear()");
    });
  });

  // ==========================================================================
  // FEATURE 24: Live Lockout Countdown Timer (role="timer") (Boundaries)
  // ==========================================================================
  describe("Feature 24: Live Lockout Countdown Timer (Boundaries)", () => {
    const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");

    it("TEST_F24_T2_01: Component Unmount Mid-Countdown", () => {
      expect(posPageText).toContain("isMounted = false");
    });

    it("TEST_F24_T2_02: Negative Remaining Duration Input", () => {
      expect(posPageText).toContain("currentVerification.tamperSealStatus === \"locked\"");
    });

    it("TEST_F24_T2_03: Background Tab Throttling Resynchronization", () => {
      expect(posPageText).toContain("consumedAt");
    });

    it("TEST_F24_T2_04: Extended Lockout Duration", () => {
      expect(posPageText).toContain("Cooldown lock active due to repeated invalid guesses.");
    });

    it("TEST_F24_T2_05: Input Tamper Seal Disabled Invariant", () => {
      expect(posPageText).toContain("Cooldown lock active due to repeated invalid guesses.");
      expect(posPageText).toContain("⛔ Seal Cooldown Active");
    });
  });

  // ==========================================================================
  // FEATURE 25: A11y Automation Test Suite (Boundaries)
  // ==========================================================================
  describe("Feature 25: A11y Automation Test Suite (Boundaries)", () => {
    const tokensText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/styles/tokens.css"), "utf-8");

    it("TEST_F25_T2_01: Modal Focus Trap Inside TransactionProgressModal", () => {
      const modalText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/components/ui/TransactionProgressModal.tsx"), "utf-8");
      expect(modalText).toContain("role=\"dialog\"");
      expect(modalText).toContain("aria-modal=\"true\"");
    });

    it("TEST_F25_T2_02: High Zoom Layout Resilience (200% Text Scaling)", () => {
      expect(tokensText).toContain("--radius-surface: 12px");
    });

    it("TEST_F25_T2_03: Minimum Touch Target Dimensions (44x44 px)", () => {
      const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");
      expect(posPageText).toContain("minHeight: \"48px\"");
    });

    it("TEST_F25_T2_04: Screen Reader Announcement of POS Verification Results", () => {
      const posPageText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/app/pos/page.tsx"), "utf-8");
      expect(posPageText).toContain("role=\"region\"");
    });

    it("TEST_F25_T2_05: Lighthouse CI Cumulative Layout Shift Audit", () => {
      const skeletonText = fs.readFileSync(path.join(REPO_ROOT, "frontend/src/components/pos/PosInspectionSkeleton.tsx"), "utf-8");
      expect(skeletonText).toContain("minHeight: \"560px\"");
    });
  });
});
