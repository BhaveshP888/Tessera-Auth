<div align="center">
  <img src="apps/web/public/favicon.svg" width="84" height="84" alt="Tessera logo" />

  # Tessera

  **A local-first, end-to-end encrypted bookmark manager.**

  Save links, images, PDFs, and notes. Organize them your way, sync across devices, and share curated pages — without giving the server the keys to your data.

  <p>
    <a href="https://github.com/BhaveshP888/Tessera-Auth/actions">
      <img src="https://img.shields.io/github/actions/workflow/status/BhaveshP888/Tessera-Auth/ci.yml?style=flat-square&label=CI" alt="CI" />
    </a>
    <img src="https://img.shields.io/badge/Extension-v2.2.0%20MV3-8b5cf6?style=flat-square" alt="Extension v2.2.0" />
    <img src="https://img.shields.io/badge/Bun-%3E%3D1.3-fbf0df?logo=bun&logoColor=black&style=flat-square" alt="Bun >= 1.3" />
    <img src="https://img.shields.io/badge/License-AGPL--3.0-blue?style=flat-square" alt="License AGPL-3.0" />
    <a href="https://tesserabm.pages.dev">
      <img src="https://img.shields.io/badge/Live-tesserabm.pages.dev-0ea5e9?style=flat-square" alt="Live App" />
    </a>
  </p>

  <p>
    <a href="#try-it">Try it</a> •
    <a href="#highlights">Features</a> •
    <a href="#privacy-and-security-in-plain-english">Privacy</a> •
    <a href="#how-it-works">Architecture</a> •
    <a href="#run-locally">Run locally</a> •
    <a href="#browser-extension">Extension</a> •
    <a href="#self-hosting">Self-hosting</a>
  </p>
</div>

---

## What is Tessera?

Tessera keeps your library on your own device first. It saves instantly, works offline, and only talks to a server when you sign in to sync or publish a Mosaic.

You do not need an account to use the web app or to open a shared Mosaic. An account is only required for syncing between devices and creating Mosaics.

Tessera has no AI features, no analytics, and no ad tracking.

## Try it

