import { expect } from 'vitest';
import { getTestPool } from './db.js';
import { dispatchAs } from './dispatch.js';

export const CW = 'stf_a_cw';
export const PM = 'stf_a_pm';
export const FIN = 'stf_a_fin';

export interface FundCents {
  allocationCents: number;
  committedCents: number;
  paidCents: number;
  availableCents: number;
}

export const cents = (allocationCents: number, committedCents: number, paidCents: number, availableCents: number): FundCents => ({
  allocationCents,
  committedCents,
  paidCents,
  availableCents,
});

/** Submits a request as the NP-A case worker and returns its id. */
export async function submitAs(
  amountCents: number,
  fundId = 'fund_a1',
  extra: Record<string, unknown> = {},
  staffId = CW,
): Promise<string> {
  const r = await dispatchAs(staffId, 'submit_request', {
    participantId: 'par_a1',
    fundId,
    purpose: 'utilities',
    description: `Test request ${amountCents}`,
    amountCents,
    ...extra,
  });
  expect(r.isError, JSON.stringify(r.envelope)).toBe(false);
  return (r.envelope.data as { request: { id: string } }).request.id;
}

/** Reads a fund's cents straight from the database (independent of the tools under test). */
export async function fundCents(fundId: string): Promise<FundCents> {
  const { rows } = await getTestPool().query<{ a: string; c: string; p: string }>(
    'SELECT allocation_cents a, committed_cents c, paid_cents p FROM funds WHERE id = $1',
    [fundId],
  );
  const a = Number(rows[0]!.a);
  const c = Number(rows[0]!.c);
  const p = Number(rows[0]!.p);
  return cents(a, c, p, a - c - p);
}

export async function requestStatus(id: string): Promise<string> {
  const { rows } = await getTestPool().query<{ status: string }>('SELECT status FROM assistance_requests WHERE id = $1', [id]);
  return rows[0]!.status;
}

export async function eventCount(requestId: string, action?: string): Promise<number> {
  const { rows } = await getTestPool().query<{ n: string }>(
    `SELECT count(*) n FROM request_events WHERE request_id = $1 ${action ? 'AND action = $2' : ''}`,
    action ? [requestId, action] : [requestId],
  );
  return Number(rows[0]!.n);
}
