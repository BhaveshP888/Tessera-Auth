/**
 * Runtime feature flags for the web client.
 * Toggle via Vite environment variables without removing feature code.
 */
const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;

export const MOSAICS_ENABLED = viteEnv?.['VITE_ENABLE_MOSAICS'] === 'true';
