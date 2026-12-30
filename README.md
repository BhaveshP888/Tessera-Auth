<div align="center">
  <img src="apps/web/public/favicon.svg" width="84" height="84" alt="Tessera Logo" />

  # Tessera

  **Local-first, zero-knowledge encrypted bookmark manager with near real-time CRDT sync.**

  *Built for speed, privacy, and multi-device reliability — zero AI, zero telemetry, zero tracking.*

  <p>
    <a href="https://github.com/BhaveshP888/Tessera-Auth/actions">
      <img src="https://img.shields.io/github/actions/workflow/status/BhaveshP888/Tessera-Auth/ci.yml?style=flat-square&label=CI" alt="CI" />
    </a>
    <img src="https://img.shields.io/badge/Tests-261%20passed%20(inc.%20Neon%20PG)-16a34a?style=flat-square" alt="Tests" />
    <img src="https://img.shields.io/badge/TypeScript-12%2F12%20strict-3178c6?style=flat-square" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Extension-v2.2.0%20MV3-8b5cf6?style=flat-square" alt="Extension v2.2.0" />
    <img src="https://img.shields.io/badge/Bun-%3E%3D1.3-fbf0df?logo=bun&logoColor=black&style=flat-square" alt="Bun" />
    <a href="https://tesserabm.pages.dev">
      <img src="https://img.shields.io/badge/Live-tesserabm.pages.dev-0ea5e9?style=flat-square" alt="Live App" />
    </a>
  </p>

  <p>
    <a href="#demo">Demo</a> •
    <a href="#features">Features</a> •
    <a href="#security--threat-model">Security</a> •
    <a href="#how-sync-works">How Sync Works</a> •
    <a href="#architecture">Architecture</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="#browser-extension">Extension</a> •
    <a href="#deployment">Deployment</a> •
    <a href="#testing">Testing</a>
  </p>
</div>

---

Most cloud bookmark managers treat your reading list, private links, and notes as server-readable rows. **Tessera** flips that model: your browser is the source of truth, every record is encrypted on-device before hitting the wire, and the relay server is strictly an opaque, monotonic sync log.

> [!IMPORTANT]
> **Zero-Knowledge Guarantee:** Your 256-bit Master Key is generated, unwrapped, and held exclusively on your devices. Plaintext URLs, titles, descriptions, notes, tags, collections, reader text, and Private Vault configuration never leave the client unencrypted. The API server and database store only authenticated ciphertext (`XChaCha20-Poly1305`) bound to each delta's entity type and ID.

---

## Demo

<!-- Replace this placeholder with your recorded GIF once ready: -->
<!-- ![Tessera Demo](docs/demo.gif) -->

