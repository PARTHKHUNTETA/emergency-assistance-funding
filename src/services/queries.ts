// Read-only queries. Every statement is scoped by the caller's nonprofit (FR-034).
import type { Queryable } from '../db/pool.js';
import { notFound } from '../domain/errors.js';
import { balanceFromCents, formatUsd, fundBalance, toSafeCents, withUsd, type FundBalance, type FundRow } from '../domain/money.js';
import type { Caller, EventAction, Purpose, RequestStatus, Role } from '../domain/types.js';

export interface StaffRef {
  id: string;
  displayName: string;
  role: Role;
}

export interface PaymentView {
  id: string;
  status: 'completed';
  amountCents: number;
  amountUsd: string;
  recordedBy: StaffRef;
  recordedAt: string;
  reference: string;
}

export interface RequestView {
  id: string;
  status: RequestStatus;
  participant: { id: string; displayName: string };
  fund: { id: string; name: string };
  purpose: Purpose;
  description: string;
  amountCents: number;
  amountUsd: string;
  submittedBy: StaffRef;
  submittedAt: string;
  decision: null | {
    decision: 'approved' | 'rejected';
    by: StaffRef;
    at: string;
    reason: string | null;
    note: string | null;
  };
  payment: PaymentView | null;
}

export interface HistoryEntry {
  action: EventAction;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus;
  amountCents: number;
  actor: StaffRef;
  at: string;
  reasonOrNote: string | null;
}

export interface FundingSummary {
  nonprofit: { id: string; name: string };
  funds: FundBalance[];
  totals: ReturnType<typeof withUsd<ReturnType<typeof balanceFromCents>>>;
}

interface RequestRow {
  id: string;
  status: RequestStatus;
  purpose: Purpose;
  description: string;
  amount_cents: number;
  submitted_at: Date;
  decided_at: Date | null;
  rejection_reason: string | null;
  approval_note: string | null;
  participant_id: string;
  participant_name: string;
  fund_id: string;
  fund_name: string;
  sub_id: string;
  sub_name: string;
  sub_role: Role;
  dec_id: string | null;
  dec_name: string | null;
  dec_role: Role | null;
  pay_id: string | null;
  pay_status: 'completed' | null;
  pay_amount: number | null;
  pay_at: Date | null;
  pay_ref: string | null;
  payer_id: string | null;
  payer_name: string | null;
  payer_role: Role | null;
}

/** Base SELECT for the RequestView shape. Callers append conditions that start with `AND`. */
export const REQUEST_SELECT = `
  SELECT r.id, r.status, r.purpose, r.description, r.amount_cents, r.submitted_at, r.decided_at,
         r.rejection_reason, r.approval_note,
         p.id AS participant_id, p.display_name AS participant_name,
         f.id AS fund_id, f.name AS fund_name,
         s.id AS sub_id, s.display_name AS sub_name, s.role AS sub_role,
         d.id AS dec_id, d.display_name AS dec_name, d.role AS dec_role,
         pay.id AS pay_id, pay.status AS pay_status, pay.amount_cents AS pay_amount,
         pay.recorded_at AS pay_at, pay.reference AS pay_ref,
         ps.id AS payer_id, ps.display_name AS payer_name, ps.role AS payer_role
  FROM assistance_requests r
  JOIN participants p ON p.nonprofit_id = r.nonprofit_id AND p.id = r.participant_id
  JOIN funds f        ON f.nonprofit_id = r.nonprofit_id AND f.id = r.fund_id
  JOIN staff s        ON s.nonprofit_id = r.nonprofit_id AND s.id = r.submitted_by_staff_id
  LEFT JOIN staff d   ON d.nonprofit_id = r.nonprofit_id AND d.id = r.decided_by_staff_id
  LEFT JOIN payments pay ON pay.nonprofit_id = r.nonprofit_id AND pay.request_id = r.id
  LEFT JOIN staff ps  ON ps.nonprofit_id = pay.nonprofit_id AND ps.id = pay.recorded_by_staff_id
  WHERE r.nonprofit_id = $1`;

