// Fathom — built-in functions and constants.

import { FathomError } from './errors.js';
import { Quantity, UnitRegistry, Unit, siValue, dimName } from './units.js';
import { Builtin, Closure, Range, typeName, display, equals, isKey, fmtNum } from './values.js';
import * as ops from './ops.js';
import { callValue, call1 } from './compiler.js';

function fail(msg) {
  return new FathomError(msg, null, 'runtime');
}

function what(x) {
  if (x instanceof Quantity) return `a quantity (${display(x)})`;
  if (x === null) return 'nil';
  return `a ${typeName(x)}`;
}

function need(fname, x, type, n) {
  if (typeName(x) !== type) throw fail(`${fname}() expects a ${type} as argument ${n}, got ${what(x)}`);
  return x;
}

function needInt(fname, x, n) {
  if (typeof x !== 'number' || !Number.isInteger(x)) {
    throw fail(`${fname}() expects a whole number as argument ${n}, got ${display(x, true)}`);
  }
  return x;
}

function needFn(fname, f, n) {
  if (!(f instanceof Closure || f instanceof Builtin)) throw fail(`${fname}() expects a function as argument ${n}, got ${what(f)}`);
  return f;
}

/** A plain number, or a dimensionless quantity (angles, percent) converted to a number. */
function plain(fname, x) {
  if (typeof x === 'number') return x;
  if (x instanceof Quantity) {
    if (x.unit.dimensionless) return siValue(x);
    throw fail(`${fname}() needs a plain number, got ${dimName(x.unit.dimKey)} (${display(x)})`).withHint(
      `use magnitude(x) to drop the unit, or convert first: magnitude(x to ${x.unit.str})`,
    );
  }
  throw fail(`${fname}() needs a number, got ${what(x)}`);
}

/** Values a list-like argument (list, range, string) can produce. */
function items(fname, x) {
  if (Array.isArray(x)) return x;
  if (x instanceof Range) {
    if (x.length > 1e8) throw fail(`${fname}(): range is too large`);
    const out = new Array(x.length);
    for (let i = 0; i < out.length; i++) out[i] = x.start + i;
    return out;
  }
  if (typeof x === 'string') return Array.from(x);
  throw fail(`${fname}() expects a list, got ${what(x)}`);
}

/** Apply fn to the magnitude of a number or quantity, keeping the unit. */
function onValue(x, fname, f) {
  if (typeof x === 'number') return f(x);
  if (x instanceof Quantity) return new Quantity(f(x.v), x.unit);
  throw fail(`${fname}() needs a number, got ${what(x)}`);
}

/** Round half away from zero. Uses 15 significant digits first so 1.005 rounds to 1.01. */
function roundTo(v, digits) {
  if (!Number.isFinite(v)) return v;
  const p = 10 ** digits;
  const scaled = Number((Math.abs(v) * p).toPrecision(15));
  const r = Math.round(scaled) / p;
  return v < 0 ? -r : r;
}

function strChars(s) {
  return Array.from(s);
}

function normIndex(i, len) {
  const k = i < 0 ? i + len : i;
  return Math.max(0, Math.min(len, k));
}

const NUM_RE = /^[+-]?(\d[\d_]*)?(\.\d+)?([eE][+-]?\d+)?$/;

let kelvinUnit = null;
let secondUnit = null;
function unitNamed(name) {
  return new Unit([{ def: UnitRegistry.builtinDef(name), exp: 1 }]);
}
function K() {
  return kelvinUnit ?? (kelvinUnit = unitNamed('K'));
}
function S() {
  return secondUnit ?? (secondUnit = unitNamed('s'));
}

function needKelvin(fname, q) {
  if (!(q instanceof Quantity) || q.unit.dimKey !== 'temperature') {
    throw fail(`${fname}() expects a temperature such as 300 K, got ${what(q)}`);
  }
  return siValue(q);
}

/**
 * Create the global built-ins for one interpreter.
 * @param {{out: (text: string) => void}} ctx
 */
