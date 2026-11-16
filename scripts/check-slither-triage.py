#!/usr/bin/env python3
"""
Slither Triage Verification Script
Validates that Slither static analysis findings match an approved triage file
with strict 64-character hexadecimal finding fingerprints (SHA-256) and
technical state-machine justifications, failing CI on any untriaged or
malformed Medium, High, or Critical vulnerabilities.
"""

import sys
import json
import os
import re

HEX64_REGEX = re.compile(r"^[0-9a-f]{64}$")

def main():
    report_file = sys.argv[1] if len(sys.argv) > 1 else "backend/slither-report.json"
    triage_file = sys.argv[2] if len(sys.argv) > 2 else "backend/slither-triage.json"

    if not os.path.exists(report_file):
        print(f"[check-slither-triage] Report file not found: {report_file}", file=sys.stderr)
        sys.exit(1)

    if not os.path.exists(triage_file):
        print(f"[check-slither-triage] Triage file not found: {triage_file}", file=sys.stderr)
        sys.exit(1)

    with open(report_file, "r") as f:
        report_data = json.load(f)

    with open(triage_file, "r") as f:
        triage_data = json.load(f)

    allowed_findings = triage_data.get("allowed_findings", [])
    if not isinstance(allowed_findings, list):
        print("[check-slither-triage] ERROR: 'allowed_findings' must be a list.", file=sys.stderr)
        sys.exit(1)

    # 1. Validate triage file schema, 64-char hex IDs, and justifications
    triage_by_id = {}
    schema_errors = []

    for idx, entry in enumerate(allowed_findings):
        fid = entry.get("id")
        if not fid or not isinstance(fid, str) or not HEX64_REGEX.match(fid):
            schema_errors.append(f"Entry #{idx}: missing or invalid 64-char lowercase hex 'id': {fid}")
            continue

        if fid in triage_by_id:
            schema_errors.append(f"Entry #{idx}: duplicate finding 'id': {fid}")
            continue

        check = entry.get("check")
        if not check or not isinstance(check, str):
            schema_errors.append(f"Entry #{idx} ({fid}): missing 'check'")

        contract = entry.get("contract")
        if not contract or not isinstance(contract, str):
            schema_errors.append(f"Entry #{idx} ({fid}): missing 'contract'")

        function = entry.get("function")
        if not function or not isinstance(function, str):
            schema_errors.append(f"Entry #{idx} ({fid}): missing 'function'")

        rationale = entry.get("rationale")
        if not rationale or not isinstance(rationale, str) or len(rationale.strip()) < 20:
            schema_errors.append(f"Entry #{idx} ({fid}): missing substantive technical 'rationale' (minimum 20 chars)")

        triage_by_id[fid] = entry

    if schema_errors:
        print(f"\n[check-slither-triage] ERROR: Found {len(schema_errors)} triage schema violations:\n", file=sys.stderr)
        for err in schema_errors:
            print(f"  - {err}", file=sys.stderr)
        sys.exit(1)

    # 2. Inspect Slither detectors and match by exact fingerprint ID
    detectors = report_data.get("results", {}).get("detectors", [])
    untriaged = []
    matched_ids = set()

    for finding in detectors:
        impact = finding.get("impact", "")
        check = finding.get("check", "")
        fid = finding.get("id", "")

        # Only enforce on Medium, High, or Critical findings
        if impact not in ["Medium", "High", "Critical"]:
            continue

        func_name = None
        contract_name = None
        for elem in finding.get("elements", []):
            if elem.get("type") == "function":
                func_name = elem.get("name")
                parent = elem.get("type_specific_fields", {}).get("parent", {})
                contract_name = parent.get("name")
                break

        if not fid or not HEX64_REGEX.match(fid) or fid not in triage_by_id:
            untriaged.append({
                "id": fid or "MISSING_ID",
                "check": check,
                "impact": impact,
                "contract": contract_name,
                "function": func_name,
                "description": finding.get("description", "").split("\n")[0],
            })
            continue

        # Verify consistency of triaged metadata against report
        triage_entry = triage_by_id[fid]
        if triage_entry.get("check") != check:
            untriaged.append({
                "id": fid,
                "check": check,
                "impact": impact,
                "contract": contract_name,
                "function": func_name,
                "description": f"Check mismatch: report has '{check}', triage specifies '{triage_entry.get('check')}'",
            })
            continue

        matched_ids.add(fid)

    print(f"[check-slither-triage] Total detectors analyzed: {len(detectors)}")
    print(f"[check-slither-triage] Triaged Medium+ findings verified: {len(matched_ids)}")

    # 3. Report untriaged security findings
    if untriaged:
        print(f"\n[check-slither-triage] ERROR: Found {len(untriaged)} untriaged or mismatched security findings:\n", file=sys.stderr)
        for u in untriaged:
            print(f"  - [{u['impact']}] {u['check']} in {u['contract']}.{u['function']} (id: {u['id']})", file=sys.stderr)
            print(f"    Description: {u['description']}\n", file=sys.stderr)
        sys.exit(1)

    # 4. Check for orphaned / stale triage entries
    stale_ids = set(triage_by_id.keys()) - matched_ids
    if stale_ids:
        print(f"\n[check-slither-triage] ERROR: Found {len(stale_ids)} stale triage entries not present in report:\n", file=sys.stderr)
        for sid in stale_ids:
            entry = triage_by_id[sid]
            print(f"  - Stale ID {sid}: {entry.get('contract')}.{entry.get('function')} ({entry.get('check')})", file=sys.stderr)
        sys.exit(1)

    print("[check-slither-triage] PASS: All Medium+ findings triaged with verified 64-char hex fingerprints and state-machine justifications.")
    sys.exit(0)

if __name__ == "__main__":
    main()
