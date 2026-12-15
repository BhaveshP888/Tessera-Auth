# Tessera Browser Extension — Store Listing Kit

Store-ready metadata, permission justifications, and privacy disclosures for the
Chrome Web Store and Firefox Add-ons listings.

## Listing Copy

- **Name:** Tessera — Privacy-First Bookmark Manager
- **Short name:** Tessera
- **Version:** 2.0.0
- **Tagline:** Save pages, notes, and tags to your local-first, end-to-end encrypted library.
- **Category:** Productivity
- **Homepage:** https://tesserabm.vercel.app
- **Support:** https://github.com/tessera-community/tessera/issues

### Short Description (132 chars max)

Quick-save bookmarks, notes, and tags into your local-first, E2E encrypted Tessera library. Zero AI, zero tracking.

### Full Description

Tessera is a privacy-first bookmark manager that keeps plaintext bookmarks on
your device. Save any page with one click or a keyboard shortcut, add notes and
tags, capture selected text, and sync opaque end-to-end encrypted updates when
you choose to sign in.

Features:

- One-click quick-save popup and side panel
- Right-click save page or save selection as an encrypted note
- Keyboard shortcuts:
  - `Ctrl/Command+Shift+Y` — open quick-save popup
  - `Alt+Shift+T` — save current page silently
  - `Alt+Shift+P` — open the side panel
- Omnibox keyword `tessera`: type `tessera <url>` to save a bookmark directly
- Local-first storage with zero-knowledge sync (`XChaCha20-Poly1305`)
- Nested collections, tags, private PIN-protected vault, import/export, and Trash recovery
- No analytics, no ads, no AI training, no third-party favicon or font calls

## Permissions Justification

| Permission | Why it is needed |
| --- | --- |
| `tabs` | Read the active tab's URL/title to save it and to update the saved-state badge. |
| `storage` | Persist bookmarks, settings, and session tokens locally in the browser. |
| `contextMenus` | Add "Save Page to Tessera" and "Save Selection to Tessera as Note" actions. |
| `alarms` | Schedule periodic encrypted sync and vault auto-lock timers in the MV3 service worker. |
| `sidePanel` | Show the Tessera side panel for quick library access. |
| Host permissions (`http://localhost/*`, `http://127.0.0.1/*`, `https://*/*`) | Connect to a self-hosted or hosted Tessera sync server and let the content bridge detect the Tessera web app. No page content is collected. |

## Privacy Practices

- **Single purpose:** Save and manage bookmarks in a user-controlled Tessera library.
- **Data collected:** None. Bookmarks, URLs, notes, and tags stay on-device or are
  uploaded only as opaque encrypted ciphertext when the user signs in to sync.
- **Data sale / sharing:** None.
- **Remote code:** None. All executable code is bundled in the extension package.
- **Third-party requests:** None to third-party favicon or font services; the UI
  does not call Google Fonts or Google S2 favicons. Favicons point only at the
  bookmarked site's own origin (`/favicon.ico`), and metadata autofill is derived
  locally from the URL without a server-side metadata proxy.

## Packaging Checklist

1. Run `bun run build` from the repository root (or `bun run build` inside `apps/extension`).
2. Confirm `apps/extension/dist/` contains `manifest.json`, `background.js`,
   `popup.html`, `sidepanel.html`, `content-bridge.js`, and the `icon-*.png` assets.
3. Zip the contents of `apps/extension/dist/` (not the `dist` folder itself) for upload.
4. Add screenshots (1280×800) and the 128px store icon from the built package.
5. Paste the copy and permission justifications above into the listing form.
