import { BusinessError } from '../domain/errors.js';
import type { Caller, Role } from '../domain/types.js';

export const TOOL_NAMES = [
  'list_participants',
  'list_funds',
  'submit_request',
  'get_request',
  'list_requests',
  'approve_request',
  'reject_request',
  'record_payment',
  'get_funding_summary',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const ALL_ROLES: readonly Role[] = ['case_worker', 'program_manager', 'finance'];

/** Role matrix: contracts/mcp-tools.md §3 (FR-032). The single source of truth for tool permissions. */
export const TOOL_ROLES: Readonly<Record<ToolName, readonly Role[]>> = {
  list_participants: ALL_ROLES,
  list_funds: ALL_ROLES,
  get_request: ALL_ROLES,
  list_requests: ALL_ROLES,
  get_funding_summary: ALL_ROLES,
  submit_request: ['case_worker'],
  approve_request: ['program_manager'],
  reject_request: ['program_manager'],
  record_payment: ['finance'],
};

export function isAllowed(role: Role, tool: ToolName): boolean {
  return TOOL_ROLES[tool].includes(role);
}

export function assertAllowed(caller: Caller, tool: ToolName): void {
  if (!isAllowed(caller.role, tool)) {
    throw new BusinessError('FORBIDDEN', `Role ${caller.role} cannot use ${tool}.`);
  }
}
