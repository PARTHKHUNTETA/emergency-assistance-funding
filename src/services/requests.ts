// Write workflows (plan.md §Transactions and Concurrency). Each runs in one READ COMMITTED
// transaction. Lock order for money-moving writes: funds row, then assistance_requests row.
import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../db/tx.js';
import { BusinessError, notFound } from '../domain/errors.js';
import { formatUsd, fundBalance, toSafeCents, type FundBalance, type FundRow } from '../domain/money.js';
import type { Caller, EventAction, Purpose, RequestStatus } from '../domain/types.js';
import type { Outcome } from '../mcp/schemas.js';
import { FUND_COLUMNS, loadRequest, type PaymentView, type RequestView } from './queries.js';

export interface SubmitInput {
  participantId: string;
  fundId: string;
  purpose: Purpose;
  description: string; // already trimmed by the input schema
  amountCents: number;
  idempotencyKey?: string | undefined;
}

export interface WriteResult<D> {
  outcome: Outcome;
  data: D;
}

interface EventInput {
  nonprofitId: string;
  requestId: string;
  action: EventAction;
  from: RequestStatus | null;
  to: RequestStatus;
  amountCents: number;
  actorStaffId: string;
  reasonOrNote?: string | null | undefined;
}

/** Appends one history entry in the same transaction as the change it records (FR-014). */
async function insertEvent(c: PoolClient, e: EventInput): Promise<void> {
  await c.query(
    `INSERT INTO request_events
       (nonprofit_id, request_id, action, from_status, to_status, amount_cents, actor_staff_id, reason_or_note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [e.nonprofitId, e.requestId, e.action, e.from, e.to, e.amountCents, e.actorStaffId, e.reasonOrNote ?? null],
  );
}

async function mustLoadRequest(c: PoolClient, nonprofitId: string, requestId: string): Promise<RequestView> {
  const view = await loadRequest(c, nonprofitId, requestId);
  if (!view) throw new Error(`Request ${requestId} vanished inside its own transaction`);
  return view;
}

/** Step 1 of approve/pay: immutable fund id and amount, read without a lock (FR-006). */
async function readRequestHead(
  c: PoolClient,
  nonprofitId: string,
  requestId: string,
): Promise<{ fundId: string; amountCents: number }> {
  const { rows } = await c.query<{ fund_id: string; amount_cents: number }>(
    'SELECT fund_id, amount_cents FROM assistance_requests WHERE id = $1 AND nonprofit_id = $2',
    [requestId, nonprofitId],
  );
  if (!rows[0]) throw notFound('Request');
  return { fundId: rows[0].fund_id, amountCents: rows[0].amount_cents };
}

/** LOCK 1: the fund row. A waiting transaction re-reads the latest committed version once granted. */
async function lockFund(c: PoolClient, nonprofitId: string, fundId: string): Promise<FundRow> {
  const { rows } = await c.query<FundRow>(
    `SELECT ${FUND_COLUMNS} FROM funds WHERE id = $1 AND nonprofit_id = $2 FOR UPDATE`,
    [fundId, nonprofitId],
  );
  if (!rows[0]) throw new Error(`Fund ${fundId} missing for request in ${nonprofitId}`);
  return rows[0];
}

/** LOCK 2: the request row. The status read here is the one every decision is based on. */
async function lockRequestStatus(c: PoolClient, nonprofitId: string, requestId: string): Promise<RequestStatus> {
  const { rows } = await c.query<{ status: RequestStatus }>(
    'SELECT status FROM assistance_requests WHERE id = $1 AND nonprofit_id = $2 FOR UPDATE',
    [requestId, nonprofitId],
  );
  if (!rows[0]) throw notFound('Request');
  return rows[0].status;
}

/**
 * The funds_no_overspend CHECK is the last line of defence (data-model.md). If it ever fires, the
 * application-level guard failed: surface it loudly in the stderr log. The caller still gets a generic
 * INTERNAL_ERROR, and the transaction rolls back, so no overspend is ever committed.
 */
function overspendGuard(error: unknown, fundId: string): unknown {
  const pgError = error as { code?: string; constraint?: string };
  if (pgError?.code === '23514' && pgError.constraint === 'funds_no_overspend') {
    return new Error(`Database overspend guard funds_no_overspend rejected a change to ${fundId}; transaction rolled back`);
  }
  return error;
}

function assertOneRow(rowCount: number | null, what: string): void {
  if (rowCount !== 1) throw new Error(`Expected exactly one row for ${what}, got ${rowCount}`);
}

function invalidTransition(action: string, status: RequestStatus): BusinessError {
  return new BusinessError('INVALID_TRANSITION', `Request cannot be ${action} because it is ${status}.`, {
    currentStatus: status,
  });
}

// ---------------------------------------------------------------------------------------------
// submit_request (FR-001 … FR-006). Reserves nothing: no fund row is touched (FR-005).
// ---------------------------------------------------------------------------------------------
export async function submit(pool: Pool, caller: Caller, input: SubmitInput): Promise<WriteResult<{ request: RequestView }>> {
  return withTransaction(pool, async (c) => {
    const { rows: found } = await c.query<{ participant: boolean; fund: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM participants WHERE nonprofit_id = $1 AND id = $2) AS participant,
              EXISTS (SELECT 1 FROM funds        WHERE nonprofit_id = $1 AND id = $3) AS fund`,
      [caller.nonprofitId, input.participantId, input.fundId],
    );
    if (!found[0]?.participant) throw notFound('Participant');
    if (!found[0]?.fund) throw notFound('Fund');

    // FR-042: with a key, a concurrent duplicate waits on the unique index until the first commits,
    // then takes the ON CONFLICT path. NULL keys never conflict, so keyless submissions always insert.
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO assistance_requests
         (nonprofit_id, participant_id, fund_id, purpose, description, amount_cents,
          submitted_by_staff_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (nonprofit_id, submitted_by_staff_id, idempotency_key) WHERE idempotency_key IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [
        caller.nonprofitId,
        input.participantId,
        input.fundId,
        input.purpose,
        input.description,
        input.amountCents,
        caller.staffId,
        input.idempotencyKey ?? null,
      ],
    );

    if (!rows[0]) {
      // Key already used by this staff member: replay or conflict. Nothing is written either way.
      return replayOrConflict(c, caller, input);
    }
    const requestId = rows[0].id;
    await insertEvent(c, {
      nonprofitId: caller.nonprofitId,
      requestId,
      action: 'submitted',
      from: null,
      to: 'pending',
      amountCents: input.amountCents,
      actorStaffId: caller.staffId,
    });
    return { outcome: 'applied', data: { request: await mustLoadRequest(c, caller.nonprofitId, requestId) } };
  });
}

