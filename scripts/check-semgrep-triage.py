#!/usr/bin/env python3
"""
Semgrep Triage Verification Script
Validates that Semgrep security findings match an approved triage file,
failing CI on any untriaged WARNING or ERROR findings.
"""

import sys
import json
import re
import os

def main():
    report_file = sys.argv[1] if len(sys.argv) > 1 else "semgrep-report.json"
    triage_file = sys.argv[2] if len(sys.argv) > 2 else ".semgrep-triage.json"

    if not os.path.exists(report_file):
        print(f"[check-semgrep-triage] Report file not found: {report_file}", file=sys.stderr)
        sys.exit(1)

    if not os.path.exists(triage_file):
        print(f"[check-semgrep-triage] Triage file not found: {triage_file}", file=sys.stderr)
        sys.exit(1)

    with open(report_file, "r") as f:
        report_data = json.load(f)

    with open(triage_file, "r") as f:
        triage_data = json.load(f)

    allowed_rules = triage_data.get("allowed_rules", [])
    results = report_data.get("results", [])

    untriaged = []
    triaged_count = 0

    for item in results:
        check_id = item.get("check_id", "")
        extra = item.get("extra", {})
        severity = extra.get("severity", "").upper()
        path = item.get("path", "")
        line = item.get("start", {}).get("line", 0)

        # Only enforce on WARNING, ERROR, HIGH, CRITICAL
        if severity not in ["WARNING", "ERROR", "HIGH", "CRITICAL"]:
            continue

        matched = False
        for rule in allowed_rules:
            if rule.get("rule_id") == check_id:
                path_pat = rule.get("path_pattern", "")
                if not path_pat or re.search(path_pat, path):
                    matched = True
                    triaged_count += 1
                    break

        if not matched:
            untriaged.append({
                "check_id": check_id,
                "path": path,
                "line": line,
                "severity": severity,
                "message": extra.get("message", "").strip(),
            })

    print(f"[check-semgrep-triage] Total findings evaluated: {len(results)}")
    print(f"[check-semgrep-triage] Triaged Medium/Warning findings: {triaged_count}")

    if untriaged:
        print(f"\n[check-semgrep-triage] ERROR: Found {len(untriaged)} untriaged security findings:\n", file=sys.stderr)
        for u in untriaged:
            print(f"  - [{u['severity']}] {u['check_id']} at {u['path']}:{u['line']}", file=sys.stderr)
            print(f"    Message: {u['message']}\n", file=sys.stderr)
        sys.exit(1)

    print("[check-semgrep-triage] PASS: All findings successfully triaged. Zero untriaged vulnerabilities.")
    sys.exit(0)

if __name__ == "__main__":
    main()
