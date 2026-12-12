# syntax=docker/dockerfile:1

# ──────────────────────────────────────────────────────────────────────────
# Builder – compile TypeScript
# ──────────────────────────────────────────────────────────────────────────
FROM node:24.17.0-bookworm-slim AS builder

WORKDIR /app

# Install ALL dependencies (including dev: tsx, typescript, etc.)
COPY package.json package-lock.json .npmrc ./
# better-sqlite3 compiles a native addon via node-gyp → needs build toolchain
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN npm ci

# Compile TypeScript → dist/
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# ──────────────────────────────────────────────────────────────────────────
# Runtime – production image (no dev dependencies)
# ──────────────────────────────────────────────────────────────────────────
FROM node:24.17.0-bookworm-slim AS runner

ENV NODE_ENV=production
WORKDIR /app

# Install only production dependencies
COPY package.json package-lock.json .npmrc ./
# --omit=dev still compiles production native addons (better-sqlite3) via node-gyp
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled output and scripts from builder
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/scripts ./scripts
# tsc does not copy .sql files; migrate.ts reads them beside its compiled module
COPY --from=builder /app/src/infra/persistence/migrations ./dist/src/infra/persistence/migrations

# Create persistent data directories
RUN mkdir -p /data/sqlite

# Run as an unprivileged user (the official node image already provides the
# "node" user; we just need to ensure our /data directories are writable).
RUN chown -R node:node /data /app

USER node

EXPOSE 3000

# HTTP liveness health check – uses Node's built-in fetch (no curl required)
HEALTHCHECK \
  --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e \
    "fetch('http://127.0.0.1:3000/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/src/server.js"]

# ──────────────────────────────────────────────────────────────────────────
# Dev – hot-reload development image (includes dev dependencies)
# ──────────────────────────────────────────────────────────────────────────
FROM node:24.17.0-bookworm-slim AS dev

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
# better-sqlite3 compiles a native addon via node-gyp → needs build toolchain
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN npm ci

COPY tsconfig.json ./

RUN mkdir -p /data/sqlite && chown -R node:node /data /app

USER node

EXPOSE 3000

CMD ["npm", "run", "dev"]
# ──────────────────────────────────────────────────────────────────────────
# Gate – release gate of the generation evaluation (npm run eval:gate)
#
# Runs the candidate's own code against the production chat model before
# `up -d` (see scripts/deploy.sh). Writes its report to /app/reports, which
# compose.gpu.yaml bind-mounts to ./reports on the host. Needs EVAL_GIT_SHA:
# the image has no .git.
# ──────────────────────────────────────────────────────────────────────────
FROM dev AS gate

COPY src ./src
COPY scripts ./scripts
COPY fixtures ./fixtures

USER root
RUN mkdir -p /app/reports/evaluations && chown -R node:node /app/reports
USER node

CMD ["npm", "run", "eval:gate"]