/**
 * FR-042: compares the stored request for this (nonprofit, staff, key) with the new, already-normalized
 * input. Identical → already_applied with the request in its current state; different → IDEMPOTENCY_CONFLICT.
 */
async function replayOrConflict(
  c: PoolClient,
  caller: Caller,
  input: SubmitInput,
): Promise<WriteResult<{ request: RequestView }>> {
  const { rows } = await c.query<{
    id: string;
    participant_id: string;
    fund_id: string;
    purpose: Purpose;
    description: string;
    amount_cents: number;
  }>(
    `SELECT id, participant_id, fund_id, purpose, description, amount_cents
     FROM assistance_requests
     WHERE nonprofit_id = $1 AND submitted_by_staff_id = $2 AND idempotency_key = $3`,
    [caller.nonprofitId, caller.staffId, input.idempotencyKey],
  );
  const existing = rows[0];
  if (!existing) throw new Error('ON CONFLICT reported a duplicate key but no existing request was found');

  const same =
    existing.participant_id === input.participantId &&
    existing.fund_id === input.fundId &&
    existing.purpose === input.purpose &&
    existing.description === input.description &&
    existing.amount_cents === input.amountCents;
  if (!same) {
    throw new BusinessError(
      'IDEMPOTENCY_CONFLICT',
      `idempotencyKey '${input.idempotencyKey}' was already used for a request with different details.`,
    );
  }
  return { outcome: 'already_applied', data: { request: await mustLoadRequest(c, caller.nonprofitId, existing.id) } };
}

