#!/usr/bin/env bash
# Build and audit the Lean 4 proofs.
#
#   spec/lean/check.sh
#
# 1. `lake build` type-checks every proof and builds the differential-testing
#    oracle used by tests/test_interval_refinement.py.
# 2. No source file may contain `sorry`, `admit` or a new `axiom`.
# 3. Every headline theorem may depend only on Lean's standard axioms
#    (propext, Classical.choice, Quot.sound).
set -euo pipefail
cd "$(dirname "$0")"

echo "Lean 4 proofs"
lake build 2>&1 | tail -1

if grep -rnwE 'sorry|admit|axiom' --include='*.lean' --exclude-dir=.lake .; then
  echo "  FAIL  unproven statements or custom axioms found" >&2
  exit 1
fi

audit=$(lake env lean Audit.lean 2>&1)
echo "$audit" | sed 's/^/  /'
if grep -qE 'sorryAx' <<<"$audit" \
   || grep -oE '\[[^]]*\]' <<<"$audit" | tr -d '[],' | tr ' ' '\n' \
      | grep -vE '^(propext|Classical\.choice|Quot\.sound)?$' | grep -q .; then
  echo "  FAIL  a theorem depends on a non-standard axiom" >&2
  exit 1
fi
echo "  ok    all theorems proved from Lean's standard axioms"
