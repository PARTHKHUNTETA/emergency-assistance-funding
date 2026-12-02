import type { Pool } from 'pg';
import { z } from 'zod';
import type { ToolName } from '../auth/permissions.js';
import type { Caller } from '../domain/types.js';
import type { Logger } from '../log.js';
import { getFundingSummary, getRequest, listFunds, listParticipants, listRequests } from '../services/queries.js';
import { approve, pay, reject, submit } from '../services/requests.js';
import {
  amountCentsSchema,
  descriptionSchema,
  fundBalanceSchema,
  historyEntrySchema,
  idempotencyKeySchema,
  noteSchema,
  paymentSchema,
  purposeSchema,
  reasonSchema,
  requestIdSchema,
  requestSchema,
  seedIdSchema,
  statusSchema,
  totalsSchema,
  type Outcome,
} from './schemas.js';

export interface ToolDeps {
  pool: Pool;
  log: Logger;
}

export interface ToolSuccess<D> {
  /** Write tools: applied or already_applied. Read tools omit it. */
  outcome?: Outcome;
  data: D;
}

/**
 * A registered MCP tool. Allowed roles live in auth/permissions.ts (TOOL_ROLES), keyed by name,
 * so there is one source of truth for the role matrix.
 */
export interface ToolDefinition<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  name: ToolName;
  title: string;
  description: string;
  /** Strict input schema (FR-033). */
  input: I;
  /** Schema of envelope.data on success. */
  outputData: O;
  handler: (caller: Caller, args: z.output<I>, deps: ToolDeps) => Promise<ToolSuccess<z.output<O>>>;
}

export type AnyToolDefinition = ToolDefinition<z.ZodType, z.ZodType>;

export function defineTool<I extends z.ZodType, O extends z.ZodType>(def: ToolDefinition<I, O>): AnyToolDefinition {
  return def as unknown as AnyToolDefinition;
}

// ---------------------------------------------------------------------------------------------
// Tool definitions: contracts/mcp-tools.md §2. Allowed roles: auth/permissions.ts TOOL_ROLES.
// ---------------------------------------------------------------------------------------------

/** §2.1 list_participants — US6 (FR-050). */
const listParticipantsTool = defineTool({
  name: 'list_participants',
  title: 'List participants',
  description: 'List participants in your nonprofit. Use the returned id as participantId when submitting a request.',
  input: z.strictObject({}),
  outputData: z.object({ participants: z.array(z.object({ id: z.string(), displayName: z.string() })) }),
  handler: async (caller, _args, deps) => ({ data: { participants: await listParticipants(deps.pool, caller) } }),
});

/** §2.2 list_funds — US6 (FR-050, FR-020, FR-053). */
const listFundsTool = defineTool({
  name: 'list_funds',
  title: 'List funds',
  description:
    "List your nonprofit's funds with allocation, committed, paid and available amounts in USD cents. " +
    'Use the returned id as fundId when submitting a request.',
  input: z.strictObject({}),
  outputData: z.object({ funds: z.array(fundBalanceSchema) }),
  handler: async (caller, _args, deps) => ({ data: { funds: await listFunds(deps.pool, caller) } }),
});

/** §2.5 list_requests — US6 (FR-052). */
const listRequestsTool = defineTool({
  name: 'list_requests',
  title: 'List assistance requests',
  description:
    "List your nonprofit's assistance requests, newest first, optionally filtered by status, fund or participant.",
  input: z.strictObject({
    status: statusSchema.optional(),
    fundId: seedIdSchema.optional(),
    participantId: seedIdSchema.optional(),
  }),
  outputData: z.object({ requests: z.array(requestSchema) }),
  handler: async (caller, args, deps) => ({ data: { requests: await listRequests(deps.pool, caller, args) } }),
});

