# Tessera Browser Extension — Store Listing Kit

Store-ready metadata, permission justifications, and privacy disclosures for the
Chrome Web Store and Firefox Add-ons listings.

## Listing Copy

- **Name:** Tessera — Privacy-First Bookmark Manager
- **Short name:** Tessera
- **Version:** 2.2.0
- **Tagline:** Save pages, notes, and tags to your local-first, end-to-end encrypted library.
- **Category:** Productivity
- **Homepage:** https://tesserabm.pages.dev
- **Support:** https://github.com/BhaveshP888/Tessera-Auth/issues
- **Privacy Policy:** `apps/extension/PRIVACY_POLICY.md` (publish publicly before submitting)

### Short Description (132 chars max)

Quick-save bookmarks, notes, and tags into your local-first, E2E encrypted Tessera library. Zero AI, zero tracking.

### Full Description

Tessera is a privacy-first bookmark manager that keeps plaintext bookmarks on
your device. Save any page with one click or a keyboard shortcut, add notes and
tags, capture selected text, and sync opaque end-to-end encrypted updates when
you choose to sign in. The side panel adds local page-content search, reader
mode with highlights, offline archive snapshots, link-health checks, duplicate
merge, and Vault security controls.

Features:

- One-click quick-save popup and side panel
- Right-click save page or save selection as an encrypted note
- Keyboard shortcuts:
  - `Ctrl/Command+Shift+Y` - open quick-save popup
  - `Alt+Shift+T` - save current page silently
  - `Alt+Shift+A` - save all open tabs in the current window
  - `Alt+Shift+P` - open the side panel
- Omnibox keyword `tessera`: type `tessera <url>` to save a bookmark directly
- Local-first storage with zero-knowledge sync (`XChaCha20-Poly1305`)
- Reader mode: capture readable page text on demand, search saved passages, and keep highlights with notes
- Offline archive snapshots and local link-health checks (broken, unreachable, redirect) directly from the page's origin
- Duplicate bookmark groups with field-merge review and soft-delete to Trash, keeping Vault and library records separate
- Content search across titles, URLs, notes, tags, saved reader content, highlights, and archive snapshots with local snippets
- Nested collections, tags, private PIN-protected vault, import/export, and Trash recovery
- Optional passkey unlock using a local WebAuthn PRF secret on supported authenticators, plus a passphrase-encrypted Vault Recovery Kit (ciphertext only) to restore access with a new PIN
- No analytics, no ads, no AI training, no third-party favicon or font calls

## Permissions Justification

| Permission | Why it is needed |
| --- | --- |
| `tabs` | Read tab URLs/titles to save the active page, save all open tabs on request, and update the saved-state badge. |
| `storage` | Persist bookmarks, settings, and session tokens locally in the browser. |
| `contextMenus` | Add "Save Page to Tessera" and "Save Selection to Tessera as Note" actions. |
| `alarms` | Schedule periodic encrypted sync and vault auto-lock timers in the MV3 service worker. |
| `sidePanel` | Show the Tessera side panel for quick library access. |
| `scripting` | Run a local, user-initiated script on the active tab when saving a bookmark to extract its meta description, `og:image`, favicon link, and selected text directly from the page DOM (zero-knowledge, never proxied through Tessera). |
| Host permissions (`http://localhost/*`, `http://127.0.0.1/*`, `https://*/*`) | Connect to a self-hosted or hosted Tessera sync server and let the content bridge detect the Tessera web app. Host permissions also allow optional, user-initiated reader capture, archive snapshots, and link-health checks to contact the bookmarked page's own origin directly from the device; results stay local and are never proxied through Tessera. |

## Privacy Practices

- **Single purpose:** Save and manage bookmarks in a user-controlled Tessera library.
- **Data collected:** None. Bookmarks, URLs, notes, and tags stay on-device or are
  uploaded only as opaque encrypted ciphertext when the user signs in to sync.
- **Data sale / sharing:** None.
- **Remote code:** None. All executable code is bundled in the extension package.
- **Third-party requests:** None to third-party favicon or font services; the UI
  does not call Google Fonts or Google S2 favicons. Favicons point only at the
  bookmarked site's own origin (`/favicon.ico`), and metadata autofill is derived
  locally from the URL without a server-side metadata proxy. Reader mode, archive
  snapshots, and link-health checks contact only the bookmarked page's own origin
  directly from the device when the user explicitly requests them, with
  credentials and referrers omitted; no Tessera reader proxy is involved.
- **Vault passkey and recovery kit:** WebAuthn PRF output is used only locally to
  wrap the Vault key and is never transmitted or stored. A Vault Recovery Kit
  contains only passphrase-encrypted ciphertext and KDF metadata.

## Packaging Checklist

1. Run `bun run --cwd apps/extension build` (or `bun run build` from the repository root).
2. Run `bun run --cwd apps/extension package` to generate store-specific archives with contents at the zip root:
   - **Chrome Web Store:** `apps/extension/release/tessera-chrome-v2.2.0.zip` (removes `browser_specific_settings`)
   - **Firefox Add-ons (AMO):** `apps/extension/release/tessera-firefox-v2.2.0.zip` (uses `background.scripts` + `sidebar_action` and removes `minimum_chrome_version`, `sidePanel`, and `side_panel`)
3. Upload the matching `.zip` file to each store dashboard.
4. Publish `apps/extension/PRIVACY_POLICY.md` at a public URL and link it in both store listings.
5. Add screenshots (1280×800) and the 128px store icon (`apps/extension/public/icon-128.png`).
6. Paste the copy and permission justifications above into each listing form.
