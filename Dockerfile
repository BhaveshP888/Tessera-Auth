# ===================================================
# Stage 1: Builder
# ===================================================
FROM oven/bun:1.2-alpine AS builder

WORKDIR /app

# Copy root configs and all workspace sources
COPY package.json bun.lock turbo.json tsconfig.base.json ./
COPY packages/ ./packages/
COPY server/ ./server/
COPY apps/ ./apps/
COPY extensions/ ./extensions/

# Install dependencies and build only the API server + its workspace deps
RUN bun install --frozen-lockfile
RUN bunx turbo run build --filter=@tessera/server

# ===================================================
# Stage 2: Production Runner (API-only)
# ===================================================
FROM oven/bun:1.2-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0

# Install curl for healthcheck
RUN apk add --no-cache curl

# Create non-root system user
RUN addgroup -S tessera && adduser -S tessera -G tessera && \
    chown -R tessera:tessera /app

# Copy only the backend runtime artifacts (frontend is served via Cloudflare Pages)
COPY --from=builder --chown=tessera:tessera /app/package.json ./
COPY --from=builder --chown=tessera:tessera /app/node_modules ./node_modules
COPY --from=builder --chown=tessera:tessera /app/packages ./packages
COPY --from=builder --chown=tessera:tessera /app/server ./server

USER tessera

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:8787/healthz || exit 1

# Apply pending Postgres migrations, then start the relay server.
CMD ["sh", "-c", "bun server/src/db/migrate.ts && exec bun server/src/index.ts"]
