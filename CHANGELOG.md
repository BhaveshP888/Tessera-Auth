# Changelog

All notable changes to **Tessera** (web app, backend API, and browser extension) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.2.0] - 2027-01-01

### Added
- **Argon2id v2 Private Vault & Strong Password unlock mode:** New vaults default to **Strong Password / Passphrase** (12+ chars, not numeric-only) with live strength meter, honest brute-force warning on optional **7-Digit PIN**, domain-separated Argon2id v2 (`19 MiB, t=2, p=1`) with fresh random 16-byte salts, and seamless zero-data-loss upgrade from legacy v1 PBKDF2 PIN vaults.
- **Image, Markdown/text note & PDF bookmark support:** Added bookmark kind handling and viewer support across web and extension.
- **Hybrid metadata auto-enrichment & E2EE user preferences sync:** Added extension background enrichment alarm, opt-in `/api/unfurl` proxy, and encrypted `user_prefs` sync across auth sessions.
- **Strict file-manager nested folders:** Switched nested folders (rebranded from Collections) to direct-only file-manager filtering and counts with clickable breadcrumbs in web and extension.
- **Views, filtering & selection (Web):** Added Gallery and sortable Table view modes with sort/filter chips, moved Pinned and Favorites into a composable Filters menu, and hid bulk checkboxes behind an explicit **Select** mode.
- **Metadata backfill, duplicate merge & self-hosted fonts:** Added shared local metadata backfill ("Refresh Previews") for web and extension, duplicate detection with keep/delete suggestions and merge modal, self-hosted UI & monospace font selector in Settings, and grouped Audit Log / Extensions / Master Key into a **Tools** menu.
- **Lossless Tessera Full Backup (JSON):** Added primary JSON export/restore card in Extension Manager preserving `isPinned`, `isFavorite`, `isArchived`, `notes`, empty subfolders, icons, colors, highlights, archives, and sealed Private Vault items.
- **R2 blob offload for large reader/archive payloads:** Automatically encrypts (AAD-bound) and uploads reader/archive bodies `> 128 KB` via existing presigned R2 URLs referenced by `SyncDelta.blobKeys`, with lazy hydration (`ensureBookmarkReaderLoaded` / `ensureBookmarkArchiveLoaded`).
- **Repository governance:** Added `AGPL-3.0` `LICENSE` and `SECURITY.md`.

### Changed
- **Extension performance at scale (5k+ bookmarks):** Enabled `perRecordBookmarks` for O(1) storage writes, paginated side panel list to 60 items, and computed duplicates lazily.
- **Theme licensing polish:** Renamed `Monokai` theme to **Chartreuse Dark** and added MIT theme credits & disclaimer.
- **Balanced row-major Masonry Grid:** Replaced CSS `column-width` with shortest-column flex buckets (first row strictly left-to-right `1 | 2 | 3`, then shortest estimated column) so newest/filtered items stay at the top without piling tall preview cards into one lane.
- **Storage & performance optimizations:** Added 24-hour grace GC for superseded compaction snapshots in `applySyncCheckpoint()`, deduplicated `archiveSnapshot.text` when `paragraphs` is present (with `WeakMap`-cached search extraction), capped SW `tessera-media-v1` at 100 `image/*` entries (`<= 512 KB` fast-path skip), and added LRU/TTL metadata caching (`tessera_meta_cache_v1`).
- **KDF & crypto hardening:** Raised legacy Vault PBKDF2-SHA256 iterations (`120k` PIN, `210k` passphrase, `600k` deprecated verifier hash), added strict hex validation to `hexToUint8Array()`, added HKDF domain separation to `deriveSharedSessionKey()`, and bound sync delta AEAD ciphertexts to `tessera-v2:<entityType>:<entityId>` AAD.
- **Sidebar & mobile polish:** Moved device ID into Settings, added trash item count badge to the minimized sidebar icon, improved Description / Private Notes auto-growing readability, and made List/Table layouts responsive on small screens.

