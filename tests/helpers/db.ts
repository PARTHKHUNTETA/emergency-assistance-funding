import type { Pool } from 'pg';
import { expect } from 'vitest';
import { resetDatabase } from '../../scripts/reset.js';
import { createPool, toSafeCents } from '../../src/db/pool.js';

let pool: Pool | undefined;

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL must be set (copy .env.example to .env).');
  return url;
}

/** Shared pool for integration tests. Large enough for the concurrency tests (plan.md: max ≥ 3). */
export function getTestPool(): Pool {
  pool ??= createPool(testDatabaseUrl(), 30);
  return pool;
}

export async function closeTestPool(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}

/** Truncate and reseed the test database (FR-062). */
export async function resetDb(): Promise<void> {
  await resetDatabase(getTestPool());
}

export interface Snapshot {
  requests: unknown[];
  payments: unknown[];
  events: unknown[];
  funds: unknown[];
}

/** Every business row, ordered, for "state unchanged" assertions (FR-040, SC-006). */
export async function snapshot(): Promise<Snapshot> {
  const db = getTestPool();
  const [requests, payments, events, funds] = await Promise.all([
    db.query('SELECT * FROM assistance_requests ORDER BY id'),
    db.query('SELECT * FROM payments ORDER BY id'),
    db.query('SELECT * FROM request_events ORDER BY id'),
    db.query('SELECT * FROM funds ORDER BY id'),
  ]);
  return { requests: requests.rows, payments: payments.rows, events: events.rows, funds: funds.rows };
}

/**
 * FR-027 / SC-005 for every fund: committed = Σ approved amounts, paid = Σ paid amounts = Σ payments,
 * and 0 ≤ available ≤ allocation.
 */
export async function reconcile(): Promise<void> {
  const { rows } = await getTestPool().query<{
    id: string;
    allocation_cents: string;
    committed_cents: string;
    paid_cents: string;
    approved_sum: string;
    paid_sum: string;
    payments_sum: string;
  }>(`
    SELECT f.id, f.allocation_cents, f.committed_cents, f.paid_cents,
      COALESCE((SELECT SUM(r.amount_cents) FROM assistance_requests r
                WHERE r.fund_id = f.id AND r.status = 'approved'), 0)::bigint AS approved_sum,
      COALESCE((SELECT SUM(r.amount_cents) FROM assistance_requests r
                WHERE r.fund_id = f.id AND r.status = 'paid'), 0)::bigint AS paid_sum,
      COALESCE((SELECT SUM(p.amount_cents) FROM payments p
                JOIN assistance_requests r ON r.id = p.request_id
                WHERE r.fund_id = f.id), 0)::bigint AS payments_sum
    FROM funds f ORDER BY f.id`);
  for (const r of rows) {
    const allocation = toSafeCents(r.allocation_cents);
    const committed = toSafeCents(r.committed_cents);
    const paid = toSafeCents(r.paid_cents);
    const available = allocation - committed - paid;
    expect({ fund: r.id, committed }, 'committed = Σ approved').toEqual({ fund: r.id, committed: toSafeCents(r.approved_sum) });
    expect({ fund: r.id, paid }, 'paid = Σ paid requests').toEqual({ fund: r.id, paid: toSafeCents(r.paid_sum) });
    expect({ fund: r.id, paid }, 'paid = Σ payments').toEqual({ fund: r.id, paid: toSafeCents(r.payments_sum) });
    expect(available, `available within [0, allocation] for ${r.id}`).toBeGreaterThanOrEqual(0);
    expect(available, `available within [0, allocation] for ${r.id}`).toBeLessThanOrEqual(allocation);
  }
}
