// tasks.md T048 — User Story 5: cross-nonprofit access (AS-5.14 … AS-5.17, FR-034).
// Another nonprofit's records must be indistinguishable from records that do not exist.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tools } from '../../src/mcp/tools.js';
import { closeTestPool, reconcile, resetDb, snapshot } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { cents, fundCents, PM, requestStatus, submitAs } from '../helpers/requests.js';

const CW_B = 'stf_b_cw';
const PM_B = 'stf_b_pm';
const FIN_B = 'stf_b_fin';
const UNKNOWN_REQUEST = 'req_00000000-0000-4000-8000-000000000000';

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  await reconcile();
});

afterAll(async () => {
  await closeTestPool();
});

const registered = (name: string) => tools.some((t) => t.name === name);

/** The response for a foreign id must equal the response for an id that does not exist at all. */
async function expectSameAsMissing(staffId: string, tool: string, foreignArgs: object, missingArgs: object): Promise<void> {
  const before = await snapshot();
  const foreign = await dispatchAs(staffId, tool, foreignArgs);
  const missing = await dispatchAs(staffId, tool, missingArgs);
  expect(foreign.envelope.error?.code, JSON.stringify(foreign.envelope)).toBe('NOT_FOUND');
  expect(foreign.envelope).toEqual(missing.envelope);
  expect(await snapshot()).toEqual(before);
}

describe('AS-5.14 / AS-5.15 acting on another nonprofit’s request', () => {
  it('NP-B program manager cannot approve, reject or read an NP-A request', async () => {
    const id = await submitAs(30000);
    await expectSameAsMissing(PM_B, 'approve_request', { requestId: id }, { requestId: UNKNOWN_REQUEST });
    await expectSameAsMissing(PM_B, 'get_request', { requestId: id }, { requestId: UNKNOWN_REQUEST });
    if (registered('reject_request')) {
      await expectSameAsMissing(PM_B, 'reject_request', { requestId: id, reason: 'x' }, { requestId: UNKNOWN_REQUEST, reason: 'x' });
    }
    expect(await requestStatus(id)).toBe('pending');
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 0, 0, 1_000_000));
  });

  it('NP-B finance cannot pay an approved NP-A request', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: id });
    await expectSameAsMissing(FIN_B, 'record_payment', { requestId: id }, { requestId: UNKNOWN_REQUEST });
    expect(await requestStatus(id)).toBe('approved');
    expect(await fundCents('fund_a1')).toEqual(cents(1_000_000, 30_000, 0, 970_000));
  });
});

describe('AS-5.16 submitting with another nonprofit’s participant or fund', () => {
  const base = { purpose: 'rent', description: 'Cross-tenant attempt', amountCents: 30000 };

  it.each([
    ['NP-B participant, NP-A fund', 'stf_a_cw', { participantId: 'par_b1', fundId: 'fund_a1' }, { participantId: 'par_zz', fundId: 'fund_a1' }],
    ['NP-A participant, NP-B fund', 'stf_a_cw', { participantId: 'par_a1', fundId: 'fund_b1' }, { participantId: 'par_a1', fundId: 'fund_zz' }],
    ['NP-B participant and fund', 'stf_a_cw', { participantId: 'par_b1', fundId: 'fund_b1' }, { participantId: 'par_zz', fundId: 'fund_zz' }],
    ['NP-B case worker with NP-A records', CW_B, { participantId: 'par_a1', fundId: 'fund_a1' }, { participantId: 'par_zz', fundId: 'fund_zz' }],
  ])('%s → NOT_FOUND, nothing created', async (_label, staffId, foreign, missing) => {
    await expectSameAsMissing(staffId, 'submit_request', { ...base, ...foreign }, { ...base, ...missing });
  });
});

describe('AS-5.17 reads only ever return the caller’s own nonprofit', () => {
  it('funding summary for NP-B contains only NP-B funds', async () => {
    await dispatchAs(PM, 'approve_request', { requestId: await submitAs(30000) }); // activity in NP-A
    const r = await dispatchAs(CW_B, 'get_funding_summary', {});
    const data = r.envelope.data as { nonprofit: { id: string }; funds: Array<{ id: string }>; totals: { committedCents: number } };
    expect(data.nonprofit.id).toBe('np_b');
    expect(data.funds.map((f) => f.id)).toEqual(['fund_b1']);
    expect(data.totals).toMatchObject({ allocationCents: 500_000, committedCents: 0 });
  });

  it('asking for an NP-A fund by id looks exactly like asking for a missing fund', async () => {
    await expectSameAsMissing(CW_B, 'get_funding_summary', { fundId: 'fund_a1' }, { fundId: 'fund_zz' });
  });

  it('nothing in any NP-B read response mentions NP-A data', async () => {
    const id = await submitAs(30000);
    const reads = await Promise.all([
      dispatchAs(CW_B, 'get_funding_summary', {}),
      dispatchAs(FIN_B, 'get_request', { requestId: id }),
      ...(registered('list_funds') ? [dispatchAs(CW_B, 'list_funds', {})] : []),
      ...(registered('list_participants') ? [dispatchAs(CW_B, 'list_participants', {})] : []),
      ...(registered('list_requests') ? [dispatchAs(CW_B, 'list_requests', { fundId: 'fund_a1' })] : []),
    ]);
    const text = JSON.stringify(reads.map((r) => r.envelope));
    for (const leak of ['np_a', 'Community Bridge', 'fund_a1"', 'Emergency Rent Fund', 'par_a1"', 'Jordan Lee', id]) {
      expect(text, leak).not.toContain(leak);
    }
  });
});
