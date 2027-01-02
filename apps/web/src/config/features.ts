/**
 * Runtime feature flags for the web client.
 * Toggle via Vite environment variables without removing feature code.
 */
const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;

/** Opt-in: disabled by default until VITE_ENABLE_MOSAICS=true. */
export const MOSAICS_ENABLED = viteEnv?.['VITE_ENABLE_MOSAICS'] === 'true';

/** Opt-in: disabled by default until R2 is configured (VITE_ENABLE_ARCHIVE=true). */
export const ARCHIVE_ENABLED = viteEnv?.['VITE_ENABLE_ARCHIVE'] === 'true';

/** Opt-in: disabled by default until RSS rollout (VITE_ENABLE_RSS=true). */
export const RSS_ENABLED = viteEnv?.['VITE_ENABLE_RSS'] === 'true';

/** Kill-switches: enabled by default; set to 'false' to disable cleanly. */
export const SSE_SYNC_ENABLED = viteEnv?.['VITE_ENABLE_SSE_SYNC'] !== 'false';
export const UNFURL_PROXY_ENABLED = viteEnv?.['VITE_ENABLE_UNFURL_PROXY'] !== 'false';
export const GIST_BACKUP_ENABLED = viteEnv?.['VITE_ENABLE_GIST_BACKUP'] !== 'false';