// ---------------------------------------------------------------------------------------------
// approve_request (FR-012, FR-021, FR-022, FR-041). plan.md §Approve.
// ---------------------------------------------------------------------------------------------
export async function approve(
  pool: Pool,
  caller: Caller,
  input: { requestId: string; note?: string | undefined },
): Promise<WriteResult<{ request: RequestView; fund: FundBalance }>> {
  return withTransaction(pool, async (c) => {
    const np = caller.nonprofitId;
    const { fundId, amountCents } = await readRequestHead(c, np, input.requestId); // 1
    const lockedFund = await lockFund(c, np, fundId); // 2  LOCK 1
    const status = await lockRequestStatus(c, np, input.requestId); // 3  LOCK 2

    // 4. Already approved (or since paid): no second reservation; a different note is ignored (FR-041).
    if (status === 'approved' || status === 'paid') {
      return {
        outcome: 'already_applied',
        data: { request: await mustLoadRequest(c, np, input.requestId), fund: fundBalance(lockedFund) },
      };
    }
    if (status === 'rejected') throw invalidTransition('approved', status);

    // 5. Conditional reservation; availability is re-checked by the WHERE clause (FR-021, FR-022).
    //    Availability for the error message comes only from the row locked in step 2.
    const reserved = await c
      .query<FundRow>(
        `UPDATE funds SET committed_cents = committed_cents + $3
         WHERE id = $1 AND nonprofit_id = $2 AND allocation_cents - committed_cents - paid_cents >= $3
         RETURNING ${FUND_COLUMNS}`,
        [fundId, np, amountCents],
      )
      .catch((error: unknown) => {
        throw overspendGuard(error, fundId);
      });
    if (reserved.rowCount === 0) {
      const available =
        toSafeCents(lockedFund.allocation_cents) - toSafeCents(lockedFund.committed_cents) - toSafeCents(lockedFund.paid_cents);
      throw new BusinessError(
        'INSUFFICIENT_FUNDS',
        `Fund '${lockedFund.name}' has ${formatUsd(available)} available; request needs ${formatUsd(amountCents)}.`,
        { requestedCents: amountCents, availableCents: available },
      );
    }

    // 6. Transition, guarded on the state we locked.
    const updated = await c.query(
      `UPDATE assistance_requests
       SET status = 'approved', decided_by_staff_id = $3, decided_at = now(), approval_note = $4
       WHERE id = $1 AND nonprofit_id = $2 AND status = 'pending'`,
      [input.requestId, np, caller.staffId, input.note ?? null],
    );
    assertOneRow(updated.rowCount, 'approve transition');

    // 7. History.
    await insertEvent(c, {
      nonprofitId: np,
      requestId: input.requestId,
      action: 'approved',
      from: 'pending',
      to: 'approved',
      amountCents,
      actorStaffId: caller.staffId,
      reasonOrNote: input.note,
    });

    return {
      outcome: 'applied',
      data: { request: await mustLoadRequest(c, np, input.requestId), fund: fundBalance(reserved.rows[0]!) },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// reject_request (FR-011 … FR-014, FR-024, FR-041). plan.md §Reject.
// Locks only the request row: no money moves, so no fund lock is taken and no lock cycle is possible.
// ---------------------------------------------------------------------------------------------
export async function reject(
  pool: Pool,
  caller: Caller,
  input: { requestId: string; reason: string },
): Promise<WriteResult<{ request: RequestView }>> {
  return withTransaction(pool, async (c) => {
    const np = caller.nonprofitId;
    const status = await lockRequestStatus(c, np, input.requestId); // NOT_FOUND if missing or foreign

    // Already rejected: keep the original reason; a different reason on the retry is ignored (FR-041).
    if (status === 'rejected') {
      return { outcome: 'already_applied', data: { request: await mustLoadRequest(c, np, input.requestId) } };
    }
    if (status !== 'pending') throw invalidTransition('rejected', status);

    const updated = await c.query<{ amount_cents: number }>(
      `UPDATE assistance_requests
       SET status = 'rejected', decided_by_staff_id = $3, decided_at = now(), rejection_reason = $4
       WHERE id = $1 AND nonprofit_id = $2 AND status = 'pending'
       RETURNING amount_cents`,
      [input.requestId, np, caller.staffId, input.reason],
    );
    assertOneRow(updated.rowCount, 'reject transition');

    await insertEvent(c, {
      nonprofitId: np,
      requestId: input.requestId,
      action: 'rejected',
      from: 'pending',
      to: 'rejected',
      amountCents: updated.rows[0]!.amount_cents,
      actorStaffId: caller.staffId,
      reasonOrNote: input.reason,
    });

    return { outcome: 'applied', data: { request: await mustLoadRequest(c, np, input.requestId) } };
  });
}

// ---------------------------------------------------------------------------------------------
// record_payment (FR-012, FR-023, FR-028, FR-041). plan.md §Pay. Amount comes from the request.
// ---------------------------------------------------------------------------------------------
export async function pay(
  pool: Pool,
  caller: Caller,
  input: { requestId: string },
): Promise<WriteResult<{ request: RequestView; payment: PaymentView; fund: FundBalance }>> {
  return withTransaction(pool, async (c) => {
    const np = caller.nonprofitId;
    const { fundId, amountCents } = await readRequestHead(c, np, input.requestId); // 1
    const lockedFund = await lockFund(c, np, fundId); // 2  LOCK 1
    const status = await lockRequestStatus(c, np, input.requestId); // 3  LOCK 2

    // 4. Already paid: return the original payment (same payment id), change nothing.
    if (status === 'paid') {
      const request = await mustLoadRequest(c, np, input.requestId);
      if (!request.payment) throw new Error(`Paid request ${input.requestId} has no payment row`);
      return { outcome: 'already_applied', data: { request, payment: request.payment, fund: fundBalance(lockedFund) } };
    }
    if (status !== 'approved') throw invalidTransition('paid', status);

    // 5. The single payment row (payments.request_id UNIQUE is the backstop). status defaults to 'completed'.
    const reference = `SIM-${randomBytes(6).toString('hex').toUpperCase()}`;
    await c.query(
      `INSERT INTO payments (nonprofit_id, request_id, amount_cents, recorded_by_staff_id, reference)
       VALUES ($1, $2, $3, $4, $5)`,
      [np, input.requestId, amountCents, caller.staffId, reference],
    );

    // 6. Move committed → paid. Available is unchanged because both are subtracted (FR-023).
    const moved = await c.query<FundRow>(
      `UPDATE funds SET committed_cents = committed_cents - $3, paid_cents = paid_cents + $3
       WHERE id = $1 AND nonprofit_id = $2 AND committed_cents >= $3
       RETURNING ${FUND_COLUMNS}`,
      [fundId, np, amountCents],
    );
    assertOneRow(moved.rowCount, 'payment fund movement');

    // 7. Transition.
    const updated = await c.query(
      `UPDATE assistance_requests SET status = 'paid' WHERE id = $1 AND nonprofit_id = $2 AND status = 'approved'`,
      [input.requestId, np],
    );
    assertOneRow(updated.rowCount, 'pay transition');

    // 8. History.
    await insertEvent(c, {
      nonprofitId: np,
      requestId: input.requestId,
      action: 'paid',
      from: 'approved',
      to: 'paid',
      amountCents,
      actorStaffId: caller.staffId,
    });

    const request = await mustLoadRequest(c, np, input.requestId);
    return { outcome: 'applied', data: { request, payment: request.payment!, fund: fundBalance(moved.rows[0]!) } };
  });
}
