// tasks.md T037/T038 — User Story 2 (concurrent): AS-2.1 and SC-002.
// Design: plan.md §Competing-approvals test design.
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTransactionHooksForTests } from '../../src/db/tx.js';
import { closeTestPool, getTestPool, reconcile, resetDb } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { cents, eventCount, FIN, fundCents, PM, requestStatus, submitAs } from '../helpers/requests.js';

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  setTransactionHooksForTests({});
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 5000, what = 'condition'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Holds `SELECT … FOR UPDATE` on a fund row in an open transaction, like a competing approval would. */
async function holdFundLock(fundId: string): Promise<{ client: PoolClient; pid: number }> {
  const client = await getTestPool().connect();
  await client.query('BEGIN');
  await client.query('SELECT 1 FROM funds WHERE id = $1 FOR UPDATE', [fundId]);
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return { client, pid: rows[0]!.pid };
}

/**
 * Waits until every given backend is waiting on a lock, and the blocker is among the PIDs
 * blocking them. Proves the approvals contend for the same fund row instead of running one by one.
 */
async function waitUntilBlocked(pids: number[], expected: number, blockerPid: number): Promise<void> {
  await waitFor(
    async () => {
      if (pids.length < expected) return false;
      const { rows } = await getTestPool().query<{ pid: number; wait_event_type: string | null; blockers: number[] }>(
        `SELECT pid, wait_event_type, pg_blocking_pids(pid) AS blockers
         FROM pg_stat_activity WHERE pid = ANY($1::int[])`,
        [pids],
      );
      if (rows.length !== expected) return false;
      if (!rows.every((r) => r.wait_event_type === 'Lock' && r.blockers.length > 0)) return false;
      const allBlockers = new Set(rows.flatMap((r) => r.blockers));
      const allowed = new Set([blockerPid, ...pids]);
      return allBlockers.has(blockerPid) && [...allBlockers].every((b) => allowed.has(b));
    },
    5000,
    `${expected} approvals blocked on the fund lock`,
  );
}

describe('US2: competing approvals cannot overspend (FR-022)', () => {
  it('AS-2.1 two simultaneous $300 approvals against $500: exactly one wins', async () => {
    const r2 = await submitAs(30000, 'fund_a2');
    const r3 = await submitAs(30000, 'fund_a2');

    const blocker = await holdFundLock('fund_a2');
    const pids: number[] = [];
    setTransactionHooksForTests({ onBegin: (pid) => void pids.push(pid) });

    let results;
    try {
      const pending = [
        dispatchAs(PM, 'approve_request', { requestId: r2 }),
        dispatchAs(PM, 'approve_request', { requestId: r3 }),
      ];
      await waitUntilBlocked(pids, 2, blocker.pid);
      expect(new Set(pids).size).toBe(2); // two independent connections
      await blocker.client.query('COMMIT');
      results = await Promise.all(pending);
    } finally {
      blocker.client.release();
    }

    const outcomes = results.map((r) => r.envelope.outcome ?? r.envelope.error?.code).sort();
    expect(outcomes).toEqual(['INSUFFICIENT_FUNDS', 'applied']);
    const loser = results.find((r) => r.isError)!;
    expect(loser.envelope.error).toMatchObject({ requestedCents: 30000, availableCents: 20000 });

    expect([await requestStatus(r2), await requestStatus(r3)].sort()).toEqual(['approved', 'pending']);
    expect(await fundCents('fund_a2')).toEqual(cents(50_000, 30_000, 0, 20_000));
    expect((await eventCount(r2, 'approved')) + (await eventCount(r3, 'approved'))).toBe(1);
  });

  // tasks.md T043 — AS-4.3: simultaneous duplicate actions on one request.
  it('AS-4.3 two simultaneous approvals of one request: one applied, one already_applied', async () => {
    const id = await submitAs(30000, 'fund_a1');
    const blocker = await holdFundLock('fund_a1');
    const pids: number[] = [];
    setTransactionHooksForTests({ onBegin: (pid) => void pids.push(pid) });
    let results;
    try {
      const pending = [1, 2].map(() => dispatchAs(PM, 'approve_request', { requestId: id }));
      await waitUntilBlocked(pids, 2, blocker.pid);
      await blocker.client.query('COMMIT');
      results = await Promise.all(pending);
    } finally {
      blocker.client.release();
    }
    expect(results.map((r) => r.envelope.outcome).sort()).toEqual(['already_applied', 'applied']);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 30_000, 0, 970_000));
    expect(await eventCount(id, 'approved')).toBe(1);
  });

  it('AS-4.3 two simultaneous payments of one request: one payment row, paid once', async () => {
    const id = await submitAs(30000, 'fund_a1');
    expect((await dispatchAs(PM, 'approve_request', { requestId: id })).envelope.outcome).toBe('applied');
    const blocker = await holdFundLock('fund_a1');
    const pids: number[] = [];
    setTransactionHooksForTests({ onBegin: (pid) => void pids.push(pid) });
    let results;
    try {
      const pending = [1, 2].map(() => dispatchAs(FIN, 'record_payment', { requestId: id }));
      await waitUntilBlocked(pids, 2, blocker.pid);
      await blocker.client.query('COMMIT');
      results = await Promise.all(pending);
    } finally {
      blocker.client.release();
    }
    expect(results.map((r) => r.envelope.outcome).sort()).toEqual(['already_applied', 'applied']);
    const paymentIds = results.map((r) => (r.envelope.data as { payment: { id: string } }).payment.id);
    expect(paymentIds[0]).toBe(paymentIds[1]);
    const { rows } = await getTestPool().query<{ n: string }>('SELECT count(*) n FROM payments WHERE request_id = $1', [id]);
    expect(Number(rows[0]!.n)).toBe(1);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 0, 30_000, 970_000));
    expect(await eventCount(id, 'paid')).toBe(1);
  });

  // (cut-first) SC-002 stress variant.
  it('SC-002 twenty simultaneous $30 approvals against $500: exactly 16 succeed', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await submitAs(3000, 'fund_a2'));

    const results = await Promise.all(ids.map((id) => dispatchAs(PM, 'approve_request', { requestId: id })));
    const applied = results.filter((r) => r.envelope.outcome === 'applied').length;
    const insufficient = results.filter((r) => r.envelope.error?.code === 'INSUFFICIENT_FUNDS').length;
    expect({ applied, insufficient, other: 20 - applied - insufficient }).toEqual({ applied: 16, insufficient: 4, other: 0 });

    const fund = await fundCents('fund_a2');
    expect(fund).toEqual(cents(50_000, 48_000, 0, 2_000));
    expect(fund.committedCents + fund.paidCents).toBeLessThanOrEqual(fund.allocationCents);
  });
});
