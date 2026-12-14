# Tessera Browser Extension v2 — Design Specification

**Date:** 2026-12-08  
**Status:** Ready for Approval  
**Scope:** Replace `apps/extension` with a full-featured, Tessera-auth-powered Manifest V3 extension (Popup + Side Panel + Service Worker + Sync Ping Bridge) and update `apps/web` coordination.

---

## 1. Intent & Why

The existing extension in `apps/extension` has three critical limitations:
1. **No authentication:** `popup.ts` expects users to manually copy/paste raw Base64 Master and Vault keys and sends unauthenticated requests to `/api/sync/push` and `/api/sync/pull`, which `server/src/app.ts` rejects with `401 Authentication required`.
2. **Broken app ↔ extension coordination:** `apps/web/src/store/useLibraryStore.ts` attempts to read/write `window.chrome.storage.local` (`drainExtensionQueue`), which browsers never expose to regular web origins, so the web app and extension never communicate.
3. **Save-only UX:** Users can only add bookmarks; browsing, searching, filtering, editing, or accessing the Private Vault requires opening the main web app, which creates daily friction.

**Goal of v2:** Deliver a cohesive, Monochrome Noir React extension where users sign in with their Tessera account, capture pages effortlessly from a quick-save popup or context menu, browse/search/manage their entire Library and Private Vault from a persistent Side Panel, and stay cleanly synchronized with `apps/web` through their authenticated account plus lightweight, zero-secret tab-sync pings—with strict security and privacy hardening throughout.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Tessera-Auth Parity:** Sign in (email + password → PBKDF2/HKDF Master Key unwrapping), register with 6-digit email OTP, verify 2FA (TOTP / backup codes), refresh expired access tokens automatically, and sign out cleanly with full local cache wipe.
- **Persistent Browsing & Search (Side Panel):** Full library and Vault browsing alongside open tabs without closing on link clicks—supporting `fuzzyRankItems` search, All / Favorites / Pinned / Archived views, Collections, `#tags`, inline open/copy/star/pin/archive/edit/delete, and creating collections/tags.
- **Fast Current-Tab Clipper (Popup):** Detect whether the active tab URL is already saved in the Library or unlocked Vault (allowing immediate edit/unsave or jumping to the item), auto-enrich title/description/favicon/preview via `/api/proxy/metadata`, save to Library or Private Vault, and open the Side Panel in one click (plus tab/window fallback when `chrome.sidePanel` is unavailable, e.g., Firefox).
- **Hardened Private Vault Support:** Unlock/lock with the 7-digit PIN, wipe-after-N-attempts protection, `chrome.alarms`-backed auto-lock timer, local Vault setup, and cross-device Vault restoration using the user's Vault Sync Passphrase + PIN.
- **Reliable Background Worker:** MV3 Service Worker using `chrome.alarms` (never `setTimeout` for scheduling) to flush queued mutations, pull updates, update the active-tab saved badge, enforce Vault auto-lock, and handle right-click context menu saves with visible feedback.
- **Clean App ↔ Extension Coordination:** Remove the broken `window.chrome.storage` `drainExtensionQueue` polling from `apps/web/src/store/useLibraryStore.ts` and replace it with a minimal, zero-secret `window.postMessage` sync-hint bridge so mutations in either surface nudge the other to sync immediately.

