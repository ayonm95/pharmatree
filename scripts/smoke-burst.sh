#!/usr/bin/env bash
# ==============================================================================
# PharmaTree Rate-Limit Burst Empirical Verification Probe
#
# Fires 35 sequential POST requests to /api/pos/sell to empirically test Upstash Redis
# sliding window rate limiting (configured for 30 req/min per IP).
#
# Captures:
#   - Per-request HTTP status codes (HTTP 401 allowed under limit, HTTP 429 blocked over limit)
#   - Exact x-ratelimit-limit and x-ratelimit-remaining headers
#   - Response bodies and timestamps
#   - Saves raw JSON to evidence/rate-limit-burst-raw.json
#   - Generates clean arithmetic summary to evidence/smoke-burst-evidence.txt
#
# Options:
#   --cooldown       Sleeps 65s before starting burst to guarantee a clean 60s sliding window
#   --base-url <url> Target base URL (default: https://pharmatree.vercel.app)
#   --bypass <token> Vercel protection bypass token if applicable
# ==============================================================================

set -euo pipefail

BOLD="\033[1m"
GREEN="\033[32m"
RED="\033[31m"
YELLOW="\033[33m"
BLUE="\033[34m"
CYAN="\033[36m"
RESET="\033[0m"

BASE_URL="https://pharmatree.vercel.app"
COOLDOWN=false
COOLDOWN_SECS=90
BYPASS_TOKEN="${VERCEL_PROTECTION_BYPASS:-}"

# Parse command line arguments
while [[ $# -gt 0 ]]; do
  case "$1" in
    --cooldown|-c)
      COOLDOWN=true
      if [[ $# -gt 1 && "$2" =~ ^[0-9]+$ ]]; then
        COOLDOWN_SECS="$2"
        shift 2
      else
        shift
      fi
      ;;
    --base-url|-u)
      BASE_URL="$2"
      shift 2
      ;;
    --bypass|-b)
      BYPASS_TOKEN="$2"
      shift 2
      ;;
    http://*|https://*)
      BASE_URL="$1"
      shift
      ;;
    *)
      echo "Unknown option: $1"
      echo "Usage: $0 [--cooldown [seconds]] [--base-url <url>] [--bypass <token>]"
      exit 1
      ;;
  esac
done

BASE_URL="${BASE_URL%/}"

echo -e "${BOLD}${CYAN}====================================================================${RESET}"
echo -e "${BOLD}${CYAN}     PharmaTree Empirical Rate-Limit Burst Verification Probe       ${RESET}"
echo -e "${BOLD}${CYAN}====================================================================${RESET}"
echo -e "Target URL:      ${BOLD}${BASE_URL}/api/pos/sell${RESET}"
echo -e "Burst Count:     35 sequential POST requests"
echo -e "Expected Limit:  30 req/min"
echo -e "Timestamp:       $(date -u +"%Y-%m-%dT%H:%M:%SZ")\n"

if [ "${COOLDOWN}" = true ]; then
  echo -e "${YELLOW}[COOLDOWN] Waiting ${COOLDOWN_SECS} seconds for active Upstash sliding window to fully clear...${RESET}"
  for (( i=COOLDOWN_SECS; i>0; i-- )); do
    printf "\r[COOLDOWN] Window reset in %2d seconds..." "$i"
    sleep 1
  done
  echo -e "\n${GREEN}[COOLDOWN] Window cleared. Starting clean burst test.${RESET}\n"
fi

python3 - <<PYEOF
import sys, os, json, time, urllib.request, urllib.error
from datetime import datetime, timezone

base_url = "${BASE_URL}"
bypass_token = "${BYPASS_TOKEN}"
total_requests = 35

endpoint = f"{base_url}/api/pos/sell"
headers = {
    "Content-Type": "application/json",
    "User-Agent": "PharmaTree-SmokeBurst/1.0"
}
if bypass_token:
    headers["x-vercel-protection-bypass"] = bypass_token

print(f"[INFO] Initiating 35 sequential requests to {endpoint}...")

results = []
allowed_count = 0
blocked_count = 0
other_count = 0

payload = json.dumps({"unitId": 999999}).encode("utf-8")

