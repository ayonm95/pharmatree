#!/usr/bin/env bash
# ==============================================================================
# PharmaTree Production Smoke Verification Script
# Probes the essential production endpoints for security, integrity, and privacy:
#   1. /api/health         - HTTP 200 & zero unauthenticated diagnostic leakage
#   2. /api/ready          - Public readiness status & commitSha exposure (+ optional Stage B)
#   3. /api/units          - Packaging serial masking ([PROTECTED] or omitted)
#   4. /api/pos/sell       - Unauthenticated POST rejected with HTTP 401 MISSING_TENANT_KEY
#   5. /api/pos/verify     - Nonexistent unit returns uniform HTTP 404 UNIT_NOT_FOUND
#
# When CONTRACT_VERSION=v3, INCLUDE_V3=true, or --include-v3 is set, also probes:
#   6. /api/v3/boxes/0xdeadbeef - Uniform HTTP 404 BOX_NOT_FOUND (no member leakage)
#   7. /api/v3/pos/sell         - Unauthenticated POST {} -> HTTP 401 MISSING_TENANT_KEY
#   8. /api/v3/pos/verify       - Nonexistent unit -> uniform HTTP 404 UNIT_NOT_FOUND
#
# Usage:
#   scripts/smoke-prod.sh [BASE_URL] [READY_TOKEN] [EXPECTED_SHA] [--include-v3]
#   BASE_URL defaults to http://localhost:3000
# ==============================================================================

set -euo pipefail

export NO_PROXY="${NO_PROXY:-127.0.0.1,localhost}"
export no_proxy="${no_proxy:-127.0.0.1,localhost}"

BOLD="\033[1m"
GREEN="\033[32m"
RED="\033[31m"
YELLOW="\033[33m"
BLUE="\033[34m"
CYAN="\033[36m"
RESET="\033[0m"

BASE_URL="${1:-http://localhost:3000}"
BASE_URL="${BASE_URL%/}"
READY_TOKEN="${2:-${READY_TOKEN:-}}"
EXPECTED_SHA="${3:-${EXPECTED_SHA:-}}"
INCLUDE_V3="${INCLUDE_V3:-false}"
if [ "${CONTRACT_VERSION:-}" = "v3" ]; then
  INCLUDE_V3="true"
fi
for arg in "$@"; do
  if [ "$arg" = "--include-v3" ]; then
    INCLUDE_V3="true"
  fi
done
if [ "${READY_TOKEN}" = "--include-v3" ]; then
  READY_TOKEN=""
fi
if [ "${EXPECTED_SHA}" = "--include-v3" ]; then
  EXPECTED_SHA=""
fi

PASSED_COUNT=0
FAILED_COUNT=0

log_info() {
  echo -e "${BLUE}[INFO]${RESET} $1"
}

log_pass() {
  echo -e "${GREEN}[PASS]${RESET} $1"
  PASSED_COUNT=$((PASSED_COUNT + 1))
}

log_fail() {
  echo -e "${RED}[FAIL]${RESET} $1"
  FAILED_COUNT=$((FAILED_COUNT + 1))
}

echo -e "${BOLD}${CYAN}====================================================================${RESET}"
echo -e "${BOLD}${CYAN}          PharmaTree Production Smoke Verification Probe            ${RESET}"
echo -e "${BOLD}${CYAN}====================================================================${RESET}"
echo -e "Target Base URL: ${BOLD}${BASE_URL}${RESET}"
if [ -n "${READY_TOKEN}" ]; then
  echo -e "Ready Token:     ${BOLD}[CONFIGURED]${RESET}"
else
  echo -e "Ready Token:     ${YELLOW}[NOT PROVIDED] (testing unauthenticated paths)${RESET}"
fi
if [ -n "${EXPECTED_SHA}" ]; then
  echo -e "Expected SHA:    ${BOLD}${EXPECTED_SHA}${RESET}"
fi
echo -e "Include v3:      ${BOLD}${INCLUDE_V3}${RESET}"
echo -e "Timestamp:       $(date -u +"%Y-%m-%dT%H:%M:%SZ")\n"

CURL_EXTRA_ARGS=()
if [ -n "${VERCEL_PROTECTION_BYPASS:-}" ]; then
  CURL_EXTRA_ARGS+=("-H" "x-vercel-protection-bypass: ${VERCEL_PROTECTION_BYPASS}")
fi

