#!/usr/bin/env bash
# ==============================================================================
# scripts/check-security-negatives.sh
# Runs isolated negative controls in temporary directories (never modifying repo)
# verifying all 4 security gates fail closed on synthetic violations:
#   1. Slither triage gate (`scripts/check-slither-triage.py`)
#   2. Gitleaks secret scanner (`.gitleaks.toml`)
#   3. Semgrep triage gate (`scripts/check-semgrep-triage.py` + `.semgrep-triage.json`)
#   4. Client bundle secret scanner (`scripts/scan-client-bundle.sh`) for SEAL_PEPPER & SIGNER_ENCRYPTION_KEY
# ==============================================================================
set -euo pipefail

export NO_PROXY="${NO_PROXY:-127.0.0.1,localhost}"
export no_proxy="${no_proxy:-127.0.0.1,localhost}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

TMP_ROOT="$(mktemp -d)"
SERVER_PID=""
cleanup() {
  if [ -n "${SERVER_PID}" ]; then
    kill "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  rm -rf "${TMP_ROOT}"
}
trap cleanup EXIT

echo "=== PharmaTree Security Gate Negative Controls ==="

# ------------------------------------------------------------------------------
# 1. Slither Triage Negative Control (synthetic untriaged Medium finding)
# ------------------------------------------------------------------------------
echo "[1/4] Testing Slither triage negative control..."
SLITHER_NEG_REPORT="${TMP_ROOT}/slither-neg.json"
python3 - <<'PY' "${SLITHER_NEG_REPORT}"
import json, sys
report = {
    "success": True,
    "error": None,
    "results": {
        "detectors": [
            {
                "id": "deadbeef" * 8,
                "check": "reentrancy-no-eth",
                "impact": "Medium",
                "confidence": "Medium",
                "description": "Synthetic untriaged Medium finding for negative control verification.\n",
                "elements": [
                    {
                        "type": "function",
                        "name": "receiveBox",
                        "type_specific_fields": {
                            "parent": {"name": "PharmaTreeV3", "type": "contract"}
                        },
                    }
                ],
            }
        ]
    },
}
with open(sys.argv[1], "w") as f:
    json.dump(report, f)
PY

set +e
python3 "${REPO_ROOT}/scripts/check-slither-triage.py" \
  "${SLITHER_NEG_REPORT}" \
  "${REPO_ROOT}/backend/slither-triage.json" >"${TMP_ROOT}/slither.out" 2>&1
SLITHER_EXIT=$?
set -e
if [ "${SLITHER_EXIT}" -eq 0 ]; then
  echo "FAIL: check-slither-triage.py unexpectedly exited 0 on untriaged Medium finding!"
  cat "${TMP_ROOT}/slither.out"
  exit 1
fi
echo "  PASS: check-slither-triage.py rejected untriaged Medium finding (exit ${SLITHER_EXIT})."

# ------------------------------------------------------------------------------
# 2. Gitleaks Negative Control (isolated temp git repo with synthetic canary)
# ------------------------------------------------------------------------------
echo "[2/4] Testing Gitleaks secret canary negative control..."
if command -v gitleaks >/dev/null 2>&1; then
  GL_DIR="${TMP_ROOT}/gitleaks-repo"
  mkdir -p "${GL_DIR}"
  cp "${REPO_ROOT}/.gitleaks.toml" "${GL_DIR}/.gitleaks.toml"
  git -C "${GL_DIR}" init -q
  git -C "${GL_DIR}" config user.name "Negative Control"
  git -C "${GL_DIR}" config user.email "neg@pharmatree.local"
  # Construct canary dynamically so this script does not self-trigger gitleaks
  python3 -c "print('relayer' + '_key = \"' + '0123456789abcdef'*4 + '\"'); print('seal' + 'Secret = \"' + '7K9M2P4V6X8Y' + '\"')" > "${GL_DIR}/canary.txt"
  python3 -c "print('https://sepolia.infura' + '.io/v3/' + '0123456789abcdef'*2)" > "${GL_DIR}/rpc-canary.txt"
  git -C "${GL_DIR}" add .gitleaks.toml canary.txt rpc-canary.txt
  git -C "${GL_DIR}" commit -q -m "synthetic secret canary"

  set +e
  (cd "${GL_DIR}" && gitleaks detect -c .gitleaks.toml --verbose >"${TMP_ROOT}/gitleaks.out" 2>&1)
  GL_EXIT=$?
  set -e
  if [ "${GL_EXIT}" -eq 0 ]; then
    echo "FAIL: gitleaks unexpectedly exited 0 on synthetic canary commit!"
    cat "${TMP_ROOT}/gitleaks.out"
    exit 1
  fi
  if ! grep -q "rpc-provider-key" "${TMP_ROOT}/gitleaks.out"; then
    echo "FAIL: gitleaks did not report the synthetic RPC provider key!"
    cat "${TMP_ROOT}/gitleaks.out"
    exit 1
  fi
  echo "  PASS: gitleaks detected synthetic secret and RPC key canaries (exit ${GL_EXIT})."
