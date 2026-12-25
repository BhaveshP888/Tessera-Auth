# Changelog

All notable changes to **Tessera** (web app, backend API, and browser extension) are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.0] - 2026-12-25

### Added
- **Shared community themes** (`@tessera/core` single source of truth): `Noir / System`, `Catppuccin Mocha`, `Catppuccin Latte`, `Tokyo Night`, `Nord`, `Gruvbox Dark`, `Dracula`, and `Monokai` across both web and extension.
- **Extension account menu parity**: Displays `@username` (with email subtly underneath), adds a compact 8-theme picker grid, and links directly to **Manage Account & Web** (`https://tesserabm.pages.dev`).
- **Extension inline collection editor**: Rename collections, change curated Lucide icon or emoji, move parent folder (cycle-safe, preventing self/descendant nesting), and delete collections with inline confirmation directly from the side panel.
- **GitHub release workflow**: Added `.github/workflows/extension-release.yml` to typecheck, test, build, package Chrome/Firefox zips, and attach them to a GitHub Release when an `ext-v*` tag is pushed.

### Changed
- **Extension sync indicator**: Replaced the spinning refresh icon with the green pulsing sync status dot matching the web app.
- **Extension favicon caching**: Added a module-level failed-favicon URL cache in extension `BookmarkCard` so broken site icons fall back immediately without flickering or repeated failed requests.

### Fixed
- **Extension v2 authentication compatibility**: Supports opaque random `kdf_salt` (`kdf_version = 2`), `@username` login, and 2FA challenge flows so accounts that set a username sign in seamlessly.

## [2.0.0] - 2026-12-24

### Added
- **Manage Account & Settings (Web)**: Dedicated modals for `@username` management, password-verified email change, recovery key generation & backup email recovery, account deletion, and 8 community themes.
- **Nested collections & curated icon picker**: Hierarchical subcollections with cycle prevention, 96 curated Lucide icons, and 64 emojis synced across web and extension.
- **Local DOM metadata capture**: Captures page meta description, `og:image`, real favicon link, and selected text locally in the extension content script (zero-knowledge compatible).
- **Real-time E2EE sync**: SSE invalidation stream, delta push/pull sync, and cross-session private vault synchronization.

### Changed
- **Web rendering & layout stability**: Eliminated view-switch jitter, sidebar toggle lag, and card title shift from missing favicons.
- **API-only Render backend**: Split web frontend to Cloudflare Pages (`tesserabm.pages.dev`) while Render hosts the Fastify API and runs migrations on startup.

---

## Versioning & Release Guide

### Semantic Versioning (SemVer)
Use `MAJOR.MINOR.PATCH` for extension versions (`apps/extension/package.json` & `apps/extension/public/manifest.json`):
- **PATCH** (`2.1.0` -> `2.1.1`): Bug fixes and small visual tweaks with zero breaking changes.
- **MINOR** (`2.1.0` -> `2.2.0`): New backward-compatible features (themes, UI parity, new optional fields).
- **MAJOR** (`2.1.0` -> `3.0.0`): Breaking changes that require user migration or drop support for older clients.

### Cutting an Extension GitHub Release
1. Update `"version"` in `apps/extension/package.json` and `apps/extension/public/manifest.json`.
2. Move entries from `[Unreleased]` into a new version heading in `CHANGELOG.md`.
3. Commit and push to `main`.
4. Tag and push the release tag:
   ```bash
   git tag ext-v2.1.0
   git push origin ext-v2.1.0
   ```
5. GitHub Actions automatically verifies types, runs tests, builds production Chrome/Firefox bundles, packages `tessera-chrome-v<version>.zip` and `tessera-firefox-v<version>.zip`, and creates the GitHub Release with release notes and attached zips.

### Production Compatibility Rule
- Never remove or break existing auth or sync endpoints while older extension builds are installed in browsers.
- Prefer additive schema/API changes (for example, keeping `kdf_version = 1` accounts working alongside `kdf_version = 2` opaque salt accounts).
