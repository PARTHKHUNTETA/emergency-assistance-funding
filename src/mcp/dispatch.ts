import type { z } from 'zod';
import { assertAllowed } from '../auth/permissions.js';
import { BusinessError, type ErrorCode, type ErrorExtras, type FieldIssue } from '../domain/errors.js';
import type { Caller } from '../domain/types.js';
import type { Outcome } from './schemas.js';
import type { AnyToolDefinition, ToolDeps } from './tools.js';

export interface DispatchDeps extends ToolDeps {
  /** Resolves the fixture identity to a caller or throws UNAUTHENTICATED (auth/identity.ts). */
  resolveCaller: (staffId: string | undefined) => Promise<Caller>;
}

export interface EnvelopeError extends ErrorExtras {
  code: ErrorCode;
  message: string;
}

export interface Envelope {
  ok: boolean;
  outcome?: Outcome;
  data?: unknown;
  error?: EnvelopeError;
}

export interface DispatchResult {
  envelope: Envelope;
  isError: boolean;
}

/** Zod issues → FR-044 field list. Unknown keys are reported per key as "Unrecognized field". */
export function toFieldIssues(error: z.ZodError): FieldIssue[] {
  const fields: FieldIssue[] = [];
  for (const issue of error.issues) {
    const base = issue.path.map(String);
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        fields.push({ path: [...base, key].join('.'), message: 'Unrecognized field' });
      }
    } else {
      fields.push({ path: base.length ? base.join('.') : '(arguments)', message: issue.message });
    }
  }
  return fields;
}

/**
 * Runs one tool call in the FR-035 order: identity → role → input validation → handler
 * (lookup, state, funds). Every outcome becomes a result envelope (contracts §1.2–§1.3).
 */
export async function dispatch(
  deps: DispatchDeps,
  tool: AnyToolDefinition,
  staffId: string | undefined,
  rawArgs: unknown,
): Promise<DispatchResult> {
  const started = performance.now();
  let caller: Caller | undefined;
  let result: DispatchResult;

  try {
    caller = await deps.resolveCaller(staffId); // 1. identity
    assertAllowed(caller, tool.name); // 2. role
    const parsed = tool.input.safeParse(rawArgs ?? {}); // 3. input validation
    if (!parsed.success) {
      throw new BusinessError('VALIDATION_ERROR', `Invalid arguments for ${tool.name}.`, {
        fields: toFieldIssues(parsed.error),
      });
    }
    const success = await tool.handler(caller, parsed.data, deps); // 4–6 happen inside the handler
    const envelope: Envelope = { ok: true, data: success.data };
    if (success.outcome) envelope.outcome = success.outcome;
    result = { envelope, isError: false };
  } catch (error) {
    if (error instanceof BusinessError) {
      result = { envelope: { ok: false, error: { code: error.code, message: error.message, ...error.extras } }, isError: true };
    } else {
      // Unexpected failure: generic message to the caller, details to stderr only (FR-064).
      deps.log.error('unexpected tool failure', {
        tool: tool.name,
        staffId: caller?.staffId ?? null,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      result = {
        envelope: { ok: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred. No changes were made.' } },
        isError: true,
      };
    }
  }

  deps.log.info('tool call', {
    tool: tool.name,
    staffId: caller?.staffId ?? null,
    outcome: result.envelope.outcome ?? (result.envelope.ok ? 'ok' : undefined),
    code: result.envelope.error?.code,
    durationMs: Math.round(performance.now() - started),
  });
  return result;
}