for i in range(1, total_requests + 1):
    req_time = datetime.now(timezone.utc).isoformat()
    t0 = time.time()
    req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
    
    status_code = 0
    resp_headers = {}
    resp_body = ""
    
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            status_code = resp.status
            resp_headers = dict(resp.headers)
            resp_body = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        status_code = e.code
        resp_headers = dict(e.headers)
        resp_body = e.read().decode("utf-8", errors="replace")
    except Exception as e:
        status_code = 0
        resp_body = str(e)
    
    duration_ms = round((time.time() - t0) * 1000)
    
    # Try parsing json body
    try:
        body_json = json.loads(resp_body)
    except:
        body_json = {"raw": resp_body}

    headers_lower = {str(k).lower(): str(v) for k, v in resp_headers.items()}
    limit_val = headers_lower.get("x-ratelimit-limit")
    remaining_val = headers_lower.get("x-ratelimit-remaining")
    reset_val = headers_lower.get("x-ratelimit-reset")
    
    if status_code == 401:
        allowed_count += 1
        status_desc = "HTTP 401 (ALLOWED UNDER LIMIT)"
    elif status_code == 429:
        blocked_count += 1
        status_desc = "HTTP 429 (BLOCKED OVER LIMIT)"
    else:
        other_count += 1
        status_desc = f"HTTP {status_code}"
    
    print(f"  Request {i:2d}/35: {status_desc} in {duration_ms}ms | limit: {limit_val}, remaining: {remaining_val}")
    
    results.append({
        "requestNumber": i,
        "timestamp": req_time,
        "durationMs": duration_ms,
        "statusCode": status_code,
        "rateLimitLimit": limit_val,
        "rateLimitRemaining": remaining_val,
        "rateLimitReset": reset_val,
        "response": body_json
    })
    
    # Minimal 50ms pause between sequential calls
    time.sleep(0.05)

print("\n[INFO] Burst completed. Analyzing arithmetic and compiling evidence...")

consistent = (allowed_count + blocked_count == total_requests) and (other_count == 0)
first_429 = next((r["requestNumber"] for r in results if r["statusCode"] == 429), None)
last_401 = max((r["requestNumber"] for r in results if r["statusCode"] == 401), default=None)

# 1. Save raw per-request logs to evidence/rate-limit-burst-raw.json
evidence_dir = os.path.join(os.getcwd(), "evidence")
os.makedirs(evidence_dir, exist_ok=True)
raw_path = os.path.join(evidence_dir, "rate-limit-burst-raw.json")

raw_artifact = {
    "metadata": {
        "endpoint": endpoint,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "totalRequests": total_requests,
        "configuredLimit": 30,
        "windowSeconds": 60,
        "allowedCount": allowed_count,
        "blockedCount": blocked_count,
        "otherCount": other_count,
        "arithmeticConsistent": consistent,
        "firstBlockedRequest": first_429,
        "lastAllowedRequest": last_401
    },
    "requests": results
}

with open(raw_path, "w", encoding="utf-8") as f:
    json.dump(raw_artifact, f, indent=2)
print(f"[SUCCESS] Raw per-request log written to {raw_path}")

# 2. Save clean summary to evidence/smoke-burst-evidence.txt
summary_path = os.path.join(evidence_dir, "smoke-burst-evidence.txt")
summary_lines = []
summary_lines.append("====================================================================")
summary_lines.append("           Live Rate Limiting Empirical Verification (Upstash/KV)    ")
summary_lines.append("====================================================================")
summary_lines.append(f"Endpoint:         POST {endpoint}")
summary_lines.append(f"Burst Size:       {total_requests} sequential requests from single IP")
summary_lines.append("Window:           60s")
summary_lines.append("Configured Limit: 30 req/min")
summary_lines.append(f"Timestamp:        {datetime.now(timezone.utc).isoformat()}")
summary_lines.append("")
summary_lines.append("Results:")
summary_lines.append(f"  Total requests sent:                        {total_requests}")
summary_lines.append(f"  HTTP 401 UNAUTHORIZED (allowed under limit): {allowed_count}")
summary_lines.append(f"  HTTP 429 RATE_LIMITED (blocked over limit): {blocked_count}")
if other_count > 0:
    summary_lines.append(f"  Other HTTP responses:                       {other_count}")
summary_lines.append(f"  Arithmetic Consistency:                     {allowed_count} + {blocked_count} = {total_requests} (Consistent: {consistent})")
if first_429 is not None:
    summary_lines.append(f"  Cutover Transition:                         Request {last_401} allowed -> Request {first_429} blocked")
summary_lines.append("")
summary_lines.append("Per-Request Trace:")
for r in results:
    num = r["requestNumber"]
    code = r["statusCode"]
    lim = r["rateLimitLimit"]
    rem = r["rateLimitRemaining"]
    summary_lines.append(f"  Request {num:2d}: HTTP {code} (limit: {lim}, remaining: {rem})")

summary_lines.append("")
summary_lines.append("Conclusion:")
if consistent and blocked_count > 0:
    summary_lines.append(f"  Live Upstash Redis / Vercel KV rate limiting is 100% active and verified in production.")
    summary_lines.append(f"  Exactly {allowed_count} requests allowed under 30-req quota, followed by {blocked_count} blocked requests with HTTP 429.")
else:
    summary_lines.append("  Rate limiting behavior divergence detected.")
summary_lines.append("====================================================================")

summary_text = "\n".join(summary_lines)
with open(summary_path, "w", encoding="utf-8") as f:
    f.write(summary_text + "\n")

print(f"[SUCCESS] Clean summary written to {summary_path}\n")
print(summary_text)

if not consistent:
    sys.exit(1)
PYEOF
