---
name: ship-to-main
description: Commit the current work on a feature branch, verify it, fast-forward main and push. Use when the user asks to "commit and merge in main", "ship this", or land a finished change on main in connectia-rag.
---

# Commit and merge to main

This repository lands small changes by fast-forwarding `main` locally and
pushing (no PR) when the user explicitly asks to merge into main. If the user
asks for a PR instead, use the `create-pr` skill.

## Steps

1. **Branch.** If on `main`, create a branch first:
   `git switch -c <type>/<short-topic>` (e.g. `feat/public-api-docs`).
2. **Review what will be committed.** Run `git status --short` and `git diff`.
   Include only files that belong to the change. If there are unrelated
   uncommitted changes from the user, ask before including them.
   Never commit `.env`, real tokens, `data/`, `tmp/` or `dist/`.
3. **Verify before committing** — all must pass:
   ```bash
   npx vitest run tests/unit tests/contract
   npx tsc --noEmit -p .
   npx biome check src tests
   ```
   Pre-existing Biome warnings are fine; new errors are not. Do not weaken
   `tests/contract/architecture.test.ts` to make a change pass (see `CLAUDE.md`).
4. **Commit** with a Conventional Commit message (`feat(api): ...`,
   `fix: ...`, `docs: ...`) whose body explains why, ending with the
   attribution trailer required by the session.
5. **Merge and push:**
   ```bash
   git switch main
   git pull --ff-only
   git merge --ff-only <branch>
   git push origin main
   git branch -d <branch>
   ```
   If `--ff-only` fails because `main` moved, rebase the branch on `main`,
   re-run step 3, then retry. Never force-push `main`.
6. **Report** the new commit hash and remind the user the server is not updated
   until a deploy runs (offer the `deploy-isardvdi` skill).
