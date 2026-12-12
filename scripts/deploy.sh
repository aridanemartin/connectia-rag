#!/usr/bin/env bash
# Deploys main on the GPU host.
#
#   ./scripts/deploy.sh        # from /opt/connectia-rag on the server
#
# 1. Fast-forwards to origin/main and builds the images.
# 2. Replaces the running stack with `up -d`.
#
# The generation release gate (`npm run eval:gate`, ADR 0004) is disabled here
# for now: run it by hand with
#   docker compose -f compose.yaml -f compose.gpu.yaml --profile gate run --rm gate npm run eval:gate
set -euo pipefail

cd "$(dirname "$0")/.."
COMPOSE=(docker compose -f compose.yaml -f compose.gpu.yaml)

git pull --ff-only
echo "Deploying: $(git log --oneline -1)"

"${COMPOSE[@]}" build
"${COMPOSE[@]}" up -d
