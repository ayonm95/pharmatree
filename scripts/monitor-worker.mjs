// monitor-worker.mjs: external uptime probe for a Cloudflare Worker with a Cron Trigger.
//
// Why: GitHub scheduled workflows delivered 21 of ~1,728 expected runs in 6 days
// (about one run every 7 hours). This runs on Cloudflare's scheduler instead.
//
// Config (wrangler.toml / dashboard):
//   [triggers] crons = ["*/5 * * * *"]
//   vars:     TARGET           = "https://pharmatree.vercel.app"
//             CONTRACT_VERSION = "v2" | "v3"  (or INCLUDE_V3 = "true")
//   secrets:  ALERT_WEBHOOK    = ntfy topic URL, or a Discord webhook URL
//   optional: ALERT_FORMAT     = "ntfy" (default, plain text) | "discord" (JSON {content})
//             HEARTBEAT_URL    = dead-man's-switch ping, called after every healthy run
//             STATE            = a KV namespace binding, enables dedupe and recovery messages
//
// Probes:
//   1. GET  /api/ready                   -> 200 and {"ready": true}
//   2. POST /api/pos/sell           {}   -> 401 MISSING_TENANT_KEY (a 503 means rate limiter or Redis is down)
//   When CONTRACT_VERSION === "v3" or INCLUDE_V3 === "true":
//   3. GET  /api/v3/boxes/0xdeadbeef     -> 404 BOX_NOT_FOUND
//   4. POST /api/v3/pos/sell        {}   -> 401 MISSING_TENANT_KEY

const REALERT_MS = 60 * 60 * 1000; // repeat a still-failing alert at most hourly

async function timedFetch(fetchImpl, url, init = {}, ms = 10_000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetchImpl(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isV3ProbeEnabled(env) {
  const cv = String(env?.CONTRACT_VERSION || "").trim().toLowerCase();
  const inc = String(env?.INCLUDE_V3 ?? "").trim().toLowerCase();
  return cv === "v3" || inc === "true" || inc === "1";
}

async function probeOnce(base, fetchImpl, options = {}) {
  const failures = [];

  try {
    const res = await timedFetch(fetchImpl, `${base}/api/ready`);
    const body = await res.json().catch(() => ({}));
    if (res.status !== 200 || body.ready !== true) {
      failures.push({ probe: "ready", reason: `HTTP ${res.status}, ready=${String(body.ready)}` });
    }
  } catch (err) {
    failures.push({ probe: "ready", reason: `request failed: ${err.name || "error"}` });
  }

  try {
    const res = await timedFetch(fetchImpl, `${base}/api/pos/sell`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const body = await res.json().catch(() => ({}));
    if (res.status !== 401 || body.error !== "MISSING_TENANT_KEY") {
      failures.push({ probe: "sell-auth", reason: `HTTP ${res.status}, error=${String(body.error)}` });
    }
  } catch (err) {
    failures.push({ probe: "sell-auth", reason: `request failed: ${err.name || "error"}` });
  }

  if (options.includeV3) {
    try {
      const res = await timedFetch(fetchImpl, `${base}/api/v3/boxes/0xdeadbeef`);
      const body = await res.json().catch(() => ({}));
      if (res.status !== 404 || body.error !== "BOX_NOT_FOUND") {
        failures.push({ probe: "v3-box-404", reason: `HTTP ${res.status}, error=${String(body.error)}` });
      }
    } catch (err) {
      failures.push({ probe: "v3-box-404", reason: `request failed: ${err.name || "error"}` });
    }

    try {
      const res = await timedFetch(fetchImpl, `${base}/api/v3/pos/sell`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = await res.json().catch(() => ({}));
      if (res.status !== 401 || body.error !== "MISSING_TENANT_KEY") {
        failures.push({ probe: "v3-sell-auth", reason: `HTTP ${res.status}, error=${String(body.error)}` });
      }
    } catch (err) {
      failures.push({ probe: "v3-sell-auth", reason: `request failed: ${err.name || "error"}` });
    }
  }

  return failures;
}

async function sendAlert(env, fetchImpl, text) {
  if (!env.ALERT_WEBHOOK) return;
  try {
    if (env.ALERT_FORMAT === "discord") {
      await fetchImpl(env.ALERT_WEBHOOK, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
    } else {
      await fetchImpl(env.ALERT_WEBHOOK, { method: "POST", body: text });
    }
  } catch {
    // an alert-channel outage must never crash the monitor
  }
}

export async function runMonitor(env, deps = {}) {
  const fetchImpl = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const base = String(env.TARGET || "").replace(/\/$/, "");
  if (!base) throw new Error("TARGET is not configured");
  const includeV3 = isV3ProbeEnabled(env);

  let failures = await probeOnce(base, fetchImpl, { includeV3 });
  if (failures.length > 0) {
    await sleep(5_000); // absorb a transient blip (for example a cold start) before alerting
    failures = await probeOnce(base, fetchImpl, { includeV3 });
  }

  const ok = failures.length === 0;
  const kv = env.STATE;
  const prev = kv ? await kv.get("status") : null;
  const lastAlertAt = kv ? Number((await kv.get("lastAlertAt")) || 0) : 0;
  const summary = failures.map((f) => `${f.probe}: ${f.reason}`).join("; ");

  if (ok) {
    if (env.HEARTBEAT_URL) {
      try { await fetchImpl(env.HEARTBEAT_URL); } catch { /* ignore */ }
    }
    if (kv) {
      if (prev === "down") await sendAlert(env, fetchImpl, `RECOVERED: ${base} is healthy again`);
      await kv.put("status", "up");
    }
    return { ok: true, failures: [] };
  }

  const shouldAlert = !kv || prev !== "down" || now() - lastAlertAt >= REALERT_MS;
  if (shouldAlert) {
    await sendAlert(env, fetchImpl, `DOWN: ${base} (${summary})`);
    if (kv) await kv.put("lastAlertAt", String(now()));
  }
  if (kv) await kv.put("status", "down");
  return { ok: false, failures };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runMonitor(env));
  },
  // optional: GET the worker URL to run a probe by hand
  async fetch(_req, env) {
    const result = await runMonitor(env);
    return new Response(JSON.stringify(result), {
      status: result.ok ? 200 : 503,
      headers: { "content-type": "application/json" },
    });
  },
};
