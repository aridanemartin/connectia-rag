#!/usr/bin/env bash
# Deploys main on the GPU host behind the generation release gate (ADR 0004).
#
#   ./scripts/deploy.sh        # from /opt/connectia-rag on the server
#
# 1. Fast-forwards to origin/main and builds the candidate images.
# 2. Runs `npm run eval:gate` from the candidate's gate image against the
#    production chat model. The live API keeps serving the previous version.
# 3. Checks that the gate wrote a report for exactly the commit being served.
# 4. Only then replaces the running stack with `up -d`.
#
# If the gate fails, nothing is replaced: the previous version stays live and
# the report in reports/evaluations/ says which questions failed.
set -euo pipefail

cd "$(dirname "$0")/.."
COMPOSE=(docker compose -f compose.yaml -f compose.gpu.yaml)

git pull --ff-only
SHA="$(git rev-parse HEAD)"
SHORT="${SHA:0:7}"
echo "Candidate: $(git log --oneline -1)"

"${COMPOSE[@]}" --profile gate build

mkdir -p reports/evaluations
"${COMPOSE[@]}" --profile gate run --rm -e EVAL_GIT_SHA="$SHA" gate npm run eval:gate

REPORT="$(ls -t reports/evaluations/*-"${SHORT}"-gate.json 2>/dev/null | head -n 1 || true)"
if [[ -z "$REPORT" ]]; then
  echo "No gate report for ${SHORT} in reports/evaluations/; not deploying." >&2
  exit 1
fi
# The report is pretty-printed JSON; read gitSha without needing Node on the host.
REPORT_SHA="$(grep -o '"gitSha": "[0-9a-f]*"' "$REPORT" | head -n 1 | sed 's/.*: "\(.*\)"/\1/')"
if [[ "$REPORT_SHA" != "$SHA" ]]; then
  echo "Gate report $REPORT is for $REPORT_SHA, not $SHA; not deploying." >&2
  exit 1
fi
echo "Gate passed for $SHA ($REPORT)."

"${COMPOSE[@]}" up -d
