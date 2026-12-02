// tasks.md T055 — User Story 6: lookups and summaries (AS-6.1 … AS-6.4, FR-050 … FR-053).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestPool, reconcile, resetDb } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { CW, FIN, PM, submitAs } from '../helpers/requests.js';

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

type Fund = { id: string; allocationCents: number; committedCents: number; paidCents: number; availableCents: number };
type Req = { id: string; status: string; fund: { id: string }; participant: { id: string } };

async function listRequests(args: Record<string, unknown> = {}, as = PM): Promise<Req[]> {
  const r = await dispatchAs(as, 'list_requests', args);
  expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
  return (r.envelope.data as { requests: Req[] }).requests;
}

describe('US6: lookups', () => {
  it('list_participants returns only the caller’s participants, ordered by name', async () => {
    const r = await dispatchAs(CW, 'list_participants', {});
    expect(r.envelope).toEqual({
      ok: true,
      data: {
        participants: [
          { id: 'par_a3', displayName: 'Alex Chen' },
          { id: 'par_a1', displayName: 'Jordan Lee' },
          { id: 'par_a2', displayName: 'Sam Rivera' },
        ],
      },
    });
  });

  it('AS-6.1 list_funds returns NP-A funds with balances and no NP-B fund', async () => {
    await dispatchAs(PM, 'approve_request', { requestId: await submitAs(30000) });
    const r = await dispatchAs(FIN, 'list_funds', {});
    const funds = (r.envelope.data as { funds: Fund[] }).funds;
    expect(funds.map((f) => f.id)).toEqual(['fund_a1', 'fund_a2']);
    expect(funds[0]).toMatchObject({ allocationCents: 1_000_000, committedCents: 30_000, paidCents: 0, availableCents: 970_000 });
    expect(funds[1]).toMatchObject({ allocationCents: 50_000, committedCents: 0, paidCents: 0, availableCents: 50_000 });
  });

  it('AS-6.2 list_requests filtered to Pending returns only pending NP-A requests, newest first', async () => {
    const oldest = await submitAs(100);
    const approved = await submitAs(200);
    const newest = await submitAs(300);
    await dispatchAs(PM, 'approve_request', { requestId: approved });
    await submitAs(400, 'fund_b1', { participantId: 'par_b1' }, 'stf_b_cw'); // other nonprofit

    const pending = await listRequests({ status: 'pending' });
    expect(pending.map((r) => r.id)).toEqual([newest, oldest]);
    expect(pending.every((r) => r.status === 'pending')).toBe(true);

    const all = await listRequests();
    expect(all.map((r) => r.id)).toEqual([newest, approved, oldest]);
  });

  it('list_requests filters by fund and participant, and foreign ids simply match nothing', async () => {
    const a1 = await submitAs(100, 'fund_a1');
    const a2 = await submitAs(200, 'fund_a2', { participantId: 'par_a2' });
    expect((await listRequests({ fundId: 'fund_a2' })).map((r) => r.id)).toEqual([a2]);
    expect((await listRequests({ participantId: 'par_a1' })).map((r) => r.id)).toEqual([a1]);
    expect(await listRequests({ fundId: 'fund_a1', participantId: 'par_a2' })).toEqual([]);
    expect(await listRequests({ fundId: 'fund_b1' })).toEqual([]);
    expect(await listRequests({ participantId: 'par_b1' })).toEqual([]);
    // NP-B filtering by NP-A ids sees nothing (AS-5.17).
    expect(await listRequests({ fundId: 'fund_a1' }, 'stf_b_pm')).toEqual([]);
  });

  it('list_requests rejects an invalid status filter', async () => {
    const r = await dispatchAs(PM, 'list_requests', { status: 'cancelled' });
    expect(r.envelope.error?.code).toBe('VALIDATION_ERROR');
    expect(r.envelope.error?.fields?.map((f) => f.path)).toEqual(['status']);
  });

  it('AS-6.3 summary invariants hold after mixed activity', async () => {
    const ids = await Promise.all([submitAs(30000), submitAs(20000), submitAs(10000), submitAs(5000, 'fund_a2')]);
    await dispatchAs(PM, 'approve_request', { requestId: ids[0] });
    await dispatchAs(PM, 'approve_request', { requestId: ids[1] });
    await dispatchAs(FIN, 'record_payment', { requestId: ids[1] });
    await dispatchAs(PM, 'reject_request', { requestId: ids[2], reason: 'No' });
    await dispatchAs(PM, 'approve_request', { requestId: ids[3] });

    for (const as of [CW, PM, FIN]) {
      const r = await dispatchAs(as, 'get_funding_summary', {});
      const data = r.envelope.data as { funds: Fund[]; totals: Omit<Fund, 'id'> };
      for (const f of data.funds) expect(f.availableCents).toBe(f.allocationCents - f.committedCents - f.paidCents);
      expect(data.funds.find((f) => f.id === 'fund_a1')).toMatchObject({ committedCents: 30_000, paidCents: 20_000, availableCents: 950_000 });
      expect(data.funds.find((f) => f.id === 'fund_a2')).toMatchObject({ committedCents: 5_000, paidCents: 0, availableCents: 45_000 });
      expect(data.totals).toMatchObject({ allocationCents: 1_050_000, committedCents: 35_000, paidCents: 20_000, availableCents: 995_000 });
    }
  });

  it('AS-6.4 history has exactly three entries after submit, approve ×2 and pay ×2', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: id });
    await dispatchAs(PM, 'approve_request', { requestId: id });
    await dispatchAs(FIN, 'record_payment', { requestId: id });
    await dispatchAs(FIN, 'record_payment', { requestId: id });
    await dispatchAs(CW, 'approve_request', { requestId: id }); // refused attempt: FORBIDDEN

    for (const as of [CW, PM, FIN]) {
      const r = await dispatchAs(as, 'get_request', { requestId: id });
      const history = (r.envelope.data as { history: Array<{ action: string; fromStatus: string | null; toStatus: string; amountCents: number; actor: { id: string } }> }).history;
      expect(history.map((h) => [h.action, h.fromStatus, h.toStatus, h.amountCents, h.actor.id])).toEqual([
        ['submitted', null, 'pending', 30000, CW],
        ['approved', 'pending', 'approved', 30000, PM],
        ['paid', 'approved', 'paid', 30000, FIN],
      ]);
    }
  });
});
