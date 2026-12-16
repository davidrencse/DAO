#!/usr/bin/env bash
# Model-check every TLA+ specification in this directory with TLC.
#
#   spec/tla/check.sh            # uses $TLA2TOOLS or ~/.cache/tla/tla2tools.jar
#
# Models of the shipped code must pass. *PreFix models describe the code
# before a TLC-found fix and must keep FAILING with the named invariant, so
# the counterexample documented in each fix stays reproducible.
set -euo pipefail
cd "$(dirname "$0")"

JAR="${TLA2TOOLS:-$HOME/.cache/tla/tla2tools.jar}"
if [[ ! -f "$JAR" ]]; then
  mkdir -p "$(dirname "$JAR")"
  curl -fsSL -o "$JAR" https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar
fi

# -noGenerateSpecTE: keep counterexample traces in the log, not as files.
tlc() { java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers auto -cleanup -noGenerateSpecTE -config "$1.cfg" "$2.tla"; }

status=0
pass() {  # pass <config> <module>
  local out
  if out=$(tlc "$1" "$2" 2>&1) && grep -q "No error has been found" <<<"$out"; then
    printf '  ok    %-22s %s\n' "$1" "$(grep -o '[0-9,]* distinct states' <<<"$out" | tail -1)"
  else
    printf '  FAIL  %s\n' "$1"; echo "$out" | tail -40; status=1
  fi
}
counterexample() {  # counterexample <config> <module> <invariant>
  local out
  out=$(tlc "$1" "$2" 2>&1 || true)
  if grep -q "Invariant $3 is violated" <<<"$out"; then
    printf '  ok    %-22s reproduces %s violation\n' "$1" "$3"
  else
    printf '  FAIL  %s no longer violates %s\n' "$1" "$3"; echo "$out" | tail -20; status=1
  fi
}

echo "TLA+ model checking (TLC)"
pass           Reservation          Reservation
counterexample ReservationPreFix    Reservation  NoClaimAfterExpiry
pass           TrainingJob          TrainingJob
pass           TrainingJobDisabled  TrainingJob
counterexample TrainingJobPreFix    TrainingJob  PaidStagesRunOnce
pass           SourceSync           SourceSync
exit $status