else
  echo "  WARN: gitleaks binary not installed locally; skipping gitleaks negative control."
fi

# ------------------------------------------------------------------------------
# 3. Semgrep Triage Negative Control (synthetic untriaged ERROR finding + clean pass)
# ------------------------------------------------------------------------------
echo "[3/4] Testing Semgrep triage negative control..."
SEMGREP_CLEAN_REPORT="${TMP_ROOT}/semgrep-clean.json"
SEMGREP_NEG_REPORT="${TMP_ROOT}/semgrep-neg.json"
python3 - <<'PY' "${SEMGREP_CLEAN_REPORT}" "${SEMGREP_NEG_REPORT}"
import json, sys
with open(sys.argv[1], "w") as f:
    json.dump({"results": []}, f)
with open(sys.argv[2], "w") as f:
    json.dump({
        "results": [
            {
                "check_id": "javascript.lang.security.audit.unsafe-eval",
                "path": "frontend/src/lib/v3/synthetic.ts",
                "start": {"line": 12},
                "extra": {
                    "severity": "ERROR",
                    "message": "Synthetic untriaged SAST finding for negative control verification."
                },
            }
        ]
    }, f)
PY

python3 "${REPO_ROOT}/scripts/check-semgrep-triage.py" \
  "${SEMGREP_CLEAN_REPORT}" \
  "${REPO_ROOT}/.semgrep-triage.json" >"${TMP_ROOT}/semgrep-clean.out" 2>&1

set +e
python3 "${REPO_ROOT}/scripts/check-semgrep-triage.py" \
  "${SEMGREP_NEG_REPORT}" \
  "${REPO_ROOT}/.semgrep-triage.json" >"${TMP_ROOT}/semgrep-neg.out" 2>&1
SEMGREP_EXIT=$?
set -e
if [ "${SEMGREP_EXIT}" -eq 0 ]; then
  echo "FAIL: check-semgrep-triage.py unexpectedly exited 0 on untriaged ERROR finding!"
  cat "${TMP_ROOT}/semgrep-neg.out"
  exit 1
fi
echo "  PASS: check-semgrep-triage.py passed clean report and rejected untriaged ERROR finding (exit ${SEMGREP_EXIT})."

# ------------------------------------------------------------------------------
# 4. Client Bundle Scan Negative Control (SEAL_PEPPER & SIGNER_ENCRYPTION_KEY)
# ------------------------------------------------------------------------------
echo "[4/4] Testing scan-client-bundle.sh negative controls (SEAL_PEPPER, SIGNER_ENCRYPTION_KEY)..."

run_bundle_canary() {
  local token_name="$1"
  local site_dir="${TMP_ROOT}/site-${token_name}"
  local port_file="${TMP_ROOT}/port-${token_name}.txt"
  mkdir -p "${site_dir}/_next/static/chunks"

  cat > "${site_dir}/index.html" <<'HTML'
<!doctype html><html><head><script src="/_next/static/chunks/canary.js"></script></head><body>Canary</body></html>
HTML
  python3 -c "import sys; print('window.__leak = \"' + sys.argv[1] + '\";')" "${token_name}" > "${site_dir}/_next/static/chunks/canary.js"

  python3 - <<'PY' "${site_dir}" "${port_file}" &
import functools, http.server, socketserver, sys
site_dir, port_file = sys.argv[1], sys.argv[2]
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=site_dir)
class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=site_dir, **kwargs)
    def log_message(self, format, *args):
        pass
with socketserver.TCPServer(("127.0.0.1", 0), QuietHandler) as httpd:
    with open(port_file, "w") as pf:
        pf.write(str(httpd.server_address[1]))
    httpd.serve_forever()
PY
  SERVER_PID=$!

  local waited=0
  while [ ! -s "${port_file}" ] && [ "${waited}" -lt 50 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  if [ ! -s "${port_file}" ]; then
    echo "FAIL: local canary HTTP server did not start for ${token_name}"
    exit 1
  fi
  local port
  port="$(cat "${port_file}")"

  set +e
  ROUTES="/" NO_PROXY=127.0.0.1,localhost bash "${REPO_ROOT}/scripts/scan-client-bundle.sh" "http://127.0.0.1:${port}" >"${TMP_ROOT}/bundle-${token_name}.out" 2>&1
  local scan_exit=$?
  set -e

  kill "${SERVER_PID}" 2>/dev/null || true
  wait "${SERVER_PID}" 2>/dev/null || true
  SERVER_PID=""

  if [ "${scan_exit}" -eq 0 ]; then
    echo "FAIL: scan-client-bundle.sh unexpectedly exited 0 when ${token_name} was present in chunk!"
    cat "${TMP_ROOT}/bundle-${token_name}.out"
    exit 1
  fi
  echo "  PASS: scan-client-bundle.sh detected ${token_name} leak (exit ${scan_exit})."
}

run_bundle_canary "SEAL_PEPPER"
run_bundle_canary "SIGNER_ENCRYPTION_KEY"

echo "✓ ALL SECURITY NEGATIVE CONTROLS PASSED."
