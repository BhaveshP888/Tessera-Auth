import {
  CreateMosaicResponseSchema,
  MosaicGoneResponseSchema,
  MosaicListResponseSchema,
  PublicMosaicResponseSchema,
  UpdateMosaicResponseSchema,
  type CreateMosaicRequest,
  type CreateMosaicResponse,
  type MosaicListItem,
  type PublicMosaicResponse,
  type UpdateMosaicRequest,
  type UpdateMosaicResponse,
} from '@tessera/schemas';

const REQUEST_TIMEOUT_MS = 15_000;

export const getMosaicApiBaseUrl = (override?: string): string => {
  if (override && override.trim()) {
    return override.trim().replace(/\/+$/, '');
  }
  const envApiUrl = (import.meta as { env?: Record<string, string | undefined> }).env?.[
    'VITE_API_URL'
  ];
  if (envApiUrl && envApiUrl.trim()) {
    return envApiUrl.trim().replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    if (window.location.port === '3000' || window.location.port === '5173') {
      return 'http://localhost:8787';
    }
    return window.location.origin;
  }
  return 'http://localhost:8787';
};

export type FetchPublicMosaicResult =
  | { status: 'ok'; data: PublicMosaicResponse }
  | { status: 'gone'; reason: 'revoked' | 'expired' }
  | { status: 'not_found' }
  | { status: 'rate_limited' }
  | { status: 'error'; message: string };

export const fetchPublicMosaic = async (
  id: string,
  apiBaseUrl?: string,
): Promise<FetchPublicMosaicResult> => {
  const base = getMosaicApiBaseUrl(apiBaseUrl);
  try {
    const res = await fetch(`${base}/api/mosaics/${encodeURIComponent(id)}`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (res.status === 404) {
      return { status: 'not_found' };
    }
    if (res.status === 429) {
      return { status: 'rate_limited' };
    }
    if (res.status === 410) {
      const body: unknown = await res.json().catch(() => null);
      const parsed = MosaicGoneResponseSchema.safeParse(body);
      return {
        status: 'gone',
        reason: parsed.success ? parsed.data.reason : 'revoked',
      };
    }
    if (!res.ok) {
      return { status: 'error', message: `Server returned ${res.status}.` };
    }

    const body: unknown = await res.json();
    const parsed = PublicMosaicResponseSchema.safeParse(body);
    if (!parsed.success) {
      return { status: 'error', message: 'Invalid response received from server.' };
    }
    return { status: 'ok', data: parsed.data };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Network error';
    return { status: 'error', message };
  }
};

export type MosaicApiResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; status?: number };

export const publishMosaic = async (
  apiBaseUrl: string,
  accessToken: string,
  payload: CreateMosaicRequest,
): Promise<MosaicApiResult<CreateMosaicResponse>> => {
  const base = getMosaicApiBaseUrl(apiBaseUrl);
  try {
    const res = await fetch(`${base}/api/mosaics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const errMsg =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `Publish failed (${res.status}).`;
      return { success: false, error: errMsg, status: res.status };
    }
    const parsed = CreateMosaicResponseSchema.safeParse(body);
    if (!parsed.success) {
      return { success: false, error: 'Malformed server response.' };
    }
    return { success: true, data: parsed.data };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
};

export const listMyMosaics = async (
  apiBaseUrl: string,
  accessToken: string,
): Promise<MosaicApiResult<MosaicListItem[]>> => {
  const base = getMosaicApiBaseUrl(apiBaseUrl);
  try {
    const res = await fetch(`${base}/api/mosaics`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const errMsg =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `Failed to load Mosaics (${res.status}).`;
      return { success: false, error: errMsg, status: res.status };
    }
    const parsed = MosaicListResponseSchema.safeParse(body);
    if (!parsed.success) {
      return { success: false, error: 'Malformed Mosaic list response.' };
    }
    return { success: true, data: parsed.data.mosaics };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
};

export const updateMosaicApi = async (
  apiBaseUrl: string,
  accessToken: string,
  id: string,
  payload: UpdateMosaicRequest,
): Promise<MosaicApiResult<UpdateMosaicResponse>> => {
  const base = getMosaicApiBaseUrl(apiBaseUrl);
  try {
    const res = await fetch(`${base}/api/mosaics/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const errMsg =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `Update failed (${res.status}).`;
      return { success: false, error: errMsg, status: res.status };
    }
    const parsed = UpdateMosaicResponseSchema.safeParse(body);
    if (!parsed.success) {
      return { success: false, error: 'Malformed server response.' };
    }
    return { success: true, data: parsed.data };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
};

export const revokeMosaicApi = async (
  apiBaseUrl: string,
  accessToken: string,
  id: string,
): Promise<MosaicApiResult<true>> => {
  const base = getMosaicApiBaseUrl(apiBaseUrl);
  try {
    const res = await fetch(`${base}/api/mosaics/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const body: unknown = await res.json().catch(() => null);
      const errMsg =
        body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
          ? body.error
          : `Revoke failed (${res.status}).`;
      return { success: false, error: errMsg, status: res.status };
    }
    return { success: true, data: true };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
};
