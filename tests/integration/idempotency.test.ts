// tasks.md T042 — User Story 4: submission retries with idempotency keys (AS-4.7, 4.8, 4.9; FR-042).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTransactionHooksForTests } from '../../src/db/tx.js';
import { closeTestPool, getTestPool, reconcile, resetDb, snapshot } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { CW, PM } from '../helpers/requests.js';

const BASE = {
  participantId: 'par_a1',
  fundId: 'fund_a1',
  purpose: 'rent',
  description: 'December rent shortfall',
  amountCents: 30000,
};

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

async function requestCount(): Promise<number> {
  const { rows } = await getTestPool().query<{ n: string }>('SELECT count(*) n FROM assistance_requests');
  return Number(rows[0]!.n);
}

const idOf = (r: Awaited<ReturnType<typeof dispatchAs>>) => (r.envelope.data as { request: { id: string } }).request.id;

describe('US4: submission idempotency (FR-042)', () => {
  it('AS-4.7 same key and same details returns the original request; only one exists', async () => {
    const first = await dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'k-123' });
    expect(first.envelope.outcome).toBe('applied');

    // Same content after normalization (surrounding whitespace is trimmed).
    const replay = await dispatchAs(CW, 'submit_request', {
      ...BASE,
      description: `  ${BASE.description}  `,
      idempotencyKey: 'k-123',
    });
    expect(replay.isError).toBe(false);
    expect(replay.envelope.outcome).toBe('already_applied');
    expect(idOf(replay)).toBe(idOf(first));
    expect(await requestCount()).toBe(1);
  });

  it('a replay returns the request in its current state', async () => {
    const first = await dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'k-state' });
    await dispatchAs(PM, 'approve_request', { requestId: idOf(first) });
    const replay = await dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'k-state' });
    expect(replay.envelope.outcome).toBe('already_applied');
    expect((replay.envelope.data as { request: { status: string } }).request.status).toBe('approved');
  });

  it('AS-4.8 same key with different details is an idempotency conflict and creates nothing', async () => {
    await dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'k-123' });
    const before = await snapshot();
    for (const change of [{ amountCents: 35000 }, { purpose: 'utilities' }, { participantId: 'par_a2' }, { description: 'Other' }, { fundId: 'fund_a2' }]) {
      const res = await dispatchAs(CW, 'submit_request', { ...BASE, ...change, idempotencyKey: 'k-123' });
      expect(res.isError, JSON.stringify(change)).toBe(true);
      expect(res.envelope.error).toEqual({
        code: 'IDEMPOTENCY_CONFLICT',
        message: "idempotencyKey 'k-123' was already used for a request with different details.",
      });
    }
    expect(await snapshot()).toEqual(before);
  });

  it('AS-4.9 without a key, identical submissions create separate Pending requests', async () => {
    const a = await dispatchAs(CW, 'submit_request', BASE);
    const b = await dispatchAs(CW, 'submit_request', BASE);
    expect(a.envelope.outcome).toBe('applied');
    expect(b.envelope.outcome).toBe('applied');
    expect(idOf(a)).not.toBe(idOf(b));
    expect(await requestCount()).toBe(2);
  });

  it('keys are scoped to the nonprofit and submitting staff member', async () => {
    const a = await dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'shared-key' });
    const b = await dispatchAs('stf_b_cw', 'submit_request', {
      ...BASE,
      participantId: 'par_b1',
      fundId: 'fund_b1',
      idempotencyKey: 'shared-key',
    });
    expect(a.envelope.outcome).toBe('applied');
    expect(b.envelope.outcome).toBe('applied');
    expect(idOf(a)).not.toBe(idOf(b));
  });

  it('a submission that fails validation or lookup does not use up the key', async () => {
    const invalid = await dispatchAs(CW, 'submit_request', { ...BASE, amountCents: 0, idempotencyKey: 'k-retry' });
    expect(invalid.envelope.error?.code).toBe('VALIDATION_ERROR');
    const unknown = await dispatchAs(CW, 'submit_request', { ...BASE, participantId: 'par_zz', idempotencyKey: 'k-retry' });
    expect(unknown.envelope.error?.code).toBe('NOT_FOUND');
    expect(await requestCount()).toBe(0);

    const valid = await dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'k-retry' });
    expect(valid.envelope.outcome).toBe('applied');
  });

  it('concurrent submissions with the same key and details create exactly one request', async () => {
    // Force real overlap: a SHARE lock on the table blocks every INSERT until all 5 are queued,
    // then they race on the unique index together.
    const blocker = await getTestPool().connect();
    const pids: number[] = [];
    setTransactionHooksForTests({ onBegin: (pid) => void pids.push(pid) });
    let results;
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE assistance_requests IN SHARE MODE');
      const pending = Array.from({ length: 5 }, () =>
        dispatchAs(CW, 'submit_request', { ...BASE, idempotencyKey: 'k-race' }),
      );
      const deadline = Date.now() + 5000;
      for (;;) {
        const { rows } = await getTestPool().query<{ n: string }>(
          `SELECT count(*) n FROM pg_stat_activity WHERE pid = ANY($1::int[]) AND wait_event_type = 'Lock'`,
          [pids],
        );
        if (pids.length === 5 && Number(rows[0]!.n) === 5) break;
        if (Date.now() > deadline) throw new Error('5 submissions never blocked together');
        await new Promise((r) => setTimeout(r, 20));
      }
      await blocker.query('COMMIT');
      results = await Promise.all(pending);
    } finally {
      setTransactionHooksForTests({});
      blocker.release();
    }
    for (const r of results) expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
    const outcomes = results.map((r) => r.envelope.outcome).sort();
    expect(outcomes).toEqual(['already_applied', 'already_applied', 'already_applied', 'already_applied', 'applied']);
    expect(new Set(results.map(idOf)).size).toBe(1);
    expect(await requestCount()).toBe(1);
    const { rows } = await getTestPool().query<{ n: string }>("SELECT count(*) n FROM request_events WHERE action = 'submitted'");
    expect(Number(rows[0]!.n)).toBe(1);
  });
});