export function makeBuiltins(ctx) {
  const g = new Map();
  const def = (name, min, max, fn) => g.set(name, new Builtin(name, fn, min, max));
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

  // --- output & checks ---
  def('print', 0, Infinity, (args) => {
    ctx.out(args.map((a) => display(a)).join(' ') + '\n');
    return null;
  });
  def('assert', 1, 2, (args) => {
    if (args[0] !== true) {
      if (args[0] !== false) throw fail(`assert() expects true or false, got ${what(args[0])}`);
      throw fail(args.length > 1 ? `assertion failed: ${display(args[1])}` : 'assertion failed');
    }
    return null;
  });
  def('error', 1, 1, (args) => {
    const e = fail(display(args[0]));
    e.value = args[0];
    throw e;
  });

  // --- types ---
  def('type', 1, 1, (args) => typeName(args[0]));
  def('str', 1, 1, (args) => display(args[0]));
  def('num', 1, 1, (args) => {
    const x = args[0];
    if (typeof x === 'number') return x;
    if (typeof x === 'string') {
      const s = x.trim();
      if (s !== '' && s !== '.' && NUM_RE.test(s) && /\d/.test(s)) return Number(s.replace(/_/g, ''));
      throw fail(`num() can't read ${display(x, true)} as a number`);
    }
    if (x instanceof Quantity) throw fail('num() got a quantity; use magnitude(x) to get its number');
    if (typeof x === 'boolean') return x ? 1 : 0;
    throw fail(`num() can't convert ${what(x)} to a number`);
  });
  def('int', 1, 1, (args) => onValue(args[0], 'int', Math.trunc));

  // --- collections ---
  def('len', 1, 1, (args) => {
    const x = args[0];
    if (typeof x === 'string') return /[\uD800-\uDFFF]/.test(x) ? strChars(x).length : x.length;
    if (Array.isArray(x)) return x.length;
    if (x instanceof Map) return x.size;
    if (x instanceof Range) return x.length;
    throw fail(`len() expects a string, list, map or range, got ${what(x)}`);
  });
  def('push', 2, Infinity, (args) => {
    const xs = args[0];
    if (!Array.isArray(xs)) need('push', xs, 'list', 1);
    if (args.length === 2) {
      xs.push(args[1]);
      return xs;
    }
    for (let i = 1; i < args.length; i++) xs.push(args[i]);
    return xs;
  });
  def('pop', 1, 1, (args) => {
    const xs = need('pop', args[0], 'list', 1);
    if (xs.length === 0) throw fail('pop() from an empty list');
    return xs.pop();
  });
  def('insert', 3, 3, (args) => {
    const xs = need('insert', args[0], 'list', 1);
    const i = needInt('insert', args[1], 2);
    const k = i < 0 ? i + xs.length : i;
    if (k < 0 || k > xs.length) throw fail(`insert(): index ${i} is out of range for a list of length ${xs.length}`);
    xs.splice(k, 0, args[2]);
    return xs;
  });
  def('remove', 2, 2, (args) => {
    const [c, k] = args;
    if (Array.isArray(c)) {
      const i = needInt('remove', k, 2);
      const j = i < 0 ? i + c.length : i;
      if (j < 0 || j >= c.length) throw fail(`remove(): index ${i} is out of range for a list of length ${c.length}`);
      return c.splice(j, 1)[0];
    }
    if (c instanceof Map) {
      if (!c.has(k)) throw fail(`remove(): map has no key ${display(k, true)}`);
      const v = c.get(k);
      c.delete(k);
      return v;
    }
    throw fail(`remove() expects a list or map, got ${what(c)}`);
  });
  def('keys', 1, 1, (args) => [...need('keys', args[0], 'map', 1).keys()]);
  def('values', 1, 1, (args) => [...need('values', args[0], 'map', 1).values()]);
  def('has', 2, 2, (args) => need('has', args[0], 'map', 1).has(args[1]));
  def('get', 2, 3, (args) => {
    const [c, k] = args;
    const d = args.length > 2 ? args[2] : null;
    if (c instanceof Map) {
      const v = c.get(k);
      return v === undefined ? d : v;
    }
    if (Array.isArray(c)) {
      if (typeof k !== 'number' || !Number.isInteger(k)) return d;
      const i = k < 0 ? k + c.length : k;
      return i >= 0 && i < c.length ? c[i] : d;
    }
    throw fail(`get() expects a map or list, got ${what(c)}`);
  });
  def('contains', 2, 2, (args) => {
    const [c, x] = args;
    if (typeof c === 'string') {
      if (typeof x !== 'string') throw fail(`contains() on a string needs a string to look for, got ${what(x)}`);
      return c.includes(x);
    }
    if (Array.isArray(c)) return c.some((v) => equals(v, x));
    if (c instanceof Map) return c.has(x);
    if (c instanceof Range) return Number.isInteger(x) && x >= c.start && x < c.end;
    throw fail(`contains() expects a string, list, map or range, got ${what(c)}`);
  });
  def('index_of', 2, 2, (args) => {
    const [c, x] = args;
    if (typeof c === 'string') {
      if (typeof x !== 'string') throw fail(`index_of() on a string needs a string, got ${what(x)}`);
      const i = c.indexOf(x);
      return i < 0 ? null : Array.from(c.slice(0, i)).length;
    }
    const xs = items('index_of', c);
    const i = xs.findIndex((v) => equals(v, x));
    return i < 0 ? null : i;
  });
  def('slice', 2, 3, (args) => {
    const c = args[0];
    const isStr = typeof c === 'string';
    if (!isStr && !Array.isArray(c)) throw fail(`slice() expects a list or string, got ${what(c)}`);
    const seq = isStr ? strChars(c) : c;
    const a = normIndex(needInt('slice', args[1], 2), seq.length);
    const b = args.length > 2 && args[2] !== null ? normIndex(needInt('slice', args[2], 3), seq.length) : seq.length;
    const out = seq.slice(a, Math.max(a, b));
    return isStr ? out.join('') : out;
  });
  def('reverse', 1, 1, (args) => {
    const c = args[0];
    if (typeof c === 'string') return strChars(c).reverse().join('');
    return items('reverse', c).slice().reverse();
  });
  def('list', 1, 1, (args) => {
    const c = args[0];
    if (c instanceof Map) return [...c.keys()];
    return items('list', c).slice();
  });
  def('range', 1, 3, (args, pos) => {
    let start = 0;
    let end;
    let step = 1;
    if (args.length === 1) end = needInt('range', args[0], 1);
    else {
      start = needInt('range', args[0], 1);
      end = needInt('range', args[1], 2);
      if (args.length === 3) step = needInt('range', args[2], 3);
    }
    if (step === 0) throw fail('range() step must not be 0');
    const count = Math.max(0, Math.ceil((end - start) / step));
    if (count > 1e8) throw fail('range() would be too large');
    const out = new Array(count);
    for (let i = 0; i < count; i++) out[i] = start + i * step;
    return out;
  });
  def('zip', 2, 2, (args) => {
    const a = items('zip', args[0]);
    const b = items('zip', args[1]);
    const n = Math.min(a.length, b.length);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = [a[i], b[i]];
    return out;
  });
  def('sort', 1, 2, (args, pos) => {
    const xs = items('sort', args[0]).slice();
    const key = args.length > 1 ? needFn('sort', args[1], 2) : null;
    if (key === null) return xs.sort((a, b) => ops.compare(a, b, pos));
    const keyed = xs.map((x) => [call1(key, x, pos), x]);
    keyed.sort((a, b) => ops.compare(a[0], b[0], pos));
    return keyed.map((p) => p[1]);
  });
  def('join', 1, 2, (args) => {
    const xs = items('join', args[0]);
    const sep = args.length > 1 ? need('join', args[1], 'string', 2) : '';
    return xs.map((x) => display(x)).join(sep);
  });
  def('split', 1, 2, (args) => {
    const s = need('split', args[0], 'string', 1);
    if (args.length < 2 || args[1] === null) {
      const t = s.trim();
      return t === '' ? [] : t.split(/\s+/);
    }
    const sep = need('split', args[1], 'string', 2);
    if (sep === '') return strChars(s);
    return s.split(sep);
  });

  // --- higher-order ---
  def('map', 2, 2, (args, pos) => {
    const xs = items('map', args[0]);
    const f = needFn('map', args[1], 2);
    const out = new Array(xs.length);
    for (let i = 0; i < xs.length; i++) out[i] = call1(f, xs[i], pos);
    return out;
  });
  def('filter', 2, 2, (args, pos) => {
    const xs = items('filter', args[0]);
    const f = needFn('filter', args[1], 2);
    const out = [];
    for (const x of xs) {
      const keep = call1(f, x, pos);
      if (keep === true) out.push(x);
      else if (keep !== false) throw fail(`filter() function must return true or false, got ${what(keep)}`);
    }
    return out;
  });
  def('reduce', 2, 3, (args, pos) => {
    const xs = items('reduce', args[0]);
    const f = needFn('reduce', args[1], 2);
    let i = 0;
    let acc;
    if (args.length > 2) acc = args[2];
    else {
      if (xs.length === 0) throw fail('reduce() of an empty list needs a starting value');
      acc = xs[0];
      i = 1;
    }
    for (; i < xs.length; i++) acc = callValue(f, [acc, xs[i]], pos);
    return acc;
  });
  const truthTest = (fname, polarity) => (args, pos) => {
    const xs = items(fname, args[0]);
    const f = args.length > 1 ? needFn(fname, args[1], 2) : null;
    for (const x of xs) {
      const r = f ? call1(f, x, pos) : x;
      if (r !== true && r !== false) throw fail(`${fname}() needs true/false values, got ${what(r)}`);
      if (r === polarity) return polarity;
    }
    return !polarity;
  };
  def('any', 1, 2, truthTest('any', true));
  def('all', 1, 2, truthTest('all', false));

  // --- numbers & quantities ---
  def('sum', 1, 1, (args, pos) => {
    const xs = items('sum', args[0]);
    if (xs.length === 0) return 0;
    let acc = xs[0];
    if (typeof acc !== 'number' && !(acc instanceof Quantity)) throw fail(`sum() needs numbers, got ${what(acc)}`);
    for (let i = 1; i < xs.length; i++) {
      const x = xs[i];
      acc = typeof acc === 'number' && typeof x === 'number' ? acc + x : ops.add(acc, x, pos);
    }
    return acc;
  });
  const extreme = (fname, sign) => (args, pos) => {
    const xs = args.length === 1 ? items(fname, args[0]) : args;
    if (xs.length === 0) throw fail(`${fname}() of an empty list`);
    let best = xs[0];
    for (let i = 1; i < xs.length; i++) if (ops.compare(xs[i], best, pos) * sign > 0) best = xs[i];
    return best;
  };
  def('min', 1, Infinity, extreme('min', -1));
  def('max', 1, Infinity, extreme('max', 1));
  def('abs', 1, 1, (args) => onValue(args[0], 'abs', Math.abs));
  def('floor', 1, 1, (args) => onValue(args[0], 'floor', Math.floor));
  def('ceil', 1, 1, (args) => onValue(args[0], 'ceil', Math.ceil));
  def('round', 1, 2, (args) => {
    const d = args.length > 1 ? needInt('round', args[1], 2) : 0;
    if (d < 0 || d > 15) throw fail('round() digits must be between 0 and 15');
    return onValue(args[0], 'round', (v) => roundTo(v, d));
  });
  def('fixed', 2, 2, (args) => {
    const d = needInt('fixed', args[1], 2);
    if (d < 0 || d > 20) throw fail('fixed() digits must be between 0 and 20');
    const x = args[0];
    if (typeof x === 'number') return roundTo(x, Math.min(d, 15)).toFixed(d);
    if (x instanceof Quantity) return `${roundTo(x.v, Math.min(d, 15)).toFixed(d)} ${x.unit.str}`;
    throw fail(`fixed() needs a number, got ${what(x)}`);
  });
  def('sqrt', 1, 1, (args, pos) => {
    const x = args[0];
    if (typeof x === 'number') {
      if (x < 0) throw fail(`sqrt() of a negative number (${fmtNum(x)})`);
      return Math.sqrt(x);
    }
    if (x instanceof Quantity) {
      if (x.v < 0) throw fail(`sqrt() of a negative quantity (${display(x)})`);
      return ops.pow(x, 0.5, pos);
    }
    throw fail(`sqrt() needs a number, got ${what(x)}`);
  });
  const math1 = (name, f, check) => def(name, 1, 1, (args) => {
    const x = plain(name, args[0]);
    if (check) check(x);
    return f(x);
  });
  math1('sin', Math.sin);
  math1('cos', Math.cos);
  math1('tan', Math.tan);
  math1('asin', Math.asin, (x) => { if (x < -1 || x > 1) throw fail('asin() needs a value between -1 and 1'); });
  math1('acos', Math.acos, (x) => { if (x < -1 || x > 1) throw fail('acos() needs a value between -1 and 1'); });
  math1('atan', Math.atan);
  math1('exp', Math.exp);
  math1('log10', Math.log10, (x) => { if (x <= 0) throw fail('log10() needs a positive number'); });
  def('log', 1, 2, (args) => {
    const x = plain('log', args[0]);
    if (x <= 0) throw fail('log() needs a positive number');
    if (args.length === 1) return Math.log(x);
    const b = plain('log', args[1]);
    if (b <= 0 || b === 1) throw fail('log() base must be positive and not 1');
    return Math.log(x) / Math.log(b);
  });
  def('atan2', 2, 2, (args) => {
    const [y, x] = args;
    if (y instanceof Quantity || x instanceof Quantity) {
      if (!(y instanceof Quantity && x instanceof Quantity) || y.unit.dimKey !== x.unit.dimKey) {
        throw fail('atan2() needs two plain numbers or two quantities of the same dimension');
      }
      return Math.atan2(siValue(y), siValue(x));
    }
    return Math.atan2(plain('atan2', y), plain('atan2', x));
  });
  def('magnitude', 1, 1, (args) => {
    const x = args[0];
    if (typeof x === 'number') return x;
    if (x instanceof Quantity) return x.v;
    throw fail(`magnitude() needs a number or quantity, got ${what(x)}`);
  });
  def('unit_of', 1, 1, (args) => {
    const x = args[0];
    if (typeof x === 'number') return '';
    if (x instanceof Quantity) return x.unit.str;
    throw fail(`unit_of() needs a number or quantity, got ${what(x)}`);
  });
  def('dim', 1, 1, (args) => {
    const x = args[0];
    if (typeof x === 'number') return 'dimensionless';
    if (x instanceof Quantity) return dimName(x.unit.dimKey);
    throw fail(`dim() needs a number or quantity, got ${what(x)}`);
  });
  def('random', 0, 0, () => Math.random());
  def('random_int', 2, 2, (args) => {
    const lo = needInt('random_int', args[0], 1);
    const hi = needInt('random_int', args[1], 2);
    if (hi < lo) throw fail('random_int(lo, hi) needs lo <= hi');
    return lo + Math.floor(Math.random() * (hi - lo + 1));
  });
  def('clock', 0, 0, () => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return new Quantity((now - startTime) / 1000, S());
  });

  // --- temperatures (offset scales are functions, not units) ---
  def('celsius', 1, 1, (args) => new Quantity(plain('celsius', args[0]) + 273.15, K()));
  def('fahrenheit', 1, 1, (args) => new Quantity((plain('fahrenheit', args[0]) - 32) * 5 / 9 + 273.15, K()));
  def('to_celsius', 1, 1, (args) => Number((needKelvin('to_celsius', args[0]) - 273.15).toPrecision(15)));
  def('to_fahrenheit', 1, 1, (args) => Number(((needKelvin('to_fahrenheit', args[0]) - 273.15) * 9 / 5 + 32).toPrecision(15)));

  // --- strings ---
  const str1 = (name, f) => def(name, 1, 1, (args) => f(need(name, args[0], 'string', 1)));
  str1('upper', (s) => s.toUpperCase());
  str1('lower', (s) => s.toLowerCase());
  str1('trim', (s) => s.trim());
  def('replace', 3, 3, (args) => {
    const s = need('replace', args[0], 'string', 1);
    const a = need('replace', args[1], 'string', 2);
    const b = need('replace', args[2], 'string', 3);
    if (a === '') throw fail("replace() can't replace an empty string");
    return s.split(a).join(b);
  });
  def('starts_with', 2, 2, (args) => need('starts_with', args[0], 'string', 1).startsWith(need('starts_with', args[1], 'string', 2)));
  def('ends_with', 2, 2, (args) => need('ends_with', args[0], 'string', 1).endsWith(need('ends_with', args[1], 'string', 2)));

  // --- constants ---
  g.set('pi', Math.PI);
  g.set('tau', 2 * Math.PI);
  g.set('inf', Infinity);

  return g;
}

/** Names of all built-ins (for docs, highlighting and tests). */
export function builtinNames() {
  return [...makeBuiltins({ out() {} }).keys()];
}

export { isKey };
