// Enumerations mirror the CHECK constraints in migrations/001_init.sql (data-model.md).

export const ROLES = ['case_worker', 'program_manager', 'finance'] as const;
export type Role = (typeof ROLES)[number];

export const REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'paid'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const PURPOSES = ['rent', 'utilities', 'transportation', 'other'] as const;
export type Purpose = (typeof PURPOSES)[number];

export const EVENT_ACTIONS = ['submitted', 'approved', 'rejected', 'paid'] as const;
export type EventAction = (typeof EVENT_ACTIONS)[number];

export const PAYMENT_STATUSES = ['completed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** The authenticated caller, resolved on the server from the fixture identity (FR-030). */
export interface Caller {
  staffId: string;
  nonprofitId: string;
  role: Role;
  displayName: string;
}
