# Tessera Browser Extension v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `apps/extension` with a Tessera-auth-powered, security-hardened Manifest V3 browser extension featuring a Quick-Save Popup, persistent Side Panel browser, `chrome.alarms`-backed Service Worker, and zero-secret `apps/web` sync-ping coordination.

**Architecture:** Pre-hydrate `@tessera/core`'s `LocalStoreEngine` synchronously from `chrome.storage.local` via `ExtensionStorageAdapter` in Popup, Side Panel, and Background Service Worker, sharing unlocked Private Vault keys strictly through memory-only `chrome.storage.session` (`TRUSTED_CONTEXTS`) with `chrome.alarms` auto-lock. Replace the broken `window.chrome.storage` polling in `apps/web/src/store/useLibraryStore.ts` with a validated zero-secret `window.postMessage` sync-hint bridge (`content-bridge.js`) scoped to the four built-in Tessera web origins.

**Tech Stack:** TypeScript 5.7 (strict, `noUncheckedIndexedAccess`), React 19, Zustand 5, Lucide React, Zod, Vite 6 (`@vitejs/plugin-react`), Bun workspaces / `bun:test`, Chrome MV3 APIs (`tabs`, `storage`, `contextMenus`, `alarms`, `sidePanel`).

**Spec:** [docs/superpowers/specs/2026-12-08-tessera-extension-v2-design.md](file:///c:/Users/Plbha/Desktop/projects/tesseraAuth/docs/superpowers/specs/2026-12-08-tessera-extension-v2-design.md)

## Global Constraints

- Bun workspaces (`bun@1.3.14`), Turborepo (`bun run typecheck`, `bun test`, `bun run build`), TypeScript strict mode (`noUncheckedIndexedAccess: true`).
- Zero new third-party dependencies beyond existing monorepo packages (`react`, `react-dom`, `lucide-react`, `zustand`, `@vitejs/plugin-react`, `zod`, `@types/react`, `@types/react-dom`, `@types/chrome`).
- Manifest V3 strictly: `"permissions": ["tabs", "storage", "contextMenus", "alarms", "sidePanel"]`, `"side_panel": { "default_path": "sidepanel.html" }`, `"action"` with `"default_popup": "popup.html"`, PNG icons in `apps/extension/public/`, no `"scripting"` permission, no `eval()`/`new Function()`/`dangerouslySetInnerHTML`/inline scripts.
- `dist/content-bridge.js` must be bundled as a self-contained script with zero external ESM `import` statements and scoped strictly to `http://localhost/*`, `http://127.0.0.1/*`, `https://tesserabm.vercel.app/*`, and `https://tessera-auth.vercel.app/*`.
- Never persist `vaultMasterKey` to `chrome.storage.local`, never expose or blind-index locked Vault URLs, never execute `addBookmark({ isVault: true })` while locked, and never pass tokens, keys, or bookmark data over `window.postMessage`.

## Review Focus

1. **`chrome.storage.local` async write races on Sign Out / Service Worker exit:** Calling `logoutAccount()` or finishing a context-menu save before async storage writes finish could leave stale `tessera_v1_*` keys or miss persisting a delta — test `flush()` and `clearPrefix()` await all pending writes before resolving.
2. **Locked-Vault `addBookmark({ isVault: true })` silent fallback in `LocalStoreEngine`:** Because `LocalStoreEngine.addBookmark` falls back to `this.masterKey` when `vaultSession.isUnlocked()` is false, calling it while locked would silently weaken Vault isolation — test that the extension store throws/rejects `{ success: false }` without calling `engine.addBookmark` whenever `isVault: true` and Vault is locked.
3. **XSS / unsafe URL schemes (`javascript:`, `data:`, `file:`) in bookmark URLs or server URLs:** Opening a maliciously synced bookmark URL or configuring an unsafe `serverUrl` could execute scripts or fail silently — test `validateHttpUrl` and `validateServerUrl` reject non-HTTP(S) schemes and malformed inputs.
4. **`window.postMessage` spoofing on web pages sharing `content-bridge.js`:** An arbitrary script or iframe posting `{ channel: 'tessera-bridge', type: ... }` or unexpected keys must be ignored — test `parseBridgeMessage` rejects wrong `channel`, unknown `type`, non-plain objects, and mismatched `source`/`origin`.
5. **Cross-account leakage on Sign Out with unsynced deltas:** Signing out with pending deltas or switching accounts must warn before discarding and wipe all `tessera_v1_*` keys + `chrome.storage.session` — test `logout` returns `{ requiresConfirmation: true, pendingCount }` when `pendingDeltasCount > 0` and `force: false`, and wipes all prefixed keys when confirmed.

---

## File Structure

- **Shared Core (`packages/core`):**
  - `packages/core/src/crypto/vault-session.ts` — add `restoreSessionKey(key: Uint8Array): void`
  - `packages/core/src/store/engine.ts` — add `restoreVaultSessionKey(key: Uint8Array): boolean`
  - `packages/core/test/vault-session.test.ts` — unit tests for session key restoration
- **Extension Build & Manifest (`apps/extension`):**
  - Delete `apps/extension/manifest.json` (consolidate on `public/manifest.json`)
  - Delete `apps/extension/src/popup.ts` (replaced by React `src/popup/*`)
  - `apps/extension/package.json`, `apps/extension/tsconfig.json`, `apps/extension/vite.config.ts`, `apps/extension/public/manifest.json`
- **Extension Shared Layer (`apps/extension/src/shared/`):**
  - `storage-adapter.ts` — `ExtensionStorageAdapter` (`IStorageAdapter` + `chrome.storage.local` sync), extension settings (`tessera_ext_server_url`)
  - `url-match.ts` — `validateHttpUrl`, `validateServerUrl`, `normalizeComparableUrl`, `findDuplicateBookmark`, `fetchPageMetadata`
  - `bridge-protocol.ts` — Zod-validated `window.postMessage` & `chrome.runtime` message schemas, `ALLOWED_WEB_ORIGINS`, `createTimeoutFetch`
  - `vault-bridge.ts` — `chrome.storage.session` Vault key & transient context-menu clip helpers (`TRUSTED_CONTEXTS`)
  - `useExtensionStore.ts` — Zustand store wrapping `LocalStoreEngine` (auth, sync, bookmarks, collections, tags, PIN-gated Vault, logout wipe)
- **Extension Workers & Bridges (`apps/extension/src/`):**
  - `content-bridge.ts` — isolated IIFE bridge (`window.postMessage` ↔ `chrome.runtime.sendMessage`)
  - `background.ts` — MV3 Service Worker (context menus, `chrome.alarms` periodic sync & Vault auto-lock, active-tab badge, message router)
- **Extension UI (`apps/extension/src/` & HTML entrypoints):**
  - `src/styles/theme.css` — Monochrome Noir palette + light-mode variables + Popup/Side Panel layout rules
  - `src/components/AuthPanel.tsx` — Login, Register (+ 6-digit email OTP + strength meter), 2FA/TOTP, Server URL config
  - `src/components/VaultGate.tsx` — 7-digit PIN unlock, local PIN setup, synced Vault passphrase restore
  - `src/components/BookmarkForm.tsx` — Create/edit bookmark form with `/api/proxy/metadata` auto-fetch, inline collection creation, tags, Library vs PIN-gated Vault save
  - `src/components/BookmarkCard.tsx` — Compact card with safe URL open, copy URL, star, pin, archive, edit, delete
  - `src/components/AccountMenu.tsx` — Sync status, Sync Now, Server URL, Open Web App, Sign Out (with unsynced-delta safeguard)
  - `popup.html`, `src/popup/main.tsx`, `src/popup/PopupApp.tsx`
  - `sidepanel.html`, `src/sidepanel/main.tsx`, `src/sidepanel/SidePanelApp.tsx`
- **Extension Tests (`apps/extension/test/`):**
  - `storage-adapter.test.ts`, `url-match.test.ts`, `bridge-protocol.test.ts`, `extension-store.test.ts`
- **Web App Coordination (`apps/web/src/store/`):**
  - `apps/web/src/store/useLibraryStore.ts` — remove `drainExtensionQueue()`, add validated `TESSERA_SYNC_HINT` listener & `TESSERA_WEB_MUTATION` emitter

---

### Task 1: Core Vault Session Restoration Seam (`@tessera/core`)

**Files:**
- Modify: `packages/core/src/crypto/vault-session.ts:33-75`
- Modify: `packages/core/src/store/engine.ts:518-611`
- Test: `packages/core/test/vault-session.test.ts`

**Interfaces:**
- Produces:
  - `VaultSessionManager.prototype.restoreSessionKey(key: Uint8Array): void`
  - `LocalStoreEngine.prototype.restoreVaultSessionKey(key: Uint8Array): boolean`

- [ ] **Step 1: Write the failing test in `packages/core/test/vault-session.test.ts`**

Add tests checking that:
1. `session.restoreSessionKey(valid32ByteKey)` sets `session.isUnlocked() === true` and allows `session.unseal(...)` of a previously sealed bookmark; passing a non-32-byte array throws `'Vault key must be exactly 32 bytes'`.
2. `engine.restoreVaultSessionKey(keyBytes)` unseals an already-persisted locked Vault bookmark in memory (`title !== 'Locked Vault Item'`, `url === originalUrl`) without persisting plaintext to the storage adapter, and returns `false` on invalid key lengths.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test packages/core/test/vault-session.test.ts`
Expected: FAIL because `restoreSessionKey` / `restoreVaultSessionKey` are not defined.

- [ ] **Step 3: Implement `restoreSessionKey` and `restoreVaultSessionKey`**

- In `packages/core/src/crypto/vault-session.ts`, add `restoreSessionKey(key: Uint8Array): void`: validate `key.byteLength === 32` (throw `Error('Vault key must be exactly 32 bytes')` otherwise) and copy `new Uint8Array(key)` into `this.activeVaultMasterKey`.
- In `packages/core/src/store/engine.ts`, add `restoreVaultSessionKey(key: Uint8Array): boolean`: check `this.vaultConfig.isConfigured` and `key.byteLength === 32`, call `this.vaultSession.restoreSessionKey(key)`, call `this.unsealVaultBookmarksInMemory()`, `this.notify()`, and return `true` (return `false` on invalid length/unconfigured).

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `bun test packages/core/test/vault-session.test.ts && bun run typecheck`
Expected: PASS (all assertions pass, zero TS errors).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/crypto/vault-session.ts packages/core/src/store/engine.ts packages/core/test/vault-session.test.ts
git commit -m "feat(core): add VaultSessionManager and LocalStoreEngine session key restoration"
```

---

### Task 2: Extension Package Config, Consolidated Manifest & Multi-Entry Build

**Files:**
- Delete: `apps/extension/manifest.json`
- Modify: `apps/extension/package.json`
- Modify: `apps/extension/tsconfig.json`
- Modify: `apps/extension/public/manifest.json`
- Modify: `apps/extension/vite.config.ts`
- Create: `apps/extension/sidepanel.html` (minimal shell pointing to `src/sidepanel/main.tsx`)
- Create: `apps/extension/src/content-bridge.ts` (stub for build verification; completed in Task 7)
- Create: `apps/extension/src/sidepanel/main.tsx` (stub for build verification; completed in Task 10)
- Create: `apps/extension/src/popup/main.tsx` (stub for build verification; completed in Task 9)
- Modify: `apps/extension/popup.html` (shell pointing to `src/popup/main.tsx`, no inline scripts/styles)

**Interfaces:**
- Produces:
  - `apps/extension/public/manifest.json` (MV3 single source of truth)
  - `apps/extension/vite.config.ts` producing `dist/popup.html`, `dist/sidepanel.html`, `dist/background.js`, `dist/content-bridge.js` (IIFE, zero `import` statements), `dist/manifest.json`, and `dist/icon-*.png`.

- [ ] **Step 1: Update `apps/extension/package.json` and `apps/extension/tsconfig.json`**

Add existing monorepo dependencies to `apps/extension/package.json`: `"react": "^19.0.0"`, `"react-dom": "^19.0.0"`, `"lucide-react": "^0.475.0"`, `"zustand": "^5.0.15"`, and devDependencies `"@types/react": "^19.0.8"`, `"@types/react-dom": "^19.0.3"`, `"@vitejs/plugin-react": "^4.3.4"`. Add `"test": "bun test"` script. Set `"jsx": "react-jsx"` in `apps/extension/tsconfig.json` (keeping `"rootDir": "./src"`, `"include": ["src/**/*"]`). Run `bun install` to link workspace packages.

- [ ] **Step 2: Consolidate `apps/extension/public/manifest.json` and delete `apps/extension/manifest.json`**

Configure `public/manifest.json`:
- `"manifest_version": 3`, `"name": "Tessera — Privacy-First Bookmark Manager"`, `"version": "2.0.0"`
- `"permissions": ["tabs", "storage", "contextMenus", "alarms", "sidePanel"]`
- `"host_permissions": ["http://localhost/*", "http://127.0.0.1/*", "https://*/*"]`
- `"action": { "default_popup": "popup.html", "default_title": "Tessera", "default_icon": { ... } }`
- `"side_panel": { "default_path": "sidepanel.html" }`
- `"background": { "service_worker": "background.js", "type": "module" }`
- `"content_scripts": [{ "matches": ["http://localhost/*", "http://127.0.0.1/*", "https://tesserabm.vercel.app/*", "https://tessera-auth.vercel.app/*"], "js": ["content-bridge.js"], "run_at": "document_start" }]`
- Preserve `"browser_specific_settings.gecko"` (`id: "tessera@bookmarks.local"`).

- [ ] **Step 3: Configure `apps/extension/vite.config.ts` and minimal HTML/TS entry shells**

Use `@vitejs/plugin-react` for the main Vite build (`popup.html`, `sidepanel.html`, `src/background.ts`) and a `closeBundle` plugin calling Vite's `build()` programmatically (with `emptyOutDir: false` and `lib: { entry: resolve(__dirname, 'src/content-bridge.ts'), formats: ['iife'], name: 'TesseraContentBridge', fileName: () => 'content-bridge.js' }`) so `dist/content-bridge.js` is emitted as a standalone IIFE with zero ESM `import`s. Remove `apps/extension/src/popup.ts`.

- [ ] **Step 4: Run build and typecheck to verify bundle output**

Run: `bun run --filter @tessera/extension typecheck && bun run --filter @tessera/extension build`
Expected: PASS; `apps/extension/dist/` contains `manifest.json`, `popup.html`, `sidepanel.html`, `background.js`, `content-bridge.js`, and all 4 `icon-*.png` files, with zero `import ` statements in `dist/content-bridge.js`.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/package.json apps/extension/tsconfig.json apps/extension/vite.config.ts apps/extension/public/manifest.json apps/extension/popup.html apps/extension/sidepanel.html apps/extension/src/
git rm -f apps/extension/manifest.json apps/extension/src/popup.ts
git commit -m "build(extension): configure MV3 React multi-entry Vite build and manifest"
```

---

### Task 3: `ExtensionStorageAdapter` & Extension Settings (`chrome.storage.local` Bridge)

**Files:**
- Create: `apps/extension/src/shared/storage-adapter.ts`
- Test: `apps/extension/test/storage-adapter.test.ts`

**Interfaces:**
- Produces:
  - `ExtensionSettings` (`{ serverUrl: string }`)
  - `DEFAULT_SERVER_URL = 'https://tesserabm.vercel.app'`
  - `ExtensionStorageAdapter` implementing `IStorageAdapter`:
    - `static create(prefix?: string, area?: ChromeStorageAreaLike): Promise<ExtensionStorageAdapter>`
    - `getItem(key: string): string | null`
    - `setItem(key: string, value: string): void`
    - `removeItem(key: string): void`
    - `clear(): void`
    - `clearPrefix(): Promise<void>`
    - `flush(): Promise<void>`
    - `reloadFromStorage(): Promise<void>`
  - `getExtensionSettings(area?: ChromeStorageAreaLike): Promise<ExtensionSettings>`
  - `setExtensionSettings(partial: Partial<ExtensionSettings>, area?: ChromeStorageAreaLike): Promise<ExtensionSettings>`

- [ ] **Step 1: Write the failing tests in `apps/extension/test/storage-adapter.test.ts`**

Create a deterministic in-memory mock of `chrome.storage.local` (`get`, `set`, `remove`) and assert:
1. `ExtensionStorageAdapter.create('tessera_v1_', mockArea)` pre-hydrates existing `tessera_v1_*` keys synchronously into `getItem` while ignoring unrelated keys (like `tessera_ext_server_url`).
2. `setItem` / `removeItem` update `getItem` synchronously and persist to `mockArea` once `await adapter.flush()` resolves.
3. `clearPrefix()` removes all `tessera_v1_*` keys from both the in-memory `Map` and `mockArea` (leaving `tessera_ext_server_url` intact), and `await adapter.flush()` waits for all queued writes before resolving.
4. `reloadFromStorage()` picks up external mutations written directly to `mockArea`.
5. `getExtensionSettings` / `setExtensionSettings` return `DEFAULT_SERVER_URL` when unset and reject/ignore invalid non-HTTP(S) URLs.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/extension/test/storage-adapter.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `apps/extension/src/shared/storage-adapter.ts`**

Track queued async `chrome.storage.local` promises in a pending `Set<Promise<void>>` (or serialized promise chain) so `flush()` deterministically waits for all outstanding writes; coerce/filter keys starting with `prefix` during `create`, `clearPrefix`, and `reloadFromStorage`. Validate `serverUrl` via `new URL(...)` allowing only `http:` and `https:` protocols and stripping trailing slashes.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/extension/test/storage-adapter.test.ts`
Expected: PASS (5 tests pass).

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/shared/storage-adapter.ts apps/extension/test/storage-adapter.test.ts
git commit -m "feat(extension): add pre-hydrated ExtensionStorageAdapter for MV3 chrome.storage.local"
```

---

### Task 4: URL Safety, Locked-Vault-Safe Duplicate Detection & Metadata Client

**Files:**
- Create: `apps/extension/src/shared/url-match.ts`
- Test: `apps/extension/test/url-match.test.ts`

**Interfaces:**
- Produces:
  - `validateHttpUrl(rawUrl: string): string | null`
  - `validateServerUrl(rawUrl: string): string | null`
  - `normalizeComparableUrl(rawUrl: string): string`
  - `findDuplicateBookmark(bookmarks: Bookmark[], targetUrl: string, isVaultUnlocked: boolean): Bookmark | null`
  - `PageMetadata` (`{ url: string; title: string; description: string; faviconUrl: string; previewImageUrl: string }`)
  - `fetchPageMetadata(serverUrl: string, targetUrl: string, fetchFn?: typeof fetch): Promise<{ success: boolean; metadata?: PageMetadata; error?: string }>`

- [ ] **Step 1: Write the failing tests in `apps/extension/test/url-match.test.ts`**

Assert:
1. `validateHttpUrl` accepts `https://example.com/a` and bare `example.com` (normalizing to `https://example.com`), and returns `null` for `javascript:alert(1)`, `data:text/html,...`, `file:///etc/passwd`, and `vbscript:foo`.
2. `validateServerUrl` accepts `http://localhost:8787/` (stripped to `http://localhost:8787`) and `https://tesserabm.vercel.app`, rejecting `javascript:`, `ftp:`, and empty strings.
3. `normalizeComparableUrl` normalizes trailing slashes, lowercase hostnames, and strips common tracking params (`utm_*`, `fbclid`, `gclid`).
4. `findDuplicateBookmark` matches non-deleted Library bookmarks with equivalent normalized URLs, ignores `deletedAt !== null`, matches unlocked Vault items when `isVaultUnlocked === true`, and **never** matches locked Vault items (`isVault: true` with `url: ''` or `isVaultUnlocked === false`).
5. `fetchPageMetadata` validates the `/api/proxy/metadata` JSON response with Zod and fails gracefully with `{ success: false, error }` on non-2xx or invalid schema/scheme.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/extension/test/url-match.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `apps/extension/src/shared/url-match.ts`**

Implement pure URL validation/normalization, duplicate detection respecting locked-Vault opacity, and `fetchPageMetadata` using `AbortSignal.timeout(10_000)` + Zod validation on `{ data: { url, title, description, favicon, image } }` (sanitizing returned `faviconUrl`/`previewImageUrl` through `validateHttpUrl`).

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/extension/test/url-match.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/shared/url-match.ts apps/extension/test/url-match.test.ts
git commit -m "feat(extension): add URL safety validation, duplicate matching, and metadata client"
```

---

### Task 5: Bridge Protocol Schemas, Timeout Fetch & Session Vault Bridge

**Files:**
- Create: `apps/extension/src/shared/bridge-protocol.ts`
- Create: `apps/extension/src/shared/vault-bridge.ts`
- Test: `apps/extension/test/bridge-protocol.test.ts`

**Interfaces:**
- Produces in `bridge-protocol.ts`:
  - `BRIDGE_CHANNEL = 'tessera-bridge'`
  - `ALLOWED_BRIDGE_ORIGIN_PATTERNS`: `['http://localhost', 'http://127.0.0.1', 'https://tesserabm.vercel.app', 'https://tessera-auth.vercel.app']`
  - `isAllowedBridgeOrigin(origin: string): boolean`
  - `BridgePostMessage` (`{ channel: 'tessera-bridge'; type: 'TESSERA_SYNC_HINT' | 'TESSERA_WEB_MUTATION' }`)
  - `parseBridgePostMessage(data: unknown): BridgePostMessage | null`
  - `ExtensionRuntimeMessage` union (`TESSERA_OPEN_SIDE_PANEL`, `TESSERA_MUTATION_PUSHED`, `TESSERA_WEB_MUTATION_HINT`, `TESSERA_VAULT_LOCKED`, `TESSERA_VAULT_UNLOCKED`, `TESSERA_SYNC_NOW`)
  - `parseRuntimeMessage(data: unknown): ExtensionRuntimeMessage | null`
  - `createTimeoutFetch(baseFetch?: typeof fetch, timeoutMs?: number): typeof fetch`
- Produces in `vault-bridge.ts`:
  - `PendingClipDraft` (`{ url: string; title: string; notes: string }`)
  - `configureSessionStorageAccess(sessionArea?: ChromeSessionStorageLike): Promise<void>`
  - `persistVaultSessionKey(keyBytes: Uint8Array, sessionArea?: ChromeSessionStorageLike): Promise<void>`
  - `readVaultSessionKey(sessionArea?: ChromeSessionStorageLike): Promise<Uint8Array | null>`
  - `clearVaultSessionKey(sessionArea?: ChromeSessionStorageLike): Promise<void>`
  - `savePendingClip(draft: PendingClipDraft, sessionArea?: ChromeSessionStorageLike): Promise<void>`
  - `consumePendingClip(sessionArea?: ChromeSessionStorageLike): Promise<PendingClipDraft | null>`

- [ ] **Step 1: Write the failing tests in `apps/extension/test/bridge-protocol.test.ts`**

Assert:
1. `parseBridgePostMessage` accepts `{ channel: 'tessera-bridge', type: 'TESSERA_SYNC_HINT' }` and `{ channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' }`, and rejects extra unknown/secret properties (`token`, `masterKey`), wrong `channel`, unknown `type`, primitives, and `null`.
2. `isAllowedBridgeOrigin` accepts `http://localhost:3000`, `http://127.0.0.1:8787`, `https://tesserabm.vercel.app`, `https://tessera-auth.vercel.app`, and rejects `https://evil.example.com` or `http://localhost.evil.com`.
3. `vault-bridge.ts`: `persistVaultSessionKey` + `readVaultSessionKey` round-trip a 32-byte key in mock `chrome.storage.session`, `clearVaultSessionKey` removes it, `savePendingClip`/`consumePendingClip` returns the draft once and clears it, and `configureSessionStorageAccess` calls `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/extension/test/bridge-protocol.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `bridge-protocol.ts` and `vault-bridge.ts`**

Use Zod `.strict()` schemas in `bridge-protocol.ts` so extra unexpected properties on `window.postMessage` or `chrome.runtime` messages are rejected immediately. In `createTimeoutFetch`, attach `AbortSignal.timeout(timeoutMs)` when `init?.signal` is omitted. In `vault-bridge.ts`, gracefully no-op if `chrome.storage?.session` is unavailable (never falling back to `chrome.storage.local` for keys or drafts).

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/extension/test/bridge-protocol.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/shared/bridge-protocol.ts apps/extension/src/shared/vault-bridge.ts apps/extension/test/bridge-protocol.test.ts
git commit -m "feat(extension): add strict bridge protocol schemas and session Vault bridge"
```

---

### Task 6: Extension Zustand Store (`useExtensionStore.ts`) with Auth, Sync & Vault Guards

**Files:**
- Create: `apps/extension/src/shared/useExtensionStore.ts`
- Test: `apps/extension/test/extension-store.test.ts`

**Interfaces:**
- Produces:
  - `initExtensionStore(deps?: { storageArea?: ChromeStorageAreaLike; sessionArea?: ChromeSessionStorageLike; fetchFn?: typeof fetch }): Promise<void>`
  - `useExtensionStore` (Zustand store):
    - State: `isInitialized`, `isAuthenticated`, `user`, `isLoading`, `isSyncing`, `syncError`, `lastSyncedAt`, `pendingDeltasCount`, `serverUrl`, `requires2FA`, `challengeToken`, `bookmarks`, `collections`, `tags`, `vaultConfig`, `isVaultUnlocked`, `error`
    - Actions: `setServerUrl`, `sendRegistrationOtp`, `register`, `login`, `verify2FA`, `resetTwoFactorChallenge`, `checkSession`, `logout(options?: { force?: boolean; syncFirst?: boolean }) => Promise<{ success: boolean; requiresConfirmation?: boolean; pendingCount?: number; hasLocalOnlyVault?: boolean; error?: string }>`, `addBookmark`, `updateBookmark`, `deleteBookmark`, `toggleFavorite`, `togglePin`, `toggleArchive`, `addCollection`, `deleteCollection`, `performSync`, `setupVault`, `restoreVaultFromSync`, `unlockVault`, `lockVault`, `wipeVaultData`, `enableVaultSync`, `disableVaultSync`, `reloadFromExternalStorage`, `clearError`.

- [ ] **Step 1: Write the failing tests in `apps/extension/test/extension-store.test.ts`**

Using mock `chrome.storage.local`, mock `chrome.storage.session`, and mock `fetchFn`:
1. `addBookmark({ url: 'https://secret.example', title: 'S', isVault: true })` **when Vault is locked** returns `{ success: false, error: 'Unlock Private Vault before saving to Vault.' }` and does **not** store or encrypt the item with `masterKey`.
2. `addBookmark({ url: 'javascript:alert(1)', title: 'Bad' })` returns `{ success: false, error: 'Only http:// and https:// URLs are supported.' }`.
3. `unlockVault` with valid 7-digit PIN writes the 32-byte Vault key to mock `chrome.storage.session` (never `chrome.storage.local`); `lockVault()` clears `chrome.storage.session` and masks Vault items.
4. `logout()` when `pendingDeltasCount > 0` and `force !== true` returns `{ success: false, requiresConfirmation: true, pendingCount: 1 }`; `logout({ force: true })` wipes all `tessera_v1_*` keys from `chrome.storage.local`, clears `chrome.storage.session`, and resets `isAuthenticated` and `bookmarks` in store state.
5. `login` + `verify2FA` unwraps Master Key, sets `isAuthenticated: true`, and refreshes `bookmarks`/`collections` from sync pull response.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test apps/extension/test/extension-store.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `apps/extension/src/shared/useExtensionStore.ts`**

Wrap `LocalStoreEngine` constructed with `ExtensionStorageAdapter` and `createTimeoutFetch(fetchFn)`. Keep `tempEmail`/`tempPassword` strictly in a non-persisted closure variable only for the active 2FA challenge step and wipe them immediately on `verify2FA`, `resetTwoFactorChallenge`, or `logout`. On `logout({ force: true })` (or `syncFirst: true` after sync), call `engine.logoutAccount()`, `await clearVaultSessionKey()`, `await adapter.clearPrefix()`, `await adapter.flush()`, and re-instantiate a clean `LocalStoreEngine`. Emit runtime notifications (`TESSERA_MUTATION_PUSHED`, `TESSERA_VAULT_UNLOCKED`, `TESSERA_VAULT_LOCKED`) safely when `chrome?.runtime?.sendMessage` exists.

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test apps/extension/test/extension-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/shared/useExtensionStore.ts apps/extension/test/extension-store.test.ts
git commit -m "feat(extension): add hardened useExtensionStore with auth, PIN-gated vault, and logout wipe"
```

---

### Task 7: Content-Script Bridge, MV3 Service Worker & Web App Coordination

**Files:**
- Modify: `apps/extension/src/content-bridge.ts`
- Modify: `apps/extension/src/background.ts`
- Modify: `apps/web/src/store/useLibraryStore.ts:484-562`
- Test: `apps/extension/test/bridge-protocol.test.ts` (if adding helper tests) & `apps/web` typecheck

**Interfaces:**
- Consumes: `ExtensionStorageAdapter`, `validateHttpUrl`, `findDuplicateBookmark`, `parseBridgePostMessage`, `parseRuntimeMessage`, `isAllowedBridgeOrigin`, `createTimeoutFetch`, `readVaultSessionKey`, `clearVaultSessionKey`, `savePendingClip`

- [ ] **Step 1: Implement `apps/extension/src/content-bridge.ts`**

Self-contained (imports only pure types/constants or inlined `BRIDGE_CHANNEL` + `parseBridgePostMessage` with zero side-effectful external modules):
- Listen on `window.addEventListener('message', ...)`: require `event.source === window`, `event.origin === window.location.origin`, `isAllowedBridgeOrigin(event.origin)`, and `msg?.type === 'TESSERA_WEB_MUTATION'`; forward `{ type: 'TESSERA_WEB_MUTATION_HINT' }` via `chrome.runtime.sendMessage`.
- Listen on `chrome.runtime.onMessage`: when receiving `{ type: 'TESSERA_SYNC_HINT' }`, post `{ channel: 'tessera-bridge', type: 'TESSERA_SYNC_HINT' }` to `window.postMessage(..., window.location.origin)`.

- [ ] **Step 2: Implement `apps/extension/src/background.ts`**

Wire MV3 Service Worker lifecycle (zero mutable global state across events):
- `chrome.runtime.onInstalled`: create `tessera-save-page` & `tessera-save-selection` context menus; ensure `tessera-periodic-sync` `chrome.alarms` (`periodInMinutes: 5`) is created; call `configureSessionStorageAccess()`.
- `chrome.contextMenus.onClicked`: hydrate `ExtensionStorageAdapter` + `LocalStoreEngine` (with `createTimeoutFetch`), validate `tab.url` with `validateHttpUrl`.
  - If authenticated (`engine.getAuthToken()`): check `findDuplicateBookmark`; create bookmark, run `checkAuthSession()` + `sync()`, flash badge (`✓` or `!` if offline) and schedule badge restoration via `chrome.alarms` (`tessera-badge-reset`, `delayInMinutes: 0.05`), and ping open Tessera tabs.
  - If unauthenticated: store transient draft via `savePendingClip`, set badge `'AUTH'`, and attempt `chrome.action?.openPopup?.().catch(() => {})`.
- `chrome.alarms.onAlarm`:
  - `tessera-periodic-sync`: hydrate engine, if authenticated run `checkAuthSession()` + `sync()` and refresh active tab badge.
  - `tessera-vault-autolock`: `await clearVaultSessionKey()`, notify open extension views (`TESSERA_VAULT_LOCKED`).
  - `tessera-badge-reset`: re-evaluate active tab saved badge.
- `chrome.tabs.onActivated` & `chrome.tabs.onUpdated`: update badge (`✓` when active tab URL matches Library or unlocked Vault bookmark in `chrome.storage.local` + `chrome.storage.session`, `''` otherwise).
- `chrome.runtime.onMessage`: validate via `parseRuntimeMessage`:
  - `TESSERA_OPEN_SIDE_PANEL`: open `chrome.sidePanel?.open({ windowId })` immediately (preserving user gesture without preceding `await` where needed, or falling back to `chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') })` when `chrome.sidePanel` is absent).
  - `TESSERA_MUTATION_PUSHED`: update active tab badge and broadcast `{ type: 'TESSERA_SYNC_HINT' }` to open tabs matching `ALLOWED_BRIDGE_ORIGIN_PATTERNS`.
  - `TESSERA_WEB_MUTATION_HINT`: hydrate engine and run `sync()`.
  - `TESSERA_VAULT_UNLOCKED` / `TESSERA_VAULT_LOCKED`: create or clear `tessera-vault-autolock` `chrome.alarms` timer.

- [ ] **Step 3: Update `apps/web/src/store/useLibraryStore.ts:484-562`**

Remove `drainExtensionQueue()` and its `setInterval` completely. Add:
- Validated `window.addEventListener('message', ...)` listening for `{ channel: 'tessera-bridge', type: 'TESSERA_SYNC_HINT' }` (`event.source === window && event.origin === window.location.origin`) calling `engine.sync().catch(() => {})`.
- Helper `notifyExtensionBridge()` posting `{ channel: 'tessera-bridge', type: 'TESSERA_WEB_MUTATION' }` to `window.location.origin` inside `addBookmark`, `updateBookmark`, `deleteBookmark`, `addCollection`, and `deleteCollection` after sync triggers.

- [ ] **Step 4: Run extension build, web typecheck, and all tests**

Run: `bun run typecheck && bun test && bun run --filter @tessera/extension build`
Expected: PASS; verify `apps/extension/dist/content-bridge.js` contains zero `import ` statements.

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/content-bridge.ts apps/extension/src/background.ts apps/web/src/store/useLibraryStore.ts
git commit -m "feat(extension,web): add MV3 service worker sync/alarms and zero-secret web sync-ping bridge"
```

---

### Task 8: Monochrome Noir Theme & Shared Extension UI Components

**Files:**
- Create: `apps/extension/src/styles/theme.css`
- Create: `apps/extension/src/components/AuthPanel.tsx`
- Create: `apps/extension/src/components/VaultGate.tsx`
- Create: `apps/extension/src/components/BookmarkForm.tsx`
- Create: `apps/extension/src/components/BookmarkCard.tsx`
- Create: `apps/extension/src/components/AccountMenu.tsx`

**Interfaces:**
- Consumes: `useExtensionStore`, `validateHttpUrl`, `validateServerUrl`, `fetchPageMetadata`, `isValidPin`, `isValidSyncPassphrase`, `getCollectionColor`
- Produces:
  - `AuthPanel` (Sign In, Register + 6-digit OTP + strength bar + cooldown timer, 2FA/TOTP challenge, collapsible Server URL input)
  - `VaultGate` (`mode?: 'unlock' | 'setup'`, `onUnlocked?: () => void`)
  - `BookmarkForm` (`initialUrl?`, `initialTitle?`, `initialNotes?`, `editingBookmark?: Bookmark | null`, `onSaved?: (bookmark: Bookmark) => void`, `onCancel?: () => void`, `onRequestVaultUnlock?: () => void`)
  - `BookmarkCard` (`bookmark`, `collection?`, `onOpen`, `onCopy`, `onToggleFavorite`, `onTogglePin`, `onToggleArchive`, `onEdit`, `onDelete`, `onSelectTag`)
  - `AccountMenu` (Sync status, Sync Now, Server URL editor, Open Web App button, Sign Out with unsynced-delta / local-Vault confirmation modal/inline prompt)

- [ ] **Step 1: Create `apps/extension/src/styles/theme.css`**

Define the exact Monochrome Noir CSS custom properties from `apps/web/src/index.css` (dark default + `@media (prefers-color-scheme: light)`), accessible focus outlines (`button:focus-visible`), compact form controls, card hover states, and responsive layout helpers for `380px` Popup and flexible Side Panel.

- [ ] **Step 2: Build `AuthPanel.tsx`, `VaultGate.tsx`, and `AccountMenu.tsx`**

- `AuthPanel.tsx`: mirror `apps/web/src/components/AuthModal.tsx` capabilities (Sign In, Create Account with 6-digit OTP & resend 60s timer & password strength meter, 2FA TOTP/backup code step, and Server URL selector validating via `validateServerUrl`).
- `VaultGate.tsx`: 7-digit numeric PIN input (masked `password` input, `inputMode="numeric"`, `maxLength={7}`), remaining attempts warning, auto-lock info, plus tabbed setup ("Create Local PIN" vs "Restore via Sync Passphrase") when `!vaultConfig.isConfigured`.
- `AccountMenu.tsx`: show signed-in email, server URL quick edit, Sync Now, "Open Tessera Web App" (`chrome.tabs.create({ url: safeWebUrl })`), and Sign Out calling `logout({ force: false })` first—showing an explicit inline confirmation ("Sync & Sign Out" / "Wipe & Sign Out") if `requiresConfirmation` is returned.

- [ ] **Step 3: Build `BookmarkForm.tsx` and `BookmarkCard.tsx`**

- `BookmarkForm.tsx`: URL (validated with `validateHttpUrl`), Title, expandable Description, "Auto-Fetch Metadata" button calling `fetchPageMetadata`, Collection `<select>` + inline `+ New Collection`, comma/Enter-separated Tag pills, Notes, Favorite/Pin toggles, **Save to Library** (or **Save Changes** when editing), and **Save to Vault** (if `!isVaultUnlocked`, triggers `onRequestVaultUnlock` instead of saving).
- `BookmarkCard.tsx`: renders all strings via React text nodes (no `dangerouslySetInnerHTML`), safe `http:`/`https:` link open (`onOpen`), Copy URL button with `Check` icon feedback, Star/Pin/Archive/Edit/Delete icon buttons with `aria-label`s, Vault lock badge, and collection color pill via `getCollectionColor`.

- [ ] **Step 4: Run typecheck to verify all shared components compile cleanly**

Run: `bun run --filter @tessera/extension typecheck`
Expected: PASS (zero TS errors under `strict: true` and `noUncheckedIndexedAccess: true`).

- [ ] **Step 5: Commit**

```bash
git add apps/extension/src/styles/theme.css apps/extension/src/components/
git commit -m "feat(extension): add Monochrome Noir theme and shared auth, vault, and bookmark UI components"
```

---

### Task 9: Quick-Save Popup (`popup.html` & `PopupApp.tsx`)

**Files:**
- Modify: `apps/extension/popup.html`
- Modify: `apps/extension/src/popup/main.tsx`
- Create: `apps/extension/src/popup/PopupApp.tsx`

**Interfaces:**
- Consumes: `initExtensionStore`, `useExtensionStore`, `findDuplicateBookmark`, `consumePendingClip`, `AuthPanel`, `BookmarkForm`, `VaultGate`, `AccountMenu`

- [ ] **Step 1: Build `apps/extension/src/popup/PopupApp.tsx` and wire `src/popup/main.tsx` + `popup.html`**

Implement `PopupApp`:
- Hydrate store on mount via `initExtensionStore()`, subscribe to `chrome.storage.onChanged` to keep in sync with Side Panel / Background.
- Query active tab via `chrome.tabs.query({ active: true, currentWindow: true })`.
- Render `AuthPanel` if `!isAuthenticated` (and once authenticated, consume any transient `consumePendingClip()` draft from `chrome.storage.session` to prefill `BookmarkForm`).
- When authenticated:
  - Header with brand badge, sync indicator (`Synced` / `Syncing` / `Pending`), **"Side Panel"** button sending `{ type: 'TESSERA_OPEN_SIDE_PANEL' }` (using `chrome.sidePanel?.open` directly from the popup click user gesture with `chrome.tabs.create` fallback if unavailable), and `AccountMenu` toggle.
  - Run `findDuplicateBookmark(bookmarks, tabUrl, isVaultUnlocked)`: if matched, show a clear `"Already in Library"` (or `"Already in Unlocked Vault"`) banner with **"Edit"** / **"Open in Side Panel"**; pass `editingBookmark` into `BookmarkForm`.
  - If user clicks **"Save to Vault"** while Vault is locked/unconfigured, show inline `VaultGate` inside the popup and complete/unlock before saving.
  - Show a crisp saved confirmation banner with **"Open Side Panel"** and **"Done"** actions.

- [ ] **Step 2: Run typecheck and build**

Run: `bun run --filter @tessera/extension typecheck && bun run --filter @tessera/extension build`
Expected: PASS; `dist/popup.html` & `dist/popup.js` emitted cleanly.

- [ ] **Step 3: Commit**

```bash
git add apps/extension/popup.html apps/extension/src/popup/
git commit -m "feat(extension): implement authenticated quick-save popup with duplicate check and side panel toggle"
```

---

### Task 10: Persistent Side Panel (`sidepanel.html` & `SidePanelApp.tsx`)

**Files:**
- Modify: `apps/extension/sidepanel.html`
- Modify: `apps/extension/src/sidepanel/main.tsx`
- Create: `apps/extension/src/sidepanel/SidePanelApp.tsx`

**Interfaces:**
- Consumes: `initExtensionStore`, `useExtensionStore`, `fuzzyRankItems` (`@tessera/core`), `validateHttpUrl`, `AuthPanel`, `VaultGate`, `BookmarkCard`, `BookmarkForm`, `AccountMenu`

- [ ] **Step 1: Build `apps/extension/src/sidepanel/SidePanelApp.tsx` and wire `src/sidepanel/main.tsx` + `sidepanel.html`**

Implement `SidePanelApp`:
- Hydrate store on mount via `initExtensionStore()`, subscribe to `chrome.storage.onChanged`, and call `checkSession()` + `performSync()` on mount.
- Render `AuthPanel` when `!isAuthenticated`.
- When authenticated:
  - **Top Bar:** Search input (`/` focuses search, `Escape` clears search or closes active drawer), **Sync** button with pending delta count badge, **+ Save Current Tab** button (queries active tab via `chrome.tabs.query({ active: true, currentWindow: true })` and opens `BookmarkForm` drawer), and `AccountMenu` toggle.
  - **Navigation Tabs:** `All`, `Favorites`, `Pinned`, `Archived`, and `🔒 Vault` (showing unlocked/locked indicator + **Lock** button when unlocked).
  - **Filter Bar:** Collection dropdown (+ inline quick `+ Collection` creation) and Tag filter pills (with active filter clear pill).
  - **Vault View Gate:** When `activeSection === 'vault'` and `!isVaultUnlocked`, render `VaultGate` instead of any bookmark list.
  - **Bookmark List:** Compute visible items using `fuzzyRankItems` (when `searchQuery.trim()` is non-empty, matching `title`, `url`, `description`, `tags`, `notes`) and render `BookmarkCard` list with empty/loading/error states and inline Edit drawer (`BookmarkForm`).
  - Opening a bookmark validates URL via `validateHttpUrl` and opens in a new tab (`chrome.tabs.create({ url: safeUrl })`).

- [ ] **Step 2: Run full monorepo typecheck, unit tests, and production build**

Run: `bun run typecheck && bun test && bun run build`
Expected: PASS across all workspaces (`@tessera/core`, `@tessera/schemas`, `@tessera/sdk`, `@tessera/web`, `@tessera/extension`, `server`, `extensions/*`).

- [ ] **Step 3: Runtime & Browser Verification**

- Verify `apps/extension/dist/manifest.json` references only existing files (`popup.html`, `sidepanel.html`, `background.js`, `content-bridge.js`, `icon-*.png`), and `dist/content-bridge.js` has no `import ` statements.
- Start the local dev server (`bun run dev`) or load `apps/extension/dist` in Chromium/Playwright if available to verify Popup + Side Panel render without console/CSP errors, Tessera-auth login/OTP/2FA error handling, bookmark save + duplicate edit, Side Panel search/filter, Vault PIN unlock + lock, and Sign Out cache wipe.

- [ ] **Step 4: Commit**

```bash
git add apps/extension/sidepanel.html apps/extension/src/sidepanel/
git commit -m "feat(extension): implement persistent side panel library and private vault browser"
```
