// Exact USD cents (FR-025). No floating-point arithmetic anywhere in this module.

/**
 * Converts a database integer (pg returns int8 and SUM() results as strings) to a JS number,
 * throwing unless it is a safe integer (research.md R-07).
 */
export function toSafeCents(value: unknown): number {
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'bigint') {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new RangeError(`Cents value ${value} is outside the safe integer range.`);
    }
    n = Number(value);
  } else if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    n = Number(value);
  } else {
    throw new TypeError(`Expected an integer cents value, got ${JSON.stringify(value)}.`);
  }
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`Cents value ${String(value)} is not a safe integer.`);
  }
  return n;
}

/** 30000 → "300.00", using integer division and remainder only. */
export function formatUsd(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Cents value ${cents} is not a safe integer.`);
  }
  const negative = cents < 0;
  const abs = BigInt(Math.abs(cents));
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Raw fund row as selected from PostgreSQL (bigint columns arrive as strings). */
export interface FundRow {
  id: string;
  name: string;
  allocation_cents: string | number;
  committed_cents: string | number;
  paid_cents: string | number;
}

export interface FundBalance {
  id: string;
  name: string;
  allocationCents: number;
  committedCents: number;
  paidCents: number;
  availableCents: number;
  allocationUsd: string;
  committedUsd: string;
  paidUsd: string;
  availableUsd: string;
}

export interface Totals {
  allocationCents: number;
  committedCents: number;
  paidCents: number;
  availableCents: number;
}

/** available = allocation − committed − paid (FR-020). Available is never stored. */
export function balanceFromCents(allocationCents: number, committedCents: number, paidCents: number): Totals {
  return {
    allocationCents,
    committedCents,
    paidCents,
    availableCents: allocationCents - committedCents - paidCents,
  };
}

export function withUsd<T extends Totals>(t: T): T & {
  allocationUsd: string;
  committedUsd: string;
  paidUsd: string;
  availableUsd: string;
} {
  return {
    ...t,
    allocationUsd: formatUsd(t.allocationCents),
    committedUsd: formatUsd(t.committedCents),
    paidUsd: formatUsd(t.paidCents),
    availableUsd: formatUsd(t.availableCents),
  };
}

export function fundBalance(row: FundRow): FundBalance {
  const totals = balanceFromCents(
    toSafeCents(row.allocation_cents),
    toSafeCents(row.committed_cents),
    toSafeCents(row.paid_cents),
  );
  return { id: row.id, name: row.name, ...withUsd(totals) };
}
