// Fathom — runtime value types, formatting and equality.
//
// Representation (chosen for speed — plain numbers stay plain JS numbers):
//   nil      -> null
//   bool     -> true / false
//   number   -> JS number (64-bit float)
//   quantity -> Quantity {v, unit}
//   string   -> JS string
//   list     -> JS Array
//   map      -> JS Map (keys: string | number | bool), insertion ordered
//   range    -> Range
//   function -> Closure (user function) | Builtin (native function)

import { Quantity, siValue } from './units.js';

export class Range {
  constructor(start, end, inclusive) {
    this.start = start;
    this.end = end; // exclusive bound (already adjusted when inclusive)
    this.inclusive = inclusive;
  }

  get length() {
    return Math.max(0, this.end - this.start);
  }
}

export class Closure {
  constructor(info, env) {
    this.info = info; // compiled function info (name, params, body, ...)
    this.env = env;
  }
}

export class Builtin {
  /**
   * @param {string} name
   * @param {(args: any[], pos: any) => any} fn
   * @param {number} min  minimum argument count
   * @param {number} max  maximum argument count (Infinity for variadic)
   */
  constructor(name, fn, min, max = min) {
    this.name = name;
    this.fn = fn;
    this.min = min;
    this.max = max;
  }
}

export function typeName(x) {
  if (x === null) return 'nil';
  switch (typeof x) {
    case 'boolean': return 'bool';
    case 'number': return 'number';
    case 'string': return 'string';
  }
  if (x instanceof Quantity) return 'quantity';
  if (Array.isArray(x)) return 'list';
  if (x instanceof Map) return 'map';
  if (x instanceof Range) return 'range';
  if (x instanceof Closure || x instanceof Builtin) return 'function';
  return 'unknown';
}

/** Format a number: integers as-is, floats with 15 significant digits (hides 0.1+0.2 noise). */
export function fmtNum(n) {
  if (Number.isInteger(n)) return Math.abs(n) < 1e21 ? String(n) : String(n).replace('e+', 'e');
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Number.isNaN(n)) return 'nan';
  return String(Number(n.toPrecision(15))).replace('e+', 'e');
}

export function fmtQuantity(q) {
  return `${fmtNum(q.v)} ${q.unit.str}`;
}

const IDENT_RE = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;

function quoteString(s) {
  let out = '"';
  for (const ch of s) {
    switch (ch) {
      case '"': out += '\\"'; break;
      case '\\': out += '\\\\'; break;
      case '\n': out += '\\n'; break;
      case '\t': out += '\\t'; break;
      case '\r': out += '\\r'; break;
      case '{': out += '\\{'; break;
      case '}': out += '\\}'; break;
      default: out += ch;
    }
  }
  return out + '"';
}

function fmtKey(k) {
  if (typeof k === 'string') return IDENT_RE.test(k) ? k : quoteString(k);
  return display(k, true);
}

/**
 * Convert a value to text. At the top level strings are shown raw (print("hi")
 * prints hi); inside collections they are quoted.
 */
export function display(x, nested = false, seen = null) {
  if (x === null) return 'nil';
  switch (typeof x) {
    case 'boolean': return x ? 'true' : 'false';
    case 'number': return fmtNum(x);
    case 'string': return nested ? quoteString(x) : x;
  }
  if (x instanceof Quantity) return fmtQuantity(x);
  if (x instanceof Range) return `${x.start}..${x.inclusive ? '=' + (x.end - 1) : x.end}`;
  if (x instanceof Closure) return x.info.anonymous ? '<fn>' : `<fn ${x.info.name}>`;
  if (x instanceof Builtin) return `<builtin ${x.name}>`;
  if (Array.isArray(x) || x instanceof Map) {
    if (seen === null) seen = new Set();
    if (seen.has(x)) return Array.isArray(x) ? '[...]' : '{...}';
    seen.add(x);
    let s;
    if (Array.isArray(x)) {
      s = '[' + x.map((v) => display(v, true, seen)).join(', ') + ']';
    } else {
      const parts = [];
      for (const [k, v] of x) parts.push(`${fmtKey(k)}: ${display(v, true, seen)}`);
      s = '{' + parts.join(', ') + '}';
    }
    seen.delete(x);
    return s;
  }
  return String(x);
}

/** Relative tolerance used when comparing quantities expressed in different units. */
const QTY_EPS = 1e-12;

function nearlyEqual(a, b) {
  if (a === b) return true;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= QTY_EPS * scale;
}

/** Structural equality (==). Never throws. */
export function equals(a, b) {
  if (a === b) return true;
  if (a === null || b === null) return false;
  const ta = typeof a;
  if (ta === 'number' || ta === 'string' || ta === 'boolean') {
    if (ta === 'number' && b instanceof Quantity && b.unit.dimensionless) return nearlyEqual(a, siValue(b));
    return false;
  }
  if (a instanceof Quantity) {
    if (b instanceof Quantity) {
      if (a.unit.dimKey !== b.unit.dimKey) return false;
      if (a.unit.str === b.unit.str) return a.v === b.v;
      return nearlyEqual(siValue(a), siValue(b));
    }
    if (typeof b === 'number' && a.unit.dimensionless) return nearlyEqual(siValue(a), b);
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equals(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !equals(v, b.get(k))) return false;
    }
    return true;
  }
  if (a instanceof Range) {
    return b instanceof Range && a.start === b.start && a.end === b.end;
  }
  return false;
}

/** Is `k` allowed as a map key? */
export function isKey(k) {
  const t = typeof k;
  return t === 'string' || t === 'boolean' || (t === 'number' && !Number.isNaN(k));
}
