# ===================================================
# Stage 1: Builder
# ===================================================
FROM oven/bun:1.2-alpine AS builder

WORKDIR /app

# Copy root configs and all workspace sources
COPY package.json turbo.json tsconfig.base.json ./
COPY packages/ ./packages/
COPY server/ ./server/
COPY apps/ ./apps/
COPY extensions/ ./extensions/

# Install dependencies and build all packages (including server/dist + SQL migrations)
RUN bun install
RUN bun run build

# ===================================================
# Stage 2: Production Runner
# ===================================================
FROM oven/bun:1.2-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    WEB_DIST_PATH=/app/web-dist

# Install curl for healthcheck
RUN apk add --no-cache curl

# Create non-root system user
RUN addgroup -S tessera && adduser -S tessera -G tessera && \
    mkdir -p /app/web-dist && \
    chown -R tessera:tessera /app

# Copy complete built workspace and static web distribution from builder
COPY --from=builder --chown=tessera:tessera /app ./
COPY --from=builder --chown=tessera:tessera /app/apps/web/dist ./web-dist

USER tessera

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:8787/readyz || exit 1

# Apply pending Postgres migrations, then start the relay server.
CMD ["sh", "-c", "bun server/src/db/migrate.ts && bun server/src/index.ts"]
