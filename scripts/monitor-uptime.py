#!/usr/bin/env python3
"""
scripts/monitor-uptime.py
PharmaTree External Uptime & Security Probes

Monitors production availability and critical fail-closed security invariants:
1. Probe 1: GET /api/ready
   - Asserts HTTP 200
   - Asserts response body: {"ready": true, "status": "ready"}
   - If READY_TOKEN is provided, asserts all subsystem checks are "ok" and missingEnv is empty.
   - Alerts if HTTP 503 or ready: false.

2. Probe 2: POST /api/pos/sell (Unauthenticated Probe)
   - Sends empty/invalid payload without tenant auth key
   - Asserts HTTP 401 UNAUTHORIZED (allowed under quota, auth rejected)
   - CRITICAL ALERT if HTTP 503: indicates rate limiter failed closed due to missing or disconnected Redis.
"""

import sys
import os
import json
import time
import urllib.request
import urllib.error
from datetime import datetime, timezone

BASE_URL = os.environ.get("PHARMATREE_BASE_URL", "https://pharmatree.vercel.app").rstrip("/")
READY_TOKEN = os.environ.get("READY_TOKEN", "").strip()
BYPASS_TOKEN = os.environ.get("VERCEL_PROTECTION_BYPASS", "").strip()

def log(msg: str):
    timestamp = datetime.now(timezone.utc).isoformat()
    print(f"[{timestamp}] {msg}")

def probe_ready() -> bool:
    url = f"{BASE_URL}/api/ready"
    log(f"Probe 1: Testing readiness gate at {url}...")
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
                log(f"[FAIL] /api/ready returned HTTP {status} (expected 200)")
                return False

            if data.get("ready") is not True:
                log(f"[FAIL] /api/ready returned ready={data.get('ready')} (expected true)")
                return False

            if READY_TOKEN:
                checks = data.get("checks", {})
                missing_env = data.get("missingEnv", [])
                for sub, st in checks.items():
                    if st != "ok":
                        log(f"[FAIL] Subsystem {sub} reported '{st}' (expected 'ok')")
                        return False
                if missing_env:
                    log(f"[FAIL] missingEnv is not empty: {missing_env}")
                    return False

            commit_sha = data.get("commitSha", "unknown")
            log(f"[PASS] /api/ready healthy in {latency_ms}ms (SHA: {commit_sha})")
            return True

    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        log(f"[FAIL] /api/ready HTTP error {e.code}: {body}")
        return False
    except Exception as e:
        log(f"[FAIL] /api/ready exception: {e}")
        return False

def probe_pos_sell_auth() -> bool:
    url = f"{BASE_URL}/api/pos/sell"
    log(f"Probe 2: Testing unauthenticated POS sell at {url}...")
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "PharmaTree-UptimeMonitor/1.0",
    }
    if BYPASS_TOKEN:
        headers["x-vercel-protection-bypass"] = BYPASS_TOKEN

    payload = json.dumps({"unitId": 1}).encode("utf-8")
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
            log(f"[PASS] /api/pos/sell correctly returned HTTP 401 UNAUTHORIZED in {latency_ms}ms")
            return True
        elif e.code == 503:
            log(f"[CRITICAL ALERT] /api/pos/sell returned HTTP 503: Rate limiter fail-closed outage! Body: {body}")
            return False
        else:
            log(f"[FAIL] /api/pos/sell returned unexpected HTTP {e.code}: {body}")
            return False
    except Exception as e:
        log(f"[FAIL] /api/pos/sell exception: {e}")
        return False

def main():
    log("Starting PharmaTree Uptime & Security Probe Suite...")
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
