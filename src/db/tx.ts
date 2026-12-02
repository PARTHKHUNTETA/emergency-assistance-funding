import type { Pool, PoolClient } from 'pg';

export interface TransactionHooks {
  /** Test-only: called after BEGIN with the backend PID of the connection running the transaction. */
  onBegin?: (backendPid: number) => void | Promise<void>;
}

let hooks: TransactionHooks = {};

/** Test-only. Used by the concurrency tests to see which backends contend for a lock. */
export function setTransactionHooksForTests(next: TransactionHooks): void {
  hooks = next;
}

/**
 * Runs fn inside one READ COMMITTED transaction on a dedicated connection (plan.md §Transactions).
 * Commits on success and rolls back on any thrown error, so a failed action changes nothing (FR-040).
 */
export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    if (hooks.onBegin) {
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await hooks.onBegin(rows[0]!.pid);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      // The connection is unusable; destroy it instead of returning it to the pool.
      broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    }
    throw error;
  } finally {
    client.release(broken);
  }
}
