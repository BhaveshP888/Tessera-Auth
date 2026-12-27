# Security Policy

Tessera is a local-first, zero-knowledge encrypted bookmark manager. Security of client-side encryption, Private Vault isolation, authentication, and sync isolation is a top priority.

## Supported Versions

Only the latest code on the `main` branch and the latest published web app, API relay, and browser extension releases receive security fixes.

| Component | Supported |
| :--- | :--- |
| Web app (`apps/web` / `tesserabm.pages.dev`) | Latest `main` |
| Sync API relay (`server/` / `tessera-auth.onrender.com`) | Latest `main` |
| Browser extension (`apps/extension`) | Latest `Tessera-extension-*` release |
| Core crypto & sync (`packages/core`, `packages/schemas`, `packages/sdk`) | Latest `main` |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

Report vulnerabilities privately through **GitHub Private Vulnerability Reporting**:

1. Go to the **Security** tab on the repository (`https://github.com/BhaveshP888/Tessera-Auth/security`).
2. Click **Report a vulnerability** (or open `https://github.com/BhaveshP888/Tessera-Auth/security/advisories/new`).
3. Include:
   - Affected component (`web`, `extension`, `server`, `core`, `schemas`, or `sdk`) and version/commit
   - Clear reproduction steps or a minimal proof of concept
   - Expected vs. actual behavior and estimated impact
   - *(Optional)* Suggested remediation

> **Important:** Never include real Master Keys, Vault PINs, recovery keys, passwords, access/refresh tokens, or personal bookmark data in a report.

## Scope

### In Scope
- Zero-knowledge boundary breaks (plaintext bookmark or Private Vault data leaking to storage, exports, logs, or the server)
- Cryptographic issues in `XChaCha20-Poly1305` sealing, AEAD AAD binding, `PBKDF2`/`HKDF` key derivation, WebAuthn PRF passkey unlock, or recovery kit handling
- Authentication, authorization, 2FA, session rotation/revocation, or cross-user IDOR vulnerabilities
- XSS, SSRF, CSP/CORS bypasses, or MV3 extension bridge/content-script privilege escalation
- R2 blob quota bypasses, orphan/TOCTOU deletion, or sync integrity issues

### Out of Scope
- Automated vulnerability scanning without a reproducible impact
- Denial-of-service / volumetric load attacks against hosted infrastructure
- Vulnerabilities requiring physical access to an already-unlocked device or compromised OS/browser
- Social engineering or issues solely in third-party hosting providers (Cloudflare, Render, Neon, Upstash, Brevo)

## Response Expectations

Reports are reviewed on a best-effort basis by the maintainer. Expect an initial acknowledgment within a few days, followed by triage and coordinated remediation before any public disclosure.
