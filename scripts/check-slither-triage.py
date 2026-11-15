#!/usr/bin/env python3
"""
Slither Triage Verification Script
Validates that Slither static analysis findings match an approved triage file,
failing CI on any untriaged Medium, High, or Critical vulnerabilities.
"""

import sys
import json
import os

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
    detectors = report_data.get("results", {}).get("detectors", [])

    untriaged = []
    triaged_count = 0

    for finding in detectors:
        impact = finding.get("impact", "")
        check = finding.get("check", "")

        # Fail CI on untriaged Medium, High, or Critical findings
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

        matched = False
        for allowed in allowed_findings:
            if allowed.get("check") == check:
                if allowed.get("contract") and allowed.get("contract") != contract_name:
                    continue
                if allowed.get("function") and allowed.get("function") != func_name:
                    continue
                matched = True
                triaged_count += 1
                break

        if not matched:
            untriaged.append({
                "check": check,
                "impact": impact,
                "contract": contract_name,
                "function": func_name,
                "description": finding.get("description", "").split("\n")[0],
            })

    print(f"[check-slither-triage] Total detectors analyzed: {len(detectors)}")
    print(f"[check-slither-triage] Triaged Medium+ findings: {triaged_count}")

    if untriaged:
        print(f"\n[check-slither-triage] ERROR: Found {len(untriaged)} untriaged security findings:\n", file=sys.stderr)
        for u in untriaged:
            print(f"  - [{u['impact']}] {u['check']} in {u['contract']}.{u['function']}", file=sys.stderr)
            print(f"    Description: {u['description']}\n", file=sys.stderr)
        sys.exit(1)

    print("[check-slither-triage] PASS: All Medium+ findings triaged. Zero unapproved vulnerabilities.")
    sys.exit(0)

if __name__ == "__main__":
    main()
