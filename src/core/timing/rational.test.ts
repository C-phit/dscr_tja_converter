import { describe, expect, it } from 'vitest';
import {
  ONE,
  ZERO,
  addRational,
  ceilDivRational,
  compareRational,
  divRational,
  equalsRational,
  formatRational,
  gcd,
  lcm,
  mulRational,
  rational,
  rationalToNumber,
  subRational,
} from './rational';

describe('Rational arithmetic', () => {
  it('reduces fractions and normalizes sign', () => {
    expect(rational(2, 4)).toEqual({ numerator: 1, denominator: 2 });
    expect(rational(-3, -6)).toEqual({ numerator: 1, denominator: 2 });
    expect(rational(3, -6)).toEqual({ numerator: -1, denominator: 2 });
    expect(rational(0, 7)).toEqual(ZERO);
    expect(() => rational(1, 0)).toThrow();
  });

  it('performs exact add, sub, mul, div without floating-point drift', () => {
    // 1/3 + 1/3 + 1/3 === 1
    const third = rational(1, 3);
    expect(addRational(addRational(third, third), third)).toEqual(ONE);

    expect(subRational(rational(7, 8), rational(1, 4))).toEqual(rational(5, 8));
    expect(mulRational(rational(3, 4), rational(2, 9))).toEqual(rational(1, 6));
    expect(divRational(rational(3, 4), rational(3, 8))).toEqual(rational(2, 1));
    expect(() => divRational(ONE, ZERO)).toThrow();
  });

  it('compares, formats, and computes ceilDiv, gcd, lcm', () => {
    expect(compareRational(rational(1, 3), rational(1, 2))).toBe(-1);
    expect(compareRational(rational(2, 4), rational(1, 2))).toBe(0);
    expect(compareRational(rational(3, 4), rational(1, 2))).toBe(1);
    expect(equalsRational(rational(2, 6), rational(1, 3))).toBe(true);

    expect(ceilDivRational(rational(3, 4), ONE)).toBe(1);
    expect(ceilDivRational(ONE, ONE)).toBe(1);
    expect(ceilDivRational(rational(5, 4), ONE)).toBe(2);
    expect(ceilDivRational(rational(2, 1), ONE)).toBe(2);

    expect(gcd(12, 18)).toBe(6);
    expect(lcm(12, 18)).toBe(36);
    expect(formatRational(rational(3, 4))).toBe('3/4');
    expect(formatRational(rational(4, 2))).toBe('2');
    expect(rationalToNumber(rational(1, 4))).toBe(0.25);
  });
});