### Non-Goals
- Reimplementing 2FA enrollment/disablement UI, GitHub Gist backup settings, Netscape HTML import/export, Markdown export, or Audit Log viewer inside the extension (users can click "Open Web App" for those secondary workflows).
- WebAuthn / Passkey login inside the extension (`server/src/auth/passkeys.ts` is currently not wired in `apps/web` or `@tessera/core`).
- Cross-origin Master Key or JWT smuggling between web app tabs and the extension (auth login handles key delivery securely).
- Adding `"scripting"` permission for dynamic content-script injection on arbitrary custom self-hosted domains (custom self-hosted domains rely on `apps/web`'s 10-second / window-focus sync).

### Anti-Goals
- Never prompt for or require pasting raw Base64 Master Keys as the normal flow.
- Never transfer `accessToken`, `refreshToken`, `masterKey`, `vaultKey`, or bookmark data over `window.postMessage` in the content-script bridge.
- Never persist the unlocked `vaultMasterKey` to `chrome.storage.local` (disk).
- Never expose or blind-index locked Vault URLs.
- Never allow `LocalStoreEngine.addBookmark({ isVault: true })` to execute while the Vault is locked (prevents silent fallback to the regular Library `masterKey`).
- Never keep ephemeral state in global Service Worker variables without backing in `chrome.storage`.
- Never use `eval()`, `new Function()`, `dangerouslySetInnerHTML`, or inline scripts/event handlers.

---

## 3. Constraints

- **Package Manager & Monorepo:** Bun workspaces (`bun@1.3.14`), Turborepo (`build`, `test`, `typecheck` tasks in `turbo.json`), TypeScript strict mode (`tsconfig.base.json` with `noUncheckedIndexedAccess: true`).
- **Shared Packages:** Reuse `@tessera/core` (`LocalStoreEngine`, `IStorageAdapter`, `fuzzyRankItems`, `isValidPin`, `isValidSyncPassphrase`, `getCollectionColor`) and `@tessera/schemas` without breaking existing web/server/core tests.
- **Dependencies:** Reuse packages already present in the monorepo (`react`, `react-dom`, `lucide-react`, `zustand`, `@vitejs/plugin-react`, `zod`, `@types/react`, `@types/react-dom`, `@types/chrome`) — no new third-party dependencies.
- **MV3 & CSP Rules:**
  - `manifest.json` must use `manifest_version: 3`, `"action": {}` (with `default_popup`), `"side_panel": { "default_path": "sidepanel.html" }`, `"permissions": ["tabs", "storage", "contextMenus", "alarms", "sidePanel"]`, and `"host_permissions"` covering server API access and tab operations (`http://localhost/*`, `http://127.0.0.1/*`, `https://*/*`).
  - All extension icons referenced in `manifest.json` must exist as real PNGs in `apps/extension/public/` (`icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-128.png` already exist).
  - `content-bridge.js` must be bundled as a standalone self-contained script without external ESM chunk imports so Chrome MV3 loads it reliably on matching origins.
  - Service Worker (`background.js`) has no `window` or `localStorage`; all persistence must go through `chrome.storage.local` and `chrome.storage.session`.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **A: Login-First `LocalStoreEngine` + Scoped Tab Sync Ping** | React MV3 Popup + Side Panel + Service Worker sharing a pre-hydrated `chrome.storage.local` `LocalStoreEngine`, memory-only `chrome.storage.session` Vault session, and a zero-secret content-script sync hint on the 4 built-in Tessera web origins. | Adds a tiny scoped content script (`TESSERA_SYNC_HINT` only, no secrets, no `"scripting"` permission) in exchange for instant cross-tab freshness alongside login-based zero-knowledge sync. | **Selected** |
| **B: Pure Login-Only (No Web Messaging)** | Same extension, zero content script; relies on web app's 10s interval & focus sync. | Fewer manifest entries, but up to 10s staleness when viewing web app and extension side-by-side. | Rejected |
| **Raw Key Paste / Storage Bridge** | Keep raw key paste or bridge keys via `window.chrome.storage`. | Broken on web origins (`window.chrome.storage` undefined), poor UX, and redundant with Tessera-auth. | Rejected |

---

## 5. Architecture & Module Design

### 5.1 Consolidated Build & Manifest (`apps/extension`)
- Remove the duplicate root `apps/extension/manifest.json` and treat `apps/extension/public/manifest.json` as the single source of truth copied to `dist/manifest.json` by Vite.
- Update `apps/extension/tsconfig.json` with `"jsx": "react-jsx"` (matching `apps/web/tsconfig.json`).
- Configure `apps/extension/vite.config.ts` with `@vitejs/plugin-react` to build:
  - `popup.html` + `src/popup/main.tsx`
  - `sidepanel.html` + `src/sidepanel/main.tsx`
  - `src/background.ts` → `dist/background.js` (ESM)
  - `src/content-bridge.ts` → `dist/content-bridge.js` (self-contained IIFE so it has zero external chunk imports).

### 5.2 `ExtensionStorageAdapter` & Cross-Context State (`src/shared/storage-adapter.ts`)
Because `LocalStoreEngine` expects a synchronous `IStorageAdapter` while `chrome.storage.local` is asynchronous (and `localStorage` is unavailable in MV3 service workers):
- `ExtensionStorageAdapter` implements `IStorageAdapter` backed by an in-memory `Map<string, string>`.
- Static async factory `ExtensionStorageAdapter.create(prefix)`: reads existing keys matching `prefix` from `await chrome.storage.local.get(null)` into memory before constructing `LocalStoreEngine`.
- Writes (`setItem`, `removeItem`, `clear`) update the in-memory `Map` synchronously and persist asynchronously to `chrome.storage.local` (exposing a `flush()` promise for deterministic completion before service-worker/logout steps).
- Extension settings stored under `tessera_ext_*` in `chrome.storage.local`:
  - `tessera_ext_server_url`: default `'https://tesserabm.vercel.app'` (validated `http://` or `https://` URL).
- **Cross-context reactivity:** Popup, Side Panel, and Background Service Worker listen to `chrome.storage.onChanged` (for both `local` and `session` areas) so changes in one context immediately re-hydrate/refresh the others.

### 5.3 Shared Vault Session Across MV3 Contexts (`src/shared/vault-bridge.ts`)
- **Memory-Only Session Sharing:** On extension startup (`background.ts`) and in UI contexts, explicitly call `chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` (where supported) so content scripts can never read `chrome.storage.session`.
- When the user unlocks the Vault via 7-digit PIN:
  - Verify and unwrap `vaultMasterKey` using `engine.unlockVaultAsync(pin)`.
  - Store the active `vaultMasterKey` (Base64) and `unlockedAt` timestamp in `chrome.storage.session` ONLY (never `chrome.storage.local`). If `chrome.storage.session` is unavailable (e.g., older runtime), keep strictly in-memory without writing to disk.
  - Schedule/reset a `chrome.alarms` timer (`tessera-vault-autolock`) for `vaultConfig.autoLockTimeoutMinutes` (default 5 min).
- When `Popup` or `SidePanel` hydrates:
  - If `chrome.storage.session` holds an active Vault key, inject it into the local `VaultSessionManager` (and re-unseal Vault bookmarks in memory without persisting plaintext to disk) so Popup and Side Panel share the unlocked state seamlessly.
- When `tessera-vault-autolock` fires, the user clicks **Lock Vault**, or the user signs out:
  - Clear `chrome.storage.session` Vault key immediately, call `engine.lockVault()` (which zeroes `Uint8Array` buffers in memory and seals Vault items), and notify all contexts.
- **No Unsealed Fallback:** Clicking **"Save to Vault"** while the Vault is locked **always prompts inline 7-digit PIN unlock first** (or Vault setup/restore if unconfigured). `addBookmark({ isVault: true })` is strictly gated on `isVaultUnlocked === true`.

### 5.4 Security & Privacy Hardening Rules
1. **Strict URL Scheme Validation (`src/shared/url-match.ts`):**
   - Only permit `http:` and `https:` schemes when saving, normalizing, or opening bookmarks (`chrome.tabs.create` / `<a href>`). Reject `javascript:`, `data:`, `file:`, and `vbscript:` URLs.
   - Server URL configuration validates `http:` (localhost/127.0.0.1 or explicit user input) / `https:` with `URL` parsing before making network calls.
2. **Locked-Vault Opacity:**
   - Duplicate URL detection (`findDuplicateBookmark`) matches only against non-deleted Library bookmarks and *currently unlocked* Vault bookmarks. Locked Vault items (`url: ''`, `title: 'Locked Vault Item'`) remain completely opaque.
3. **Sign-Out & Account Isolation:**
   - Before Sign Out, check `engine.getPendingDeltasCount()` and `vaultConfig.isConfigured && !vaultConfig.isSyncEnabled`. If unsynced changes or a local-only Vault exist, warn the user and offer **Sync & Sign Out** or **Wipe & Sign Out**.
   - On Sign Out, call `engine.logoutAccount()`, cancel `tessera-vault-autolock` / sync alarms, wipe `chrome.storage.session`, remove **all** `tessera_v1_*` keys from `chrome.storage.local` (bookmarks, collections, tags, pendingDeltas, tombstones, masterKey, vaultConfig, auth tokens), and clear extension badges so zero data leaks between accounts.
4. **External Response & Message Validation:**
   - Validate `/api/proxy/metadata` responses, `chrome.runtime` messages, and `window.postMessage` events with Zod schemas (`@tessera/schemas`) / strict runtime guards before use.
   - Enforce `AbortSignal.timeout(10_000)` on metadata proxy and auth/sync network requests (or `fetch` wrapper passed to `LocalStoreEngine`) so hanging requests cannot stall UI or Service Worker turns.
   - All user/page strings (bookmark titles, descriptions, notes, tags, errors) are rendered strictly via React JSX text nodes—zero `innerHTML` or `dangerouslySetInnerHTML`.
5. **Privacy-Safe Favicons & Metadata:**
   - Only pass sanitized hostname (`new URL(safeUrl).hostname`) when constructing fallback favicon URLs, or prefer metadata resolved by Tessera's SSRF-hardened `/api/proxy/metadata`.

### 5.5 Extension Store & Coordinator (`src/shared/useExtensionStore.ts`)
A Zustand store around the hydrated `LocalStoreEngine`:
- **Auth actions:** `sendRegistrationOtp`, `register`, `login`, `verify2FA`, `logout(forceWipe?: boolean)`, `checkSession`, `setServerUrl`.
- **Library actions:** `addBookmark`, `updateBookmark`, `deleteBookmark`, `toggleFavorite`, `togglePin`, `toggleArchive`, `addCollection`, `deleteCollection`, `addTag`, `deleteTag`, `performSync(forceFullPush?)`, `fetchMetadata(url)`.
- **Vault actions:** `setupVault`, `restoreVaultFromSync`, `unlockVault`, `lockVault`, `wipeVaultData`, `enableVaultSync`, `disableVaultSync`.
- **Mutation -> Background Sync & Tab Ping:** Every mutation triggers `engine.sync()` and notifies `background.ts` (`{ type: 'TESSERA_MUTATION_PUSHED' }`) to update tab badges and ping open Tessera web tabs.

### 5.6 Extension Surfaces

#### A. Service Worker (`src/background.ts`)
- **Context Menus (`chrome.runtime.onInstalled`):**
  - `tessera-save-page` ("Save Page to Tessera")
  - `tessera-save-selection` ("Save Selection to Tessera as Note")
  - **When signed in:** Hydrates `LocalStoreEngine`, validates tab URL (`http:`/`https:`), saves immediately via `engine.addBookmark(...)`, runs `await engine.sync()` (refreshing token first via `checkAuthSession()` if needed), sets a short feedback badge (`✓` or `!` if offline/queued), and clears/restores the badge via `chrome.alarms`.
  - **When signed out:** Does **not** create orphaned pre-login bookmarks under an ephemeral key. Stores a transient draft (`{ url, title, notes }`) in `chrome.storage.session` (if available), sets an `AUTH` badge, and invokes `chrome.action.openPopup()` (with graceful fallback if browser blocks programmatic popup open) so the user signs in and confirms the save.
- **Periodic Sync & Auto-Lock Alarms (`chrome.alarms`):**
  - `tessera-periodic-sync` (every 5 minutes): refreshes session if needed and runs `engine.sync()`.
  - `tessera-vault-autolock`: clears `chrome.storage.session` Vault key when expired.
- **Active-Tab Saved Indicator (`chrome.tabs.onActivated`, `chrome.tabs.onUpdated`):** Checks if the active tab URL matches a non-deleted Library or unlocked Vault bookmark and sets a subtle saved badge (`✓`), clearing it otherwise.
- **Runtime Message Handling (`chrome.runtime.onMessage`):**
  - `TESSERA_OPEN_SIDE_PANEL`: opens `chrome.sidePanel.open({ windowId })` when available, or opens `sidepanel.html` in a focused tab/window on browsers without `sidePanel`.
  - `TESSERA_MUTATION_PUSHED`: updates active-tab badge and sends `{ type: 'TESSERA_SYNC_HINT' }` to open tabs matching the 4 static Tessera web origins (`localhost`, `127.0.0.1`, `tesserabm.vercel.app`, `tessera-auth.vercel.app`).
  - `TESSERA_WEB_MUTATION_HINT`: triggers an immediate `engine.sync()` in the extension.

#### B. Quick-Save Popup (`popup.html` + `src/popup/PopupApp.tsx`)
- Width `380px`, Monochrome Noir styling matching `apps/web/src/index.css` (with `prefers-color-scheme: light` support).
- **Unauthenticated:** Renders shared `AuthPanel.tsx` (Sign In, Register with 6-digit Email OTP + password strength bar, 2FA/TOTP challenge, Server URL picker). Pre-populates any transient context-menu clip from `chrome.storage.session` once login completes.
- **Authenticated:**
  - **Header:** Brand mark, sync status badge (`Synced` / `Syncing` / `Offline` / `Pending`), **Side Panel** button (`Open Library`), **Web App** link, and **Account/Settings** popover (email, server URL, Sync Now, Sign Out with unsynced-change safeguard).
  - **Current Tab & Duplicate Check:** Reads active tab via `chrome.tabs.query({ active: true, currentWindow: true })`. If URL matches an existing Library or unlocked Vault bookmark, switches into **Edit Existing Bookmark** mode (Update / Delete / Open in Side Panel).
  - **Capture Form:** URL, Title, Description, **Auto-Fetch Metadata** button (`POST /api/proxy/metadata`), Collection dropdown + inline `+ New Collection`, Tag chips input, Notes, Favorite/Pin toggles, **Save to Library**, and **Save to Vault** (triggers inline 7-digit PIN prompt or Vault setup/restore if locked/unconfigured).

#### C. Persistent Side Panel (`sidepanel.html` + `src/sidepanel/SidePanelApp.tsx`)
- Full-height companion UI sharing `AuthPanel.tsx` when signed out, and providing full library management when signed in:
  - **Top Bar:** Search input (`fuzzyRankItems` across title, URL, description, tags, notes), Sync button with pending count, **+ Save Current Tab** quick action, Web App link, and Account menu.
  - **Navigation Strip:** `All`, `Favorites`, `Pinned`, `Archived`, and `🔒 Vault` (with locked/unlocked badge).
  - **Filter Row:** Collection filter dropdown (+ quick create collection) and clickable Tag filter pills.
  - **Private Vault Gate:** When `Vault` view is active and locked:
    - Configured: 7-digit PIN input with remaining-attempts warning and auto-lock countdown.
    - Unconfigured: tabbed setup to **Create Local Vault PIN** or **Restore Synced Vault** (Sync Passphrase + 7-digit PIN).
  - **Bookmark List & Inline Actions:** Compact Monochrome Noir cards showing favicon, domain, title, Vault/Pin badges, collection dot, `#tags`, and quick actions: **Open** (current/new tab), **Copy URL**, **Star**, **Pin**, **Archive**, **Edit** (inline drawer), and **Delete**.

#### D. Content-Script Bridge & Web App Coordination (`src/content-bridge.ts` + `apps/web`)
- **Manifest `content_scripts`:** Runs `content-bridge.js` strictly on `http://localhost/*`, `http://127.0.0.1/*`, `https://tesserabm.vercel.app/*`, `https://tessera-auth.vercel.app/*` (no `"scripting"` permission).
- **Zero-Secret Protocol (`window.postMessage`):**
  - Extension → Web App: `{ channel: 'tessera-bridge', type: 'TESSERA_SYNC_HINT' }` → triggers `engine.sync()` in `apps/web`.
  - Web App → Extension: `{ channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' }` → `content-bridge.ts` forwards to Service Worker via `chrome.runtime.sendMessage`, triggering `engine.sync()`.
  - **Validation:** Both `content-bridge.ts` and `apps/web` verify `event.source === window`, `event.origin === window.location.origin`, and strict Zod/type-guard schema (`channel === 'tessera-bridge'`, exact `type` allowlist). Zero secrets, tokens, keys, or bookmark payloads ever cross this channel.
- **Web App Update (`apps/web/src/store/useLibraryStore.ts`):**
  - Remove the broken `drainExtensionQueue` block (`window.chrome.storage.local` polling).
  - Add the validated `TESSERA_SYNC_HINT` message listener to trigger `engine.sync()`.
  - Post `{ channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' }` to `window.location.origin` after local mutations sync.

---

## 6. What's Left to the Builder

- Exact React component breakdown inside `apps/extension/src/components/` (`AuthPanel.tsx`, `BookmarkForm.tsx`, `BookmarkCard.tsx`, `VaultGate.tsx`, `AccountMenu.tsx`).
- Keyboard shortcuts inside the Side Panel (`/` to focus search, `Escape` to clear search or close edit drawer).
- Exact visual spacing and responsive CSS rules for `380px` Popup vs variable-width Side Panel within the Monochrome Noir palette.

---

## 7. Verification & Testing Plan

1. **Unit Tests (`apps/extension/test/`):**
   - `ExtensionStorageAdapter`: pre-hydration from mock `chrome.storage.local`, synchronous reads, async write-through persistence, `removeItem`, `clear`, and `flush()`.
   - `url-match.ts`: URL normalization, `http:`/`https:` scheme allowlisting (rejecting `javascript:`/`data:`), duplicate matching across Library & unlocked Vault while keeping locked Vault items opaque.
   - Bridge & Vault-gate guards: `window.postMessage` schema/origin validation rejecting unexpected payloads, and `addBookmark` Vault-lock guard.
2. **Monorepo Static & Automated Checks:**
   - `bun run typecheck` (all packages including `@tessera/extension` and `@tessera/web`).
   - `bun test` (existing monorepo tests + new extension tests).
   - `bun run build` (verifies `apps/extension/dist/` contains valid `manifest.json`, `popup.html`, `sidepanel.html`, `background.js`, `content-bridge.js`, and PNG icons, with no ESM `import` statements inside `content-bridge.js`).
3. **Runtime / Browser Verification:**
   - Exercise built extension UI and local server (`bun run dev`), verifying login, 2FA/OTP error handling, bookmark save/duplicate-edit, Side Panel fuzzy search, Vault PIN unlock + auto-lock, Sign Out wipe, and web-app sync ping.
