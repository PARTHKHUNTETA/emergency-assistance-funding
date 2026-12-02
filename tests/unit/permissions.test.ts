import { describe, expect, it } from 'vitest';
import { assertAllowed, isAllowed, TOOL_NAMES, type ToolName } from '../../src/auth/permissions.js';
import { BusinessError } from '../../src/domain/errors.js';
import type { Caller, Role } from '../../src/domain/types.js';

// contracts/mcp-tools.md §3 (FR-032), written out independently of TOOL_ROLES.
const EXPECTED: Record<ToolName, Record<Role, boolean>> = {
  list_participants: { case_worker: true, program_manager: true, finance: true },
  list_funds: { case_worker: true, program_manager: true, finance: true },
  get_request: { case_worker: true, program_manager: true, finance: true },
  list_requests: { case_worker: true, program_manager: true, finance: true },
  get_funding_summary: { case_worker: true, program_manager: true, finance: true },
  submit_request: { case_worker: true, program_manager: false, finance: false },
  approve_request: { case_worker: false, program_manager: true, finance: false },
  reject_request: { case_worker: false, program_manager: true, finance: false },
  record_payment: { case_worker: false, program_manager: false, finance: true },
};

const caller = (role: Role): Caller => ({ staffId: 'stf_x', nonprofitId: 'np_a', role, displayName: 'X' });

describe('role matrix (FR-032)', () => {
  it('covers exactly the 9 contract tools', () => {
    expect([...TOOL_NAMES].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const tool of TOOL_NAMES) {
    for (const role of ['case_worker', 'program_manager', 'finance'] as const) {
      const allowed = EXPECTED[tool][role];
      it(`${role} ${allowed ? 'may' : 'may not'} use ${tool}`, () => {
        expect(isAllowed(role, tool)).toBe(allowed);
        if (allowed) {
          expect(() => assertAllowed(caller(role), tool)).not.toThrow();
        } else {
          try {
            assertAllowed(caller(role), tool);
            expect.unreachable('should throw FORBIDDEN');
          } catch (error) {
            expect(error).toBeInstanceOf(BusinessError);
            expect((error as BusinessError).code).toBe('FORBIDDEN');
          }
        }
      });
    }
  }
});
