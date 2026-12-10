// node --test monitor-worker.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { runMonitor } from "./monitor-worker.mjs";

const json = (status, body) => new Response(JSON.stringify(body), { status });

function makeEnv(extra = {}) {
  const store = new Map();
  return {
    TARGET: "https://site.test",
    ALERT_WEBHOOK: "https://alert.test/topic",
    HEARTBEAT_URL: "https://hb.test/ping",
    STATE: { get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v) },
    _store: store,
    ...extra,
  };
}

// scripted fake network: handlers return a Response, or throw to simulate a network error
function makeNet(handlers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push(`${method} ${url}`);
    const h = handlers[`${method} ${url}`];
    if (!h) return new Response("ok", { status: 200 });
    return typeof h === "function" ? h() : h;
  };
  return { fetch, calls };
}
const healthy = () => ({
  "GET https://site.test/api/ready": () => json(200, { ready: true, status: "ready" }),
  "POST https://site.test/api/pos/sell": () => json(401, { error: "MISSING_TENANT_KEY" }),
  "GET https://site.test/api/v3/boxes/0xdeadbeef": () => json(404, { success: false, error: "BOX_NOT_FOUND" }),
  "POST https://site.test/api/v3/pos/sell": () => json(401, { success: false, error: "MISSING_TENANT_KEY" }),
});
const noSleep = async () => {};

test("healthy: no alert, heartbeat sent", async () => {
  const env = makeEnv(); const net = makeNet(healthy());
  const r = await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(r.ok, true);
  assert.ok(net.calls.includes("GET https://hb.test/ping"));
  assert.ok(!net.calls.some((c) => c.includes("alert.test")));
});

test("ready=false after retry: one DOWN alert, state down, no heartbeat", async () => {
  const env = makeEnv();
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => json(200, { ready: false }) });
  const r = await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(net.calls.filter((c) => c.includes("alert.test")).length, 1);
  assert.equal(env._store.get("status"), "down");
  assert.ok(!net.calls.includes("GET https://hb.test/ping"));
});

test("sell returning 503 is a failure and names the status", async () => {
  const env = makeEnv(); let alertBody = "";
  const net = makeNet({ ...healthy(), "POST https://site.test/api/pos/sell": () => json(503, { error: "RATE_LIMIT_SERVICE_UNAVAILABLE" }) });
  const fetch = async (u, i = {}) => { if (u.includes("alert.test")) alertBody = i.body; return net.fetch(u, i); };
  const r = await runMonitor(env, { fetch, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.match(alertBody, /sell-auth: HTTP 503/);
});

test("network error counts as down", async () => {
  const env = makeEnv();
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => { throw new Error("boom"); } });
  const r = await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(r.ok, false);
});

test("one transient failure is absorbed by the retry: no alert", async () => {
  const env = makeEnv(); let n = 0;
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => (++n === 1 ? json(503, {}) : json(200, { ready: true })) });
  const r = await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(r.ok, true);
  assert.ok(!net.calls.some((c) => c.includes("alert.test")));
});

test("still failing: deduped within an hour, re-alerts after an hour", async () => {
  const env = makeEnv(); let t = 1_000_000;
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => json(500, {}) });
  const deps = { fetch: net.fetch, sleep: noSleep, now: () => t };
  await runMonitor(env, deps);
  t += 5 * 60_000; await runMonitor(env, deps);
  assert.equal(net.calls.filter((c) => c.includes("alert.test")).length, 1, "second run must be deduped");
  t += 61 * 60_000; await runMonitor(env, deps);
  assert.equal(net.calls.filter((c) => c.includes("alert.test")).length, 2, "re-alert after an hour");
});

