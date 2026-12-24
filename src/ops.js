// Fathom — operators. The compiler inlines fast paths for plain numbers and
// calls these general versions for everything else.

import { FathomError } from './errors.js';
import {
  Quantity, qmul, qdiv, qpow, valueIn, siValue, invertUnit, describeValue, dimName,
} from './units.js';
import { typeName, equals } from './values.js';

function err(msg, pos) {
  return new FathomError(msg, pos);
}

function what(x) {
  return describeValue(x) ?? `a ${typeName(x)}`;
}

function mismatch(verb, a, b, pos) {
  if (a instanceof Quantity || b instanceof Quantity) {
    const e = err(`cannot ${verb} ${what(a)} and ${what(b)}`, pos);
    if (typeof a === 'number' || typeof b === 'number') {
      e.withHint('give the plain number a unit too, e.g. 5 m instead of 5');
    } else if (a instanceof Quantity && b instanceof Quantity) {
      e.withHint('quantities must have the same dimension to be ' + (verb === 'compare' ? 'compared' : 'combined this way'));
    }
    return e;
  }
  return err(`cannot ${verb} ${what(a)} and ${what(b)}`, pos);
}

// --- + -------------------------------------------------------------------

export function add(a, b, pos) {
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  if (a instanceof Quantity) {
    if (b instanceof Quantity) {
      if (a.unit.dimKey !== b.unit.dimKey) throw mismatch('add', a, b, pos);
      return new Quantity(a.v + valueIn(b, a.unit), a.unit);
    }
    if (typeof b === 'number' && a.unit.dimensionless) return new Quantity(a.v + b / a.unit.factor, a.unit);
    throw mismatch('add', a, b, pos);
  }
  if (typeof a === 'number' && b instanceof Quantity && b.unit.dimensionless) return a + siValue(b);
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
  if (typeof a === 'string' || typeof b === 'string') {
    throw err(`cannot add ${what(a)} and ${what(b)}`, pos).withHint(
      'use string interpolation like "total: {x}" or str(x) to build strings',
    );
  }
  throw mismatch('add', a, b, pos);
}

// --- - -------------------------------------------------------------------

export function sub(a, b, pos) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (a instanceof Quantity) {
    if (b instanceof Quantity) {
      if (a.unit.dimKey !== b.unit.dimKey) throw mismatch('subtract', a, b, pos);
      return new Quantity(a.v - valueIn(b, a.unit), a.unit);
    }
    if (typeof b === 'number' && a.unit.dimensionless) return new Quantity(a.v - b / a.unit.factor, a.unit);
    throw mismatch('subtract', a, b, pos);
  }
  if (typeof a === 'number' && b instanceof Quantity && b.unit.dimensionless) return a - siValue(b);
  throw mismatch('subtract', a, b, pos);
}

// --- * -------------------------------------------------------------------

export function mul(a, b, pos) {
  const ta = typeof a;
  const tb = typeof b;
  if (ta === 'number' && tb === 'number') return a * b;
  if (a instanceof Quantity) {
    if (tb === 'number') return new Quantity(a.v * b, a.unit);
    if (b instanceof Quantity) return qmul(a, b);
  } else if (ta === 'number' && b instanceof Quantity) {
    return new Quantity(a * b.v, b.unit);
  }
  if (ta === 'string' && tb === 'number') return repeat(a, b, pos);
  if (Array.isArray(a) && tb === 'number') return repeatList(a, b, pos);
  throw err(`cannot multiply ${what(a)} by ${what(b)}`, pos);
}

function checkCount(n, pos) {
  if (!Number.isInteger(n) || n < 0) throw err(`repeat count must be a whole number ≥ 0, got ${n}`, pos);
  if (n > 1e8) throw err(`repeat count ${n} is too large`, pos);
}

function repeat(s, n, pos) {
  checkCount(n, pos);
  if (s.length * n > 1e8) throw err('resulting string would be too large', pos);
  return s.repeat(n);
}

function repeatList(xs, n, pos) {
  checkCount(n, pos);
  if (xs.length * n > 1e8) throw err('resulting list would be too large', pos);
  const out = [];
  for (let i = 0; i < n; i++) for (const x of xs) out.push(x);
  return out;
}

// --- / -------------------------------------------------------------------

export function divZero(pos) {
  return err('division by zero', pos);
}

