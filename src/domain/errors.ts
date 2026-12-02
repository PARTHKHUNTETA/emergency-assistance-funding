import type { RequestStatus } from './types.js';

// contracts/mcp-tools.md §1.3
export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'INVALID_TRANSITION',
  'INSUFFICIENT_FUNDS',
  'IDEMPOTENCY_CONFLICT',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface FieldIssue {
  path: string;
  message: string;
}

export interface ErrorExtras {
  fields?: FieldIssue[];
  currentStatus?: RequestStatus;
  requestedCents?: number;
  availableCents?: number;
}

/** An expected business outcome that is reported to the caller as an isError tool result. */
export class BusinessError extends Error {
  readonly code: ErrorCode;
  readonly extras: ErrorExtras;

  constructor(code: ErrorCode, message: string, extras: ErrorExtras = {}) {
    super(message);
    this.name = 'BusinessError';
    this.code = code;
    this.extras = extras;
  }
}

export const unauthenticated = (): BusinessError =>
  new BusinessError('UNAUTHENTICATED', 'No valid staff identity is configured for this server session.');

/** Same message whether the record is missing or belongs to another nonprofit (FR-034). */
export const notFound = (what: string): BusinessError => new BusinessError('NOT_FOUND', `${what} not found.`);
