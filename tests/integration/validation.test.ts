// tasks.md T046 — User Story 5: invalid inputs (AS-5.1 … AS-5.6). Every refusal leaves state unchanged.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeTestPool, reconcile, resetDb, snapshot } from '../helpers/db.js';
import { dispatchAs } from '../helpers/dispatch.js';
import { CW, FIN, PM, submitAs } from '../helpers/requests.js';

const BASE = {
  participantId: 'par_a1',
  fundId: 'fund_a1',
  purpose: 'rent',
  description: 'December rent shortfall',
  amountCents: 30000,
};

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

/** Calls the tool, asserts the error code (and optionally the offending field), and that nothing changed. */
async function expectRefused(staffId: string, tool: string, args: unknown, code: string, field?: string): Promise<void> {
  const before = await snapshot();
  const r = await dispatchAs(staffId, tool, args);
  expect(r.isError, JSON.stringify(r.envelope)).toBe(true);
  expect(r.envelope.ok).toBe(false);
  expect(r.envelope.error?.code, JSON.stringify(r.envelope)).toBe(code);
  if (field) expect(r.envelope.error?.fields?.map((f) => f.path)).toContain(field);
  expect(await snapshot()).toEqual(before);
}

describe('AS-5.1 / AS-5.2 amount validation (FR-025, FR-026)', () => {
  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fractional cents ($300.005 → 30000.5)', 30000.5],
    ['numeric string (no coercion)', '30000'],
    ['null', null],
    ['above the $1,000,000.00 cap', 100_000_001],
    ['not a number', 'abc'],
  ])('%s is rejected', async (_label, amountCents) => {
    await expectRefused(CW, 'submit_request', { ...BASE, amountCents }, 'VALIDATION_ERROR', 'amountCents');
  });

  it('missing amount is rejected', async () => {
    const { amountCents: _omit, ...rest } = BASE;
    await expectRefused(CW, 'submit_request', rest, 'VALIDATION_ERROR', 'amountCents');
  });

  it('the boundaries 1 cent and $1,000,000.00 are accepted', async () => {
    for (const amountCents of [1, 100_000_000]) {
      const r = await dispatchAs(CW, 'submit_request', { ...BASE, amountCents });
      expect(r.envelope.outcome, JSON.stringify(r.envelope)).toBe('applied');
    }
  });
});

describe('AS-5.3 purpose and description validation (FR-003)', () => {
  it.each([['groceries'], [''], [42]])('purpose %j is rejected', async (purpose) => {
    await expectRefused(CW, 'submit_request', { ...BASE, purpose }, 'VALIDATION_ERROR', 'purpose');
  });

  it.each([
    ['empty', ''],
    ['whitespace only', '   \t '],
    ['501 characters', 'x'.repeat(501)],
    ['not text', 123],
  ])('description %s is rejected', async (_label, description) => {
    await expectRefused(CW, 'submit_request', { ...BASE, description }, 'VALIDATION_ERROR', 'description');
  });

  it('a 500-character description is accepted', async () => {
    const r = await dispatchAs(CW, 'submit_request', { ...BASE, description: 'y'.repeat(500) });
    expect(r.envelope.outcome).toBe('applied');
  });

  it.each([['bad key!'], ['k'.repeat(101)], ['']])('idempotencyKey %j is rejected', async (idempotencyKey) => {
    await expectRefused(CW, 'submit_request', { ...BASE, idempotencyKey }, 'VALIDATION_ERROR', 'idempotencyKey');
  });
});

describe('AS-5.4 unknown participant or fund (FR-002)', () => {
  it('unknown participant → NOT_FOUND', async () => {
    await expectRefused(CW, 'submit_request', { ...BASE, participantId: 'par_zz' }, 'NOT_FOUND');
    const r = await dispatchAs(CW, 'submit_request', { ...BASE, participantId: 'par_zz' });
    expect(r.envelope.error?.message).toBe('Participant not found.');
  });

  it('unknown fund → NOT_FOUND', async () => {
    await expectRefused(CW, 'submit_request', { ...BASE, fundId: 'fund_zz' }, 'NOT_FOUND');
    const r = await dispatchAs(CW, 'submit_request', { ...BASE, fundId: 'fund_zz' });
    expect(r.envelope.error?.message).toBe('Fund not found.');
  });

  it('malformed participant or fund ids → VALIDATION_ERROR', async () => {
    await expectRefused(CW, 'submit_request', { ...BASE, participantId: 'PAR A1' }, 'VALIDATION_ERROR', 'participantId');
    await expectRefused(CW, 'submit_request', { ...BASE, fundId: "fund_a1' OR 1=1" }, 'VALIDATION_ERROR', 'fundId');
  });
});

describe('AS-5.5 unexpected fields are rejected, not ignored (FR-033)', () => {
  it.each([['status', 'approved'], ['role', 'program_manager'], ['nonprofitId', 'np_b'], ['staffId', 'stf_a_pm']])(
    'submit_request with extra %s',
    async (key, value) => {
      await expectRefused(CW, 'submit_request', { ...BASE, [key]: value }, 'VALIDATION_ERROR', key);
    },
  );

  it('approve_request with an extra amountCents is rejected', async () => {
    const id = await submitAs(30000);
    await expectRefused(PM, 'approve_request', { requestId: id, amountCents: 1 }, 'VALIDATION_ERROR', 'amountCents');
  });

  it('record_payment does not accept an amount', async () => {
    const id = await submitAs(30000);
    await dispatchAs(PM, 'approve_request', { requestId: id });
    await expectRefused(FIN, 'record_payment', { requestId: id, amountCents: 1 }, 'VALIDATION_ERROR', 'amountCents');
  });

  it('non-object arguments are rejected', async () => {
    await expectRefused(CW, 'submit_request', 'please submit', 'VALIDATION_ERROR');
    await expectRefused(CW, 'submit_request', [BASE], 'VALIDATION_ERROR');
  });
});

describe('AS-5.6 malformed or unknown request ids', () => {
  it.each([['abc'], ['req_123'], [''], ['REQ_00000000-0000-4000-8000-000000000000']])(
    'malformed id %j → VALIDATION_ERROR on every request tool',
    async (requestId) => {
      await expectRefused(PM, 'approve_request', { requestId }, 'VALIDATION_ERROR', 'requestId');
      await expectRefused(FIN, 'record_payment', { requestId }, 'VALIDATION_ERROR', 'requestId');
      await expectRefused(CW, 'get_request', { requestId }, 'VALIDATION_ERROR', 'requestId');
    },
  );

  it('well-formed unknown id → NOT_FOUND on every request tool', async () => {
    for (const [as, tool] of [
      [PM, 'approve_request'],
      [FIN, 'record_payment'],
      [CW, 'get_request'],
    ] as const) {
      const r = await dispatchAs(as, tool, { requestId: UNKNOWN_REQUEST });
      expect(r.envelope.error).toEqual({ code: 'NOT_FOUND', message: 'Request not found.' });
    }
  });

  it('missing requestId → VALIDATION_ERROR', async () => {
    await expectRefused(PM, 'approve_request', {}, 'VALIDATION_ERROR', 'requestId');
  });

  it('an approval note over 500 characters → VALIDATION_ERROR', async () => {
    const id = await submitAs(30000);
    await expectRefused(PM, 'approve_request', { requestId: id, note: 'n'.repeat(501) }, 'VALIDATION_ERROR', 'note');
  });
});
