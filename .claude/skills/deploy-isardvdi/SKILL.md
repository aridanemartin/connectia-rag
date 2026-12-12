---
name: deploy-isardvdi
description: Redeploy connectia-rag from main to the IsardVDI GPU server (/opt/connectia-rag) and smoke-test the public /rag URL. Use when the user asks to deploy, redeploy, update the server, or make a merged change live for students.
---

# Deploy connectia-rag to the IsardVDI GPU server

Production runs from `main` in `/opt/connectia-rag` on the VM reached through
the SSH alias `connectia-gpu`. Public base URL:

```
BASE=https://95729e86-5ee4-49d1-90c9.943d52c5059d.sites.escritorios.ieselrincon.es/rag
```

Full operations guide: `docs/operations/isardvdi-gpu.md`.

## Preconditions

1. The change is merged and pushed to `origin/main` (see the `ship-to-main` skill).
   Never deploy a feature branch.
2. SSH works non-interactively:
   ```bash
   ssh -o BatchMode=yes -o ConnectTimeout=10 connectia-gpu 'cd /opt/connectia-rag && git status --short && git log --oneline -1'
   ```
   If this fails with a passphrase/permission error, stop and ask the user to run
   `ssh-add --apple-use-keychain` in a real terminal (`!` cannot prompt for it).
3. `git status --short` on the server must be empty. If the server has local
   changes, stop and show them to the user; do not discard them.

The IsardVDI banner ("You are using IsardVDI ... Enjoy.") on every SSH call is
normal noise.

## Deploy

```bash
ssh -o BatchMode=yes connectia-gpu 'cd /opt/connectia-rag && ./scripts/deploy.sh 2>&1 | tail -40'
```

`scripts/deploy.sh` runs `git pull --ff-only`, builds the images and runs
`up -d`. The generation release gate (`npm run eval:gate`) is disabled in the
script for now; do not run it unless the user asks (see
`docs/operations/isardvdi-gpu.md` §5).

- Use a long timeout (up to 10 min) for the image build.
- **Always pass both `-f` files** to any manual compose command. A plain
  `docker compose up -d` restarts Ollama without the GPU.
- Confirm the printed `Deploying:` commit is the one you expect on `origin/main`.

## Verify

```bash
ssh -o BatchMode=yes connectia-gpu 'cd /opt/connectia-rag && docker compose -f compose.yaml -f compose.gpu.yaml ps --format "{{.Service}} {{.Status}}"'
for p in /health/live /health/ready /docs /docs/ /openapi.json; do
  echo "$p -> $(curl -s -o /dev/null -w '%{http_code}' "$BASE$p")"
done
echo "questions without token -> $(curl -s -o /dev/null -w '%{http_code}' -X POST \
  -H 'Content-Type: application/json' -d '{"question":"x"}' "$BASE/api/v1/questions")"
```

Expected: every service `healthy`; health and docs `200`; questions without a
token `401`. If `api` is not healthy after ~1 minute, read its logs with
`docker compose -f compose.yaml -f compose.gpu.yaml logs --tail 100 api` and
report them. Do not roll back or change server state without asking.

## Rules

- Never print, echo or commit tokens. Real tokens live only in the server's
  `.env` and in the user's private notes; use authenticated calls only if the
  user provides a token for that purpose.
- Do not run the full Bruno collection against the server (it changes state and
  uses model capacity). `npx @usebruno/cli run Health --env isardvdi` from
  `bruno/` is the only safe unattended run.
- No automated backups exist on this host; avoid anything that touches the
  Docker volumes (`down -v`, `volume rm`, `system prune --volumes`).
