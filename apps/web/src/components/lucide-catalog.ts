import type { LucideIcon } from 'lucide-react';

export interface LucideCatalogEntry {
  key: string;
  label: string;
  icon: LucideIcon;
}

export interface LucideCatalog {
  entries: LucideCatalogEntry[];
  byKey: Map<string, LucideIcon>;
}

const EXACT_KEY_OVERRIDES: Record<string, string> = {
  ArrowDown01: 'arrow-down-0-1',
  ArrowDown10: 'arrow-down-1-0',
  ArrowDownAZ: 'arrow-down-a-z',
  ArrowDownZA: 'arrow-down-z-a',
  ArrowUp01: 'arrow-up-0-1',
  ArrowUp10: 'arrow-up-1-0',
  ArrowUpAZ: 'arrow-up-a-z',
  ArrowUpZA: 'arrow-up-z-a',
  Grid2x2Check: 'grid-2x2-check',
  Grid2x2Plus: 'grid-2x2-plus',
  Grid2x2X: 'grid-2x2-x',
  Grid2x2: 'grid-2x2',
  Grid3x3: 'grid-3x3',
};

function pascalToKebab(name: string): string {
  const override = EXACT_KEY_OVERRIDES[name];
  if (override) return override;
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-zA-Z])(\d)/g, '$1-$2')
    .replace(/(\d)([A-Z])/g, '$1-$2')
    .toLowerCase();
}

let cachedCatalog: LucideCatalog | null = null;
let loadPromise: Promise<LucideCatalog> | null = null;

export function getCachedLucideCatalog(): LucideCatalog | null {
  return cachedCatalog;
}

/**
 * Lazily loads the entire lucide-react icon library (1,550+ icons) in a single
 * offline-capable chunk so initial app startup remains tiny and fast.
 */
export function loadFullLucideCatalog(): Promise<LucideCatalog> {
  if (cachedCatalog) {
    return Promise.resolve(cachedCatalog);
  }
  if (!loadPromise) {
    loadPromise = import('lucide-react/icons').then((moduleExports) => {
      const byKey = new Map<string, LucideIcon>();
      const entries: LucideCatalogEntry[] = [];

      for (const [pascalName, component] of Object.entries(moduleExports)) {
        if (!component || (typeof component !== 'function' && typeof component !== 'object')) {
          continue;
        }
        const key = pascalToKebab(pascalName);
        if (byKey.has(key)) continue;
        const icon = component as LucideIcon;
        byKey.set(key, icon);
        entries.push({
          key,
          label: key.replace(/-/g, ' '),
          icon,
        });
      }

      entries.sort((a, b) => a.key.localeCompare(b.key));
      cachedCatalog = { entries, byKey };
      return cachedCatalog;
    });
  }
  return loadPromise;
}

export function searchLucideCatalog(
  catalog: LucideCatalog,
  query: string,
): LucideCatalogEntry[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return catalog.entries;
  const terms = trimmed.split(/\s+/);

  const exactMatches: LucideCatalogEntry[] = [];
  const prefixMatches: LucideCatalogEntry[] = [];
  const substringMatches: LucideCatalogEntry[] = [];

  for (const entry of catalog.entries) {
    const haystack = `${entry.key} ${entry.label}`;
    if (!terms.every((term) => haystack.includes(term))) {
      continue;
    }
    if (entry.key === trimmed || entry.label === trimmed) {
      exactMatches.push(entry);
    } else if (entry.key.startsWith(trimmed) || entry.label.startsWith(trimmed)) {
      prefixMatches.push(entry);
    } else {
      substringMatches.push(entry);
    }
  }

  return [...exactMatches, ...prefixMatches, ...substringMatches];
}
