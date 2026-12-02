// tasks.md T041 — User Story 4: repeated approvals and payments (AS-4.1, 4.2, 4.4, 4.6; FR-041 Revision 3).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestPool, getTestPool, reconcile, resetDb, snapshot } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { cents, eventCount, FIN, fundCents, PM, requestStatus, submitAs } from '../helpers/requests.js';

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

async function paymentRows(requestId: string): Promise<number> {
  const { rows } = await getTestPool().query<{ n: string }>('SELECT count(*) n FROM payments WHERE request_id = $1', [requestId]);
  return Number(rows[0]!.n);
}

describe('US4: repeated actions have exactly one effect', () => {
  it('AS-4.1 repeated approval reports already_applied and does not reserve again', async () => {
    const id = await submitAs(30000);
    expect((await dispatchAs(PM, 'approve_request', { requestId: id })).envelope.outcome).toBe('applied');
    const before = await snapshot();

    const again = await dispatchAs(PM, 'approve_request', { requestId: id });
    expect(again.isError).toBe(false);
    expect(again.envelope.outcome).toBe('already_applied');
    expect(again.envelope.data).toMatchObject({
      request: { id, status: 'approved' },
      fund: { committedCents: 30000, availableCents: 970000 },
    });
    expect(await snapshot()).toEqual(before);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 30_000, 0, 970_000)); // not $9,400
    expect(await eventCount(id, 'approved')).toBe(1);
  });

  it('AS-4.2 repeated payment returns the same payment id and pays once', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: id });
    const first = await dispatchAs(FIN, 'record_payment', { requestId: id });
    expect(first.envelope.outcome).toBe('applied');
    const firstPayment = (first.envelope.data as { payment: { id: string; reference: string } }).payment;
    const before = await snapshot();

    // Simulates a retry after the original commit succeeded but the response was lost.
    const again = await dispatchAs(FIN, 'record_payment', { requestId: id });
    expect(again.isError).toBe(false);
    expect(again.envelope.outcome).toBe('already_applied');
    const againData = again.envelope.data as { payment: { id: string; reference: string }; request: { status: string } };
    expect(againData.payment.id).toBe(firstPayment.id);
    expect(againData.payment.reference).toBe(firstPayment.reference);
    expect(againData.request.status).toBe('paid');

    expect(await snapshot()).toEqual(before);
    expect(await paymentRows(id)).toBe(1);
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 0, 30_000, 970_000));
    expect(await eventCount(id, 'paid')).toBe(1);
  });

  it('AS-4.4 approval retried after payment reports already_applied with status paid', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: id });
    await dispatchAs(FIN, 'record_payment', { requestId: id });
    const before = await snapshot();

    const retry = await dispatchAs(PM, 'approve_request', { requestId: id });
    expect(retry.envelope.outcome).toBe('already_applied');
    expect((retry.envelope.data as { request: { status: string } }).request.status).toBe('paid');
    expect(await snapshot()).toEqual(before);
  });

  it('AS-4.6 payment before approval is an invalid transition and changes nothing', async () => {
    const id = await submitAs(30000);
    const before = await snapshot();
    const res = await dispatchAs(FIN, 'record_payment', { requestId: id });
    expect(res.isError).toBe(true);
    expect(res.envelope.error).toEqual({
      code: 'INVALID_TRANSITION',
      message: 'Request cannot be paid because it is pending.',
      currentStatus: 'pending',
    });
    expect(await snapshot()).toEqual(before);
    expect(await requestStatus(id)).toBe('pending');
  });

  it('FR-041 (Revision 3) a repeated approval with a different note keeps the original note', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: id, note: 'Lease verified' });
    const retry = await dispatchAs(PM, 'approve_request', { requestId: id, note: 'Something else' });
    expect(retry.envelope.outcome).toBe('already_applied');
    expect((retry.envelope.data as { request: { decision: { note: string } } }).request.decision.note).toBe('Lease verified');
    const view = await dispatchAs(PM, 'get_request', { requestId: id });
    expect((view.envelope.data as { request: { decision: { note: string } } }).request.decision.note).toBe('Lease verified');
  });
});
