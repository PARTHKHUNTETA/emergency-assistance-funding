import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BusinessError, unauthenticated } from '../../src/domain/errors.js';
import type { Caller, Role } from '../../src/domain/types.js';
import { silentLogger } from '../../src/log.js';
import { dispatch, type DispatchDeps } from '../../src/mcp/dispatch.js';
import { envelopeSchema, requestIdSchema } from '../../src/mcp/schemas.js';
import { defineTool, type ToolSuccess } from '../../src/mcp/tools.js';

// Unit-level: no database. Identity is stubbed; the pool is never touched by these stub tools.
const KNOWN: Record<string, Role> = { stf_cw: 'case_worker', stf_pm: 'program_manager', stf_fin: 'finance' };

function deps(): DispatchDeps {
  return {
    pool: undefined as never,
    log: silentLogger,
    resolveCaller: async (staffId) => {
      const role = staffId ? KNOWN[staffId] : undefined;
      if (!role) throw unauthenticated();
      return { staffId: staffId!, nonprofitId: 'np_a', role, displayName: 'Stub' } satisfies Caller;
    },
  };
}

function stubApprove(handler: () => Promise<ToolSuccess<{ done: boolean }>>) {
  return defineTool({
    name: 'approve_request',
    title: 'Stub approve',
    description: 'stub',
    input: z.strictObject({ requestId: requestIdSchema }),
    outputData: z.object({ done: z.boolean() }),
    handler,
  });
}

const VALID_ID = 'req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00';
const ok = stubApprove(async () => ({ outcome: 'applied', data: { done: true } }));

describe('dispatch check order (FR-035)', () => {
  it('unknown identity wins over invalid arguments', async () => {
    const r = await dispatch(deps(), ok, 'stf_nobody', { bogus: 1 });
    expect(r.isError).toBe(true);
    expect(r.envelope.error?.code).toBe('UNAUTHENTICATED');
  });

  it('missing identity → UNAUTHENTICATED', async () => {
    const r = await dispatch(deps(), ok, undefined, { requestId: VALID_ID });
    expect(r.envelope.error?.code).toBe('UNAUTHENTICATED');
  });

  it('wrong role wins over invalid arguments', async () => {
    const r = await dispatch(deps(), ok, 'stf_cw', { requestId: 'nope', role: 'program_manager' });
    expect(r.envelope).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'Role case_worker cannot use approve_request.' } });
  });

  it('invalid arguments → VALIDATION_ERROR naming each field, incl. unknown keys (FR-033, FR-044)', async () => {
    const r = await dispatch(deps(), ok, 'stf_pm', { requestId: 'nope', role: 'program_manager' });
    expect(r.isError).toBe(true);
    expect(r.envelope.error?.code).toBe('VALIDATION_ERROR');
    const paths = r.envelope.error?.fields?.map((f) => f.path).sort();
    expect(paths).toEqual(['requestId', 'role']);
    expect(r.envelope.error?.fields?.find((f) => f.path === 'role')?.message).toBe('Unrecognized field');
  });

  it('missing arguments object is validated, not crashed on', async () => {
    const r = await dispatch(deps(), ok, 'stf_pm', undefined);
    expect(r.envelope.error?.code).toBe('VALIDATION_ERROR');
    expect(r.envelope.error?.fields?.map((f) => f.path)).toEqual(['requestId']);
  });
});

describe('result envelope (contracts §1.3)', () => {
  it('success carries ok, outcome and data', async () => {
    const r = await dispatch(deps(), ok, 'stf_pm', { requestId: VALID_ID });
    expect(r).toEqual({ isError: false, envelope: { ok: true, outcome: 'applied', data: { done: true } } });
  });

  it('business errors keep their code and extras', async () => {
    const tool = stubApprove(async () => {
      throw new BusinessError('INSUFFICIENT_FUNDS', 'Not enough.', { requestedCents: 30000, availableCents: 20000 });
    });
    const r = await dispatch(deps(), tool, 'stf_pm', { requestId: VALID_ID });
    expect(r.envelope).toEqual({
      ok: false,
      error: { code: 'INSUFFICIENT_FUNDS', message: 'Not enough.', requestedCents: 30000, availableCents: 20000 },
    });
  });

  it('unexpected errors become INTERNAL_ERROR without leaking details (FR-064)', async () => {
    const tool = stubApprove(async () => {
      throw new Error('relation "secret_table" does not exist for np_b');
    });
    const r = await dispatch(deps(), tool, 'stf_pm', { requestId: VALID_ID });
    expect(r.isError).toBe(true);
    expect(r.envelope.error?.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(r.envelope)).not.toMatch(/secret_table|np_b/);
  });

  it('success and error envelopes both satisfy the published output schema', async () => {
    const schema = envelopeSchema(z.object({ done: z.boolean() }));
    const good = await dispatch(deps(), ok, 'stf_pm', { requestId: VALID_ID });
    const bad = await dispatch(deps(), ok, 'stf_fin', { requestId: VALID_ID });
    expect(schema.safeParse(good.envelope).success).toBe(true);
    expect(schema.safeParse(bad.envelope).success).toBe(true);
  });
});
