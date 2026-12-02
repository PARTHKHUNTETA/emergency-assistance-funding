// tasks.md T049 — input schema strictness and boundaries (contracts/mcp-tools.md §1.5, FR-033).
import { describe, expect, it } from 'vitest';
import {
  amountCentsSchema,
  descriptionSchema,
  envelopeSchema,
  idempotencyKeySchema,
  noteSchema,
  reasonSchema,
  requestIdSchema,
  seedIdSchema,
  toToolJsonSchema,
} from '../../src/mcp/schemas.js';
import { tools } from '../../src/mcp/tools.js';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => schema.safeParse(v).success;

describe('field schemas', () => {
  it('amountCents: integer 1..100,000,000 with no coercion', () => {
    for (const v of [1, 30000, 100_000_000]) expect(ok(amountCentsSchema, v), String(v)).toBe(true);
    for (const v of [0, -1, 30000.5, 100_000_001, '30000', null, undefined, Number.NaN, Infinity, 2 ** 53]) {
      expect(ok(amountCentsSchema, v), String(v)).toBe(false);
    }
  });

  it('description and reason are trimmed and must be 1..500 characters', () => {
    expect(descriptionSchema.parse('  hi  ')).toBe('hi');
    expect(ok(descriptionSchema, 'x'.repeat(500))).toBe(true);
    expect(ok(descriptionSchema, ` ${'x'.repeat(500)} `)).toBe(true); // 500 after trimming
    for (const v of ['', '   ', '\n\t', 'x'.repeat(501)]) {
      expect(ok(descriptionSchema, v)).toBe(false);
      expect(ok(reasonSchema, v)).toBe(false);
    }
    expect(ok(noteSchema, '   ')).toBe(false);
  });

  it('idempotencyKey: 1..100 characters from a safe set', () => {
    for (const v of ['k', 'cw-a-2026-12-02-001', 'a.b:c_d-e', 'k'.repeat(100)]) expect(ok(idempotencyKeySchema, v), v).toBe(true);
    for (const v of ['', 'k'.repeat(101), 'has space', 'semi;colon', 'ünïcode']) expect(ok(idempotencyKeySchema, v), v).toBe(false);
  });

  it('ids follow their documented formats', () => {
    expect(ok(requestIdSchema, 'req_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00')).toBe(true);
    for (const v of ['req_123', 'pay_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00', 'REQ_7c1e0b52-6a0f-4a51-9a3e-1d2b5c8e9f00']) {
      expect(ok(requestIdSchema, v), v).toBe(false);
    }
    expect(ok(seedIdSchema, 'fund_a1')).toBe(true);
    for (const v of ['Fund_A1', 'fund a1', '', 'x'.repeat(65)]) expect(ok(seedIdSchema, v), v).toBe(false);
  });
});

describe('registered tool schemas', () => {
  it('every input schema rejects unknown properties', () => {
    for (const t of tools) {
      const r = t.input.safeParse({ __unexpected: true });
      expect(r.success, t.name).toBe(false);
      const json = toToolJsonSchema(t.input, 'input');
      expect(json.type, t.name).toBe('object');
      expect(json.additionalProperties, t.name).toBe(false);
      expect(json.$schema, t.name).toBeUndefined();
    }
  });

  it('every output schema is an object envelope that accepts both success and error shapes', () => {
    for (const t of tools) {
      const env = envelopeSchema(t.outputData);
      expect(toToolJsonSchema(env, 'output').type, t.name).toBe('object');
      expect(env.safeParse({ ok: false, error: { code: 'FORBIDDEN', message: 'no' } }).success, t.name).toBe(true);
    }
  });

  it('submit_request requires participant, fund, purpose, description and amount', () => {
    const submit = tools.find((t) => t.name === 'submit_request')!;
    const json = toToolJsonSchema(submit.input, 'input') as { required: string[] };
    expect([...json.required].sort()).toEqual(['amountCents', 'description', 'fundId', 'participantId', 'purpose']);
  });

  it('record_payment takes no amount (the amount comes from the request)', () => {
    const pay = tools.find((t) => t.name === 'record_payment')!;
    const json = toToolJsonSchema(pay.input, 'input') as { properties: Record<string, unknown> };
    expect(Object.keys(json.properties)).toEqual(['requestId']);
  });

  it('no input schema accepts identity or role fields', () => {
    for (const t of tools) {
      const json = toToolJsonSchema(t.input, 'input') as { properties?: Record<string, unknown> };
      for (const forbidden of ['role', 'staffId', 'nonprofitId', 'status']) {
        if (t.name === 'list_requests' && forbidden === 'status') continue; // a read filter, not a state change
        expect(Object.keys(json.properties ?? {}), `${t.name}.${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});
