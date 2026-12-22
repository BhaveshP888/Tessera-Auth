<div align="center">
  <img src="apps/web/public/favicon.svg" width="88" height="88" alt="Tessera Logo" />

  # Tessera

  *Local-first, zero-knowledge encrypted bookmark manager with near real-time sync.*

  [![CI](https://img.shields.io/github/actions/workflow/status/BhaveshP888/Tessera-Auth/ci.yml?style=flat-square&label=CI)](https://github.com/BhaveshP888/Tessera-Auth/actions)
  [![Tests](https://img.shields.io/badge/Tests-198%20passed-16a34a?style=flat-square)](https://github.com/BhaveshP888/Tessera-Auth)
  [![TypeScript](https://img.shields.io/badge/TypeScript-12%2F12%20strict-3178c6?style=flat-square)](https://www.typescriptlang.org/)
  [![Runtime](https://img.shields.io/badge/Bun-%3E%3D1.2-fbf0df?logo=bun&logoColor=black&style=flat-square)](https://bun.sh)
  [![Live App](https://img.shields.io/badge/Live-tesserabm.pages.dev-0ea5e9?style=flat-square)](https://tesserabm.pages.dev)

  [Demo](#demo) • [Features](#features) • [How Sync Works](#how-sync-works) • [Architecture](#architecture) • [Quick Start](#quick-start) • [Browser Extension](#browser-extension) • [Deployment](#deployment) • [Testing](#testing)
</div>

---

Tessera is an offline-capable, local-first bookmark manager built for speed, privacy, and multi-device reliability. It combines client-side **XChaCha20-Poly1305** end-to-end encryption, Hybrid Logical Clock CRDT sync, sub-second SSE invalidations, an isolated Private Vault, deterministic local search, and a Manifest V3 browser extension — with **zero AI, zero telemetry, and zero third-party tracking**.

> [!IMPORTANT]
> **Zero-Knowledge Guarantee:** Your 256-bit Master Key is generated and unwrapped strictly on your device. Plaintext URLs, titles, notes, tags, collections, and Private Vault configuration never leave your browser unencrypted. The API server and database only ever store opaque authenticated ciphertext (`XChaCha20-Poly1305`).

---

## Demo

<!-- Replace this placeholder with your recorded GIF once ready: -->
<!-- ![Tessera Demo](docs/demo.gif) -->

> Demo GIF coming soon. Try the live web app at **[tesserabm.pages.dev](https://tesserabm.pages.dev)**.

---

## Features

- **Local-First & O(1) Storage:** Instant UI updates backed by IndexedDB with per-record bookmark storage (`tessera_v1_bm_<id>` + index) so edits write only the changed record instead of rewriting the whole library. Transparently migrates legacy `localStorage` and monolithic bookmark arrays on first boot.
- **Zero-Knowledge Authentication & Crypto:** Derives client auth and wrapping keys via `PBKDF2-SHA256` (600,000 rounds) + `HKDF-SHA256` using native WebCrypto (`crypto.subtle`). Server verifies auth keys with `HMAC-SHA256` + timing-safe comparison, stateless JWT access tokens, rotating refresh tokens with reuse detection, and optional TOTP 2FA.
- **Near Real-Time Multi-Device Sync:** Bookmarks, collections, tags, and Private Vault configuration sync automatically across browsers, private windows, and the extension via:
  - **Same-browser tabs:** `BroadcastChannel` (<2 ms, zero network requests).
  - **Cross-device:** Authenticated SSE invalidation stream (`GET /api/sync/events`) carrying tiny `{ seq }` hints over `fetch()`, with adaptive fallback polling (60 s while connected, 15 s while offline/disconnected).
- **Conflict-Free CRDT Merge:**
  - **Hybrid Logical Clocks (HLC)** for deterministic ordering immune to wall-clock drift and same-millisecond bursts.
  - **Per-field Last-Write-Wins registers** so concurrent edits to different fields (e.g., pinning on one device while editing notes on another) merge with zero lost changes.
  - **LWW-Element-Set for tags** so tag removals stay removed instead of resurrecting on sync.
  - **Field-level `bookmark_patch` deltas** so metadata toggles on bookmarks with large reader/archive content send `< 1 KB` instead of re-uploading the full record.
- **Synced Private Vault:** Extra-sensitive items stay sealed behind a separate 7-digit PIN and isolated Vault Master Key with auto-lock and configurable wipe-after-N-attempts protection. Vault config (`vault_config`) syncs encrypted across all authenticated sessions, PIN changes lock other active sessions until re-unlocked, locked vault deltas defer safely and replay automatically on unlock, and optional **passkey unlock (WebAuthn PRF)** + **encrypted Recovery Kit** are built in.
- **Deterministic Local Search (Zero AI):** As-you-type fuzzy ranking using prefix, substring, subsequence, and Sørensen–Dice trigram matching across titles, URLs, descriptions, notes, tags, saved reader text, highlights, and archive snapshots — 100% in-memory on device.
- **Reader Mode, Highlights & Offline Archives:** Capture readable page text directly from the origin on demand (credentials/referrer omitted, no server-side reader proxy), highlight passages with notes, and save offline snapshots for link-rot protection.
- **Link Health & Duplicate Merge:** Check link status directly from your device and merge duplicate groups safely (library and Vault never merge across boundaries).
- **Collections, Tags, Trash & Bulk Actions:** Nested collection trees with cycle-safe reparenting, soft-delete Trash with restore/purge, multi-select bulk actions, persistent sorting, and explicit backup restore (which preserves the signed-in account's Master Key, clears stale local tombstones for items present in the backup, and syncs immediately).
- **Universal Import & Export:** Import Netscape HTML (Chrome/Firefox/Brave/Safari/Edge/Arc), Raindrop CSV, and Pocket HTML/CSV; export nested Netscape HTML or full encrypted backups (including optional client-encrypted GitHub Gist backups).
- **Installable PWA:** Web app manifest, offline app-shell service worker, shortcuts, and Web Share Target support.
- **Sandboxed Extension Architecture:** Capability-gated RPC dispatcher (`bookmarks.read`, `bookmarks.write`, `tags.write`) for plugins.

---

## How Sync Works

Tessera separates the **durable data plane** from the **realtime notification plane**:

1. Every local edit updates memory and writes O(1) per-record IndexedDB state immediately (zero perceived latency).
2. A debounced, coalesced outbox (`60 ms` debounce / `250 ms` maxWait) encrypts either a full delta (create, delete, restore, `vault_config`, `tag`, `collection`) or a tiny `bookmark_patch` delta (updates) using `XChaCha20-Poly1305` and pushes it to `POST /api/sync/push`.
3. PostgreSQL assigns a strictly monotonic per-user `seq` inside an atomic transaction (`user_sync_state FOR UPDATE` + `UNIQUE (user_id, delta_id)` idempotency).
4. After commit, the API updates the Upstash Redis `latest_seq` read shield and publishes a tiny `{ "seq": N }` hint through `SyncNotifier` (`InMemorySyncNotifier` on single-instance deployments; swappable to Redis Pub/Sub or Cloudflare Durable Objects when running multiple replicas).
5. Connected clients receive the hint over `GET /api/sync/events`, pull only deltas with `seq > localCursor` via `POST /api/sync/pull`, and reconcile them deterministically using HLC + per-field LWW + tag LWW-Element-Set.

---

## Architecture

```text
  Web App (Cloudflare Workers/Pages)          Browser Extension (Chrome / Firefox MV3)
  tesserabm.pages.dev                         Popup • Side Panel • Background Worker
                  │                                           │
                  └───────────────────┬───────────────────────┘
                                      │ HTTPS + SSE (Bearer JWT, E2EE ciphertext)
                                      ▼
                     API Server (Render — API-only Docker container)
                     server/src/index.ts  (Fastify 5, Bun)
                     • /api/auth/*     (JWT, refresh rotation, TOTP, OTP email)
                     • /api/sync/push  (atomic per-user seq, idempotent deltas)
                     • /api/sync/pull  (cursor pagination + Redis read shield)
                     • /api/sync/events (SSE invalidation stream)
                     • /api/blobs/*    (optional R2/S3 presigned blob offload)
                       │                     │                     │
                       ▼                     ▼                     ▼
               Neon PostgreSQL        Upstash Redis       Brevo / Resend HTTP API
             (durable changelog,     (rate limits, OTPs,    (OTP delivery over
              users, sessions)       latest_seq shield)      HTTPS port 443)
```

### Monorepo Structure

```text
.
├── packages/
│   ├── schemas/        # Zod contracts for Bookmarks, HLC, Tags, Collections, Vault, Sync
│   ├── core/           # LocalStoreEngine, MutationLog, HLC/CRDTs, Vault, SSE client, Search
│   └── sdk/            # Typed extension SDK and capability-gated RPC dispatcher
├── apps/
│   ├── web/            # React 19 + Vite SPA (deployed on Cloudflare)
│   └── extension/      # Manifest V3 browser extension (Chrome, Brave, Edge, Firefox, Zen)
├── server/             # API-only Fastify 5 backend (Postgres, Redis, Mailer, SyncNotifier, R2)
├── extensions/
│   ├── html-import/    # Netscape HTML, Raindrop CSV, Pocket importer & nested exporter
│   └── markdown-export/# Reference Markdown export plugin
├── scripts/            # SQLite/Turso → PostgreSQL migration utility
├── Dockerfile          # Multi-stage API-only Alpine container (Bun)
├── docker-compose.yml  # Self-hosted API + PostgreSQL 16 stack
├── turbo.json          # Turborepo pipeline
└── package.json        # Bun workspaces
```

---

## Quick Start

### Prerequisites
- [Bun](https://bun.sh) v1.2+

### 1. Install dependencies

```bash
git clone https://github.com/BhaveshP888/Tessera-Auth.git
cd Tessera-Auth
bun install
```

### 2. Configure environment

Copy `.env.example` to `.env` and fill in your local or cloud values (`DATABASE_URL`, `JWT_SECRET`, `AUTH_PEPPER`, `TOTP_ENCRYPTION_KEY`, optional `UPSTASH_REDIS_REST_*`, and email provider keys).

### 3. Run database migrations (PostgreSQL)

```bash
bun run db:migrate
```

*(When `DATABASE_URL` is unset in local development, the server automatically falls back to SQLite for quick testing.)*

### 4. Start dev servers

```bash
bun run dev
```

- **Web App:** `http://localhost:3000`
- **API Server:** `http://localhost:8787`

---

## Browser Extension

The Manifest V3 extension runs on **Chrome, Brave, Edge, Arc, Firefox, and Zen** with:
- Quick-save popup, context menu capture, and silent **Save All Open Tabs**.
- Side panel with **SSE realtime sync** (while open), reader mode, content search, highlights, duplicate merge, link-health checks, and Private Vault controls (passkey unlock + Recovery Kit).
- **Shortcuts:** `Ctrl/Cmd+Shift+Y` (popup), `Alt+Shift+T` (save active tab), `Alt+Shift+A` (save all tabs), `Alt+Shift+P` (side panel).
- **Omnibox:** type `tessera <url>` to save, or `tessera <query>` to search.
- Store listing copy & permission disclosures: [`apps/extension/STORE_LISTING.md`](apps/extension/STORE_LISTING.md).

### Build & Package Store Archives

```powershell
# PowerShell (set production API + web app bridge origins)
$env:VITE_API_URL = "https://tessera-auth.onrender.com"
$env:VITE_ALLOWED_BRIDGE_ORIGINS = "https://tesserabm.pages.dev"
bun run --cwd apps/extension build
bun run --cwd apps/extension package
```

```bash
# macOS / Linux
VITE_API_URL=https://tessera-auth.onrender.com \
VITE_ALLOWED_BRIDGE_ORIGINS=https://tesserabm.pages.dev \
bun run --cwd apps/extension build && bun run --cwd apps/extension package
```

Generated store-ready archives:
- `apps/extension/release/tessera-chrome-v2.0.0.zip`
- `apps/extension/release/tessera-firefox-v2.0.0.zip`

### Load Unpacked (Dev / Testing)
- **Chrome / Brave / Edge:** `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `apps/extension/dist`.
- **Firefox / Zen:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `apps/extension/dist/manifest.json`.

> [!NOTE]
> In production, add your extension origin (`chrome-extension://<ID>` or `moz-extension://<UUID>`) to `CORS_ORIGIN` on the API server (comma-separated alongside your web app URL).

---

## Deployment

### Recommended Free Stack (Split Frontend + API)

| Layer | Service | Key Settings |
| :--- | :--- | :--- |
| **Web Frontend** | Cloudflare Pages / Workers Static Assets | Build: `bunx turbo run build --filter=@tessera/web`, output: `apps/web/dist`, env: `VITE_API_URL=https://<api-host>` |
| **API Server** | Render Free (Docker, API-only) | Uses [Dockerfile](Dockerfile) (`turbo run build --filter=@tessera/server`), runs `migrate.ts` on boot |
| **Database** | Neon PostgreSQL (Free) | `DATABASE_URL` (pooled) + `DATABASE_URL_UNPOOLED` (direct for migrations) |
| **Cache / Rate Limits** | Upstash Redis (Free) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, set `ENABLE_SYNC_SEQ_CACHE=true` |
| **Email OTP** | Brevo HTTP API *(no domain needed, 300/day free)* or Resend *(3k/mo free with custom domain)* | `BREVO_API_KEY` (or `RESEND_API_KEY`) + `EMAIL_FROM` |
| **Large Blobs** *(optional)* | Cloudflare R2 | `R2_*` vars; safely disabled when unset |

Required API environment variables (see [`.env.example`](.env.example) for the complete list):

```env
NODE_ENV=production
DATABASE_URL=postgresql://user:password@host/dbname?sslmode=verify-full
DATABASE_URL_UNPOOLED=postgresql://user:password@host/dbname?sslmode=verify-full
UPSTASH_REDIS_REST_URL=https://your-redis.upstash.io
UPSTASH_REDIS_REST_TOKEN=your-upstash-token
ENABLE_SYNC_SEQ_CACHE=true
JWT_SECRET=<64-hex-chars>
AUTH_PEPPER=<distinct-64-hex-chars>
TOTP_ENCRYPTION_KEY=<64-hex-chars>
CORS_ORIGIN=https://tesserabm.pages.dev
TRUST_PROXY_HOPS=1
BREVO_API_KEY=<your-brevo-key>
EMAIL_FROM=Tessera <your-verified-sender@example.com>
```

> [!TIP]
> **Prevent Render Free cold starts:** Set up a free 12-minute HTTP ping (e.g., UptimeRobot or cron-job.org) to `GET https://<your-api-host>/healthz`. `/healthz` never queries Neon or Upstash.
>
> **Why Brevo over SMTP on Render Free:** Render Free blocks outbound SMTP ports (`25`, `465`, `587`). Brevo and Resend both run over HTTPS port `443`.

### Self-Hosted (Docker)

```bash
# Create .env with POSTGRES_PASSWORD, JWT_SECRET, AUTH_PEPPER, TOTP_ENCRYPTION_KEY, etc.
docker compose up -d --build
```

The API container runs pending PostgreSQL migrations automatically on boot, exposes `/healthz` (liveness) and `/readyz` (DB readiness), and runs as a non-root user.

---

## Testing & Verification

```bash
# Run full unit & integration test suite
bun test

# Run strict TypeScript type checking across all 8 packages
bun run typecheck

# Build all workspaces
bun run build
```

Optional PostgreSQL integration tests in `server/test/postgres.integration.test.ts` run automatically when `TEST_DATABASE_URL` is set.