Open **[tesserabm.pages.dev](https://tesserabm.pages.dev)**.

- First-time signed-out visitors get a small demo library they can clear in one click.
- After clearing it, the app works as a local-only bookmark manager with no account.
- Sign in when you want encrypted sync across devices or want to create Mosaics.

---

## Highlights

### Save more than links
Store links, PDFs, Markdown or plain-text notes, and images pasted from your clipboard or added by URL. Add titles, descriptions, notes, tags, and folders to everything.

### Browser extension
Save the current page, all open tabs, or a right-click selection from Chrome, Brave, Edge, Arc, Firefox, or Zen. The side panel adds reader mode with highlights, offline archives, link checks, duplicate cleanup, and Private Vault controls.

### Search and views
Search titles, URLs, descriptions, notes, and tags instantly on your device. Switch between grid, gallery, list, and table views, then filter, sort, or act on many bookmarks at once.

### Folders that behave like folders
Nested folders show only their direct contents, just like a file manager, with clickable breadcrumbs so you never lose your place. Tags, favorites, pinned items, and custom icons are there when you need more.

### Mosaics — shareable curated pages
Turn bookmarks and short notes into a polished page with sections, layouts, themes, badges, and featured tiles, then share an unlisted encrypted link. The decryption key stays in the URL fragment, viewers need no account, and Mosaic pages load no analytics, remote fonts, or remote images.

### Private Vault
Lock sensitive bookmarks behind a separate Vault key. New vaults default to a strong password (Argon2id) with an optional PIN and an honest warning about PIN strength, plus passkey unlock, an encrypted recovery kit, auto-lock, and optional wipe after failed attempts.

### Private sync
Changes save locally first and keep working offline. Encrypted updates merge across devices automatically when you are online, including settings and Private Vault state.

### Import, export, and backup
Import from Netscape HTML (Chrome, Firefox, Edge, Safari, Arc), Raindrop, or Pocket. Export as HTML or Markdown, download an encrypted `.tessera` backup protected by its own passphrase, or use the plaintext JSON export that omits keys and the vault by default.

### Account security
Create an account with email and a one-time code. Add TOTP two-factor authentication, a recovery email, and a zero-knowledge Account Recovery Key, and review or revoke active sessions.

### Bundled themes
Choose from light, dark, and community themes with fonts bundled into the app. Nothing is fetched from a font CDN.

---

## Privacy and security in plain English

Your bookmark and note contents are encrypted on your device before they are synced. The server stores ciphertext and cannot read your library, your notes, or the contents of your Mosaics.

**What the server can see:** your account email, encrypted payload sizes, when you sync, Mosaic metadata such as its ID, visibility, and expiry, and standard request data that hosting providers see (for example IP address and timestamps). It cannot see bookmark URLs, titles, descriptions, notes, tags, folders, or decrypted page contents.

**Mosaic links are capability links:** anyone who has the full link, including the part after `#`, can view that Mosaic. Treat the link like a password and share it only with people you trust. The key in the URL fragment is never sent to the server, and shared Mosaic pages are excluded from search engines.

**The Private Vault has its own key:** Vault items are encrypted separately from the rest of your library and are excluded from plaintext exports by default.

**You are responsible for keeping a way back in:** if you lose your devices and do not have your Account Recovery Key or an encrypted `.tessera` backup passphrase, your data cannot be recovered. No one, including the server operator, can reset it for you.

For the full threat model, cryptography details, and how to report a vulnerability, see [`SECURITY.md`](SECURITY.md).

---

## How it works

```text
┌────────────────────────────────┐      ┌────────────────────────────────┐
│  On your device                │      │  Static web host               │
│  Web app (PWA) + Extension     │◀─────│  HTML, JS, CSS (no secrets)    │
│  Local browser storage         │      └────────────────────────────────┘
└───────────────┬────────────────┘
                │ HTTPS: encrypted sync + auth
                ▼
┌────────────────────────────────┐      ┌────────────────────────────────┐
│  API server (Fastify on Bun)   │─────▶│  PostgreSQL                     │
│  auth • sync • Mosaics         │      │  accounts, encrypted data      │
└───────┬───────────┬────────────┘      └────────────────────────────────┘
        │           │
        ▼           ▼
   Upstash Redis   Email provider        Optional: R2/S3 for large
   rate limits,    OTP delivery          encrypted blobs
   OTP counters
```

- **Web app and extension:** run on your device, keep the local library, and encrypt or decrypt everything. The web app stores data in IndexedDB; the extension uses browser extension storage. Both talk to the same API.
- **API server:** a Fastify app running on Bun. It handles accounts, sync, Mosaics, optional link-preview fetching, and presigned URL requests for large encrypted blobs. It never receives your encryption keys or plaintext library.
- **PostgreSQL:** stores accounts, sessions, the encrypted sync log, encrypted Mosaics, and blob records. Local development falls back to SQLite when no PostgreSQL URL is configured.
- **Upstash Redis:** handles rate limiting and one-time-code attempt counters. It is not a store for bookmarks or encryption keys. Production needs it; local development uses an in-memory store.
- **Email provider:** Brevo, Resend, or SMTP deliver signup and login codes. In local development, codes are printed in the API terminal instead.
- **R2/S3-compatible storage (optional):** holds large encrypted reader/archive payloads. If it is not configured, that feature is simply disabled.

### How sync works

Edits apply immediately in the interface and are saved locally. A background queue encrypts each change, uploads it to the API, and other signed-in devices are notified so they can pull the new ciphertext and decrypt it locally.

If two devices edit while offline, changes merge without clobbering unrelated fields: timestamps and version clocks decide the order, and field-level updates keep both sides' edits where possible.

Shared Mosaic pages (`/s/<id>`) work separately from sync. The page fetches only the encrypted document and its metadata, then decrypts it in your browser using the key from the URL fragment.

---

## Run locally

### What you need

- [Bun](https://bun.sh) 1.3 or newer
- Git

PostgreSQL, Docker, Upstash, and an email provider are optional for local development.

### 1. Clone and install

```bash
git clone https://github.com/BhaveshP888/Tessera-Auth.git
cd Tessera-Auth
bun install
```

### 2. Create a local environment file

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Then choose one database setup:

- **Quick setup (SQLite):** leave `DATABASE_URL` and `DATABASE_URL_UNPOOLED` empty. No migration step is needed. The API prints signup codes in its terminal.
- **PostgreSQL:** set `DATABASE_URL` and `DATABASE_URL_UNPOOLED`, then run `bun run db:migrate`.

Development secrets can be any random 32+ character strings. Do not reuse production values.

### 3. Start the app

```bash
bun run dev
```

- **Web app:** `http://localhost:3000`
- **API server:** `http://localhost:8787` (`/healthz` for liveness, `/readyz` for database readiness)
- **Extension build:** watches and writes to `apps/extension/dist`

> If you are not using PostgreSQL, make sure both database URLs are blank in `.env`. Otherwise the API will try to connect to the example host and fail.

---

## Browser extension

The extension shares the same account and encrypted sync as the web app. It is installed from a local build or a packaged release archive; load it unpacked in development or install the extracted package.

### Build and package

For local development, the default build already targets the local API:

```bash
bun run --cwd apps/extension build
```

For a deployed API and web app:

```bash
# macOS / Linux
VITE_API_URL=https://your-api.example \
VITE_ALLOWED_BRIDGE_ORIGINS=https://your-web.example \
bun run --cwd apps/extension build

bun run --cwd apps/extension package
```

```powershell
# Windows PowerShell
$env:VITE_API_URL = "https://your-api.example"
$env:VITE_ALLOWED_BRIDGE_ORIGINS = "https://your-web.example"
bun run --cwd apps/extension build
bun run --cwd apps/extension package
```

Packaged archives are written to `apps/extension/release/` (Chrome and Firefox builds).

### Load it in your browser

- **Chrome, Brave, Edge, Arc:** open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `apps/extension/dist`.
- **Firefox, Zen:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select the `manifest.json` inside the built Firefox package.

### Shortcuts and tips

- `Ctrl/Cmd+Shift+Y` — open the quick-save popup
- `Alt+Shift+T` — save the current page without opening the popup
- `Alt+Shift+A` — save all open tabs in the current window
- `Alt+Shift+P` — open the side panel
- Omnibox: type `tessera <url>` to save a page, or `tessera <query>` to search in the web app

The API automatically allows extension origins (`chrome-extension://` and `moz-extension://`). Set `VITE_ALLOWED_BRIDGE_ORIGINS` to your web app's origin so the extension can communicate with it on that site. See [`apps/extension/STORE_LISTING.md`](apps/extension/STORE_LISTING.md) for permission details.

---

## Self-hosting

Tessera has two server-side pieces: a static web app and an API backed by PostgreSQL. The API never needs your users' encryption keys, so self-hosting is mainly about keeping the API and database available and backed up.

### What you need in production

| Component | Required? | Purpose |
| :--- | :--- | :--- |
| Static web host | Yes | Serves the built web app (`apps/web/dist`), including the `/s/*` Mosaic route |
| API server | Yes | Fastify on Bun; run with the provided `Dockerfile` or directly with Bun |
| PostgreSQL | Yes | Accounts, sessions, encrypted sync data, and Mosaics |
| Upstash Redis | Yes | Rate limiting and OTP attempt counters. Production fails closed without it |
| Email provider | Yes | Brevo, Resend, or SMTP for one-time codes. Brevo and Resend use HTTPS port 443 |
| R2 / S3-compatible storage | No | Large encrypted blobs; leave unset to disable |

Automated server-side backups are not built in. See [Backups](#backups) below.

### Step 1 — Run the API and PostgreSQL with Docker Compose

The included `docker-compose.yml` runs the API and PostgreSQL 16. It does **not** serve the web app.

Create a `.env` file in the repository root:

```env
POSTGRES_PASSWORD=use-a-long-random-password
JWT_SECRET=<openssl rand -hex 32>
AUTH_PEPPER=<a different openssl rand -hex 32>
TOTP_ENCRYPTION_KEY=<a third openssl rand -hex 32>
CORS_ORIGIN=https://app.example.com

UPSTASH_REDIS_REST_URL=https://your-redis.upstash.io
UPSTASH_REDIS_REST_TOKEN=your-upstash-token

# One email provider is required
RESEND_API_KEY=
BREVO_API_KEY=
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM=Tessera <auth@example.com>
```

Then start the stack:

```bash
docker compose up -d --build
```

The API applies pending database migrations on startup and exposes:

- `/healthz` — the process is alive
- `/readyz` — the database and schema are ready

Put the API behind an HTTPS reverse proxy (Caddy, Nginx, Traefik, or your hosting provider). If exactly one proxy sits in front of it, set `TRUST_PROXY_HOPS=1`; leave it at `0` when clients connect directly.

### Step 2 — Build and host the web app

Build the static site with your API URL baked in:

```bash
VITE_API_URL=https://api.example.com bun run --cwd apps/web build
```

Upload `apps/web/dist` to Cloudflare Pages or any static host. Your host must provide:

1. **Single-page fallback:** send all routes to `index.html` so `/s/<id>` works. `apps/web/public/_redirects` does this on Cloudflare Pages.
2. **Mosaic headers:** serve the `/s/*` rules from `apps/web/public/_headers`. On Cloudflare Pages they apply automatically; on other hosts, configure equivalent headers: a strict Content Security Policy, `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `Cache-Control: no-store`.
3. **HTTPS:** required for the PWA, passkeys, and the browser extension.

Finally, set the API's `CORS_ORIGIN` to the exact web origin (comma-separated for multiple origins), for example `https://app.example.com`, and restart the API.

### Step 3 — Point the extension at your server

Rebuild and package the extension with `VITE_API_URL` set to your API and `VITE_ALLOWED_BRIDGE_ORIGINS` set to your web origin, as shown in [Browser extension](#browser-extension).

### Hosted option (free tiers work for small use)

| Piece | Suggested service | Notes |
| :--- | :--- | :--- |
| Web app | Cloudflare Pages | Build `bunx turbo run build --filter=@tessera/web`, output `apps/web/dist`, env `VITE_API_URL=https://<api-host>` |
| API | Render (Docker) | Uses `Dockerfile`; free instances sleep when idle — ping `/healthz` every 12 minutes to keep one warm |
| Database | Neon PostgreSQL | Use the pooled URL for the app and the unpooled URL for migrations |
| Rate limits | Upstash Redis | Required in production |
| Email | Brevo or Resend | HTTPS delivery works on hosts that block outbound SMTP |
| Blobs | Cloudflare R2 (optional) | Leave `R2_*` unset to disable |

Check each provider's current free-tier limits before relying on them for real traffic.

### Backups

- **User data:** users can download an encrypted `.tessera` backup from **Settings → Data & Storage → Backups, Import & Export**. It is protected by a passphrase and includes the library, notes, preferences, Master Key, and sealed Vault.
- **Server data:** schedule a regular `pg_dump` and keep a copy off the database host. For the Docker Compose stack:

  ```bash
  docker compose exec postgres pg_dump -U tessera tessera > tessera-backup.sql
  ```

  Neon Free does not include point-in-time restore, so keep your own dumps if you use it.

---

## Testing and contributing

```bash
# Unit and integration tests
bun test

# Strict TypeScript checks across the workspace
bun run typecheck

# Full production build
bun run build
```

The PostgreSQL integration test is skipped unless `TEST_DATABASE_URL` is set to a disposable database or a schema-only Neon branch. Never point it at production data.

Bug reports and pull requests are welcome. Please report security issues privately as described in [`SECURITY.md`](SECURITY.md), not in a public issue.

---

## Theme credits

Color palettes are adapted from these projects (MIT):

- **Catppuccin Mocha & Latte** — [catppuccin/catppuccin](https://github.com/catppuccin/catppuccin)
- **Tokyo Night** — [tokyo-night/tokyo-night-vscode-theme](https://github.com/tokyo-night/tokyo-night-vscode-theme)
- **Nord** — [nordtheme.com](https://www.nordtheme.com)
- **Gruvbox Dark** — [morhetz/gruvbox](https://github.com/morhetz/gruvbox)
- **Dracula** — [draculatheme.com](https://draculatheme.com)

Tessera is not affiliated with or endorsed by the authors of these themes.

## License

[GNU Affero General Public License v3.0](LICENSE)
