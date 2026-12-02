// tasks.md T052 — User Story 3: rejection (AS-3.1 … AS-3.4, AS-4.5) and the approve-vs-reject race.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTransactionHooksForTests } from '../../src/db/tx.js';
import { closeTestPool, getTestPool, reconcile, resetDb, snapshot } from '../helpers/db.js';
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

describe('US3: reject a pending request', () => {
  it('AS-3.1 rejection records decider, time and reason and leaves funding unchanged', async () => {
    const id = await submitAs(30000);
    const r = await dispatchAs(PM, 'reject_request', { requestId: id, reason: '  Duplicate of an earlier request  ' });
    expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
    expect(r.envelope.outcome).toBe('applied');
    const req = (r.envelope.data as { request: { status: string; decision: Record<string, unknown> } }).request;
    expect(req.status).toBe('rejected');
    expect(req.decision).toMatchObject({
      decision: 'rejected',
      by: { id: PM, role: 'program_manager' },
      reason: 'Duplicate of an earlier request',
      note: null,
    });
    expect(Number.isNaN(Date.parse(req.decision.at as string))).toBe(false);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 0, 0, 1_000_000));

    const history = (await dispatchAs(FIN, 'get_request', { requestId: id })).envelope.data as {
      history: Array<{ action: string; fromStatus: string | null; toStatus: string; reasonOrNote: string | null }>;
    };
    expect(history.history.map((h) => [h.action, h.fromStatus, h.toStatus, h.reasonOrNote])).toEqual([
      ['submitted', null, 'pending', null],
      ['rejected', 'pending', 'rejected', 'Duplicate of an earlier request'],
    ]);
  });

  it('AS-3.2 a rejected request cannot be approved or paid', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'reject_request', { requestId: id, reason: 'Ineligible' });
    const before = await snapshot();

    const approve = await dispatchAs(PM, 'approve_request', { requestId: id });
    expect(approve.envelope.error).toEqual({
      code: 'INVALID_TRANSITION',
      message: 'Request cannot be approved because it is rejected.',
      currentStatus: 'rejected',
    });
    const pay = await dispatchAs(FIN, 'record_payment', { requestId: id });
    expect(pay.envelope.error).toEqual({
      code: 'INVALID_TRANSITION',
      message: 'Request cannot be paid because it is rejected.',
      currentStatus: 'rejected',
    });
    expect(await snapshot()).toEqual(before);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 0, 0, 1_000_000));
  });

  it('AS-3.3 approved and paid requests cannot be rejected', async () => {
    const approved = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: approved });
    const paid = await submitAs(10000);
    await dispatchAs(PM, 'approve_request', { requestId: paid });
    await dispatchAs(FIN, 'record_payment', { requestId: paid });
    const before = await snapshot();

    for (const [id, status] of [
      [approved, 'approved'],
      [paid, 'paid'],
    ] as const) {
      const r = await dispatchAs(PM, 'reject_request', { requestId: id, reason: 'Too late' });
      expect(r.envelope.error).toEqual({
        code: 'INVALID_TRANSITION',
        message: `Request cannot be rejected because it is ${status}.`,
        currentStatus: status,
      });
    }
    expect(await snapshot()).toEqual(before);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 30_000, 10_000, 960_000));
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['whitespace only', '    '],
    ['501 characters', 'r'.repeat(501)],
  ])('AS-3.4 a %s reason is a validation error and changes nothing', async (_label, reason) => {
    const id = await submitAs(30000);
    const before = await snapshot();
    const args: Record<string, unknown> = { requestId: id };
    if (reason !== undefined) args.reason = reason;
    const r = await dispatchAs(PM, 'reject_request', args);
    expect(r.envelope.error?.code).toBe('VALIDATION_ERROR');
    expect(r.envelope.error?.fields?.map((f) => f.path)).toEqual(['reason']);
    expect(await snapshot()).toEqual(before);
    expect(await requestStatus(id)).toBe('pending');
    expect(await eventCount(id, 'rejected')).toBe(0);
  });

  it('AS-4.5 a repeated rejection is already_applied and keeps the original reason (FR-041 Rev. 3)', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'reject_request', { requestId: id, reason: 'Original reason' });
    const before = await snapshot();
    const again = await dispatchAs(PM, 'reject_request', { requestId: id, reason: 'A different reason' });
    expect(again.isError).toBe(false);
    expect(again.envelope.outcome).toBe('already_applied');
    expect((again.envelope.data as { request: { decision: { reason: string } } }).request.decision.reason).toBe('Original reason');
    expect(await snapshot()).toEqual(before);
    expect(await eventCount(id, 'rejected')).toBe(1);
  });

  it('a rejection with an unknown or foreign request id is NOT_FOUND', async () => {
    const r = await dispatchAs(PM, 'reject_request', { requestId: 'req_00000000-0000-4000-8000-000000000000', reason: 'x' });
    expect(r.envelope.error).toEqual({ code: 'NOT_FOUND', message: 'Request not found.' });
  });
});

describe('approve and reject racing on the same request (spec Edge Cases)', () => {
  it('exactly one decision wins; the loser gets INVALID_TRANSITION and funding matches the winner', async () => {
    const id = await submitAs(30000);

    // Hold the request row so both decisions queue behind it.
    const blocker = await getTestPool().connect();
    const pids: number[] = [];
    setTransactionHooksForTests({ onBegin: (pid) => void pids.push(pid) });
    let results;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM assistance_requests WHERE id = $1 FOR UPDATE', [id]);
      const pending = [
        dispatchAs(PM, 'approve_request', { requestId: id }),
        dispatchAs(PM, 'reject_request', { requestId: id, reason: 'Racing rejection' }),
      ];
      const deadline = Date.now() + 5000;
      for (;;) {
        const { rows } = await getTestPool().query<{ n: string }>(
          `SELECT count(*) n FROM pg_stat_activity WHERE pid = ANY($1::int[]) AND wait_event_type = 'Lock'`,
          [pids],
        );
        if (pids.length === 2 && Number(rows[0]!.n) === 2) break;
        if (Date.now() > deadline) throw new Error('approve and reject never both blocked');
        await new Promise((r) => setTimeout(r, 20));
      }
      await blocker.query('COMMIT');
      results = await Promise.all(pending);
    } finally {
      blocker.release();
    }

    const [approve, reject] = results;
    const outcomes = [approve!.envelope.outcome ?? approve!.envelope.error?.code, reject!.envelope.outcome ?? reject!.envelope.error?.code];
    expect(outcomes.filter((o) => o === 'applied')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'INVALID_TRANSITION')).toHaveLength(1);

    const status = await requestStatus(id);
    if (status === 'approved') {
      expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 30_000, 0, 970_000));
    } else {
      expect(status).toBe('rejected');
      expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 0, 0, 1_000_000));
    }
    expect((await eventCount(id)) - 1).toBe(1); // exactly one decision event besides 'submitted'
  });
});
