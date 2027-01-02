import type { ArchiveJobRecord } from '@tessera/schemas';

export async function createArchiveJobApi(
  serverUrl: string,
  authToken: string,
  payload: {
    jobId: string;
    bookmarkId: string;
    url: string;
    recipientPublicKeyHex: string;
  },
): Promise<{ success: boolean; job?: ArchiveJobRecord; statusCode?: number; error?: string }> {
  const baseUrl = serverUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${baseUrl}/api/archive/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as {
      job?: ArchiveJobRecord;
      error?: string;
    };
    if (!res.ok) {
      return {
        success: false,
        statusCode: res.status,
        error: body.error ?? `Queue request failed (${res.status})`,
      };
    }
    return { success: true, job: body.job };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Network error queuing archive job.',
    };
  }
}

export async function listArchiveJobsApi(
  serverUrl: string,
  authToken: string,
): Promise<{ success: boolean; jobs?: ArchiveJobRecord[]; error?: string }> {
  const baseUrl = serverUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${baseUrl}/api/archive/jobs`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!res.ok) {
      return { success: false, error: `Failed to list archive jobs (${res.status})` };
    }
    const body = (await res.json()) as { jobs?: ArchiveJobRecord[] };
    return { success: true, jobs: body.jobs ?? [] };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Network error loading archive jobs.',
    };
  }
}

export async function deleteArchiveJobApi(
  serverUrl: string,
  authToken: string,
  jobId: string,
): Promise<boolean> {
  const baseUrl = serverUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${baseUrl}/api/archive/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}