run_curl() {
  if [ ${#CURL_EXTRA_ARGS[@]} -gt 0 ]; then
    curl -s -S -i --noproxy '127.0.0.1,localhost' --max-time 20 "${CURL_EXTRA_ARGS[@]}" "$@" || true
  else
    curl -s -S -i --noproxy '127.0.0.1,localhost' --max-time 20 "$@" || true
  fi
}

# ------------------------------------------------------------------------------
# Check 1: /api/health (Sanitized Health Status & Zero Diagnostic Leakage)
# ------------------------------------------------------------------------------
log_info "1/5 Probing /api/health (HTTP 200 & Zero Diagnostic Leakage)..."
HEALTH_RAW=$(run_curl "${BASE_URL}/api/health")

if [ -z "${HEALTH_RAW}" ]; then
  log_fail "Could not connect to ${BASE_URL}/api/health"
else
  HEALTH_CHECK=$(echo "${HEALTH_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
if not raw.strip():
    print("FAIL: empty response from server")
    sys.exit(1)
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""

if status_code != "200":
    print(f"FAIL: HTTP {status_code} (expected 200)")
    sys.exit(1)

try:
    data = json.loads(body)
    if "status" not in data and "checks" not in data:
        print("FAIL: missing status or checks in body")
        sys.exit(1)
    if "diagnostics" in data:
        print("FAIL: unauthenticated diagnostics leakage detected")
        sys.exit(1)
    if "relayerAddress" in data or "relayerBalance" in data:
        print("FAIL: relayer balance/address leaked")
        sys.exit(1)
    print("OK")
except Exception as e:
    print(f"FAIL: invalid JSON in response: {e}")
    sys.exit(1)
' 2>&1 || true)

  if [ "${HEALTH_CHECK}" = "OK" ]; then
    log_pass "/api/health returned HTTP 200 with zero unauthenticated diagnostic leakage"
  else
    log_fail "/api/health check failed: ${HEALTH_CHECK}"
  fi
fi

# ------------------------------------------------------------------------------
# Check 2: /api/ready (Readiness Gate & Diagnostic Isolation)
# ------------------------------------------------------------------------------
log_info "2/5 Probing /api/ready (Readiness Gate & Diagnostic Isolation)..."

# Stage A: Public unauthenticated probe (asserts boolean status and zero telemetry leakage)
READY_RAW_PUB=$(run_curl "${BASE_URL}/api/ready")

if [ -z "${READY_RAW_PUB}" ]; then
  log_fail "Stage A: Could not connect to ${BASE_URL}/api/ready"
else
  STAGE_A_CHECK=$(echo "${READY_RAW_PUB}" | python3 -c '
import sys, json
raw = sys.stdin.read()
expected_sha = sys.argv[1].strip() if len(sys.argv) > 1 else ""
if not raw.strip():
    print("FAIL: empty response from server")
    sys.exit(1)
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""

deploy_sha_hdr = None
for line in header_lines:
    if line.lower().startswith("x-deployment-sha:"):
        deploy_sha_hdr = line.split(":", 1)[1].strip()

if status_code != "200":
    print(f"FAIL: HTTP {status_code} (expected 200 OK with ready: true)")
    sys.exit(1)

try:
    data = json.loads(body)
    ready = data.get("ready")
    if ready is not True:
        print(f"FAIL: ready field is {ready} (expected true)")
        sys.exit(1)
    status_val = data.get("status")
    if status_val != "ready":
        print(f"FAIL: status field is \"{status_val}\" (expected \"ready\")")
        sys.exit(1)
    commit_sha = data.get("commitSha")
    if not commit_sha or not isinstance(commit_sha, str):
        print("FAIL: commitSha missing or not string in /api/ready response body")
        sys.exit(1)
    if "checks" in data:
        print("FAIL: unauthenticated telemetry leakage (checks map exposed)")
        sys.exit(1)
    if "pendingMigrations" in data:
        print("FAIL: unauthenticated telemetry leakage (pendingMigrations exposed)")
        sys.exit(1)
    if "details" in data:
        print("FAIL: unauthenticated telemetry leakage (details exposed)")
        sys.exit(1)
    if "missingEnv" in data or "placeholderEnv" in data:
        print("FAIL: unauthenticated telemetry leakage (missingEnv/placeholderEnv exposed)")
        sys.exit(1)

    if expected_sha:
        def match_sha(target, exp):
            if not target: return False
            t, e = target.lower().strip(), exp.lower().strip()
            return t == e or t.startswith(e) or e.startswith(t)

        if not match_sha(commit_sha, expected_sha):
            print(f"FAIL: commitSha ({commit_sha}) does not match expected ({expected_sha})")
            sys.exit(1)
        if not deploy_sha_hdr or not match_sha(deploy_sha_hdr, expected_sha):
            print(f"FAIL: x-deployment-sha header ({deploy_sha_hdr}) does not match expected ({expected_sha})")
            sys.exit(1)

    print(f"OK:{status_code}:{commit_sha}:{deploy_sha_hdr or commit_sha}")
except Exception as e:
    print(f"FAIL: invalid JSON in Stage A /api/ready: {e}")
    sys.exit(1)
' "${EXPECTED_SHA}" 2>&1 || true)

  if [[ "${STAGE_A_CHECK}" == OK:* ]]; then
    IFS=':' read -r _ R_STATUS R_SHA R_HDR <<< "${STAGE_A_CHECK}"
    log_pass "Stage A (Public Gate): /api/ready returned HTTP ${R_STATUS} (ready: true, commitSha: ${R_SHA}, zero telemetry leakage)"
  else
    log_fail "Stage A (Public Gate) failed validation: ${STAGE_A_CHECK}"
  fi
fi

# Stage B: Authenticated probe with READY_TOKEN (asserts deep subsystem health & zero missingEnv)
if [ -n "${READY_TOKEN}" ]; then
  READY_RAW_AUTH=$(run_curl -H "x-ready-token: ${READY_TOKEN}" "${BASE_URL}/api/ready")

  if [ -z "${READY_RAW_AUTH}" ]; then
    log_fail "Stage B: Could not connect to ${BASE_URL}/api/ready with auth token"
  else
    STAGE_B_CHECK=$(echo "${READY_RAW_AUTH}" | python3 -c '
import sys, json
raw = sys.stdin.read()
expected_sha = sys.argv[1].strip() if len(sys.argv) > 1 else ""
if not raw.strip():
    print("FAIL: empty response from server")
    sys.exit(1)
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""

if status_code != "200":
    print(f"FAIL: HTTP {status_code} (expected 200 OK)")
    sys.exit(1)

try:
    data = json.loads(body)
    if data.get("ready") is not True:
        print(f"FAIL: ready field is {data.get(\"ready\")} (expected true)")
        sys.exit(1)

    checks = data.get("checks")
    if not isinstance(checks, dict):
        print(f"FAIL: checks is missing or not a dict ({type(checks)})")
        sys.exit(1)

    required_subsystems = ["rpc", "database", "redis", "relayer", "env"]
    for sub in required_subsystems:
        val = checks.get(sub)
        if val != "ok":
            print(f"FAIL: checks.{sub} is \"{val}\" (expected \"ok\")")
            sys.exit(1)

    missing_env = data.get("missingEnv")
    if missing_env != []:
        print(f"FAIL: missingEnv is {missing_env} (expected [])")
        sys.exit(1)

    placeholder_env = data.get("placeholderEnv")
    if placeholder_env != []:
        print(f"FAIL: placeholderEnv is {placeholder_env} (expected [])")
        sys.exit(1)

    pending_migrations = data.get("pendingMigrations")
    if pending_migrations != []:
        print(f"FAIL: pendingMigrations is {pending_migrations} (expected [])")
        sys.exit(1)

    details = data.get("details")
    if not isinstance(details, dict):
        print(f"FAIL: details missing or not a dict ({type(details)})")
        sys.exit(1)

    commit_sha = data.get("commitSha", "unknown")
    print(f"OK:{status_code}:{commit_sha}:{len(checks)}")
except Exception as e:
    print(f"FAIL: invalid JSON in Stage B /api/ready: {e}")
    sys.exit(1)
' "${EXPECTED_SHA}" 2>&1 || true)

    if [[ "${STAGE_B_CHECK}" == OK:* ]]; then
      IFS=':' read -r _ R_STATUS R_SHA R_CHECK_COUNT <<< "${STAGE_B_CHECK}"
      log_pass "Stage B (Authenticated Gate): /api/ready verified (ready: true, all ${R_CHECK_COUNT} checks: ok, missingEnv: [], commitSha: ${R_SHA})"
    else
      log_fail "Stage B (Authenticated Gate) failed validation: ${STAGE_B_CHECK}"
    fi
  fi
else
  log_info "Stage B skipped: READY_TOKEN not provided (pass as second argument or READY_TOKEN env)"
fi

# ------------------------------------------------------------------------------
# Check 3: /api/units (Packaging Serial Masking)
# ------------------------------------------------------------------------------
log_info "3/5 Probing /api/units (Packaging Serial Masking)..."
UNITS_RAW=$(run_curl "${BASE_URL}/api/units?limit=50")

if [ -z "${UNITS_RAW}" ]; then
  log_fail "Could not connect to ${BASE_URL}/api/units"
else
  UNITS_CHECK=$(echo "${UNITS_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
if not raw.strip():
    print("FAIL: empty response from server")
    sys.exit(1)
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""

if status_code != "200":
    print(f"FAIL: HTTP {status_code} (expected 200)")
    sys.exit(1)

try:
    data = json.loads(body)
    units = data.get("units", [])
    if not isinstance(units, list):
        print("FAIL: units field is not a list")
        sys.exit(1)
    for u in units:
        serial = u.get("serial")
        if serial is not None:
            if str(serial) != "[PROTECTED]":
                print(f"FAIL: unmasked serial detected: {serial} (strictly expected [PROTECTED] or omitted)")
                sys.exit(1)
    print(f"OK:{len(units)}")
except Exception as e:
    print(f"FAIL: invalid JSON in /api/units: {e}")
    sys.exit(1)
' 2>&1 || true)

  if [[ "${UNITS_CHECK}" == OK:* ]]; then
    UNIT_COUNT="${UNITS_CHECK#OK:}"
    log_pass "/api/units returned HTTP 200 with masked/omitted packaging serials across ${UNIT_COUNT} unit(s)"
  else
    log_fail "/api/units failed serial masking validation: ${UNITS_CHECK}"
  fi
fi

# ------------------------------------------------------------------------------
# Check 4: /api/pos/sell (Unauthenticated Request Fail-Closed 401)
# ------------------------------------------------------------------------------
log_info "4/5 Probing /api/pos/sell (Unauthenticated POST -> 401 UNAUTHORIZED)..."
SELL_RAW=$(run_curl -X POST \
  -H "Content-Type: application/json" \
  -d '{"unitId": 1, "recipient": "0x1111111111111111111111111111111111111111"}' \
  "${BASE_URL}/api/pos/sell")

if [ -z "${SELL_RAW}" ]; then
  log_fail "Could not connect to ${BASE_URL}/api/pos/sell"
else
  SELL_CHECK=$(echo "${SELL_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
if not raw.strip():
    print("FAIL: empty response from server")
    sys.exit(1)
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""

if status_code == "401":
    try:
        data = json.loads(body)
        err = str(data.get("error", ""))
        success = data.get("success")
        if success is not False:
            print(f"FAIL: success field is {success} (expected false)")
            sys.exit(1)
        if err != "MISSING_TENANT_KEY":
            print(f"FAIL: expected error \"MISSING_TENANT_KEY\", got: \"{err}\"")
            sys.exit(1)
        print("OK:HTTP 401 UNAUTHORIZED (MISSING_TENANT_KEY)")
    except Exception as e:
        print(f"FAIL: invalid JSON in /api/pos/sell: {e}")
        sys.exit(1)
elif status_code == "503":
    try:
        data = json.loads(body)
        err = str(data.get("error", ""))
        msg = str(data.get("message", ""))
        print(f"FAIL: Server returned HTTP 503 ({err}: {msg}). Upstash Redis is unconfigured in Vercel or rate limiter failed closed.")
    except Exception:
        print("FAIL: Server returned HTTP 503 Service Unavailable. Upstash Redis is unconfigured in Vercel or rate limiter failed closed.")
    sys.exit(1)
else:
    print(f"FAIL: HTTP {status_code} (strictly expected 401 UNAUTHORIZED with error \"MISSING_TENANT_KEY\")")
    sys.exit(1)
' 2>&1 || true)

  if [[ "${SELL_CHECK}" == OK:* ]]; then
    log_pass "/api/pos/sell correctly rejected unauthenticated request with ${SELL_CHECK#OK:}"
  else
    log_fail "/api/pos/sell check failed: ${SELL_CHECK}"
  fi
fi

# ------------------------------------------------------------------------------
# Check 5: /api/pos/verify (Nonexistent Unit Uniform 404 UNIT_NOT_FOUND)
# ------------------------------------------------------------------------------
log_info "5/5 Probing /api/pos/verify (Nonexistent Unit Uniform 404 UNIT_NOT_FOUND)..."
VERIFY_RAW=$(run_curl -X POST \
  -H "Content-Type: application/json" \
  -H "x-tenant-key: test-tenant-key-probe" \
  -d '{"unitId": 999999999, "serial": "NONEXISTENT_SERIAL_CANARY_PROBE_99999"}' \
  "${BASE_URL}/api/pos/verify")

if [ -z "${VERIFY_RAW}" ]; then
  log_fail "Could not connect to ${BASE_URL}/api/pos/verify"
else
  VERIFY_CHECK=$(echo "${VERIFY_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
if not raw.strip():
    print("FAIL: empty response from server")
    sys.exit(1)
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""

if status_code != "404":
    print(f"FAIL: HTTP {status_code} (expected 404)")
    sys.exit(1)

try:
    data = json.loads(body)
    authentic = data.get("authentic")
    reason = data.get("reason")
    if authentic is not False:
        print(f"FAIL: authentic should be false, got {authentic}")
        sys.exit(1)
    if reason != "UNIT_NOT_FOUND":
        print(f"FAIL: reason should be UNIT_NOT_FOUND, got {reason}")
        sys.exit(1)
    print("OK")
except Exception as e:
    print(f"FAIL: invalid JSON in /api/pos/verify: {e}")
    sys.exit(1)
' 2>&1 || true)

  if [ "${VERIFY_CHECK}" = "OK" ]; then
    log_pass "/api/pos/verify returned uniform HTTP 404 UNIT_NOT_FOUND for nonexistent unit"
  else
    log_fail "/api/pos/verify failed validation: ${VERIFY_CHECK}"
  fi
fi

# ------------------------------------------------------------------------------
# Optional v3 Probes (enabled when CONTRACT_VERSION=v3, INCLUDE_V3=true, or --include-v3)
# ------------------------------------------------------------------------------
V3_CHECKS=0
if [ "${INCLUDE_V3}" = "true" ]; then
  V3_CHECKS=3

  # Check 6: /api/v3/boxes/0xdeadbeef (Uniform 404 BOX_NOT_FOUND)
  log_info "v3 1/3 Probing /api/v3/boxes/0xdeadbeef (Uniform 404 BOX_NOT_FOUND)..."
  V3_BOX_RAW=$(run_curl "${BASE_URL}/api/v3/boxes/0xdeadbeef")
  if [ -z "${V3_BOX_RAW}" ]; then
    log_fail "Could not connect to ${BASE_URL}/api/v3/boxes/0xdeadbeef"
  else
    V3_BOX_CHECK=$(echo "${V3_BOX_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""
if status_code != "404":
    print(f"FAIL: HTTP {status_code} (expected 404)")
    sys.exit(1)
try:
    data = json.loads(body)
    if data.get("error") != "BOX_NOT_FOUND":
        print(f"FAIL: expected BOX_NOT_FOUND, got {data.get(\"error\")}")
        sys.exit(1)
    if "box_members" in body or "unitHashes" in body:
        print("FAIL: unexpected member leakage")
        sys.exit(1)
    print("OK")
except Exception as e:
    print(f"FAIL: invalid JSON in /api/v3/boxes/0xdeadbeef: {e}")
    sys.exit(1)
' 2>&1 || true)
    if [ "${V3_BOX_CHECK}" = "OK" ]; then
      log_pass "/api/v3/boxes/0xdeadbeef returned uniform HTTP 404 BOX_NOT_FOUND"
    else
      log_fail "/api/v3/boxes/0xdeadbeef check failed: ${V3_BOX_CHECK}"
    fi
  fi

  # Check 7: /api/v3/pos/sell {} (Unauthenticated Request Fail-Closed 401 MISSING_TENANT_KEY)
  log_info "v3 2/3 Probing /api/v3/pos/sell (Unauthenticated POST {} -> 401 MISSING_TENANT_KEY)..."
  V3_SELL_RAW=$(run_curl -X POST \
    -H "Content-Type: application/json" \
    -d '{}' \
    "${BASE_URL}/api/v3/pos/sell")
  if [ -z "${V3_SELL_RAW}" ]; then
    log_fail "Could not connect to ${BASE_URL}/api/v3/pos/sell"
  else
    V3_SELL_CHECK=$(echo "${V3_SELL_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""
if status_code != "401":
    print(f"FAIL: HTTP {status_code} (expected 401)")
    sys.exit(1)
try:
    data = json.loads(body)
    if data.get("success") is not False or data.get("error") != "MISSING_TENANT_KEY":
        print(f"FAIL: unexpected payload {data}")
        sys.exit(1)
    print("OK")
except Exception as e:
    print(f"FAIL: invalid JSON in /api/v3/pos/sell: {e}")
    sys.exit(1)
' 2>&1 || true)
    if [ "${V3_SELL_CHECK}" = "OK" ]; then
      log_pass "/api/v3/pos/sell correctly rejected unauthenticated request with HTTP 401 MISSING_TENANT_KEY"
    else
      log_fail "/api/v3/pos/sell check failed: ${V3_SELL_CHECK}"
    fi
  fi

  # Check 8: /api/v3/pos/verify (Nonexistent Unit Uniform 404 UNIT_NOT_FOUND)
  log_info "v3 3/3 Probing /api/v3/pos/verify (Nonexistent Unit Uniform 404 UNIT_NOT_FOUND)..."
  V3_VERIFY_RAW=$(run_curl -X POST \
    -H "Content-Type: application/json" \
    -H "x-tenant-key: test-tenant-key-probe" \
    -d '{"gtin": "00300123456785", "lot": "NONEXISTENT-LOT", "serial": "NONEXISTENT_V3_PROBE_999"}' \
    "${BASE_URL}/api/v3/pos/verify")
  if [ -z "${V3_VERIFY_RAW}" ]; then
    log_fail "Could not connect to ${BASE_URL}/api/v3/pos/verify"
  else
    V3_VERIFY_CHECK=$(echo "${V3_VERIFY_RAW}" | python3 -c '
import sys, json
raw = sys.stdin.read()
parts = raw.split("\r\n\r\n", 1) if "\r\n\r\n" in raw else raw.split("\n\n", 1)
header_lines = parts[0].splitlines()
status_line = header_lines[0] if header_lines else ""
status_code = status_line.split()[1] if len(status_line.split()) > 1 else "0"
body = parts[1] if len(parts) > 1 else ""
if status_code != "404":
    print(f"FAIL: HTTP {status_code} (expected 404)")
    sys.exit(1)
try:
    data = json.loads(body)
    if data.get("authentic") is not False or data.get("reason") != "UNIT_NOT_FOUND":
        print(f"FAIL: unexpected payload {data}")
        sys.exit(1)
    print("OK")
except Exception as e:
    print(f"FAIL: invalid JSON in /api/v3/pos/verify: {e}")
    sys.exit(1)
' 2>&1 || true)
    if [ "${V3_VERIFY_CHECK}" = "OK" ]; then
      log_pass "/api/v3/pos/verify returned uniform HTTP 404 UNIT_NOT_FOUND for nonexistent unit"
    else
      log_fail "/api/v3/pos/verify check failed: ${V3_VERIFY_CHECK}"
    fi
  fi
fi

# ------------------------------------------------------------------------------
# Summary & Exit Code
# ------------------------------------------------------------------------------
TOTAL_CHECKS=$((5 + V3_CHECKS))
if [ -n "${READY_TOKEN}" ]; then
  TOTAL_CHECKS=$((TOTAL_CHECKS + 1))
fi

echo -e "\n${BOLD}${CYAN}--------------------------------------------------------------------${RESET}"
echo -e "Production Smoke Verification Summary:"
echo -e "  Passed: ${GREEN}${PASSED_COUNT}/${TOTAL_CHECKS}${RESET}"
echo -e "  Failed: ${RED}${FAILED_COUNT}/${TOTAL_CHECKS}${RESET}"
echo -e "${BOLD}${CYAN}--------------------------------------------------------------------${RESET}"

if [ "${FAILED_COUNT}" -eq 0 ] && [ "${PASSED_COUNT}" -ge "${TOTAL_CHECKS}" ]; then
  echo -e "${GREEN}${BOLD}✓ ALL ${TOTAL_CHECKS} PRODUCTION SMOKE CHECKS PASSED SUCCESSFULLY.${RESET}\n"
  exit 0
else
  echo -e "${RED}${BOLD}✗ SMOKE VERIFICATION FAILED WITH ${FAILED_COUNT} ERROR(S).${RESET}\n"
  exit 1
fi
