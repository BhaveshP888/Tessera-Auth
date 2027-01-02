import crypto from 'node:crypto';
import type { ITesseraDatabase } from '../db/types.js';

export interface PresignPutOptions {
  key: string;
  contentLength: number;
  sha256Hex: string;
  expiresSeconds?: number;
}

export interface PresignGetOptions {
  key: string;
  expiresSeconds?: number;
}

export interface IBlobStorage {
  readonly isConfigured: boolean;
  presignPut(options: PresignPutOptions): {
    url: string;
    requiredHeaders: Record<string, string>;
  };
  presignGet(options: PresignGetOptions): string;
  headObject?(key: string): Promise<{ exists: boolean; contentLength?: number } | null>;
  deleteObject(key: string): Promise<boolean>;
}

export interface R2Config {
  endpoint: string; // e.g. https://<account_id>.r2.cloudflarestorage.com
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3Path(bucket: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, '');
  const segments = [bucket, ...cleanKey.split('/')].map(encodeRfc3986);
  return `/${segments.join('/')}`;
}

export class R2BlobStorage implements IBlobStorage {
  public readonly isConfigured = true;
  private readonly endpointUrl: URL;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly region: string;

  constructor(config: R2Config) {
    this.endpointUrl = new URL(config.endpoint.trim().replace(/\/+$/, ''));
    this.bucket = config.bucket.trim();
    this.accessKeyId = config.accessKeyId.trim();
    this.secretAccessKey = config.secretAccessKey.trim();
    this.region = config.region?.trim() || 'auto';
  }

  private signUrl(params: {
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE';
    key: string;
    expiresSeconds: number;
    extraSignedHeaders?: Record<string, string>;
    now?: Date;
  }): string {
    const now = params.now ?? new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;

    const headersToSign: Record<string, string> = {
      host: this.endpointUrl.host,
    };
    if (params.extraSignedHeaders) {
      for (const [k, v] of Object.entries(params.extraSignedHeaders)) {
        headersToSign[k.toLowerCase()] = v.trim();
      }
    }

    const sortedHeaderNames = Object.keys(headersToSign).sort();
    const signedHeaders = sortedHeaderNames.join(';');
    const canonicalHeaders = sortedHeaderNames
      .map((name) => `${name}:${headersToSign[name]}\n`)
      .join('');

    const canonicalUri = encodeS3Path(this.bucket, params.key);

    const queryParams: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.accessKeyId}/${credentialScope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(params.expiresSeconds),
      'X-Amz-SignedHeaders': signedHeaders,
    };

    const canonicalQuery = Object.keys(queryParams)
      .sort()
      .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k]!)}`)
      .join('&');

    const canonicalRequest = [
      params.method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');

    return `${this.endpointUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  public presignPut(options: PresignPutOptions): {
    url: string;
    requiredHeaders: Record<string, string>;
  } {
    const requiredHeaders: Record<string, string> = {
      'content-length': String(options.contentLength),
      'x-amz-content-sha256': options.sha256Hex.toLowerCase(),
    };
    const url = this.signUrl({
      method: 'PUT',
      key: options.key,
      expiresSeconds: options.expiresSeconds ?? 300,
      extraSignedHeaders: requiredHeaders,
    });
    return { url, requiredHeaders };
  }

  public presignGet(options: PresignGetOptions): string {
    return this.signUrl({
      method: 'GET',
      key: options.key,
      expiresSeconds: options.expiresSeconds ?? 900,
    });
  }

  /**
   * Checks whether a file exists in Cloudflare R2 and reads its byte size
   * without downloading the full file contents.
   */
  public async headObject(key: string): Promise<{ exists: boolean; contentLength?: number } | null> {
    const signedHeadUrl = this.signUrl({
      method: 'HEAD',
      key,
      expiresSeconds: 60,
    });
    try {
      const response = await fetch(signedHeadUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 404) {
        return { exists: false };
      }
      if (!response.ok) {
        return null;
      }
      const rawContentLength = response.headers.get('content-length');
      const parsedContentLength =
        rawContentLength !== null ? Number.parseInt(rawContentLength, 10) : Number.NaN;
      return {
        exists: true,
        ...(Number.isFinite(parsedContentLength) ? { contentLength: parsedContentLength } : {}),
      };
    } catch {
      return null;
    }
  }

  public async deleteObject(key: string): Promise<boolean> {
    const url = this.signUrl({
      method: 'DELETE',
      key,
      expiresSeconds: 60,
    });
    try {
      const res = await fetch(url, {
        method: 'DELETE',
        signal: AbortSignal.timeout(5000),
      });
      return res.ok || res.status === 404;
    } catch {
      return false;
    }
  }
}

export function createBlobStorage(): IBlobStorage | null {
  const accountId = process.env['R2_ACCOUNT_ID'];
  const endpoint =
    process.env['R2_ENDPOINT'] ||
    (accountId ? `https://${accountId.trim()}.r2.cloudflarestorage.com` : '');
  const bucket = process.env['R2_BUCKET_NAME'];
  const accessKeyId = process.env['R2_ACCESS_KEY_ID'];
  const secretAccessKey = process.env['R2_SECRET_ACCESS_KEY'];

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }
  return new R2BlobStorage({ endpoint, bucket, accessKeyId, secretAccessKey });
}

/**
 * Deletes expired pending (>24h) and soft-deleted (>7d) blobs from R2 and DB.
 */
export async function runBlobGarbageCollection(
  db: ITesseraDatabase,
  storage: IBlobStorage | null,
  nowMs = Date.now(),
): Promise<number> {
  if (!storage || !storage.isConfigured) return 0;

  const pendingCutoffIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const deletedCutoffIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();

  const candidates = await db.listExpiredOrDeletedBlobs(pendingCutoffIso, deletedCutoffIso, 100);
  if (candidates.length === 0) return 0;

  const deletedKeys: string[] = [];
  const GC_CONCURRENCY = 5;
  for (let i = 0; i < candidates.length; i += GC_CONCURRENCY) {
    const batch = candidates.slice(i, i + GC_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (item) => ((await storage.deleteObject(item.blob_key)) ? item.blob_key : null)),
    );
    for (const key of results) {
      if (key) deletedKeys.push(key);
    }
  }

  if (deletedKeys.length === 0) return 0;
  return db.finalizeBlobGc(deletedKeys);
}