### Security & Fixed
- **Sync & auth resilience:** Removed stale Redis seq-cache pull shortcut, hardened entity/sync idempotency, scoped token-reuse revocation per session (60s grace, 2h access TTL), and prevented blank screens on stale lazy chunks.
- **Deep audit remediation (Batches 1–6 & Batch C):** Fixed `persist()` reference-equality dropping `.push()` mutations, locked-vault fail-open encryption & `forceFullPush` stub overwrites, `enableVaultSync()` verification & key re-seal, unlocked snapshot/backup stripping Vault encryption, passkey PRF salt mismatch, full logout/deleteAccount state isolation, transient `429`/`5xx` session preservation, `onRequest` auth before 56 MiB push parsing, 2FA/recovery-email rate limits & `409` active-2FA guard, R2 GC TOCTOU, migration `005` readiness, URL scheme XSS & SSRF hardening, Gist `raw_url` PAT leak, SDK RPC validation, HTTP `400` push bisect + dead-lettering, IndexedDB prefix-scoped `clear()` & lifecycle handlers, `purgeBookmark`/`emptyTrash` vault guards + tombstone deltas, HLC retention, and cycle-safe folders.
- **Auth step-up & atomic OTP:** Required `authKeyHash` on `POST /api/auth/2fa/enable` and `/api/auth/recovery/email/*` (with web password confirmation prompts) and added atomic `VERIFY_OTP_LUA` in `UpstashRestCacheStore`.
- **PostgreSQL `rotateSession` clock-skew fix:** Required `graceWindowMs > 0` before checking `Date.now() - rotatedAtMs <= graceWindowMs` in both Postgres and SQLite adapters (caught by live Neon Postgres integration tests).
- **Empty nested HTML subcollections:** Added `parseNetscapeBookmarksHtmlWithFolders()` so HTML imports recreate empty nested folders too.
- **CI & dependency hygiene:** Upgraded `nodemailer`, `zod`, `drizzle-orm`, and `@fastify/static` for Dependabot alerts, added `permissions: contents: read` to `ci.yml`, updated `.dockerignore`, removed tracked junk artifacts and unused deps, and refreshed `bun.lock`.

## [2.1.0] - 2026-12-25

### Added
- **Shared community themes** (`@tessera/core` single source of truth): `Noir / System`, `Catppuccin Mocha`, `Catppuccin Latte`, `Tokyo Night`, `Nord`, `Gruvbox Dark`, `Dracula`, and `Monokai` across both web and extension.
- **Extension account menu parity**: Displays `@username` (with email subtly underneath), adds a compact 8-theme picker grid, and links directly to **Manage Account & Web** (`https://tesserabm.pages.dev`).
- **Extension inline collection editor**: Rename collections, change curated Lucide icon or emoji, move parent folder (cycle-safe, preventing self/descendant nesting), and delete collections with inline confirmation directly from the side panel.
- **Automated release & PR review workflows**: Added `.github/workflows/extension-release.yml` (`Tessera-extension-<version>` tags with changelog-driven release notes) and `.github/workflows/pr-review.yml` (automated Gemini PR review using `gemini-helium` at `low` thinking).

### Changed
- **Extension sync indicator**: Replaced the spinning refresh icon with the green pulsing sync status dot matching the web app.
- **Extension favicon caching**: Added a module-level failed-favicon URL cache in extension `BookmarkCard` so broken site icons fall back immediately without flickering or repeated failed requests.

### Fixed
- **Extension v2 authentication compatibility**: Supports opaque random `kdf_salt` (`kdf_version = 2`), `@username` login, and 2FA challenge flows so accounts that set a username sign in seamlessly.
- **Web modal responsiveness**: Eager-loaded Manage Account and Settings modals and gated lazy modals to avoid Suspense waterfalls on first open.

## [2.0.0] - 2026-12-24

