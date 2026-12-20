import type { ITesseraDatabase } from '../db/types.js';
import { verifyAccessToken, type AccessTokenPayload } from './jwt.js';

/**
 * Verifies an access token and ensures it has not been revoked via the user's
 * token_version (bumped on logout/password change).
 */
export async function verifyActiveAccessToken(
  db: ITesseraDatabase,
  token: string,
): Promise<AccessTokenPayload | null> {
  const payload = verifyAccessToken(token);
  if (!payload) return null;

  const user = await db.getUserById(payload.sub);
  if (!user) return null;

  const currentVersion = Number(user.token_version ?? 0);
  const tokenVersion = Number(payload.ver ?? 0);
  if (tokenVersion !== currentVersion) {
    return null;
  }
  return payload;
}
