#!/usr/bin/env bash
# ==============================================================================
# PharmaTree Production Smoke Verification Script
# Probes the 5 essential production endpoints for security, integrity, and privacy:
#   1. /api/health     - HTTP 200 & zero unauthenticated diagnostic leakage
#   2. /api/ready      - Public readiness status & commitSha exposure
#   3. /api/units      - Packaging serial masking ([PROTECTED] or omitted)
#   4. /api/pos/sell   - Unauthenticated POST rejected with HTTP 401 UNAUTHORIZED
#   5. /api/pos/verify - Nonexistent unit returns uniform HTTP 404 UNIT_NOT_FOUND
#
# Usage:
#   scripts/smoke-prod.sh [BASE_URL] [READY_TOKEN]
#   BASE_URL defaults to http://localhost:3000
# ==============================================================================

set -euo pipefail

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
echo -e "Timestamp:       $(date -u +"%Y-%m-%dT%H:%M:%SZ")\n"

CURL_EXTRA_ARGS=()
if [ -n "${VERCEL_PROTECTION_BYPASS:-}" ]; then
  CURL_EXTRA_ARGS+=("-H" "x-vercel-protection-bypass: ${VERCEL_PROTECTION_BYPASS}")
fi

run_curl() {
  if [ ${#CURL_EXTRA_ARGS[@]} -gt 0 ]; then
    curl -s -i "${CURL_EXTRA_ARGS[@]}" "$@" || true
  else
    curl -s -i "$@" || true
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
# Check 2: /api/ready (Readiness Gate & Commit SHA Exposure)
# ------------------------------------------------------------------------------
log_info "2/5 Probing /api/ready (Readiness Gate & Commit SHA Exposure)..."
READY_RAW=$(run_curl "${BASE_URL}/api/ready")

if [ -z "${READY_RAW}" ]; then
  log_fail "Could not connect to ${BASE_URL}/api/ready"
else
  READY_CHECK=$(echo "${READY_RAW}" | python3 -c '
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
    checks = data.get("checks", {})
    if checks.get("redis") != "ok":
        print(f"FAIL: checks.redis is \"{checks.get('redis')}\" (expected \"ok\")")
        sys.exit(1)
    if checks.get("env") != "ok":
        print(f"FAIL: checks.env is \"{checks.get('env')}\" (expected \"ok\")")
        sys.exit(1)
    commit_sha = data.get("commitSha")
    if not commit_sha or not isinstance(commit_sha, str):
        print("FAIL: commitSha missing or not string in /api/ready response body")
        sys.exit(1)
    if "details" in data:
        print("FAIL: unauthenticated details leakage in /api/ready")
        sys.exit(1)
    if "missingEnv" in data or "placeholderEnv" in data:
        print("FAIL: unauthenticated missingEnv/placeholderEnv leakage in /api/ready")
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

    pending = data.get("pendingMigrations", [])
    pending_str = ",".join(pending) if isinstance(pending, list) else ""
    print(f"OK:{status_code}:{commit_sha}:{deploy_sha_hdr or commit_sha}:{pending_str}")
except Exception as e:
    print(f"FAIL: invalid JSON in /api/ready: {e}")
    sys.exit(1)
' "${EXPECTED_SHA}" 2>&1 || true)

  if [[ "${READY_CHECK}" == OK:* ]]; then
    IFS=':' read -r _ R_STATUS R_SHA R_HDR R_PENDING <<< "${READY_CHECK}"
    if [ -n "${R_PENDING}" ]; then
      log_pass "/api/ready returned HTTP ${R_STATUS} (ready: boolean, commitSha: ${R_SHA}, header: ${R_HDR}, pendingMigrations: [${R_PENDING}])"
    else
      log_pass "/api/ready returned HTTP ${R_STATUS} (ready: boolean, commitSha: ${R_SHA}, header: ${R_HDR})"
    fi
  else
    log_fail "/api/ready failed validation: ${READY_CHECK}"
  fi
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
# Summary & Exit Code
# ------------------------------------------------------------------------------
echo -e "\n${BOLD}${CYAN}--------------------------------------------------------------------${RESET}"
echo -e "Production Smoke Verification Summary:"
echo -e "  Passed: ${GREEN}${PASSED_COUNT}/5${RESET}"
echo -e "  Failed: ${RED}${FAILED_COUNT}/5${RESET}"
echo -e "${BOLD}${CYAN}--------------------------------------------------------------------${RESET}"

if [ "${FAILED_COUNT}" -eq 0 ]; then
  echo -e "${GREEN}${BOLD}✓ ALL 5 PRODUCTION SMOKE CHECKS PASSED SUCCESSFULLY.${RESET}\n"
  exit 0
else
  echo -e "${RED}${BOLD}✗ SMOKE VERIFICATION FAILED WITH ${FAILED_COUNT} ERROR(S).${RESET}\n"
  exit 1
fi
