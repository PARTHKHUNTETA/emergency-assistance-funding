// Synthetic fixtures (data-model.md §Seed data). All names are fictional.
import type { Role } from '../src/domain/types.js';

export interface SeedNonprofit { id: string; name: string }
export interface SeedStaff { id: string; nonprofitId: string; displayName: string; role: Role }
export interface SeedParticipant { id: string; nonprofitId: string; displayName: string }
export interface SeedFund { id: string; nonprofitId: string; name: string; allocationCents: number }

export const nonprofits: SeedNonprofit[] = [
  { id: 'np_a', name: 'Community Bridge' },
  { id: 'np_b', name: 'Harbor Relief' },
];

/** Fixture identities: the value passed as EAF_STAFF_ID. */
export const staff: SeedStaff[] = [
  { id: 'stf_a_cw', nonprofitId: 'np_a', displayName: 'Casey Worker', role: 'case_worker' },
  { id: 'stf_a_pm', nonprofitId: 'np_a', displayName: 'Morgan Manager', role: 'program_manager' },
  { id: 'stf_a_fin', nonprofitId: 'np_a', displayName: 'Finley Finance', role: 'finance' },
  { id: 'stf_b_cw', nonprofitId: 'np_b', displayName: 'Robin Caseworker', role: 'case_worker' },
  { id: 'stf_b_pm', nonprofitId: 'np_b', displayName: 'Taylor Director', role: 'program_manager' },
  { id: 'stf_b_fin', nonprofitId: 'np_b', displayName: 'Jamie Ledger', role: 'finance' },
];

export const participants: SeedParticipant[] = [
  { id: 'par_a1', nonprofitId: 'np_a', displayName: 'Jordan Lee' },
  { id: 'par_a2', nonprofitId: 'np_a', displayName: 'Sam Rivera' },
  { id: 'par_a3', nonprofitId: 'np_a', displayName: 'Alex Chen' },
  { id: 'par_b1', nonprofitId: 'np_b', displayName: 'Priya Shah' },
  { id: 'par_b2', nonprofitId: 'np_b', displayName: 'Chris Okafor' },
];

export const funds: SeedFund[] = [
  { id: 'fund_a1', nonprofitId: 'np_a', name: 'Emergency Rent Fund', allocationCents: 1_000_000 }, // $10,000.00
  { id: 'fund_a2', nonprofitId: 'np_a', name: 'Utility Relief Fund', allocationCents: 50_000 }, // $500.00
  { id: 'fund_b1', nonprofitId: 'np_b', name: 'General Assistance Fund', allocationCents: 500_000 }, // $5,000.00
];