### Added
- **Manage Account & Settings (Web)**: Dedicated modals for `@username` management, password-verified email change, recovery key generation & backup email recovery, account deletion, and 8 community themes.
- **Nested collections & curated icon picker**: Hierarchical subcollections with cycle prevention, 96 curated Lucide icons, and 64 emojis synced across web and extension.
- **Local DOM metadata capture & Autofill**: Captures page meta description, `og:image`, real favicon link, and selected text locally in the extension content script (zero-knowledge compatible), plus direct HTML metadata fetch and smart URL titles on manual web addition.
- **Real-time E2EE sync**: HLC per-field CRDT merge, tag LWW-Element-Set, field-level `bookmark_patch` deltas, `BroadcastChannel`, SSE invalidation stream, O(1) per-record storage, and universal private vault sync across sessions.
- **Demo bookmarks & email OTP**: Seeded demo bookmarks for signed-out visitors with a Clear Demo option, plus Brevo HTTP API support for free OTP delivery without a custom domain.

### Changed
- **Web rendering & layout stability**: Switched grid to CSS masonry columns, eliminated view-switch jitter, removed sidebar width transition lag, reserved favicon slots to prevent title shift, and replaced the placeholder `T` badge with the Tessera SVG icon.
- **Split production deployment**: Web frontend deployed to Cloudflare Pages (`tesserabm.pages.dev`) while Render hosts the API-only Fastify server with automated Postgres migrations on startup.

### Fixed
- **Token refresh & sync resilience**: Automatically refreshes expired access tokens on 401 for sync and SSE, clears stale local tombstones on explicit backup restore, and preserves the account master key during restore.
- **Privacy hardening**: Skips loopback and private LAN favicon fetches to avoid browser Local Network Access prompts.

## [1.0.0] - 2026-12-20

### Added
- **Local-first E2EE bookmark manager**: React web app, Fastify backend API, shared `@tessera/core` crypto/sync engine, and `@tessera/schemas` Zod contracts.
- **Browser extension (MV3)**: Quick-save popup, persistent side panel library, duplicate check, save-all-tabs, context menus, omnibox, keyboard shortcuts, alarms, and PIN-gated private vault with passkey unlock and recovery kit.
- **Reader, archive & switching tools**: Built-in reader mode, offline archive snapshots, duplicate bookmark merge, PWA support, HTML importer, trash, and nested collections.
- **Cloud infrastructure & scaling**: Postgres migrations, Upstash Redis rate limiting (fail-closed in production), R2 presigned blob storage with quotas/GC, and snapshot compaction.
- **Security hardening**: Strict bridge protocol schemas, session-scoped Vault bridge, zero-secret web sync-ping bridge, Fastify `trustProxy`, and security audit remediations.

---

## Versioning & Release Guide

### Semantic Versioning (SemVer)
Use `MAJOR.MINOR.PATCH` for extension versions (`apps/extension/package.json` & `apps/extension/public/manifest.json`):
- **PATCH** (`2.1.0` -> `2.1.1`): Bug fixes and small visual tweaks with zero breaking changes.
- **MINOR** (`2.1.0` -> `2.2.0`): New backward-compatible features (themes, UI parity, new optional fields).
- **MAJOR** (`2.1.0` -> `3.0.0`): Breaking changes that require user migration or drop support for older clients.

### Cutting an Extension GitHub Release
1. Update `"version"` in `apps/extension/package.json` and `apps/extension/public/manifest.json`.
2. Move entries from `[Unreleased]` into a new `## [<version>] - YYYY-MM-DD` heading in `CHANGELOG.md`.
3. Commit and push to `main`.
4. Tag and push the release tag:
   ```bash
   git tag Tessera-extension-2.1.0 && git push origin Tessera-extension-2.1.0
   ```
5. GitHub Actions automatically verifies types, runs tests, builds production Chrome/Firefox bundles, extracts the exact section from `CHANGELOG.md` (or generates grouped notes from `git log`), packages `tessera-chrome-v<version>.zip` and `tessera-firefox-v<version>.zip`, and publishes the GitHub Release named `Tessera-extension-<version>`.

### Production Compatibility Rule
- Never remove or break existing auth or sync endpoints while older extension builds are installed in browsers.
- Prefer additive schema/API changes (for example, keeping `kdf_version = 1` accounts working alongside `kdf_version = 2` opaque salt accounts).