export function mapRequestRow(row: RequestRow): RequestView {
  let decision: RequestView['decision'] = null;
  if (row.status !== 'pending' && row.dec_id && row.dec_name && row.dec_role && row.decided_at) {
    decision = {
      decision: row.status === 'rejected' ? 'rejected' : 'approved',
      by: { id: row.dec_id, displayName: row.dec_name, role: row.dec_role },
      at: row.decided_at.toISOString(),
      reason: row.rejection_reason,
      note: row.approval_note,
    };
  }
  let payment: PaymentView | null = null;
  if (row.pay_id && row.pay_amount !== null && row.pay_at && row.pay_ref && row.payer_id && row.payer_name && row.payer_role) {
    payment = {
      id: row.pay_id,
      status: row.pay_status ?? 'completed',
      amountCents: row.pay_amount,
      amountUsd: formatUsd(row.pay_amount),
      recordedBy: { id: row.payer_id, displayName: row.payer_name, role: row.payer_role },
      recordedAt: row.pay_at.toISOString(),
      reference: row.pay_ref,
    };
  }
  return {
    id: row.id,
    status: row.status,
    participant: { id: row.participant_id, displayName: row.participant_name },
    fund: { id: row.fund_id, name: row.fund_name },
    purpose: row.purpose,
    description: row.description,
    amountCents: row.amount_cents,
    amountUsd: formatUsd(row.amount_cents),
    submittedBy: { id: row.sub_id, displayName: row.sub_name, role: row.sub_role },
    submittedAt: row.submitted_at.toISOString(),
    decision,
    payment,
  };
}

/** Loads a request in the caller's nonprofit, or undefined (also for another nonprofit's id). */
export async function loadRequest(db: Queryable, nonprofitId: string, requestId: string): Promise<RequestView | undefined> {
  const { rows } = await db.query<RequestRow>(`${REQUEST_SELECT} AND r.id = $2`, [nonprofitId, requestId]);
  return rows[0] ? mapRequestRow(rows[0]) : undefined;
}

export async function loadHistory(db: Queryable, nonprofitId: string, requestId: string): Promise<HistoryEntry[]> {
  const { rows } = await db.query<{
    action: EventAction;
    from_status: RequestStatus | null;
    to_status: RequestStatus;
    amount_cents: number;
    occurred_at: Date;
    reason_or_note: string | null;
    actor_id: string;
    actor_name: string;
    actor_role: Role;
  }>(
    `SELECT e.action, e.from_status, e.to_status, e.amount_cents, e.occurred_at, e.reason_or_note,
            s.id AS actor_id, s.display_name AS actor_name, s.role AS actor_role
     FROM request_events e
     JOIN staff s ON s.nonprofit_id = e.nonprofit_id AND s.id = e.actor_staff_id
     WHERE e.nonprofit_id = $1 AND e.request_id = $2
     ORDER BY e.id`,
    [nonprofitId, requestId],
  );
  return rows.map((e) => ({
    action: e.action,
    fromStatus: e.from_status,
    toStatus: e.to_status,
    amountCents: e.amount_cents,
    actor: { id: e.actor_id, displayName: e.actor_name, role: e.actor_role },
    at: e.occurred_at.toISOString(),
    reasonOrNote: e.reason_or_note,
  }));
}

/** get_request (FR-051): the request plus its history in time order (FR-014). */
export async function getRequest(
  db: Queryable,
  caller: Caller,
  requestId: string,
): Promise<{ request: RequestView; history: HistoryEntry[] }> {
  const request = await loadRequest(db, caller.nonprofitId, requestId);
  if (!request) throw notFound('Request');
  const history = await loadHistory(db, caller.nonprofitId, requestId);
  return { request, history };
}

export const FUND_COLUMNS = 'id, name, allocation_cents, committed_cents, paid_cents';

