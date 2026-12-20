# Privacy Policy — Tessera Browser Extension

**Effective Date:** December 18, 2026

Tessera is a local-first, end-to-end encrypted (E2EE) bookmark manager. We do not collect, sell, rent, or share personal data.

## What Data Is Stored

- **Locally in your browser (`chrome.storage.local` / `chrome.storage.session`):** Your bookmarks, URLs, notes, tags, collections, optional encrypted Vault configuration, extension settings (such as your chosen sync server URL), and authentication tokens when you sign in.
- **On your configured sync server (only when signed in):** End-to-end encrypted sync deltas (`XChaCha20-Poly1305` ciphertext). The server cannot read your bookmark URLs, titles, notes, tags, or Vault contents.

## Network Requests

- **Sync Server:** Only when you sign in or trigger sync, the extension communicates with the sync server URL you configured.
- **User-Initiated Page Requests:** When you explicitly request reader capture, an offline archive snapshot, or a link-health check, the extension fetches that bookmarked page directly from its own origin with credentials and referrers omitted. No Tessera proxy server is involved.
- **No Third-Party Tracking:** Tessera makes no calls to analytics, advertising, AI services, Google Fonts, or third-party favicon services.

## Passkeys & Vault Recovery Kits

- WebAuthn PRF output for optional passkey unlock is used solely on your device to wrap/unwrap your local Vault Master Key and is never transmitted.
- Vault Recovery Kits contain only passphrase-encrypted ciphertext and KDF metadata.

## Data Deletion

- You can sign out and wipe local extension data at any time from the extension menu.
- You can uninstall the extension to remove all locally stored browser data.

## Contact

For questions or privacy requests, open an issue at: https://github.com/BhaveshP888/Tessera-Auth/issues