test("recovery sends one RECOVERED alert and resets state", async () => {
  const env = makeEnv(); let down = true; let msgs = [];
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => (down ? json(500, {}) : json(200, { ready: true })) });
  const fetch = async (u, i = {}) => { if (u.includes("alert.test")) msgs.push(i.body); return net.fetch(u, i); };
  await runMonitor(env, { fetch, sleep: noSleep });
  down = false;
  await runMonitor(env, { fetch, sleep: noSleep });
  await runMonitor(env, { fetch, sleep: noSleep });
  assert.equal(msgs.length, 2);
  assert.match(msgs[0], /^DOWN/); assert.match(msgs[1], /^RECOVERED/);
  assert.equal(env._store.get("status"), "up");
});

test("without KV every failing run alerts", async () => {
  const env = makeEnv({ STATE: undefined });
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => json(500, {}) });
  await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(net.calls.filter((c) => c.includes("alert.test")).length, 2);
});

test("a broken alert webhook never crashes the monitor", async () => {
  const env = makeEnv();
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => json(500, {}), "POST https://alert.test/topic": () => { throw new Error("webhook down"); } });
  const r = await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(r.ok, false);
});

test("discord format posts JSON {content}", async () => {
  const env = makeEnv({ ALERT_FORMAT: "discord" }); let sent;
  const net = makeNet({ ...healthy(), "GET https://site.test/api/ready": () => json(500, {}) });
  const fetch = async (u, i = {}) => { if (u.includes("alert.test")) sent = i; return net.fetch(u, i); };
  await runMonitor(env, { fetch, sleep: noSleep });
  assert.equal(sent.headers["content-type"], "application/json");
  assert.ok(JSON.parse(sent.body).content.startsWith("DOWN"));
});

test("missing TARGET throws loudly", async () => {
  await assert.rejects(() => runMonitor({}, { fetch: async () => json(200, {}), sleep: noSleep }), /TARGET/);
});

test("v3 mode healthy: probes v3 boxes 404 and v3 pos/sell 401, sends heartbeat", async () => {
  const env = makeEnv({ CONTRACT_VERSION: "v3" });
  const net = makeNet(healthy());
  const r = await runMonitor(env, { fetch: net.fetch, sleep: noSleep });
  assert.equal(r.ok, true);
  assert.ok(net.calls.includes("GET https://site.test/api/v3/boxes/0xdeadbeef"));
  assert.ok(net.calls.includes("POST https://site.test/api/v3/pos/sell"));
  assert.ok(net.calls.includes("GET https://hb.test/ping"));
  assert.ok(!net.calls.some((c) => c.includes("alert.test")));
});

test("v3 mode: /api/v3/boxes/0xdeadbeef returning 200 or 503 triggers DOWN alert", async () => {
  const env = makeEnv({ INCLUDE_V3: "true" });
  let alertBody = "";
  const net = makeNet({
    ...healthy(),
    "GET https://site.test/api/v3/boxes/0xdeadbeef": () => json(503, { error: "V3_CONTRACT_NOT_CONFIGURED" }),
  });
  const fetch = async (u, i = {}) => { if (u.includes("alert.test")) alertBody = i.body; return net.fetch(u, i); };
  const r = await runMonitor(env, { fetch, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.failures[0].probe, "v3-box-404");
  assert.match(alertBody, /v3-box-404: HTTP 503/);
  assert.ok(!net.calls.includes("GET https://hb.test/ping"));
});

test("v3 mode: /api/v3/pos/sell returning 503 triggers DOWN alert", async () => {
  const env = makeEnv({ CONTRACT_VERSION: "v3" });
  let alertBody = "";
  const net = makeNet({
    ...healthy(),
    "POST https://site.test/api/v3/pos/sell": () => json(503, { error: "SPONSORED_TX_DISABLED" }),
  });
  const fetch = async (u, i = {}) => { if (u.includes("alert.test")) alertBody = i.body; return net.fetch(u, i); };
  const r = await runMonitor(env, { fetch, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.failures[0].probe, "v3-sell-auth");
  assert.match(alertBody, /v3-sell-auth: HTTP 503/);
  assert.ok(!net.calls.includes("GET https://hb.test/ping"));
});
