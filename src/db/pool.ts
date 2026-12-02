import pg from 'pg';
import type { Pool, PoolClient } from 'pg';

export { toSafeCents } from '../domain/money.js';

/** Anything that can run a query: the pool itself or a checked-out transaction client. */
export type Queryable = Pool | PoolClient;

// int8/bigint (OID 20) stays a string; it is converted with toSafeCents() (research.md R-07).
pg.types.setTypeParser(20, (value: string) => value);

export function createPool(connectionString: string, max = 10): Pool {
  return new pg.Pool({ connectionString, max });
}