export function div(a, b, pos) {
  const ta = typeof a;
  const tb = typeof b;
  if (ta === 'number' && tb === 'number') {
    if (b === 0) throw divZero(pos);
    return a / b;
  }
  if (a instanceof Quantity) {
    if (tb === 'number') {
      if (b === 0) throw divZero(pos);
      return new Quantity(a.v / b, a.unit);
    }
    if (b instanceof Quantity) {
      if (b.v === 0) throw divZero(pos);
      return qdiv(a, b);
    }
  } else if (ta === 'number' && b instanceof Quantity) {
    if (b.v === 0) throw divZero(pos);
    return new Quantity(a / b.v, invertUnit(b.unit));
  }
  throw err(`cannot divide ${what(a)} by ${what(b)}`, pos);
}

// --- % (floored modulo: result has the sign of the divisor) ----------------

export function fmod(a, b) {
  const r = a % b;
  return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
}

export function mod(a, b, pos) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (b === 0) throw divZero(pos);
    return fmod(a, b);
  }
  if (a instanceof Quantity && b instanceof Quantity) {
    if (a.unit.dimKey !== b.unit.dimKey) throw mismatch('take the remainder of', a, b, pos);
    const bv = valueIn(b, a.unit);
    if (bv === 0) throw divZero(pos);
    return new Quantity(fmod(a.v, bv), a.unit);
  }
  throw mismatch('take the remainder of', a, b, pos);
}

// --- ^ -------------------------------------------------------------------

export function pow(a, b, pos) {
  if (b instanceof Quantity) {
    if (!b.unit.dimensionless) throw err(`an exponent must be a plain number, not ${what(b)}`, pos);
    b = siValue(b);
  }
  if (typeof b !== 'number') throw err(`an exponent must be a number, not ${what(b)}`, pos);
  if (typeof a === 'number') return a ** b;
  if (a instanceof Quantity) {
    if (a.unit.dimensionless) return siValue(a) ** b;
    return qpow(a, b, pos);
  }
  throw err(`cannot raise ${what(a)} to a power`, pos);
}

// --- unary - -------------------------------------------------------------

export function neg(a, pos) {
  if (typeof a === 'number') return -a;
  if (a instanceof Quantity) return new Quantity(-a.v, a.unit);
  throw err(`cannot negate ${what(a)}`, pos);
}

// --- comparison ----------------------------------------------------------

/** Returns a negative, zero or positive number. Throws on incomparable values. */
export function compare(a, b, pos) {
  const ta = typeof a;
  if (ta === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : a === b ? 0 : NaN;
  if (ta === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (a instanceof Quantity || b instanceof Quantity) {
    let x;
    let y;
    if (a instanceof Quantity && b instanceof Quantity) {
      if (a.unit.dimKey !== b.unit.dimKey) throw mismatch('compare', a, b, pos);
      x = a.v;
      y = valueIn(b, a.unit);
      // agree with ==: 12 inch and 1 ft are equal, so neither is greater
      if (a.unit.str !== b.unit.str && equals(a, b)) return 0;
    } else if (a instanceof Quantity && typeof b === 'number' && a.unit.dimensionless) {
      x = siValue(a);
      y = b;
    } else if (b instanceof Quantity && ta === 'number' && b.unit.dimensionless) {
      x = a;
      y = siValue(b);
    } else {
      throw mismatch('compare', a, b, pos);
    }
    return x < y ? -1 : x > y ? 1 : x === y ? 0 : NaN;
  }
  throw err(`cannot compare ${what(a)} and ${what(b)}`, pos);
}

export function lt(a, b, pos) { return compare(a, b, pos) < 0; }
export function le(a, b, pos) { return compare(a, b, pos) <= 0; }
export function gt(a, b, pos) { return compare(a, b, pos) > 0; }
export function ge(a, b, pos) { return compare(a, b, pos) >= 0; }
export { equals };

// --- unit conversion: `x to unit` ----------------------------------------

export function convert(x, unit, pos) {
  if (x instanceof Quantity) {
    if (x.unit.dimKey !== unit.dimKey) {
      throw err(`cannot convert ${what(x)} to ${dimName(unit.dimKey)} (${unit.str})`, pos);
    }
    if (x.unit === unit) return x;
    return new Quantity(valueIn(x, unit), unit);
  }
  if (typeof x === 'number') {
    if (!unit.dimensionless) {
      throw err(`cannot convert a plain number to ${dimName(unit.dimKey)} (${unit.str})`, pos).withHint(
        `to attach a unit, write it after a number literal (5 ${unit.str}) or multiply: x * 1 ${unit.str}`,
      );
    }
    return new Quantity(x / unit.factor, unit);
  }
  throw err(`cannot convert ${what(x)} to ${unit.str}`, pos);
}