/** §2.3 submit_request — US1 (FR-001 … FR-006, FR-014, FR-042). */
const submitRequest = defineTool({
  name: 'submit_request',
  title: 'Submit assistance request',
  description:
    "Submit an emergency assistance request for an existing participant against one of your nonprofit's funds. " +
    'Amounts are integer USD cents (e.g. 30000 = $300.00). Does not reserve money. ' +
    'Optionally pass idempotencyKey so retries never create duplicates.',
  input: z.strictObject({
    participantId: seedIdSchema,
    fundId: seedIdSchema,
    purpose: purposeSchema,
    description: descriptionSchema,
    amountCents: amountCentsSchema,
    idempotencyKey: idempotencyKeySchema.optional(),
  }),
  outputData: z.object({ request: requestSchema }),
  handler: (caller, args, deps) => submit(deps.pool, caller, args),
});

/** §2.4 get_request — US1 (FR-051, FR-014). */
const getRequestTool = defineTool({
  name: 'get_request',
  title: 'Get assistance request',
  description: 'Get one assistance request with its status, decision, payment and full history.',
  input: z.strictObject({ requestId: requestIdSchema }),
  outputData: z.object({ request: requestSchema, history: z.array(historyEntrySchema) }),
  handler: async (caller, args, deps) => ({ data: await getRequest(deps.pool, caller, args.requestId) }),
});

/** §2.6 approve_request — US1/US2/US4 (FR-012, FR-021, FR-022, FR-041). */
const approveRequest = defineTool({
  name: 'approve_request',
  title: 'Approve assistance request',
  description:
    "Approve a pending request and reserve its full amount from the fund. Fails with INSUFFICIENT_FUNDS if the fund's " +
    'available amount is less than the request amount. Safe to retry: a repeat returns already_applied.',
  input: z.strictObject({ requestId: requestIdSchema, note: noteSchema.optional() }),
  outputData: z.object({ request: requestSchema, fund: fundBalanceSchema }),
  handler: (caller, args, deps) => approve(deps.pool, caller, args),
});

/** §2.7 reject_request — US3 (FR-011 … FR-014, FR-024, FR-041). Reason required (FR-013). */
const rejectRequest = defineTool({
  name: 'reject_request',
  title: 'Reject assistance request',
  description:
    'Reject a pending request. A reason is required. Funding is not changed. Approved or paid requests cannot be ' +
    'rejected. Safe to retry: a repeat returns already_applied and keeps the original reason.',
  input: z.strictObject({ requestId: requestIdSchema, reason: reasonSchema }),
  outputData: z.object({ request: requestSchema }),
  handler: (caller, args, deps) => reject(deps.pool, caller, args),
});

/** §2.8 record_payment — US1/US4 (FR-012, FR-023, FR-028, FR-041). No amount argument. */
const recordPayment = defineTool({
  name: 'record_payment',
  title: 'Record simulated payment',
  description:
    'Record the simulated full payment for an approved request. The amount is taken from the request. Moves the amount ' +
    'from committed to paid exactly once. Safe to retry: a repeat returns already_applied with the existing payment.',
  input: z.strictObject({ requestId: requestIdSchema }),
  outputData: z.object({ request: requestSchema, payment: paymentSchema, fund: fundBalanceSchema }),
  handler: (caller, args, deps) => pay(deps.pool, caller, args),
});

/** §2.9 get_funding_summary — US1/US6 (FR-020, FR-027, FR-053). */
const getFundingSummaryTool = defineTool({
  name: 'get_funding_summary',
  title: 'Get funding summary',
  description:
    "Funding summary for your nonprofit: per-fund allocation, committed, paid and available amounts in USD cents, plus totals. " +
    'Pass fundId to limit it to one fund.',
  input: z.strictObject({ fundId: seedIdSchema.optional() }),
  outputData: z.object({
    nonprofit: z.object({ id: z.string(), name: z.string() }),
    funds: z.array(fundBalanceSchema),
    totals: totalsSchema,
  }),
  handler: async (caller, args, deps) => ({ data: await getFundingSummary(deps.pool, caller, args.fundId) }),
});

/** The tool registry. Each user story registers its tools here (tasks.md T035, T054, T057). */
export const tools: AnyToolDefinition[] = [
  listParticipantsTool,
  listFundsTool,
  submitRequest,
  getRequestTool,
  listRequestsTool,
  approveRequest,
  rejectRequest,
  recordPayment,
  getFundingSummaryTool,
];

export function findTool(registry: readonly AnyToolDefinition[], name: string): AnyToolDefinition | undefined {
  return registry.find((t) => t.name === name);
}
