import { describe, expect, it } from 'vitest';
import { balanceFromCents, formatUsd, fundBalance, toSafeCents } from '../../src/domain/money.js';

describe('formatUsd (FR-025)', () => {
  it.each([
    [0, '0.00'],
    [1, '0.01'],
    [99, '0.99'],
    [30000, '300.00'],
    [970000, '9700.00'],
    [100000000, '1000000.00'],
    [-30000, '-300.00'],
  ])('%i cents → %s', (cents, expected) => {
    expect(formatUsd(cents)).toBe(expected);
  });

  it('rejects non-integers', () => {
    expect(() => formatUsd(300.5)).toThrow(RangeError);
  });
});

describe('toSafeCents (research.md R-07)', () => {
  it('parses pg int8 strings and numbers', () => {
    expect(toSafeCents('970000')).toBe(970000);
    expect(toSafeCents('-1')).toBe(-1);
    expect(toSafeCents(30000)).toBe(30000);
    expect(toSafeCents(30000n)).toBe(30000);
  });

  it('rejects values above 2^53 − 1', () => {
    expect(() => toSafeCents('9007199254740993')).toThrow(RangeError);
    expect(() => toSafeCents(2n ** 60n)).toThrow(RangeError);
  });

  it('rejects non-integer input', () => {
    expect(() => toSafeCents('12.5')).toThrow(TypeError);
    expect(() => toSafeCents('abc')).toThrow(TypeError);
    expect(() => toSafeCents(null)).toThrow(TypeError);
    expect(() => toSafeCents(1.5)).toThrow(RangeError);
  });
});

describe('fund balances (FR-020, FR-023)', () => {
  it('approval of $300 on $10,000 leaves $9,700 available', () => {
    expect(balanceFromCents(1_000_000, 30_000, 0).availableCents).toBe(970_000);
  });

  it('payment moves committed to paid without changing available', () => {
    expect(balanceFromCents(1_000_000, 0, 30_000).availableCents).toBe(970_000);
  });

  it('formats a fund row from pg strings', () => {
    expect(
      fundBalance({ id: 'fund_a1', name: 'Emergency Rent Fund', allocation_cents: '1000000', committed_cents: '0', paid_cents: '30000' }),
    ).toEqual({
      id: 'fund_a1',
      name: 'Emergency Rent Fund',
      allocationCents: 1_000_000,
      committedCents: 0,
      paidCents: 30_000,
      availableCents: 970_000,
      allocationUsd: '10000.00',
      committedUsd: '0.00',
      paidUsd: '300.00',
      availableUsd: '9700.00',
    });
  });
});
