// Repeatable setup/reset (FR-062). Separate from server startup: src/index.ts never calls this.
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { withTransaction } from '../src/db/tx.js';
import { funds, nonprofits, participants, staff } from './seed-data.js';

export interface ResetSummary {
  nonprofits: number;
  staff: number;
  participants: number;
  funds: number;
}

/** Migrates, then truncates every business table and loads the seed in one transaction. */
export async function resetDatabase(pool: Pool): Promise<ResetSummary> {
  await migrate(pool);
  await withTransaction(pool, async (client) => {
    await client.query(
      `TRUNCATE request_events, payments, assistance_requests, funds, participants, staff, nonprofits
       RESTART IDENTITY CASCADE`,
    );
    for (const n of nonprofits) {
      await client.query('INSERT INTO nonprofits (id, name) VALUES ($1, $2)', [n.id, n.name]);
    }
    for (const s of staff) {
      await client.query(
        'INSERT INTO staff (id, nonprofit_id, display_name, role) VALUES ($1, $2, $3, $4)',
        [s.id, s.nonprofitId, s.displayName, s.role],
      );
    }
    for (const p of participants) {
      await client.query('INSERT INTO participants (id, nonprofit_id, display_name) VALUES ($1, $2, $3)', [
        p.id,
        p.nonprofitId,
        p.displayName,
      ]);
    }
    for (const f of funds) {
      await client.query('INSERT INTO funds (id, nonprofit_id, name, allocation_cents) VALUES ($1, $2, $3, $4)', [
        f.id,
        f.nonprofitId,
        f.name,
        f.allocationCents,
      ]);
    }
  });
  return {
    nonprofits: nonprofits.length,
    staff: staff.length,
    participants: participants.length,
    funds: funds.length,
  };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required (see .env.example).');
  const pool = createPool(url, 2);
  try {
    const s = await resetDatabase(pool);
    process.stderr.write(
      `reset complete: ${s.nonprofits} nonprofits, ${s.staff} staff, ${s.participants} participants, ${s.funds} funds\n`,
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`reset failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
