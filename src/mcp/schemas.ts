// Shared Zod schemas: contracts/mcp-tools.md §1.3–§1.5. Constraints mirror data-model.md.
import { z } from 'zod';
import { ERROR_CODES } from '../domain/errors.js';
import { EVENT_ACTIONS, PURPOSES, REQUEST_STATUSES, ROLES } from '../domain/types.js';

// ---------- Input field schemas ----------

export const requestIdSchema = z
  .string({ error: 'Expected a request id string' })
  .regex(/^req_[0-9a-f-]{36}$/, { error: 'Expected a request id like req_<uuid>' });

/** Seeded ids: participants and funds (data-model.md §Identifiers). */
export const seedIdSchema = z
  .string({ error: 'Expected an id string' })
  .regex(/^[a-z0-9_]{1,64}$/, { error: 'Expected an id of lowercase letters, digits and underscores' });

/** data-model.md assistance_requests.amount_cents: integer cents, 1..100,000,000 (A-07). No coercion. */
export const amountCentsSchema = z
  .number({ error: 'Expected an integer number of cents' })
  .int({ error: 'Expected an integer number of cents' })
  .min(1, { error: 'Must be at least 1 cent' })
  .max(100_000_000, { error: 'Must be at most 100000000 cents ($1,000,000.00)' });

/** data-model.md assistance_requests.purpose */
export const purposeSchema = z.enum(PURPOSES, { error: `Expected one of: ${PURPOSES.join(', ')}` });

/** data-model.md assistance_requests.status */
export const statusSchema = z.enum(REQUEST_STATUSES, { error: `Expected one of: ${REQUEST_STATUSES.join(', ')}` });

const trimmedText = (max: number) =>
  z
    .string({ error: 'Expected text' })
    .trim()
    .min(1, { error: 'Must not be empty' })
    .max(max, { error: `Must be at most ${max} characters` });

/** data-model.md assistance_requests.description (1–500 after trimming). */
export const descriptionSchema = trimmedText(500);

/** data-model.md assistance_requests.rejection_reason (required for rejection, FR-013). */
export const reasonSchema = trimmedText(500);

/** data-model.md assistance_requests.approval_note (optional). */
export const noteSchema = trimmedText(500);

/**
 * data-model.md assistance_requests.idempotency_key (1–100). Narrowed here to a safe character set.
 */
export const idempotencyKeySchema = z
  .string({ error: 'Expected text' })
  .min(1, { error: 'Must not be empty' })
  .max(100, { error: 'Must be at most 100 characters' })
  .regex(/^[A-Za-z0-9._:-]+$/, { error: 'May contain only letters, digits and . _ : -' });

// ---------- Output object schemas ----------

export const staffRefSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  role: z.enum(ROLES),
});

/** data-model.md payments.status: the single enum value 'completed'. */
export const paymentSchema = z.object({
  id: z.string(),
  status: z.literal('completed'),
  amountCents: z.number().int(),
  amountUsd: z.string(),
  recordedBy: staffRefSchema,
  recordedAt: z.string(),
  reference: z.string(),
});

export const decisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  by: staffRefSchema,
  at: z.string(),
  reason: z.string().nullable(),
  note: z.string().nullable(),
});

export const requestSchema = z.object({
  id: z.string(),
  status: z.enum(REQUEST_STATUSES),
  participant: z.object({ id: z.string(), displayName: z.string() }),
  fund: z.object({ id: z.string(), name: z.string() }),
  purpose: z.enum(PURPOSES),
  description: z.string(),
  amountCents: z.number().int(),
  amountUsd: z.string(),
  submittedBy: staffRefSchema,
  submittedAt: z.string(),
  decision: decisionSchema.nullable(),
  payment: paymentSchema.nullable(),
});

export const historyEntrySchema = z.object({
  action: z.enum(EVENT_ACTIONS),
  fromStatus: z.enum(REQUEST_STATUSES).nullable(),
  toStatus: z.enum(REQUEST_STATUSES),
  amountCents: z.number().int(),
  actor: staffRefSchema,
  at: z.string(),
  reasonOrNote: z.string().nullable(),
});

export const fundBalanceSchema = z.object({
  id: z.string(),
  name: z.string(),
  allocationCents: z.number().int(),
  committedCents: z.number().int(),
  paidCents: z.number().int(),
  availableCents: z.number().int(),
  allocationUsd: z.string(),
  committedUsd: z.string(),
  paidUsd: z.string(),
  availableUsd: z.string(),
});

export const totalsSchema = z.object({
  allocationCents: z.number().int(),
  committedCents: z.number().int(),
  paidCents: z.number().int(),
  availableCents: z.number().int(),
  allocationUsd: z.string(),
  committedUsd: z.string(),
  paidUsd: z.string(),
  availableUsd: z.string(),
});

// ---------- Result envelope (contracts §1.3) ----------

export const OUTCOMES = ['applied', 'already_applied'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const errorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  fields: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  currentStatus: z.enum(REQUEST_STATUSES).optional(),
  requestedCents: z.number().int().optional(),
  availableCents: z.number().int().optional(),
});

/**
 * Every tool's outputSchema. Success and error results both conform, because the SDK client
 * validates structuredContent even when isError is true (research.md R-03, Finding 1).
 */
export function envelopeSchema<T extends z.ZodType>(data: T) {
  return z.object({
    ok: z.boolean(),
    outcome: z.enum(OUTCOMES).optional(),
    data: data.optional(),
    error: errorSchema.optional(),
  });
}

/** JSON Schema for tools/list, without the $schema key (clients validate with their own draft). */
export function toToolJsonSchema(schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}
