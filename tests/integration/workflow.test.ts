// tasks.md T029 — User Story 1: AS-1.1 … AS-1.4 through the in-process dispatcher.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestPool, reconcile, resetDb } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';

const CW = 'stf_a_cw';
const PM = 'stf_a_pm';
const FIN = 'stf_a_fin';

interface FundCents {
  allocationCents: number;
  committedCents: number;
  paidCents: number;
  availableCents: number;
}

async function fundA1(as = FIN): Promise<FundCents> {
  const r = await dispatchAs(as, 'get_funding_summary', { fundId: 'fund_a1' });
  expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
  const f = (r.envelope.data as { funds: FundCents[] }).funds[0]!;
  return { allocationCents: f.allocationCents, committedCents: f.committedCents, paidCents: f.paidCents, availableCents: f.availableCents };
}

const cents = (allocationCents: number, committedCents: number, paidCents: number, availableCents: number): FundCents => ({
  allocationCents,
  committedCents,
  paidCents,
  availableCents,
});

async function submit300(): Promise<string> {
  const r = await dispatchAs(CW, 'submit_request', {
    participantId: 'par_a1',
    fundId: 'fund_a1',
    purpose: 'rent',
    description: '  December rent shortfall  ',
    amountCents: 30000,
  });
  expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
  return (r.envelope.data as { request: { id: string } }).request.id;
}

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

describe('US1: submit, approve and pay', () => {
  it('AS-1.1 submission creates a Pending request and leaves funding unchanged', async () => {
    const r = await dispatchAs(CW, 'submit_request', {
      participantId: 'par_a1',
      fundId: 'fund_a1',
      purpose: 'rent',
      description: '  December rent shortfall  ',
      amountCents: 30000,
    });
    expect(r.isError).toBe(false);
    expect(r.envelope.outcome).toBe('applied');
    const req = (r.envelope.data as { request: Record<string, unknown> }).request;
    expect(req).toMatchObject({
      status: 'pending',
      participant: { id: 'par_a1', displayName: 'Jordan Lee' },
      fund: { id: 'fund_a1', name: 'Emergency Rent Fund' },
      purpose: 'rent',
      description: 'December rent shortfall',
      amountCents: 30000,
      amountUsd: '300.00',
      submittedBy: { id: CW, role: 'case_worker' },
      decision: null,
      payment: null,
    });
    expect(req.id).toMatch(/^req_[0-9a-f-]{36}$/);
    expect(await fundA1()).toEqual(cents(1_000_000, 0, 0, 1_000_000));
  });

  it('AS-1.2 approval reserves the full amount: $10,000 / $300 / $0 / $9,700', async () => {
    const id = await submit300();
    const r = await dispatchAs(PM, 'approve_request', { requestId: id });
    expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
    expect(r.envelope.outcome).toBe('applied');
    const data = r.envelope.data as { request: Record<string, unknown>; fund: FundCents };
    expect(data.request).toMatchObject({
      status: 'approved',
      decision: { decision: 'approved', by: { id: PM, role: 'program_manager' }, reason: null, note: null },
      payment: null,
    });
    expect(data.fund).toMatchObject(cents(1_000_000, 30_000, 0, 970_000));
    expect(await fundA1()).toEqual(cents(1_000_000, 30_000, 0, 970_000));
  });

  it('AS-1.3 payment moves committed to paid: $10,000 / $0 / $300 / $9,700', async () => {
    const id = await submit300();
    await dispatchAs(PM, 'approve_request', { requestId: id });
    const r = await dispatchAs(FIN, 'record_payment', { requestId: id });
    expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
    expect(r.envelope.outcome).toBe('applied');
    const data = r.envelope.data as { request: Record<string, unknown>; payment: Record<string, unknown>; fund: FundCents };
    expect(data.request).toMatchObject({ status: 'paid' });
    expect(data.payment).toMatchObject({
      status: 'completed',
      amountCents: 30000,
      amountUsd: '300.00',
      recordedBy: { id: FIN, role: 'finance' },
    });
    expect(data.payment.id).toMatch(/^pay_[0-9a-f-]{36}$/);
    expect(data.payment.reference).toMatch(/^SIM-[0-9A-F]{12}$/);
    expect(data.fund).toMatchObject(cents(1_000_000, 0, 30_000, 970_000));
    expect(await fundA1()).toEqual(cents(1_000_000, 0, 30_000, 970_000));
  });

  it('AS-1.4 every role reads the same final state, with who/when and full history', async () => {
    const id = await submit300();
    await dispatchAs(PM, 'approve_request', { requestId: id, note: 'Verified lease' });
    await dispatchAs(FIN, 'record_payment', { requestId: id });

    const views = await Promise.all([CW, PM, FIN].map((as) => dispatchAs(as, 'get_request', { requestId: id })));
    for (const v of views) expect(v.isError, JSON.stringify(v.envelope)).toBe(false);
    const [first, ...rest] = views.map((v) => v.envelope.data);
    for (const other of rest) expect(other).toEqual(first);

    const { request, history } = first as {
      request: Record<string, unknown> & { submittedAt: string; decision: { at: string; note: string } };
      history: Array<Record<string, unknown>>;
    };
    expect(request).toMatchObject({
      status: 'paid',
      submittedBy: { id: CW },
      decision: { decision: 'approved', by: { id: PM }, note: 'Verified lease' },
      payment: { recordedBy: { id: FIN }, amountCents: 30000 },
    });
    expect(Number.isNaN(Date.parse(request.submittedAt))).toBe(false);
    expect(history.map((h) => [h.action, h.fromStatus, h.toStatus, (h.actor as { id: string }).id])).toEqual([
      ['submitted', null, 'pending', CW],
      ['approved', 'pending', 'approved', PM],
      ['paid', 'approved', 'paid', FIN],
    ]);
    expect(history[1]!.reasonOrNote).toBe('Verified lease');

    for (const as of [CW, PM, FIN]) {
      expect(await fundA1(as)).toEqual(cents(1_000_000, 0, 30_000, 970_000));
    }
  });

  it('funding summary includes nonprofit totals across its funds', async () => {
    const r = await dispatchAs(CW, 'get_funding_summary', {});
    expect(r.isError).toBe(false);
    const data = r.envelope.data as { nonprofit: { id: string; name: string }; funds: Array<{ id: string }>; totals: FundCents };
    expect(data.nonprofit).toEqual({ id: 'np_a', name: 'Community Bridge' });
    expect(data.funds.map((f) => f.id)).toEqual(['fund_a1', 'fund_a2']);
    expect(data.totals).toMatchObject(cents(1_050_000, 0, 0, 1_050_000));
  });
});
