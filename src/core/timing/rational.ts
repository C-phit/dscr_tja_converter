export interface Rational {
  readonly numerator: number;
  readonly denominator: number;
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0 ? 1 : x;
}

export function lcm(a: number, b: number): number {
  const x = Math.abs(Math.trunc(a));
  const y = Math.abs(Math.trunc(b));
  if (x === 0 || y === 0) return 0;
  return (x / gcd(x, y)) * y;
}

export function rational(numerator: number, denominator = 1): Rational {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) {
    throw new RangeError(
      `Rational requires safe integers, got ${numerator}/${denominator}`,
    );
  }
  if (denominator === 0) {
    throw new RangeError('Rational denominator cannot be zero');
  }
  if (numerator === 0) {
    return { numerator: 0, denominator: 1 };
  }
  const sign = denominator < 0 ? -1 : 1;
  const n = numerator * sign;
  const d = denominator * sign;
  const g = gcd(n, d);
  return {
    numerator: n / g,
    denominator: d / g,
  };
}

export const ZERO: Rational = { numerator: 0, denominator: 1 };
export const ONE: Rational = { numerator: 1, denominator: 1 };

export function addRational(a: Rational, b: Rational): Rational {
  const g = gcd(a.denominator, b.denominator);
  const num =
    a.numerator * (b.denominator / g) + b.numerator * (a.denominator / g);
  const den = (a.denominator / g) * b.denominator;
  return rational(num, den);
}

export function subRational(a: Rational, b: Rational): Rational {
  const g = gcd(a.denominator, b.denominator);
  const num =
    a.numerator * (b.denominator / g) - b.numerator * (a.denominator / g);
  const den = (a.denominator / g) * b.denominator;
  return rational(num, den);
}

export function mulRational(a: Rational, b: Rational): Rational {
  const g1 = gcd(a.numerator, b.denominator);
  const g2 = gcd(b.numerator, a.denominator);
  const num = (a.numerator / g1) * (b.numerator / g2);
  const den = (a.denominator / g2) * (b.denominator / g1);
  return rational(num, den);
}

export function divRational(a: Rational, b: Rational): Rational {
  if (b.numerator === 0) {
    throw new RangeError('Division by zero in Rational');
  }
  return mulRational(a, { numerator: b.denominator, denominator: b.numerator });
}

export function compareRational(a: Rational, b: Rational): -1 | 0 | 1 {
  const lhs = a.numerator * b.denominator;
  const rhs = b.numerator * a.denominator;
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

export function equalsRational(a: Rational, b: Rational): boolean {
  return a.numerator * b.denominator === b.numerator * a.denominator;
}

export function ceilDivRational(a: Rational, b: Rational): number {
  if (b.numerator <= 0) {
    throw new RangeError('Divisor must be positive in ceilDivRational');
  }
  const q = divRational(a, b);
  if (q.numerator <= 0) return 0;
  return Math.ceil(q.numerator / q.denominator);
}

export function rationalToNumber(r: Rational): number {
  return r.numerator / r.denominator;
}

export function formatRational(r: Rational): string {
  return r.denominator === 1 ? `${r.numerator}` : `${r.numerator}/${r.denominator}`;
}
