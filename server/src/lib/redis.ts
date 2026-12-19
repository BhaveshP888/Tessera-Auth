import { Redis } from '@upstash/redis';

/**
 * Shared Upstash Redis client configured from UPSTASH_REDIS_REST_URL and
 * UPSTASH_REDIS_REST_TOKEN environment variables.
 */
export function createUpstashRedisClient(): Redis | null {
  const url = process.env['UPSTASH_REDIS_REST_URL'];
  const token = process.env['UPSTASH_REDIS_REST_TOKEN'];
  if (!url || !token) {
    return null;
  }
  return Redis.fromEnv();
}