> Demo GIF coming soon. Try the live web app at **[tesserabm.pages.dev](https://tesserabm.pages.dev)**.

---

## At a Glance

| Principle | How Tessera Implements It |
| :--- | :--- |
| **Local-first speed** | In-memory state + O(1) per-record IndexedDB persistence (`tessera_v1_bm_<id>`) — edits apply instantly with zero network wait. |
| **Zero-knowledge sync** | `XChaCha20-Poly1305` with 24-byte random nonces + AEAD AAD binding (`tessera-v2:<entityType>:<entityId>`) prevents cross-entity swap and tombstone replay. |
| **Conflict-free convergence** | Hybrid Logical Clocks (HLC), per-field LWW registers, and LWW-Element-Sets for tags merge concurrent offline edits deterministically. |
| **Near real-time updates** | Same-browser tabs sync in `< 2 ms` via `BroadcastChannel`; cross-device peers wake immediately on authenticated SSE `{ seq }` hints. |
| **Isolated Private Vault** | Separate 7-digit PIN and Vault Master Key, WebAuthn PRF passkey unlock, encrypted Recovery Kit, auto-lock, and optional wipe-after-N-attempts. |
| **Zero third-party leaks** | No external font CDNs, no remote favicon proxy, no server-side reader scraper, no analytics, and no AI pipelines. |

---

## Features

### Library, Views & Customization
- **Four responsive layouts:** Row-major **Masonry Grid** (orders items left-to-right — `1 | 2`, `3 | 4` — so newest and filtered results always sit at the top without equal-height row gaps), **Gallery Grid**, **Compact List**, and **Table View**.
- **Faceted filtering & sorting:** Filter directly from the toolbar (Pinned, Favorites, With Notes, Unread/With Previews, etc.) with persistent sort order and clean **Select mode** bulk actions (move, tag, archive, trash, restore, purge).
- **Nested collections & curated icons:** Multi-level subcollection trees with cycle-safe reparenting, strict ID-based deletion, and a curated icon + emoji picker.
- **Themes & typography:** Light, dark, and popular community themes alongside selectable UI fonts — all bundled locally.
- **Deterministic local search (zero AI):** Instant fuzzy ranking using prefix, substring, subsequence, and Sørensen–Dice trigram matching across titles, URLs, descriptions, notes, tags, saved reader passages, highlights, and archive snapshots — 100% in-memory on device with `WeakMap`-cached text extraction.

### Private Vault
- **Hard cryptographic isolation:** Sealed behind a dedicated 7-digit PIN and separate 256-bit Vault Master Key, completely isolated from the main account Master Key.
- **Cross-device Vault sync:** Encrypted `vault_config` syncs across authenticated sessions with HLC ordering. Changing the PIN automatically locks other active sessions until re-unlocked; deltas for locked Vault items defer safely (capped, multi-pass replay) and decrypt automatically on unlock.
- **Fail-closed safety:** Locked Vault mutations, exports, `CommandPalette` searches, backups, and `forceFullPush` refuse to strip Vault encryption or leak Vault hostnames/favicons.
- **Modern recovery options:** Optional **WebAuthn PRF passkey unlock** (separate `prfSalt` + `userVerification: 'required'`) and passphrase-encrypted **Recovery Kit**.
- **Hardened controls:** Auto-lock timer, serialized `unlockVaultAsync()` race guard, key-epoch envelope invalidation, and configurable wipe-after-N-attempts (`0` disables auto-wipe).

### Reading, Archiving & Hygiene Tools
- **Local Reader Mode & Highlights:** Fetches readable article content directly from the origin (credentials & referrer omitted, SSRF-guarded before fetch and after redirect) with passage highlights and inline notes.
- **Offline Archives (deduplicated):** Saves snapshots locally for link-rot protection without duplicating body text across `text` and `paragraphs`.
- **R2 Blob Offload:** Reader and archive payloads over `128 KB` encrypt client-side (with AAD binding) and upload directly via presigned R2 URLs referenced by `SyncDelta.blobKeys`, keeping sync deltas tiny (`< 1 KB`).
- **Tools menu:** One-click **Metadata Backfill** for bare/imported bookmarks (bounded cache, Vault-safe), **Link Health** checks (direct from device), and **Duplicate Detection & Merge** (strictly respects Library vs. Vault boundaries).
- **Universal Import & Export:** Import Netscape HTML (Chrome, Brave, Firefox, Zen, Edge, Safari, Arc), Raindrop CSV, and Pocket HTML/CSV. Export nested Netscape HTML, safe Markdown (escapes text/URLs/fences and excludes Vault/trash), encrypted snapshots, or optional client-encrypted GitHub Gist backups (validated hex `gistId`, no PAT forwarding to arbitrary `raw_url`s).

### Account Management & Recovery
- **Username & email management:** Optional username login so your email stays private in the UI, password-verified email changes, and full session revocation on password change or account deletion.
- **Step-up re-authentication:** Enabling 2FA or adding/verifying/removing a backup recovery email requires current password proof (`authKeyHash`) alongside your session.
- **TOTP 2FA & recovery options:** Authenticator app TOTP with bounded hashed backup codes, verified backup recovery email, and zero-knowledge **Account Recovery Key**.
- **Clean multi-account isolation:** Logout and account deletion wipe decrypted state, locked/unlocked Vault keys, `masterKey`, `pendingDeltas`, Gist PAT, metadata cache, audit logs, UI drafts, and the SW media cache.

---

## Security & Threat Model

| Layer | Design & Controls |
| :--- | :--- |
| **Client auth & wrapping** | `PBKDF2-SHA256` (600,000 rounds) → `HKDF-SHA256` split into `authKey` and `encKey`; v2 accounts use opaque 32-byte random salts independent of email/username. |
| **Vault key derivation** | `PBKDF2-SHA256` (`120k` PIN, `210k` passphrase, `25k` verification hash) with native WebCrypto acceleration and `HKDF-SHA256` domain separation for device sessions. |
| **Record & delta encryption** | `XChaCha20-Poly1305` with 24-byte CSPRNG nonces; sync deltas bind `tessera-v2:<entityType>:<entityId>` as AEAD Additional Authenticated Data (AAD). |
| **Server auth & sessions** | `HMAC-SHA256` auth key verification with timing-safe equality; short-lived JWT access tokens with `token_version` revocation; rotating refresh tokens with grace window (strict `graceWindowMs > 0` guard) and full family revocation on replay. |
| **DB secrets & OTPs** | TOTP secrets encrypted at rest with `AES-256-GCM`; Redis OTP checks execute via a single atomic Lua script (`VERIFY_OTP_LUA`) in `UpstashRestCacheStore`. |
| **Edge & request hardening** | `onRequest` auth + rate limit before `56 MiB` push body parsing; baseline HTTP security headers (HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`); production CORS allowlist supporting `chrome-extension://` and `moz-extension://`. |
| **Client XSS & SSRF defenses** | Strict `http:`/`https:` schema validation (`HttpUrlSchema`, `safeHttpUrl`), zero raw DOM injection sinks, hardened `isPrivateOrLocalHost` (blocks `::`, `::ffff:*`, `100.64.0.0/10`, `.internal`, trailing dots without false-blocking `fcc.gov`/`fdic.gov`), and `AbortSignal.timeout` on transport calls. |
| **Service worker safety** | Offline shell + media cache (`tessera-media-v1`) restricted to CORS-readable `image/*` responses (skips opaque responses, skips `> 512 KB` when `Content-Length` is known, capped at 100 entries, wiped on logout). |

---

## How Sync Works

Tessera splits the **durable data plane** from the **realtime notification plane**:

```text
  Local Mutation (UI / Extension)
    ├─► Immediate memory update + O(1) per-record IndexedDB write (< 1 ms)
    ├─► BroadcastChannel ping to same-browser tabs (< 2 ms, zero network)
    └─► Coalesced outbox (60 ms debounce / 250 ms maxWait)
          ├─► Small metadata edits ──► field-level `bookmark_patch` (~200 B)
          ├─► Large reader/archive (> 128 KB) ──► encrypted R2 blob + `blobKeys`
          └─► Seal with XChaCha20-Poly1305 + AAD (`entityType`, `entityId`)
                │
                ▼
         POST /api/sync/push  (atomic per-user `seq` + `UNIQUE (user_id, delta_id)`)
                │   └─► On HTTP 400: bisect chunk & dead-letter bad delta (no queue stall)
                ▼
         PostgreSQL commit
                ├─► Update Upstash Redis `latest_seq` read shield
                └─► Publish `{ "seq": N }` hint via `SyncNotifier`
                      │
                      ▼
         GET /api/sync/events  (authenticated SSE stream over fetch)
                      │
                      ▼
         POST /api/sync/pull  (cursor pagination + stalled-cursor guard)
                      │
                      ▼
         Deterministic CRDT merge (HLC + per-field LWW + tag LWW-Element-Set)
```

- **Compaction & GC:** `/api/sync/checkpoint` prunes old `sync_changelog` rows behind a compacted encrypted snapshot while marking superseded snapshots `'deleted'` with a **24-hour grace window** so in-flight downloads never hit `404`.
- **Background maintenance:** An hourly server timer runs `pruneExpiredSessions()` (keeping the 30-day refresh replay history intact) and `runBlobGarbageCollection()`.
- **Multi-replica note:** `InMemorySyncNotifier` covers single-instance deploys cleanly; swap behind the `SyncNotifier` interface for Postgres `LISTEN/NOTIFY` or TCP Redis Pub/Sub when scaling to multiple API replicas.

---

## Architecture

```text
  Web App (Cloudflare Pages)                 Browser Extension (Chrome / Firefox MV3 v2.2.0)
  tesserabm.pages.dev                        Popup • Side Panel • Background Worker • Omnibox
                  │                                           │
                  └───────────────────┬───────────────────────┘
                                      │ HTTPS + SSE (Bearer JWT, AAD-bound E2EE ciphertext)
                                      ▼
                     API Server (Render — API-only Docker container)
                     server/src/index.ts  (Fastify 5 on Bun)
                     • /api/auth/*     (v2 KDF, JWT, refresh rotation, TOTP, step-up, OTP)
                     • /api/sync/push  (onRequest auth, atomic per-user seq, idempotency)
                     • /api/sync/pull  (cursor pagination + Redis latest_seq shield)
                     • /api/sync/events (SSE invalidation stream, preClose clean drain)
                     • /api/blobs/*    (optional R2/S3 SigV4 presigned uploads + GC)
                       │                     │                     │
                       ▼                     ▼                     ▼
               Neon PostgreSQL        Upstash Redis       Brevo / Resend HTTP API
             (durable changelog,     (rate limits, Lua    (OTP delivery over HTTPS
              users, sessions,        atomic OTPs, seq     port 443 — bypasses SMTP
              blob accounting)        read shield)         blocks on free hosts)
```

### Monorepo Layout

```text
.
├── packages/
│   ├── schemas/        # Zod contracts (Bookmarks, HLC, Tags, Collections, Vault, Auth, Sync)
│   ├── core/           # LocalStoreEngine, MutationLog, Crypto/AAD, HLC/CRDTs, R2 blob offload, Search
│   └── sdk/            # Typed plugin SDK and validated capability-gated RPC dispatcher
├── apps/
│   ├── web/            # React 19 + Vite PWA (deployed on Cloudflare Pages)
│   └── extension/      # Manifest V3 extension v2.2.0 (Chrome, Brave, Edge, Arc, Firefox, Zen)
├── server/             # API-only Fastify 5 backend (Postgres, SQLite dev fallback, Redis, R2, Mailer)
├── extensions/
│   ├── html-import/    # Netscape HTML, Raindrop CSV, Pocket importer & nested exporter
│   └── markdown-export/# Reference Markdown export plugin
├── scripts/            # SQLite/Turso → PostgreSQL migration utility
├── Dockerfile          # Multi-stage API-only Alpine container (exec bun, SIGTERM-safe)
├── docker-compose.yml  # Self-hosted API + PostgreSQL 16 stack
├── turbo.json          # Turborepo pipeline
└── package.json        # Bun workspaces
```

---

## Quick Start

### Prerequisites
- [Bun](https://bun.sh) **v1.3+**

### 1. Clone & install

```bash
git clone https://github.com/BhaveshP888/Tessera-Auth.git
cd Tessera-Auth
bun install
```

### 2. Configure environment

Copy `.env.example` to `.env` and set your local or cloud values (`JWT_SECRET`, `AUTH_PEPPER`, `TOTP_ENCRYPTION_KEY`, plus optional `DATABASE_URL`, `UPSTASH_REDIS_REST_*`, `R2_*`, and email provider keys).

### 3. Run database migrations (PostgreSQL)

```bash
bun run db:migrate
```

*(When `DATABASE_URL` is unset in local development, the server automatically falls back to local SQLite.)*

### 4. Start dev servers

```bash
bun run dev
```

- **Web App:** `http://localhost:3000`
- **API Server:** `http://localhost:8787`

---

## Browser Extension

The **v2.2.0** Manifest V3 extension supports **Chrome, Brave, Edge, Arc, Firefox, and Zen**:
- Quick-save popup, context menu capture, and silent **Save All Open Tabs**.
- Local DOM metadata extraction (title, description, `og:image`, favicon, selected text) directly from the active tab.
- Side panel with **SSE realtime sync**, Reader Mode, content search, highlights, duplicate merge, link-health checks, metadata backfill, and Private Vault controls (passkey unlock + Recovery Kit).
- **Shortcuts:** `Ctrl/Cmd+Shift+Y` (popup) · `Alt+Shift+T` (save active tab) · `Alt+Shift+A` (save all tabs) · `Alt+Shift+P` (side panel).
- **Omnibox:** Type `tessera <url>` to save, or `tessera <query>` to search inside the web app.
- Store listing & permission disclosures: [`apps/extension/STORE_LISTING.md`](apps/extension/STORE_LISTING.md).

### Build & Package Store Archives

```powershell
# PowerShell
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

Generated archives:
- `apps/extension/release/tessera-chrome-v2.2.0.zip`
- `apps/extension/release/tessera-firefox-v2.2.0.zip`

### Load Unpacked
- **Chrome / Brave / Edge / Arc:** `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `apps/extension/dist`.
- **Firefox / Zen:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `apps/extension/dist/manifest.json`.

> [!NOTE]
> The API server's production CORS config allows `chrome-extension://` and `moz-extension://` origins alongside your configured `CORS_ORIGIN`.

---

## Deployment

### Recommended Free Stack (Split Frontend + API)

| Layer | Service | Key Configuration |
| :--- | :--- | :--- |
| **Web Frontend** | Cloudflare Pages | Build: `bunx turbo run build --filter=@tessera/web`, output: `apps/web/dist`, env: `VITE_API_URL=https://<api-host>` |
| **API Server** | Render Free (Docker) | Uses [`Dockerfile`](Dockerfile), runs pending migrations on boot, handles `SIGTERM` via `exec bun` |
| **Database** | Neon PostgreSQL (Free) | `DATABASE_URL` (pooled) + `DATABASE_URL_UNPOOLED` (direct for migrations) |
| **Cache / Rate Limits** | Upstash Redis (Free) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` |
| **Email OTP** | Brevo *(300/day free, no domain required)* or Resend *(3k/mo free)* | `BREVO_API_KEY` (or `RESEND_API_KEY`) + `EMAIL_FROM` |
| **Blob Storage** *(optional)* | Cloudflare R2 | `R2_*` vars (powers large reader/archive offload & snapshots; safely disabled when unset) |

```env
NODE_ENV=production
DATABASE_URL=postgresql://user:password@host/dbname?sslmode=verify-full
DATABASE_URL_UNPOOLED=postgresql://user:password@host/dbname?sslmode=verify-full
UPSTASH_REDIS_REST_URL=https://your-redis.upstash.io
UPSTASH_REDIS_REST_TOKEN=your-upstash-token
JWT_SECRET=<64-hex-chars>
AUTH_PEPPER=<distinct-64-hex-chars>
TOTP_ENCRYPTION_KEY=<64-hex-chars>
CORS_ORIGIN=https://tesserabm.pages.dev
TRUST_PROXY_HOPS=1
BREVO_API_KEY=<your-brevo-key>
EMAIL_FROM=Tessera <your-verified-sender@example.com>
```

> [!TIP]
> **Keep Render Free warm:** Ping `GET https://<api-host>/healthz` every 12 minutes (e.g., UptimeRobot or cron-job.org). `/healthz` never hits Neon or Upstash.
>
> **Why Brevo/Resend instead of SMTP:** Render Free blocks outbound SMTP ports (`25`, `465`, `587`), whereas Brevo and Resend deliver over HTTPS port `443`.

### Self-Hosted (Docker)

```bash
docker compose up -d --build
```

The container runs pending PostgreSQL migrations on boot, exposes `/healthz` (liveness) and `/readyz` (schema readiness including migration `005`), and runs as a non-root user.

---

## Testing

```bash
# Full unit & integration suite
bun test

# Include live PostgreSQL integration tests (use an isolated schema-only Neon branch or Docker PG)
bun test --env-file=.env --timeout 30000

# Strict TypeScript typecheck across all 8 workspace packages
bun run typecheck

# Full monorepo production build
bun run build
```

> [!NOTE]
> `server/test/postgres.integration.test.ts` runs **only** when `TEST_DATABASE_URL` is explicitly set (separate from `DATABASE_URL`). Never point `TEST_DATABASE_URL` at production data — create a dedicated schema-only Neon branch instead (`neon branches create --name ci-test --parent main --schema-only`).

---

## Theme Credits

Color palettes adapted from the following upstream themes:

- **Catppuccin Mocha & Latte** — [catppuccin/catppuccin](https://github.com/catppuccin/catppuccin)
- **Tokyo Night** — [tokyo-night/tokyo-night-vscode-theme](https://github.com/tokyo-night/tokyo-night-vscode-theme)
- **Nord** — [nordtheme.com](https://www.nordtheme.com)
- **Gruvbox Dark** — [morhetz/gruvbox](https://github.com/morhetz/gruvbox)
- **Dracula** — [draculatheme.com](https://draculatheme.com)
- **Monokai** — [monokai.pro](https://monokai.pro)

Tessera is not affiliated with or endorsed by the authors of these themes.
