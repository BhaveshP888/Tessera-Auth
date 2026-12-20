<div align="center">
  <img src="apps/web/public/favicon.svg" width="96" height="96" alt="Tessera Logo" />

  # Tessera
  *Local-first, Zero-Knowledge End-to-End Encrypted Bookmark Manager*

  [![CI](https://img.shields.io/github/actions/workflow/status/BhaveshP888/Tessera-Auth/ci.yml?style=flat-square&label=CI)](https://github.com/BhaveshP888/Tessera-Auth/actions)
  [![Tests](https://img.shields.io/badge/Tests-165%20passed-16a34a?style=flat-square)](https://github.com/BhaveshP888/Tessera-Auth)
  [![Typecheck](https://img.shields.io/badge/TypeScript-Strict%20(12%2F12)-3178c6?style=flat-square)](https://www.typescriptlang.org/)
  [![Runtime](https://img.shields.io/badge/Bun-%3E=1.2-fbf0df?logo=bun&logoColor=black&style=flat-square)](https://bun.sh)
  [![Privacy](https://img.shields.io/badge/Zero--AI%20%26%20E2EE-rose?style=flat-square)](https://tessera-auth.vercel.app/)

  [Features](#features) • [Architecture](#architecture) • [Quick Start](#quick-start) • [Browser Extension](#browser-extension) • [Deployment](#deployment) • [Testing](#testing)

</div>

---

Tessera is an offline-capable, local-first bookmark manager engineered for speed, privacy, and absolute user sovereignty. It combines cryptographic Zero-Knowledge sync, an isolated private vault, deterministic local search, and an extensible sandboxed plugin system—with zero remote AI inference or tracking.

> [!IMPORTANT]
> **Zero-Knowledge Guarantee:** 256-bit master encryption keys are generated entirely inside your browser or device. Plaintext URLs, titles, notes, and tags never leave your machine unencrypted. Relay servers and cloud databases only ever store and route opaque authenticated ciphertext envelopes (`XChaCha20-Poly1305`).

---

## Features

- **Local-First & Offline Resilience:** Operates with sub-millisecond local state via memory and storage adapters. Syncs seamlessly in the background when connectivity returns.
- **Hardware-Accelerated Zero-Knowledge Crypto:** Derives client authentication and encryption keys via `PBKDF2-SHA256` (600,000 rounds) and `HKDF-SHA256` using the native browser Web Cryptography API (`crypto.subtle`) for instant sub-100ms unlocks.
- **Isolated Private Vault:** Extra-sensitive bookmarks stay sealed behind a dedicated 7-digit numeric PIN, encrypted at rest with an isolated Vault Master Key, auto-lock timers, and automatic local wipe protection after configured failed attempts. Optional passkey unlock wraps the Vault key with a local WebAuthn PRF secret on supported authenticators, and a passphrase-encrypted Recovery Kit can restore access with a new PIN (the kit stores only ciphertext).
- **Deterministic Instant Search (Zero AI):** As-you-type in-memory fuzzy ranking with prefix, substring, subsequence, and Sørensen–Dice character trigram matching across bookmark titles, URLs, descriptions, notes, and tags, saved reader content, highlights, and archive snapshots, with local match snippets. No embeddings, no vector databases, and zero external API calls.
- **Reader Mode, Highlights & Offline Archives:** Capture readable page text on demand directly from the page's own origin on your device, search saved passages in-reader, keep highlights with notes, and save an offline-readable archive snapshot for link-rot resilience. Page content is fetched directly from the site with credentials and referrers omitted, stored locally with the bookmark, and never sent through a Tessera reader proxy.
- **Local Link Health & Duplicate Merge:** Check links directly from your device without a proxy, track broken/unreachable/redirect status, and review duplicate groups to merge supporting fields into a chosen primary record. Duplicates are soft-deleted to Trash, and Vault and library records never merge across boundaries.
- **Save All Open Tabs:** Save all eligible tabs in the current window from the extension shortcut or side panel, with URL normalization, duplicate skipping, and quick-save tags.
- **Conflict-Free Multi-Device Sync:** Vector clocks and field-level Last-Write-Wins (LWW) delta reconciliation with persistent tombstones to prevent resurrection of deleted entities across devices.
- **Nested Collections, Trash & Bulk Actions:** Unlimited-folder collection trees with cycle-safe reparenting, soft-delete Trash with one-click Undo/restore/purge, multi-select bulk actions, and persistent sorting (newest, oldest, updated, title, domain).
- **Universal Importer & Faithful Exporter:** Import Chrome/Firefox/Safari/Edge/Arc Netscape HTML, Raindrop.io CSV, and Pocket HTML/CSV exports with nested folder reconstruction, tag migration, duplicate skipping, and date preservation. Export back to faithful nested Netscape HTML.
- **Installable PWA + Share Target:** Web app manifest, offline app-shell service worker, app shortcuts, and Web Share Target support so links shared from mobile or desktop open straight into the Add Bookmark flow.
- **Scale-Ready Storage & Rendering:** IndexedDB-backed storage adapter with automatic migration from legacy localStorage, plus windowed/windowing-friendly bookmark rendering and lazy app-shell code splitting.
- **Local-Only Bookmark Enrichment:** Autofill derives a fallback title and the bookmarked site's own `/favicon.ico` on-device from the URL—no server-side metadata proxy, automatic page scraping, third-party favicon services, or remote font CDNs. Optional reader/archive capture only fetches page text when you explicitly request it.
- **Sandboxed Capability-Gated Extensions:** Extensible architecture where plugins communicate over typed RPC with granular permission boundaries (`bookmarks.read`, `bookmarks.write`, `tags.write`).
- **Encrypted GitHub Gist Backups:** Client-side zero-knowledge backups directly to private GitHub Gists, encrypted with your Master Key before transmission.

---

## Architecture

```
                    ┌──────────────────────────────────────────────┐
                    │               Client Browser                 │
                    │                                              │
                    │   User Password  ──►  WebCrypto PBKDF2      │
                    │                       (600k rounds)          │
                    │                             │                │
                    │                  ┌──────────┴──────────┐     │
                    │                  ▼                     ▼     │
                    │               authKey               encKey   │
                    │            (SHA256 hash)               │     │
                    │                  │              wraps MasterKey
                    └──────────────────┼─────────────────────┼─────┘
                                       │                     │
                             Over TLS  │ authKeyHash         │ wrappedKey
                                       ▼                     ▼
                    ┌──────────────────────────────────────────────┐
                    │          Fastify Serverless Relay            │
                    │                                              │
                    │     • Authenticates via authKeyHash          │
                    │     • Verifies registration OTP / WebAuthn   │
                    │     • Never sees plaintext or raw passwords  │
                    └──────────────────┬───────────────────────────┘
                                       │
                                       ▼
                    ┌──────────────────────────────────────────────┐
                    │             PostgreSQL (Neon/Self-hosted)               │
                    │                                              │
                    │   • Encrypted Sync Changelog (Deltas)        │
                    │   • User Accounts & Device Sessions          │
                    └──────────────────────────────────────────────┘
```

### Monorepo Structure

```text
.
├── packages/
│   ├── schemas/        # Zod models for Bookmarks, Tags, Collections, and Sync Deltas
│   ├── core/           # Local engine, WebCrypto primitives, Vault session, and Trigram search
│   └── sdk/            # Typed extension SDK and capability gatekeeper RPC dispatcher
├── apps/
│   ├── web/            # React 19 + Vite SPA with code-split modal architecture
│   └── extension/      # Manifest V3 browser extension (Firefox & Chrome popup, background workers)
├── server/             # Fastify zero-knowledge relay and WebAuthn Passkeys
├── extensions/
│   ├── html-import     # Netscape HTML, Raindrop CSV, and Pocket importer & nested exporter
│   └── markdown-export # Reference extension for structured Markdown export
├── api/                # Pre-bundled Vercel serverless function entrypoints
├── docker-compose.yml  # Single-container production deployment definition
├── Dockerfile          # Multi-stage Alpine container packaging backend and web SPA
├── turbo.json          # Turborepo task pipeline configuration
└── package.json        # Bun workspace configuration
```

---

## Quick Start

### Prerequisites
- [Bun](https://bun.sh) (v1.2 or higher)

### 1. Clone & Install

```bash
git clone https://github.com/BhaveshP888/Tessera-Auth.git
cd Tessera-Auth
bun install
```

### 2. Start Development Environment

Starts the Web App, Sync Relay Server, and Extensions concurrently:

```bash
bun run dev
```

- **Web Application:** `http://localhost:3000`
- **Sync Relay:** `http://localhost:8787`

---

## Browser Extension

Tessera includes a Manifest V3 browser extension for quick-saving bookmarks, right-click context menu capture, and instant synchronization with your library. Its side panel adds page-content search, reader mode with highlights, offline archive snapshots, local link-health checks, duplicate merge, Vault security controls (passkey unlock and Recovery Kit export/restore), and save-all-tabs support.

- **Keyboard shortcuts:** `Ctrl/Command+Shift+Y` opens the quick-save popup, `Alt+Shift+T` saves the current page silently, `Alt+Shift+A` saves all open tabs in the current window, and `Alt+Shift+P` opens the side panel.
- **Omnibox:** type `tessera <url>` in the address bar to save a bookmark directly, or `tessera <text>` to open Tessera search.
- **Store listing kit:** see [`apps/extension/STORE_LISTING.md`](apps/extension/STORE_LISTING.md) for listing copy, permission justifications, privacy disclosures, and packaging steps.

### Build Extension Bundles

```bash
bun run build
```

Compiled extension artifacts are generated in `apps/extension/dist/`.

### Installation in Mozilla Firefox
1. Navigate to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Select `apps/extension/dist/manifest.json`.

### Installation in Google Chrome / Brave / Edge / Arc
1. Navigate to `chrome://extensions`.
2. Toggle **Developer mode** on (top-right corner).
3. Click **Load unpacked** and select the `apps/extension/dist` folder.

---

## Deployment

### Option A: Vercel + Neon Postgres (Serverless Cloud)

Deploy Tessera 24/7 without managing infrastructure:

1. Push to your GitHub repository and import the project into [Vercel](https://vercel.com).
2. Create a Neon Postgres project and run the migrations against it (`DATABASE_URL_UNPOOLED=... bun run db:migrate`).
3. Configure the following Environment Variables in **Project Settings -> Environment Variables**:
   ```env
   DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
   DATABASE_URL_UNPOOLED=postgresql://user:password@host/dbname?sslmode=require
   UPSTASH_REDIS_REST_URL=https://your-redis.upstash.io
   UPSTASH_REDIS_REST_TOKEN=your-upstash-token
   JWT_SECRET=your-random-64-character-hex-secret
   AUTH_PEPPER=your-distinct-random-64-character-hex-pepper
   TOTP_ENCRYPTION_KEY=your-random-64-character-hex-key
   CORS_ORIGIN=https://your-web-app.vercel.app
   RESEND_API_KEY=re_your_resend_api_key
   SMTP_FROM=Tessera <onboarding@resend.dev>
   ```
4. Deploy. Vercel automatically runs `bun run vercel-build` to build the React client and server, and the catch-all `api/[...path].js` handler forwards `/api/*` to the Fastify relay.

> [!TIP]
> For production email delivery directly to users' primary inboxes, configure a custom domain in Resend and update `SMTP_FROM` to `Tessera <auth@yourdomain.com>`.

### Option B: Docker / Self-Hosted

Tessera ships with a multi-stage Docker image serving both the Fastify Relay API and the static React web bundle on a single port, backed by PostgreSQL. The container applies pending migrations on startup.

```bash
# Create a .env with POSTGRES_PASSWORD, JWT_SECRET, AUTH_PEPPER, TOTP_ENCRYPTION_KEY, etc.
docker compose up -d --build
```

Or using Docker CLI directly against an external PostgreSQL database:

```bash
# Build image
docker build -t tessera .

# Run (requires a reachable PostgreSQL database and all production secrets)
docker run -d \
  --name tessera \
  -p 8787:8787 \
  -e DATABASE_URL='postgresql://user:password@host:5432/tessera?sslmode=require' \
  -e JWT_SECRET=... \
  -e AUTH_PEPPER=... \
  -e TOTP_ENCRYPTION_KEY=... \
  -e CORS_ORIGIN='http://localhost:8787' \
  --restart unless-stopped \
  tessera
```

Access your self-hosted instance at `http://localhost:8787`.

---

## Testing

Run the full automated test suite across cryptography primitives, vault session memory safety, vector clock causality, fuzzy trigram search, server relay, privacy safeguards, and extension capabilities:

```bash
# Run unit and integration tests
bun test

# Run static type checking across all 8 monorepo packages
bun run typecheck
```