export async function loadFundBalance(db: Queryable, nonprofitId: string, fundId: string): Promise<FundBalance | undefined> {
  const { rows } = await db.query<FundRow>(`SELECT ${FUND_COLUMNS} FROM funds WHERE nonprofit_id = $1 AND id = $2`, [
    nonprofitId,
    fundId,
  ]);
  return rows[0] ? fundBalance(rows[0]) : undefined;
}

/** list_participants (FR-050). */
export async function listParticipants(db: Queryable, caller: Caller): Promise<Array<{ id: string; displayName: string }>> {
  const { rows } = await db.query<{ id: string; display_name: string }>(
    'SELECT id, display_name FROM participants WHERE nonprofit_id = $1 ORDER BY display_name, id',
    [caller.nonprofitId],
  );
  return rows.map((r) => ({ id: r.id, displayName: r.display_name }));
}

/** list_funds (FR-050, FR-020): funds with calculated balances. */
export async function listFunds(db: Queryable, caller: Caller): Promise<FundBalance[]> {
  const { rows } = await db.query<FundRow>(`SELECT ${FUND_COLUMNS} FROM funds WHERE nonprofit_id = $1 ORDER BY name, id`, [
    caller.nonprofitId,
  ]);
  return rows.map(fundBalance);
}

export interface RequestFilters {
  status?: RequestStatus | undefined;
  fundId?: string | undefined;
  participantId?: string | undefined;
}

/**
 * list_requests (FR-052): newest first. Filters only narrow within the caller's nonprofit,
 * so another nonprofit's ids match nothing rather than erroring (contracts §2.5).
 */
export async function listRequests(db: Queryable, caller: Caller, filters: RequestFilters): Promise<RequestView[]> {
  const params: unknown[] = [caller.nonprofitId];
  let where = '';
  if (filters.status !== undefined) {
    params.push(filters.status);
    where += ` AND r.status = $${params.length}`;
  }
  if (filters.fundId !== undefined) {
    params.push(filters.fundId);
    where += ` AND r.fund_id = $${params.length}`;
  }
  if (filters.participantId !== undefined) {
    params.push(filters.participantId);
    where += ` AND r.participant_id = $${params.length}`;
  }
  const { rows } = await db.query<RequestRow>(`${REQUEST_SELECT}${where} ORDER BY r.submitted_at DESC, r.id DESC`, params);
  return rows.map(mapRequestRow);
}

/** get_funding_summary (FR-053): per-fund balances plus totals summed in SQL as bigint. */
export async function getFundingSummary(db: Queryable, caller: Caller, fundId?: string): Promise<FundingSummary> {
  const params: unknown[] = [caller.nonprofitId];
  let filter = '';
  if (fundId !== undefined) {
    params.push(fundId);
    filter = ' AND id = $2';
  }

  const { rows: np } = await db.query<{ id: string; name: string }>('SELECT id, name FROM nonprofits WHERE id = $1', [
    caller.nonprofitId,
  ]);
  const { rows: fundRows } = await db.query<FundRow>(
    `SELECT ${FUND_COLUMNS} FROM funds WHERE nonprofit_id = $1${filter} ORDER BY name, id`,
    params,
  );
  if (fundId !== undefined && fundRows.length === 0) throw notFound('Fund');

  const { rows: totalsRows } = await db.query<{ allocation: string; committed: string; paid: string }>(
    `SELECT COALESCE(SUM(allocation_cents), 0)::bigint AS allocation,
            COALESCE(SUM(committed_cents), 0)::bigint  AS committed,
            COALESCE(SUM(paid_cents), 0)::bigint       AS paid
     FROM funds WHERE nonprofit_id = $1${filter}`,
    params,
  );
  const t = totalsRows[0]!;
  return {
    nonprofit: { id: np[0]!.id, name: np[0]!.name },
    funds: fundRows.map(fundBalance),
    totals: withUsd(balanceFromCents(toSafeCents(t.allocation), toSafeCents(t.committed), toSafeCents(t.paid))),
  };
}
