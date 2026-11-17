#!/usr/bin/env python3
"""
scripts/monitor-uptime.py
PharmaTree External Uptime & Security Probes

Monitors production availability and critical fail-closed security invariants:
1. Probe 1: GET /api/ready
   - Asserts HTTP 200 and {"ready": true}
   - Retries once after 5s to absorb transient Neon serverless cold starts
   - If READY_TOKEN is provided, asserts all subsystem checks are "ok" and missingEnv is empty
   - Alerts if HTTP 503 or ready: false

2. Probe 2: POST /api/pos/sell (Unauthenticated Probe with body {})
   - Sends empty body {} without tenant auth key
   - Asserts HTTP 401 UNAUTHORIZED (MISSING_TENANT_KEY)
   - CRITICAL ALERT if HTTP 503 (SPONSORED_SALES_DISABLED / RATE_LIMIT_SERVICE_UNAVAILABLE)
     or HTTP 500: indicates rate limiter failed closed due to missing or disconnected Redis.
"""

import sys
import os
import json
import time
import urllib.request
import urllib.error
from datetime import datetime, timezone

# Allow base URL to be specified via CLI argument or environment variable
if len(sys.argv) > 1 and sys.argv[1].startswith("http"):
    BASE_URL = sys.argv[1].rstrip("/")
else:
    BASE_URL = os.environ.get("PHARMATREE_BASE_URL", "https://pharmatree.vercel.app").rstrip("/")

READY_TOKEN = os.environ.get("READY_TOKEN", "").strip()
BYPASS_TOKEN = os.environ.get("VERCEL_PROTECTION_BYPASS", "").strip()

def log(msg: str):
    timestamp = datetime.now(timezone.utc).isoformat()
    print(f"[{timestamp}] {msg}")

def execute_ready_probe() -> tuple[bool, str]:
    """Execute a single HTTP request to /api/ready."""
    url = f"{BASE_URL}/api/ready"
    headers = {"User-Agent": "PharmaTree-UptimeMonitor/1.0"}
    if READY_TOKEN:
        headers["x-ready-token"] = READY_TOKEN
    if BYPASS_TOKEN:
        headers["x-vercel-protection-bypass"] = BYPASS_TOKEN

    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=10) as resp:
            latency_ms = round((time.time() - t0) * 1000)
            status = resp.status
            body = resp.read().decode("utf-8")
            data = json.loads(body)

            if status != 200:
                return False, f"/api/ready returned HTTP {status} (expected 200)"

            if data.get("ready") is not True:
                return False, f"/api/ready returned ready={data.get('ready')} (expected true)"

            if READY_TOKEN:
                checks = data.get("checks", {})
                missing_env = data.get("missingEnv", [])
                for sub, st in checks.items():
                    if st != "ok":
                        return False, f"Subsystem {sub} reported '{st}' (expected 'ok')"
                if missing_env:
                    return False, f"missingEnv is not empty: {missing_env}"

            commit_sha = data.get("commitSha", "unknown")
            return True, f"/api/ready healthy in {latency_ms}ms (SHA: {commit_sha})"

    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        return False, f"/api/ready HTTP error {e.code}: {body}"
    except Exception as e:
        return False, f"/api/ready exception: {e}"

def probe_ready() -> bool:
    url = f"{BASE_URL}/api/ready"
    log(f"Probe 1: Testing readiness gate at {url}...")
    success, msg = execute_ready_probe()
    if success:
        log(f"[PASS] {msg}")
        return True

    # Retry once after 5s to absorb Neon serverless cold starts
    log(f"[WARN] First probe failed: {msg}. Retrying in 5s to absorb Neon serverless cold start...")
    time.sleep(5)
    retry_success, retry_msg = execute_ready_probe()
    if retry_success:
        log(f"[PASS] {retry_msg} (recovered after 5s cold start retry)")
        return True
    else:
        log(f"[FAIL] Probe 1 retry failed: {retry_msg}")
        return False

def probe_pos_sell_auth() -> bool:
    url = f"{BASE_URL}/api/pos/sell"
    log(f"Probe 2: Testing unauthenticated POS sell at {url} (body: {{}})...")
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "PharmaTree-UptimeMonitor/1.0",
    }
    if BYPASS_TOKEN:
        headers["x-vercel-protection-bypass"] = BYPASS_TOKEN

    payload = b"{}"
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")

    try:
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=10) as resp:
            latency_ms = round((time.time() - t0) * 1000)
            log(f"[FAIL] Expected HTTP 401 on unauthenticated sell, got HTTP {resp.status} in {latency_ms}ms")
            return False

    except urllib.error.HTTPError as e:
        latency_ms = round((time.time() - t0) * 1000)
        body = e.read().decode("utf-8", errors="replace")

        if e.code == 401:
            try:
                err_data = json.loads(body)
                err_code = err_data.get("error", "")
            except Exception:
                err_code = ""

            if err_code == "MISSING_TENANT_KEY" or "MISSING_TENANT_KEY" in body:
                log(f"[PASS] /api/pos/sell correctly returned HTTP 401 UNAUTHORIZED (MISSING_TENANT_KEY) in {latency_ms}ms")
            else:
                log(f"[PASS] /api/pos/sell correctly returned HTTP 401 UNAUTHORIZED in {latency_ms}ms (body: {body})")
            return True
        elif e.code in (500, 503):
            log(f"[CRITICAL ALERT] /api/pos/sell returned HTTP {e.code}: Fail-closed POS outage! Body: {body}")
            return False
        else:
            log(f"[FAIL] /api/pos/sell returned unexpected HTTP {e.code}: {body}")
            return False
    except Exception as e:
        log(f"[FAIL] /api/pos/sell exception: {e}")
        return False

def main():
    log(f"Starting PharmaTree Uptime & Security Probe Suite for {BASE_URL}...")
    p1 = probe_ready()
    p2 = probe_pos_sell_auth()

    if p1 and p2:
        log("ALL PROBES PASSED: Production is healthy, fail-closed rate limits active, and auth guards functional.")
        sys.exit(0)
    else:
        log("PROBE SUITE FAILED: Detected production health or security degradation.")
        sys.exit(1)

if __name__ == "__main__":
    main()
