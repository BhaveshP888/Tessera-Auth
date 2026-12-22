import type { Bookmark, Collection, Tag } from '@tessera/schemas';

export const DEMO_BOOKMARK_PREFIX = 'demo-bm-';
export const DEMO_COLLECTION_PREFIX = 'demo-col-';
export const DEMO_TAG_PREFIX = 'demo-tag-';

export function isDemoId(id: string): boolean {
  return (
    id.startsWith(DEMO_BOOKMARK_PREFIX) ||
    id.startsWith(DEMO_COLLECTION_PREFIX) ||
    id.startsWith(DEMO_TAG_PREFIX)
  );
}

export interface DemoLibraryPayload {
  bookmarks: Bookmark[];
  collections: Collection[];
  tags: Tag[];
}

export function createDemoLibraryPayload(): DemoLibraryPayload {
  const now = new Date();
  const isoAt = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

  const collections: Collection[] = [
    {
      id: `${DEMO_COLLECTION_PREFIX}engineering`,
      name: 'Engineering',
      color: '#3b82f6',
      parentId: null,
      sortOrder: 0,
      createdAt: isoAt(120),
      updatedAt: isoAt(120),
    },
    {
      id: `${DEMO_COLLECTION_PREFIX}reading`,
      name: 'Reading',
      color: '#10b981',
      parentId: null,
      sortOrder: 1,
      createdAt: isoAt(115),
      updatedAt: isoAt(115),
    },
    {
      id: `${DEMO_COLLECTION_PREFIX}security`,
      name: 'Security',
      color: '#f59e0b',
      parentId: null,
      sortOrder: 2,
      createdAt: isoAt(110),
      updatedAt: isoAt(110),
    },
  ];

  const tags: Tag[] = [
    {
      id: `${DEMO_TAG_PREFIX}systems`,
      name: 'systems',
      color: '#0891b2',
      createdAt: isoAt(120),
      updatedAt: isoAt(120),
    },
    {
      id: `${DEMO_TAG_PREFIX}security`,
      name: 'security',
      color: '#d97706',
      createdAt: isoAt(118),
      updatedAt: isoAt(118),
    },
    {
      id: `${DEMO_TAG_PREFIX}web`,
      name: 'web',
      color: '#6366f1',
      createdAt: isoAt(116),
      updatedAt: isoAt(116),
    },
    {
      id: `${DEMO_TAG_PREFIX}reference`,
      name: 'reference',
      color: '#059669',
      createdAt: isoAt(114),
      updatedAt: isoAt(114),
    },
  ];

  const bookmarks: Bookmark[] = [
    {
      id: `${DEMO_BOOKMARK_PREFIX}mdn`,
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API',
      title: 'Web Crypto API — MDN Web Docs',
      description: 'Reference documentation for native browser cryptography primitives (PBKDF2, HKDF, AES-GCM).',
      notes: 'Tessera derives encryption keys locally using crypto.subtle.',
      faviconUrl: 'https://developer.mozilla.org/favicon.ico',
      previewImageUrl: '',
      tags: ['web', 'security', 'reference'],
      collectionId: `${DEMO_COLLECTION_PREFIX}security`,
      isVault: false,
      isArchived: false,
      isFavorite: true,
      isPinned: true,
      createdAt: isoAt(90),
      updatedAt: isoAt(90),
      deletedAt: null,
      versionClock: {},
    },
    {
      id: `${DEMO_BOOKMARK_PREFIX}raft`,
      url: 'https://raft.github.io/',
      title: 'The Raft Consensus Algorithm',
      description: 'Interactive visualization and paper for understanding replicated state machines and leader election.',
      notes: '',
      faviconUrl: '',
      previewImageUrl: '',
      tags: ['systems', 'reference'],
      collectionId: `${DEMO_COLLECTION_PREFIX}engineering`,
      isVault: false,
      isArchived: false,
      isFavorite: true,
      isPinned: false,
      createdAt: isoAt(75),
      updatedAt: isoAt(75),
      deletedAt: null,
      versionClock: {},
    },
    {
      id: `${DEMO_BOOKMARK_PREFIX}postgres`,
      url: 'https://www.postgresql.org/docs/current/',
      title: 'PostgreSQL Documentation',
      description: 'Official docs covering indexing, transactions, MVCC, partitioning, and row-level security.',
      notes: '',
      faviconUrl: 'https://www.postgresql.org/favicon.ico',
      previewImageUrl: '',
      tags: ['systems', 'reference'],
      collectionId: `${DEMO_COLLECTION_PREFIX}engineering`,
      isVault: false,
      isArchived: false,
      isFavorite: false,
      isPinned: true,
      createdAt: isoAt(60),
      updatedAt: isoAt(60),
      deletedAt: null,
      versionClock: {},
    },
    {
      id: `${DEMO_BOOKMARK_PREFIX}owasp`,
      url: 'https://cheatsheetseries.owasp.org/',
      title: 'OWASP Cheat Sheet Series',
      description: 'Practical application security guidance for authentication, sessions, CORS, and cryptography.',
      notes: '',
      faviconUrl: 'https://cheatsheetseries.owasp.org/favicon.ico',
      previewImageUrl: '',
      tags: ['security', 'web'],
      collectionId: `${DEMO_COLLECTION_PREFIX}security`,
      isVault: false,
      isArchived: false,
      isFavorite: false,
      isPinned: false,
      createdAt: isoAt(45),
      updatedAt: isoAt(45),
      deletedAt: null,
      versionClock: {},
    },
    {
      id: `${DEMO_BOOKMARK_PREFIX}localfirst`,
      url: 'https://www.inkandswitch.com/local-first/',
      title: 'Local-First Software: You Own Your Data',
      description: 'Ink & Switch essay outlining the seven ideals behind offline-capable, collaborative apps.',
      notes: 'Great mental model for CRDTs and offline-first UX.',
      faviconUrl: '',
      previewImageUrl: '',
      tags: ['systems', 'web'],
      collectionId: `${DEMO_COLLECTION_PREFIX}reading`,
      isVault: false,
      isArchived: false,
      isFavorite: true,
      isPinned: false,
      createdAt: isoAt(30),
      updatedAt: isoAt(30),
      deletedAt: null,
      versionClock: {},
    },
    {
      id: `${DEMO_BOOKMARK_PREFIX}ts`,
      url: 'https://www.typescriptlang.org/docs/handbook/intro.html',
      title: 'The TypeScript Handbook',
      description: 'Core guide to strict type narrowing, generics, discriminated unions, and utility types.',
      notes: '',
      faviconUrl: 'https://www.typescriptlang.org/favicon.ico',
      previewImageUrl: '',
      tags: ['web', 'reference'],
      collectionId: `${DEMO_COLLECTION_PREFIX}reading`,
      isVault: false,
      isArchived: false,
      isFavorite: false,
      isPinned: false,
      createdAt: isoAt(15),
      updatedAt: isoAt(15),
      deletedAt: null,
      versionClock: {},
    },
  ];

  return { bookmarks, collections, tags };
}
