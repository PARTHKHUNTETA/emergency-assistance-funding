import type { Queryable } from '../db/pool.js';
import { unauthenticated } from '../domain/errors.js';
import { ROLES, type Caller, type Role } from '../domain/types.js';

const STAFF_ID_PATTERN = /^[a-z0-9_]{1,64}$/;

/**
 * Resolves the launch-time fixture identity to a staff record on every call (FR-030, research.md R-10).
 * Missing, malformed or unknown identities fail with UNAUTHENTICATED (FR-031).
 * Identity never comes from tool arguments (FR-033).
 */
export async function resolveCaller(db: Queryable, staffId: string | undefined): Promise<Caller> {
  if (!staffId || !STAFF_ID_PATTERN.test(staffId)) {
    throw unauthenticated();
  }
  const { rows } = await db.query<{ id: string; nonprofit_id: string; role: string; display_name: string }>(
    'SELECT id, nonprofit_id, role, display_name FROM staff WHERE id = $1',
    [staffId],
  );
  const row = rows[0];
  if (!row || !(ROLES as readonly string[]).includes(row.role)) {
    throw unauthenticated();
  }
  return {
    staffId: row.id,
    nonprofitId: row.nonprofit_id,
    role: row.role as Role,
    displayName: row.display_name,
  };
}
