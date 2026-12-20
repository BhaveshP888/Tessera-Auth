import { buildServer } from '../server/dist/app.js';
import { createDatabase } from '../server/dist/db/index.js';
import { createCacheStore } from '../server/dist/cache/redis.js';
import { createBlobStorage } from '../server/dist/storage/r2.js';

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const db = createDatabase();
      const cache = createCacheStore();
      const blobStorage = createBlobStorage();
      return buildServer({ db, cache, blobStorage });
    })();
  }
  return appPromise;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    const method = (req.method || 'GET').toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const response = await app.inject({
      method,
      url: req.url || '/api',
      headers: req.headers || {},
      ...(hasBody && req.body !== undefined ? { payload: req.body } : {}),
    });

    res.statusCode = response.statusCode;
    for (const [name, value] of Object.entries(response.headers)) {
      if (value !== undefined) {
        res.setHeader(name, value);
      }
    }
    res.end(response.body);
  } catch (err) {
    console.error('[api] Unhandled serverless error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
    }
    res.end(JSON.stringify({ error: 'Internal server error' }));
  }
}
