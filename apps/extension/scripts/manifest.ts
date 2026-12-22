const DEFAULT_ALLOWED_HTTPS_ORIGINS = [
  'https://tesserabm.pages.dev',
  'https://tesserabm.vercel.app',
  'https://tessera-auth.vercel.app',
] as const;

export const LOCALHOST_CONTENT_MATCHES = [
  'http://localhost/*',
  'http://127.0.0.1/*',
] as const;

export function isLocalhostPattern(pattern: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(pattern);
}

export function parseAllowedBridgeOrigins(raw: string | undefined): string[] {
  const origins: string[] = [];
  if (raw) {
    for (const entry of raw.split(',')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      try {
        const url = new URL(trimmed);
        if (url.protocol === 'https:' && url.origin === trimmed) {
          origins.push(url.origin);
        }
      } catch {
        // Ignore malformed origins
      }
    }
  }
  const deduped = Array.from(new Set(origins));
  return deduped.length > 0 ? deduped : [...DEFAULT_ALLOWED_HTTPS_ORIGINS];
}

function moveLocalhostOriginsToOptional(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const manifest: Record<string, unknown> = { ...source };

  if (Array.isArray(source['host_permissions'])) {
    const hostPermissions = source['host_permissions'] as string[];
    manifest['host_permissions'] = hostPermissions.filter((p) => !isLocalhostPattern(p));
    const localhostPermissions = hostPermissions.filter((p) => isLocalhostPattern(p));
    if (localhostPermissions.length > 0) {
      const existingOptional = Array.isArray(source['optional_host_permissions'])
        ? (source['optional_host_permissions'] as string[])
        : [];
      manifest['optional_host_permissions'] = Array.from(
        new Set([...existingOptional, ...localhostPermissions]),
      );
    }
  }

  // Keep content_scripts matches (including localhost) so the local/self-hosted
  // web app can still reach the extension bridge after the user grants access.
  return manifest;
}

export function buildChromeManifest(source: Record<string, unknown>): Record<string, unknown> {
  const manifest = moveLocalhostOriginsToOptional(source);
  delete manifest['browser_specific_settings'];
  return manifest;
}

export function buildFirefoxManifest(source: Record<string, unknown>): Record<string, unknown> {
  const manifest = moveLocalhostOriginsToOptional(source);
  delete manifest['minimum_chrome_version'];
  delete manifest['side_panel'];

  const permissions = Array.isArray(source['permissions'])
    ? (source['permissions'] as string[]).filter((p) => p !== 'sidePanel')
    : [];
  manifest['permissions'] = permissions;

  manifest['background'] = {
    scripts: ['background.js'],
    type: 'module',
  };

  manifest['sidebar_action'] = {
    default_panel: 'sidepanel.html',
    default_title: 'Tessera',
  };

  return manifest;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Invalid release manifest: ${message}`);
  }
}

function validateCommon(manifest: Record<string, unknown>): void {
  const hostPermissions = (manifest['host_permissions'] as string[] | undefined) ?? [];
  assert(
    hostPermissions.every((p) => !isLocalhostPattern(p)),
    'host_permissions must not contain localhost patterns',
  );
  const optional = (manifest['optional_host_permissions'] as string[] | undefined) ?? [];
  assert(
    optional.some((p) => isLocalhostPattern(p)),
    'optional_host_permissions must contain localhost patterns',
  );
  const scripts = manifest['content_scripts'] as Array<{ matches?: string[] }> | undefined;
  assert(Array.isArray(scripts) && scripts.length > 0, 'content_scripts missing');
  for (const script of scripts) {
    assert(
      Array.isArray(script.matches) &&
        script.matches.some((m) => isLocalhostPattern(m)),
      'content_scripts must keep localhost matches',
    );
  }
  assert(manifest['manifest_version'] === 3, 'manifest_version must be 3');
  assert(
    manifest['icons'] && manifest['action'],
    'icons and action are required',
  );
}

export function validateChromeManifest(manifest: Record<string, unknown>): void {
  validateCommon(manifest);
  assert(!('browser_specific_settings' in manifest), 'Chrome manifest must not include gecko settings');
  assert(
    (manifest['background'] as { service_worker?: string } | undefined)?.service_worker ===
      'background.js',
    'Chrome manifest must use background.service_worker',
  );
  assert(manifest['side_panel'] !== undefined, 'Chrome manifest must define side_panel');
  assert(
    Array.isArray(manifest['permissions']) &&
      (manifest['permissions'] as string[]).includes('sidePanel'),
    'Chrome manifest must keep sidePanel permission',
  );
}

export function validateFirefoxManifest(manifest: Record<string, unknown>): void {
  validateCommon(manifest);
  const gecko = (manifest['browser_specific_settings'] as { gecko?: { id?: string } } | undefined)
    ?.gecko;
  assert(Boolean(gecko?.id), 'Firefox manifest requires browser_specific_settings.gecko.id');
  assert(!('minimum_chrome_version' in manifest), 'Firefox manifest must not set minimum_chrome_version');
  assert(!('side_panel' in manifest), 'Firefox manifest must not include side_panel');
  const background = manifest['background'] as { scripts?: string[]; service_worker?: string } | undefined;
  assert(
    Array.isArray(background?.scripts) && background?.service_worker === undefined,
    'Firefox manifest must use background.scripts',
  );
  assert(manifest['sidebar_action'] !== undefined, 'Firefox manifest must define sidebar_action');
  const permissions = (manifest['permissions'] as string[] | undefined) ?? [];
  assert(!permissions.includes('sidePanel'), 'Firefox manifest must not request sidePanel permission');
}

export { DEFAULT_ALLOWED_HTTPS_ORIGINS };
