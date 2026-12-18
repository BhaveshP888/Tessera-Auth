import { PostgresDatabase } from './postgres.js';
import { TesseraDatabase } from './sqlite.js';
import type { ITesseraDatabase } from './types.js';

export * from './types.js';
export { PostgresDatabase } from './postgres.js';
export { TesseraDatabase } from './sqlite.js';

export function createDatabase(): ITesseraDatabase {
  const databaseUrl = process.env['DATABASE_URL'];
  if (
    databaseUrl &&
    (databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://'))
  ) {
    return new PostgresDatabase(databaseUrl);
  }
  return new TesseraDatabase();
}
