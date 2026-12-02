// tasks.md T036 — User Story 2 (sequential): AS-2.2, AS-2.3, AS-2.4 and insufficient-funds edge cases.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestPool, reconcile, resetDb, snapshot } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { cents, eventCount, fundCents, PM, requestStatus, submitAs } from '../helpers/requests.js';

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

/** fund_a2 ($500) with one $300 approval: $500 / $300 / $0 / $200 (end state of AS-2.1). */
async function fundA2With200Available(): Promise<void> {
  const r = await submitAs(30000, 'fund_a2');
  const a = await dispatchAs(PM, 'approve_request', { requestId: r });
  expect(a.envelope.outcome).toBe('applied');
  expect(await fundCents('fund_a2')).toEqual(cents(50_000, 30_000, 0, 20_000));
}

describe('US2: funds cannot be overspent', () => {
  it('AS-2.1 (sequential) second $300 approval against $500 fails; one Approved, one Pending', async () => {
    const r2 = await submitAs(30000, 'fund_a2');
    const r3 = await submitAs(30000, 'fund_a2');
    const first = await dispatchAs(PM, 'approve_request', { requestId: r2 });
    const second = await dispatchAs(PM, 'approve_request', { requestId: r3 });
    expect(first.envelope.outcome).toBe('applied');
    expect(second.isError).toBe(true);
    expect(second.envelope.error).toEqual({
      code: 'INSUFFICIENT_FUNDS',
      message: "Fund 'Utility Relief Fund' has 200.00 available; request needs 300.00.",
      requestedCents: 30000,
      availableCents: 20000,
    });
    expect([await requestStatus(r2), await requestStatus(r3)]).toEqual(['approved', 'pending']);
    expect(await fundCents('fund_a2')).toEqual(cents(50_000, 30_000, 0, 20_000));
  });

  it('AS-2.2 $250 against $200 available fails and changes nothing', async () => {
    await fundA2With200Available();
    const r4 = await submitAs(25000, 'fund_a2');
    const before = await snapshot();
    const res = await dispatchAs(PM, 'approve_request', { requestId: r4 });
    expect(res.isError).toBe(true);
    expect(res.envelope.error).toMatchObject({ code: 'INSUFFICIENT_FUNDS', requestedCents: 25000, availableCents: 20000 });
    expect(await snapshot()).toEqual(before);
    expect(await requestStatus(r4)).toBe('pending');
    expect(await eventCount(r4, 'approved')).toBe(0);
  });

  it('AS-2.3 exact boundary: $200.01 fails, $200.00 succeeds leaving $0.00 available', async () => {
    await fundA2With200Available();
    const r5 = await submitAs(20001, 'fund_a2');
    const r6 = await submitAs(20000, 'fund_a2');

    const over = await dispatchAs(PM, 'approve_request', { requestId: r5 });
    expect(over.envelope.error).toMatchObject({ code: 'INSUFFICIENT_FUNDS', requestedCents: 20001, availableCents: 20000 });
    expect(await requestStatus(r5)).toBe('pending');

    const exact = await dispatchAs(PM, 'approve_request', { requestId: r6 });
    expect(exact.envelope.outcome).toBe('applied');
    expect(await requestStatus(r6)).toBe('approved');
    expect(await fundCents('fund_a2')).toEqual(cents(50_000, 50_000, 0, 0));
  });

  it('a fund with $0.00 available rejects even a 1-cent approval, but still accepts submissions', async () => {
    await fundA2With200Available();
    await dispatchAs(PM, 'approve_request', { requestId: await submitAs(20000, 'fund_a2') });
    const tiny = await submitAs(1, 'fund_a2'); // submission still accepted
    const res = await dispatchAs(PM, 'approve_request', { requestId: tiny });
    expect(res.envelope.error).toMatchObject({ code: 'INSUFFICIENT_FUNDS', requestedCents: 1, availableCents: 0 });
    expect(await fundCents('fund_a2')).toEqual(cents(50_000, 50_000, 0, 0));
  });

  it('AS-2.4 a request larger than the allocation is submitted as Pending but cannot be approved', async () => {
    const r7 = await submitAs(60000, 'fund_a2');
    expect(await requestStatus(r7)).toBe('pending');
    expect(await fundCents('fund_a2')).toEqual(cents(50_000, 0, 0, 50_000));

    const before = await snapshot();
    const res = await dispatchAs(PM, 'approve_request', { requestId: r7 });
    expect(res.envelope.error).toMatchObject({ code: 'INSUFFICIENT_FUNDS', requestedCents: 60000, availableCents: 50000 });
    expect(await snapshot()).toEqual(before);
    expect(await requestStatus(r7)).toBe('pending'); // insufficient funds is not terminal (A-06)
  });
});
