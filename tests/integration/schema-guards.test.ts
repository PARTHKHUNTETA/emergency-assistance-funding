// tasks.md T028: database-level backstops, exercised with raw SQL (data-model.md).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestPool, getTestPool, resetDb } from '../helpers/db.js';

const db = () => getTestPool();

async function insertRequest(overrides: Partial<Record<string, unknown>> = {}): Promise<{ id: string; amount: number }> {
  const v = {
    nonprofit_id: 'np_a',
    participant_id: 'par_a1',
    fund_id: 'fund_a1',
    purpose: 'rent',
    description: 'schema guard test',
    amount_cents: 30000,
    submitted_by_staff_id: 'stf_a_cw',
    ...overrides,
  };
  const { rows } = await db().query<{ id: string }>(
    `INSERT INTO assistance_requests
       (nonprofit_id, participant_id, fund_id, purpose, description, amount_cents, submitted_by_staff_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [v.nonprofit_id, v.participant_id, v.fund_id, v.purpose, v.description, v.amount_cents, v.submitted_by_staff_id],
  );
  return { id: rows[0]!.id, amount: v.amount_cents as number };
}

async function markApproved(id: string): Promise<void> {
  await db().query(
    `UPDATE assistance_requests SET status = 'approved', decided_by_staff_id = 'stf_a_pm', decided_at = now() WHERE id = $1`,
    [id],
  );
}

/** Asserts the statement fails with the given SQLSTATE (23514 check, 23503 FK, 23505 unique, 22P02 enum). */
async function expectSqlState(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await closeTestPool();
});

describe('schema guards', () => {
  it('seed loads two nonprofits with their staff, participants and funds', async () => {
    const { rows } = await db().query<{ t: string; n: string }>(`
      SELECT 'nonprofits' t, count(*)::text n FROM nonprofits UNION ALL
      SELECT 'staff', count(*)::text FROM staff UNION ALL
      SELECT 'participants', count(*)::text FROM participants UNION ALL
      SELECT 'funds', count(*)::text FROM funds`);
    expect(Object.fromEntries(rows.map((r) => [r.t, Number(r.n)]))).toEqual({ nonprofits: 2, staff: 6, participants: 5, funds: 3 });
  });

  it('rejects an overspend update on funds (funds.committed_cents + paid_cents <= allocation_cents)', async () => {
    await expectSqlState(
      db().query(`UPDATE funds SET committed_cents = allocation_cents + 1 WHERE id = 'fund_a2'`),
      '23514',
    );
    await expectSqlState(db().query(`UPDATE funds SET committed_cents = 30000, paid_cents = 30000 WHERE id = 'fund_a2'`), '23514');
    await expectSqlState(db().query(`UPDATE funds SET paid_cents = -1 WHERE id = 'fund_a2'`), '23514');
  });

  it('rejects a request that mixes nonprofits (composite tenant FKs)', async () => {
    await expectSqlState(insertRequest({ fund_id: 'fund_b1' }), '23503'); // np_a request, np_b fund
    await expectSqlState(insertRequest({ participant_id: 'par_b1' }), '23503'); // np_a request, np_b participant
    await expectSqlState(insertRequest({ submitted_by_staff_id: 'stf_b_cw' }), '23503'); // np_b submitter
  });

  it('enforces amount, purpose and description constraints', async () => {
    await expectSqlState(insertRequest({ amount_cents: 0 }), '23514');
    await expectSqlState(insertRequest({ amount_cents: 100_000_001 }), '23514');
    await expectSqlState(insertRequest({ purpose: 'groceries' }), '23514');
    await expectSqlState(insertRequest({ description: '' }), '23514');
  });

  it('allows at most one payment per request (payments.request_id UNIQUE)', async () => {
    const r = await insertRequest();
    await markApproved(r.id);
    const insert = (ref: string) =>
      db().query(
        `INSERT INTO payments (nonprofit_id, request_id, amount_cents, recorded_by_staff_id, reference)
         VALUES ('np_a', $1, $2, 'stf_a_fin', $3)`,
        [r.id, r.amount, ref],
      );
    await insert('SIM-000000000001');
    await expectSqlState(insert('SIM-000000000002'), '23505');
  });

  it('requires the payment amount to equal the request amount (payments.amount_cents FK)', async () => {
    const r = await insertRequest();
    await markApproved(r.id);
    await expectSqlState(
      db().query(
        `INSERT INTO payments (nonprofit_id, request_id, amount_cents, recorded_by_staff_id, reference)
         VALUES ('np_a', $1, 29999, 'stf_a_fin', 'SIM-000000000003')`,
        [r.id],
      ),
      '23503',
    );
  });

  it('defaults payments.status to completed and rejects other values (payment_status enum)', async () => {
    const r = await insertRequest();
    await markApproved(r.id);
    const { rows } = await db().query<{ status: string }>(
      `INSERT INTO payments (nonprofit_id, request_id, amount_cents, recorded_by_staff_id, reference)
       VALUES ('np_a', $1, $2, 'stf_a_fin', 'SIM-000000000004') RETURNING status`,
      [r.id, r.amount],
    );
    expect(rows[0]!.status).toBe('completed');
    const r2 = await insertRequest();
    await markApproved(r2.id);
    await expectSqlState(
      db().query(
        `INSERT INTO payments (nonprofit_id, request_id, amount_cents, recorded_by_staff_id, reference, status)
         VALUES ('np_a', $1, $2, 'stf_a_fin', 'SIM-000000000005', 'failed')`,
        [r2.id, r2.amount],
      ),
      '22P02',
    );
  });

  it('rejects a payment recorded by staff of another nonprofit', async () => {
    const r = await insertRequest();
    await markApproved(r.id);
    await expectSqlState(
      db().query(
        `INSERT INTO payments (nonprofit_id, request_id, amount_cents, recorded_by_staff_id, reference)
         VALUES ('np_a', $1, $2, 'stf_b_fin', 'SIM-000000000006')`,
        [r.id, r.amount],
      ),
      '23503',
    );
  });

  it('enforces state consistency of decision fields (assistance_requests.rejection_reason, decided_*)', async () => {
    const r = await insertRequest();
    // rejected without a reason
    await expectSqlState(
      db().query(
        `UPDATE assistance_requests SET status = 'rejected', decided_by_staff_id = 'stf_a_pm', decided_at = now() WHERE id = $1`,
        [r.id],
      ),
      '23514',
    );
    // approved without a decider
    await expectSqlState(db().query(`UPDATE assistance_requests SET status = 'approved' WHERE id = $1`, [r.id]), '23514');
    // approval note on a pending request
    await expectSqlState(db().query(`UPDATE assistance_requests SET approval_note = 'x' WHERE id = $1`, [r.id]), '23514');
  });

  // tasks.md T059 — 002_triggers.sql (SQLSTATE 23000 integrity_constraint_violation).
  it('requests cannot be edited after submission (FR-006 immutability trigger)', async () => {
    const r = await insertRequest();
    for (const [column, value] of [
      ['amount_cents', 1],
      ['description', 'edited'],
      ['fund_id', 'fund_a2'],
      ['participant_id', 'par_a2'],
      ['purpose', 'other'],
    ] as const) {
      await expectSqlState(db().query(`UPDATE assistance_requests SET ${column} = $2 WHERE id = $1`, [r.id, value]), '23000');
    }
    // Status and decision columns may still change (the workflow's own transitions).
    await markApproved(r.id);
    const { rows } = await db().query<{ status: string; amount_cents: number }>(
      'SELECT status, amount_cents FROM assistance_requests WHERE id = $1',
      [r.id],
    );
    expect(rows[0]).toEqual({ status: 'approved', amount_cents: 30000 });
  });

  it('request history is append-only (FR-014 trigger)', async () => {
    const r = await insertRequest();
    await db().query(
      `INSERT INTO request_events (nonprofit_id, request_id, action, from_status, to_status, amount_cents, actor_staff_id)
       VALUES ('np_a', $1, 'submitted', NULL, 'pending', 30000, 'stf_a_cw')`,
      [r.id],
    );
    await expectSqlState(db().query(`UPDATE request_events SET amount_cents = 1 WHERE request_id = $1`, [r.id]), '23000');
    await expectSqlState(db().query(`DELETE FROM request_events WHERE request_id = $1`, [r.id]), '23000');
  });

  it('enforces the idempotency key per (nonprofit, submitting staff) (ux_request_idem)', async () => {
    const withKey = (staff: string, nonprofit: string, participant: string, fund: string) =>
      db().query(
        `INSERT INTO assistance_requests
           (nonprofit_id, participant_id, fund_id, purpose, description, amount_cents, submitted_by_staff_id, idempotency_key)
         VALUES ($1, $2, $3, 'rent', 'k', 100, $4, 'k-1')`,
        [nonprofit, participant, fund, staff],
      );
    await withKey('stf_a_cw', 'np_a', 'par_a1', 'fund_a1');
    await expectSqlState(withKey('stf_a_cw', 'np_a', 'par_a1', 'fund_a1'), '23505');
    await expect(withKey('stf_b_cw', 'np_b', 'par_b1', 'fund_b1')).resolves.toBeDefined(); // other staff: independent key
  });
});
