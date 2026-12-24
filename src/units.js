// Fathom — units of measure.
//
// A unit *definition* (UnitDef) is a named unit such as `km` with a factor that
// converts it to SI base units and a dimension vector such as {length: 1}.
//
// A compound *Unit* (e.g. km/h) is an ordered list of atoms [{def, exp}].
// A *Quantity* is a number stored in its own unit (5 km is stored as v=5,
// unit=km, not as 5000 m), so values print the way the programmer wrote them.

import { FathomError } from './errors.js';

/** The fundamental dimensions. Everything else is built from these. */
export const BASE_DIMENSIONS = ['length', 'mass', 'time', 'current', 'temperature', 'amount', 'luminosity', 'data'];

/** Canonical key for a dimension vector, e.g. "length*time^-1". Dimensionless → "". */
export function dimKeyOf(dim) {
  const keys = Object.keys(dim).filter((k) => dim[k] !== 0).sort();
  return keys.map((k) => (dim[k] === 1 ? k : `${k}^${dim[k]}`)).join('*');
}

function cleanDim(dim) {
  const out = {};
  for (const k of Object.keys(dim)) if (dim[k] !== 0) out[k] = dim[k];
  return out;
}

// ---------------------------------------------------------------------------
// Friendly names for common dimensions (used in error messages and dim()).

const NAMED_DIMS = [
  ['dimensionless', {}],
  ['length', { length: 1 }],
  ['mass', { mass: 1 }],
  ['time', { time: 1 }],
  ['current', { current: 1 }],
  ['temperature', { temperature: 1 }],
  ['amount of substance', { amount: 1 }],
  ['luminous intensity', { luminosity: 1 }],
  ['data', { data: 1 }],
  ['area', { length: 2 }],
  ['volume', { length: 3 }],
  ['speed', { length: 1, time: -1 }],
  ['acceleration', { length: 1, time: -2 }],
  ['force', { mass: 1, length: 1, time: -2 }],
  ['energy', { mass: 1, length: 2, time: -2 }],
  ['power', { mass: 1, length: 2, time: -3 }],
  ['pressure', { mass: 1, length: -1, time: -2 }],
  ['frequency', { time: -1 }],
  ['charge', { current: 1, time: 1 }],
  ['voltage', { mass: 1, length: 2, time: -3, current: -1 }],
  ['resistance', { mass: 1, length: 2, time: -3, current: -2 }],
  ['momentum', { mass: 1, length: 1, time: -1 }],
  ['density', { mass: 1, length: -3 }],
  ['data rate', { data: 1, time: -1 }],
  ['flow rate', { length: 3, time: -1 }],
  ['mass flow rate', { mass: 1, time: -1 }],
];
const DIM_NAMES = new Map(NAMED_DIMS.map(([name, dim]) => [dimKeyOf(dim), name]));

/** "speed" for {length:1,time:-1}; otherwise a formula such as "time/length" or "length*time". */
export function dimName(key) {
  const named = DIM_NAMES.get(key);
  if (named !== undefined) return named;
  const pos = [];
  const neg = [];
  for (const part of key.split('*')) {
    const [name, e] = part.split('^');
    const exp = e === undefined ? 1 : Number(e);
    if (exp > 0) pos.push(exp === 1 ? name : `${name}^${exp}`);
    else neg.push(exp === -1 ? name : `${name}^${-exp}`);
  }
  const top = pos.length ? pos.join('*') : '1';
  if (neg.length === 0) return top;
  return `${top}/${neg.length === 1 ? neg[0] : '(' + neg.join('*') + ')'}`;
}

// ---------------------------------------------------------------------------
// Unit definitions.

export class UnitDef {
  constructor(name, factor, dim, base = false) {
    this.name = name;
    this.factor = factor; // multiply by this to get SI base units
    this.dim = cleanDim(dim);
    this.dimKey = dimKeyOf(this.dim);
    this.base = base; // a user-declared new base dimension (`unit apple`)
    // user base units this unit is built from: {dimension: UnitDef}
    this.bases = base ? { [name]: this } : null;
  }
}

const BUILTIN = new Map();

function def(name, factor, dim) {
  if (BUILTIN.has(name)) throw new Error(`duplicate built-in unit '${name}'`);
  BUILTIN.set(name, new UnitDef(name, factor, dim));
}

const SI_PREFIXES = [
  ['p', 1e-12], ['n', 1e-9], ['u', 1e-6], ['µ', 1e-6], ['μ', 1e-6], ['m', 1e-3], ['c', 1e-2],
  ['k', 1e3], ['M', 1e6], ['G', 1e9], ['T', 1e12], ['P', 1e15],
];
const BIG_PREFIXES = [['k', 1e3], ['M', 1e6], ['G', 1e9], ['T', 1e12], ['P', 1e15]];

function defPrefixed(name, factor, dim, prefixes = SI_PREFIXES) {
  def(name, factor, dim);
  for (const [p, f] of prefixes) def(p + name, f * factor, dim);
}

function alias(names, target) {
  const t = BUILTIN.get(target);
  for (const n of names) def(n, t.factor, t.dim);
}

const L = { length: 1 };
const M = { mass: 1 };
const T = { time: 1 };
const NONE = {};
const ENERGY = { mass: 1, length: 2, time: -2 };
const POWER = { mass: 1, length: 2, time: -3 };
const PRESSURE = { mass: 1, length: -1, time: -2 };
const FORCE = { mass: 1, length: 1, time: -2 };
const DATA = { data: 1 };

// SI base units (with prefixes)
defPrefixed('m', 1, L);
defPrefixed('g', 1e-3, M);
defPrefixed('s', 1, T);
defPrefixed('A', 1, { current: 1 });
defPrefixed('K', 1, { temperature: 1 });
defPrefixed('mol', 1, { amount: 1 });
def('cd', 1, { luminosity: 1 });

// SI derived units (with prefixes)
defPrefixed('L', 1e-3, { length: 3 });
defPrefixed('N', 1, FORCE);
defPrefixed('J', 1, ENERGY);
defPrefixed('W', 1, POWER);
defPrefixed('Pa', 1, PRESSURE);
def('hPa', 100, PRESSURE);
defPrefixed('Hz', 1, { time: -1 });
defPrefixed('V', 1, { mass: 1, length: 2, time: -3, current: -1 });
defPrefixed('ohm', 1, { mass: 1, length: 2, time: -3, current: -2 });
defPrefixed('Ω', 1, { mass: 1, length: 2, time: -3, current: -2 }); // U+03A9 GREEK CAPITAL OMEGA
defPrefixed('eV', 1.602176634e-19, ENERGY);
defPrefixed('Wh', 3600, ENERGY);
defPrefixed('cal', 4.184, ENERGY);
defPrefixed('bar', 1e5, PRESSURE);

// Data
defPrefixed('bit', 1, DATA, BIG_PREFIXES);
defPrefixed('B', 8, DATA, BIG_PREFIXES);
defPrefixed('bps', 1, { data: 1, time: -1 }, BIG_PREFIXES);
def('KiB', 8 * 1024, DATA);
def('MiB', 8 * 1024 ** 2, DATA);
def('GiB', 8 * 1024 ** 3, DATA);
def('TiB', 8 * 1024 ** 4, DATA);
alias(['bits'], 'bit');
alias(['byte', 'bytes'], 'B');

// Time
def('min', 60, T);
def('h', 3600, T);
def('day', 86400, T);
def('week', 604800, T);
def('year', 31557600, T); // Julian year: 365.25 days
alias(['sec', 'second', 'seconds'], 's');
alias(['minute', 'minutes'], 'min');
alias(['hr', 'hour', 'hours'], 'h');
alias(['days'], 'day');
alias(['weeks'], 'week');
alias(['yr', 'years'], 'year');

// Length
def('inch', 0.0254, L);
def('ft', 0.3048, L);
def('yd', 0.9144, L);
def('mi', 1609.344, L);
def('nmi', 1852, L);
def('au', 149597870700, L);
def('ly', 9460730472580800, L);
alias(['meter', 'meters', 'metre', 'metres'], 'm');
alias(['kilometer', 'kilometers', 'kilometre', 'kilometres'], 'km');
alias(['centimeter', 'centimeters', 'centimetre', 'centimetres'], 'cm');
alias(['millimeter', 'millimeters', 'millimetre', 'millimetres'], 'mm');
alias(['inches'], 'inch');
alias(['foot', 'feet'], 'ft');
alias(['yard', 'yards'], 'yd');
alias(['mile', 'miles'], 'mi');
alias(['lightyear', 'lightyears'], 'ly');
def('fathom', 1.8288, L); // 6 feet — the depth unit this language is named after
alias(['fathoms'], 'fathom');

// Mass
def('lb', 0.45359237, M);
def('oz', 0.028349523125, M);
def('t', 1000, M);
alias(['gram', 'grams'], 'g');
alias(['kilogram', 'kilograms'], 'kg');
alias(['lbs', 'pound', 'pounds'], 'lb');
alias(['ounce', 'ounces'], 'oz');
alias(['tonne', 'tonnes'], 't');

// Volume
def('gal', 3.785411784e-3, { length: 3 });
def('cup', 2.365882365e-4, { length: 3 });
def('floz', 2.95735295625e-5, { length: 3 });
def('tbsp', 1.478676478125e-5, { length: 3 });
def('tsp', 4.92892159375e-6, { length: 3 });
alias(['liter', 'liters', 'litre', 'litres'], 'L');
alias(['gallon', 'gallons'], 'gal');
alias(['cups'], 'cup');

// Area
def('ha', 1e4, { length: 2 });
def('acre', 4046.8564224, { length: 2 });
alias(['acres'], 'acre');

// Speed
def('mph', 0.44704, { length: 1, time: -1 });
def('kph', 1 / 3.6, { length: 1, time: -1 });
def('kn', 1852 / 3600, { length: 1, time: -1 });
alias(['knot', 'knots'], 'kn');

// Pressure, force, power, frequency
def('atm', 101325, PRESSURE);
def('psi', 6894.757293168361, PRESSURE);
def('mmHg', 133.322387415, PRESSURE);
def('lbf', 4.4482216152605, FORCE);
def('hp', 745.69987158227022, POWER);
def('rpm', 1 / 60, { time: -1 });

// Dimensionless "units" (angles and ratios). Values in these become plain
// numbers (90 deg is the number 1.5707…); use `to deg` to view them again.
def('rad', 1, NONE);
def('deg', Math.PI / 180, NONE);
def('turn', 2 * Math.PI, NONE);
def('percent', 0.01, NONE);
def('ppm', 1e-6, NONE);
alias(['degree', 'degrees'], 'deg');
alias(['turns'], 'turn');

/** Words that look like units people will try, mapped to a helpful hint. */
const UNIT_HINTS = new Map([
  ['C', "Fathom has no offset temperature units. Use K, or celsius(20) / to_celsius(t)."],
  ['F', "Fathom has no offset temperature units. Use K, or fahrenheit(70) / to_fahrenheit(t)."],
  ['degC', "Fathom has no offset temperature units. Use K, or celsius(20) / to_celsius(t)."],
  ['degF', "Fathom has no offset temperature units. Use K, or fahrenheit(70) / to_fahrenheit(t)."],
  ['celsius', "celsius is a function: celsius(20) gives 293.15 K."],
  ['fahrenheit', "fahrenheit is a function: fahrenheit(70) gives a temperature in K."],
  ['in', "inches are written 'inch' ('in' is a keyword)."],
  ['kmh', 'write km/h (or kph).'],
  ['kmph', 'write km/h (or kph).'],
  ['mps', 'write m/s.'],
  ['fps', 'write ft/s.'],
  ['kWH', "did you mean 'kWh'?"],
  ['sqm', 'write m^2.'],
  ['sqft', 'write ft^2.'],
  ['l', "litres are written 'L' (a lowercase l looks like the digit 1)."],
  ['ml', "millilitres are written 'mL'."],
  ['Kb', "write kbit (kilobits) or kB (kilobytes)."],
  ['Mb', "write Mbit (megabits) or MB (megabytes)."],
  ['Gb', "write Gbit (gigabits) or GB (gigabytes)."],
  ['mins', "minutes are written 'min' or 'minutes'."],
  ['hrs', "hours are written 'h', 'hr' or 'hours'."],
  ['secs', "seconds are written 's', 'sec' or 'seconds'."],
]);

// ---------------------------------------------------------------------------
// Registry: built-in units plus the units a program declares with `unit`.

export class UnitRegistry {
  constructor() {
    this.user = new Map();
  }

  lookup(name) {
    return BUILTIN.get(name) ?? this.user.get(name) ?? null;
  }

  has(name) {
    return BUILTIN.has(name) || this.user.has(name);
  }

  /** `unit name = quantity` — factor/dim come from the quantity (`unit` is its Unit, or null). */
  defineDerived(name, factor, dim, unit = null) {
    const d = new UnitDef(name, factor, dim);
    if (unit !== null) {
      for (const a of unit.atoms) if (a.def.bases) d.bases = { ...(d.bases ?? {}), ...a.def.bases };
    }
    this.user.set(name, d);
    return d;
  }

  /** `unit name` — a brand new base dimension. */
  defineBase(name) {
    const d = new UnitDef(name, 1, { [name]: 1 }, true);
    this.user.set(name, d);
    return d;
  }

  isReservedName(name) {
    return BASE_DIMENSIONS.includes(name);
  }

  /** A hint for an unknown unit name, or null. */
  suggest(name) {
    if (UNIT_HINTS.has(name)) return UNIT_HINTS.get(name);
    const all = [...BUILTIN.keys(), ...this.user.keys()];
    const lower = name.toLowerCase();
    const sameCase = all.filter((n) => n.toLowerCase() === lower);
    if (sameCase.length) return `did you mean '${sameCase[0]}'? (unit names are case-sensitive)`;
    let best = null;
    let bestD = Infinity;
    for (const n of all) {
      if (Math.abs(n.length - name.length) > 2) continue;
      const d = editDistance(name, n);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    if (best && bestD <= (name.length <= 3 ? 1 : 2)) return `did you mean '${best}'?`;
    return null;
  }

  static builtinNames() {
    return [...BUILTIN.keys()];
  }

  /** Built-in units grouped by dimension name: Map<dimName, UnitDef[]>. */
  static builtinsByDimension() {
    const groups = new Map();
    for (const d of BUILTIN.values()) {
      const name = dimName(d.dimKey);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(d);
    }
    return groups;
  }

  static builtinDef(name) {
    return BUILTIN.get(name) ?? null;
  }
}

/** Edit distance where swapping two neighbouring letters counts as one edit. */
export function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array(n + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

// ---------------------------------------------------------------------------
// Compound units.

function expStr(e) {
  return e === 1 ? '' : `^${e}`;
}

function formatAtoms(atoms) {
  const pos = atoms.filter((a) => a.exp > 0);
  const neg = atoms.filter((a) => a.exp < 0);
  if (pos.length === 0) return neg.map((a) => a.def.name + `^${a.exp}`).join('*');
  let s = pos.map((a) => a.def.name + expStr(a.exp)).join('*');
  if (neg.length === 1) s += '/' + neg[0].def.name + expStr(-neg[0].exp);
  else if (neg.length > 1) s += '/(' + neg.map((a) => a.def.name + expStr(-a.exp)).join('*') + ')';
  return s;
}

export class Unit {
  /** @param {{def: UnitDef, exp: number}[]} atoms  non-empty, merged, no zero exponents */
  constructor(atoms) {
    this.atoms = atoms;
    let factor = 1;
    const dim = {};
    for (const a of atoms) {
      factor *= a.def.factor ** a.exp;
      for (const k of Object.keys(a.def.dim)) dim[k] = (dim[k] || 0) + a.def.dim[k] * a.exp;
    }
    this.factor = factor;
    this.dim = cleanDim(dim);
    this.dimKey = dimKeyOf(this.dim);
    this.str = formatAtoms(atoms);
    // Per-unit caches of combination results (unit objects are long-lived).
    this.mulCache = null;
    this.divCache = null;
    this.invCache = null;
    this.powCache = null;
  }

  get dimensionless() {
    return this.dimKey === '';
  }
}

/** A number with a unit. Immutable. Dimensionless results are plain numbers instead. */
export class Quantity {
  constructor(v, unit) {
    this.v = v;
    this.unit = unit;
  }
}

/**
 * Combine a list of atoms (possibly with repeats / same-dimension units) into a
 * normalized result. Returns {unit: Unit|null, scale}: the numeric value must
 * be multiplied by `scale`. A null unit means the result is a plain number
 * (scale then already includes the conversion to SI).
 */
export function combineAtoms(list) {
  // 1. merge identical units, keeping first-appearance order
  const merged = [];
  for (const a of list) {
    const m = merged.find((x) => x.def === a.def);
    if (m) m.exp += a.exp;
    else merged.push({ def: a.def, exp: a.exp });
  }
  // 2. merge different units of the same dimension: km*m -> km^2 (converting m into km)
  let scale = 1;
  for (let i = 0; i < merged.length; i++) {
    for (let j = i + 1; j < merged.length; j++) {
      const ai = merged[i];
      const aj = merged[j];
      if (aj.exp !== 0 && ai.def.dimKey === aj.def.dimKey) {
        scale *= (aj.def.factor / ai.def.factor) ** aj.exp;
        ai.exp += aj.exp;
        aj.exp = 0;
      }
    }
  }
  // 3. drop cancelled units
  const atoms = merged.filter((a) => a.exp !== 0);
  if (atoms.length === 0) return { unit: null, scale };
  const unit = new Unit(atoms);
  if (unit.dimensionless) return { unit: null, scale: scale * unit.factor };
  return { unit, scale };
}

/** Build a unit exactly as written (for `to` targets): only identical names merge. */
export function exactUnit(list) {
  const merged = [];
  for (const a of list) {
    const m = merged.find((x) => x.def === a.def);
    if (m) m.exp += a.exp;
    else merged.push({ def: a.def, exp: a.exp });
  }
  const atoms = merged.filter((a) => a.exp !== 0);
  return atoms.length ? new Unit(atoms) : null;
}

/** Wrap a combination result into a value. */
function make(v, res) {
  return res.unit === null ? v * res.scale : new Quantity(v * res.scale, res.unit);
}

export function mulUnits(u1, u2) {
  let cache = u1.mulCache;
  if (cache === null) cache = u1.mulCache = new Map();
  let res = cache.get(u2);
  if (res === undefined) {
    res = combineAtoms([...u1.atoms, ...u2.atoms]);
    cache.set(u2, res);
  }
  return res;
}

export function divUnits(u1, u2) {
  let cache = u1.divCache;
  if (cache === null) cache = u1.divCache = new Map();
  let res = cache.get(u2);
  if (res === undefined) {
    res = combineAtoms([...u1.atoms, ...u2.atoms.map((a) => ({ def: a.def, exp: -a.exp }))]);
    cache.set(u2, res);
  }
  return res;
}

export function invertUnit(u) {
  if (u.invCache === null) u.invCache = new Unit(u.atoms.map((a) => ({ def: a.def, exp: -a.exp })));
  return u.invCache;
}

export function qmul(a, b) {
  return make(a.v * b.v, mulUnits(a.unit, b.unit));
}

export function qdiv(a, b) {
  return make(a.v / b.v, divUnits(a.unit, b.unit));
}

// SI base unit for each built-in dimension, in the conventional display order.
const SI_BASE = [
  ['mass', 'kg'], ['length', 'm'], ['time', 's'], ['current', 'A'], ['temperature', 'K'],
  ['amount', 'mol'], ['luminosity', 'cd'], ['data', 'bit'],
];
const SI_BASE_DEF = new Map(SI_BASE.map(([dimension, unit]) => [dimension, BUILTIN.get(unit)]));
const SI_ORDER = SI_BASE.map(([dimension]) => dimension);

/** The same unit written in SI base units (N*m/kg -> m^2/s^2). All factors are 1. */
function baseAtoms(unit) {
  const dims = Object.keys(unit.dim).sort((a, b) => {
    const ia = SI_ORDER.indexOf(a);
    const ib = SI_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : a > b ? 1 : 0);
  });
  return dims.map((dimension) => {
    let def = SI_BASE_DEF.get(dimension);
    if (def === undefined) {
      for (const a of unit.atoms) if (a.def.bases && a.def.bases[dimension]) def = a.def.bases[dimension];
    }
    return { def, exp: unit.dim[dimension] };
  });
}

function powAtoms(atoms, n) {
  const out = [];
  for (const a of atoms) {
    const e = a.exp * n;
    const r = Math.round(e);
    if (Math.abs(e - r) > 1e-9) return null;
    out.push({ def: a.def, exp: r });
  }
  return out;
}

/** Raise a quantity to a plain-number power. Exponents of units must stay integers. */
export function qpow(q, n, pos) {
  if (n === 0) return 1;
  let cache = q.unit.powCache;
  if (cache === null) cache = q.unit.powCache = new Map();
  let res = cache.get(n);
  if (res === undefined) {
    let atoms = powAtoms(q.unit.atoms, n);
    let toBase = false;
    if (atoms === null) {
      // e.g. sqrt(N*m/kg): try again in SI base units (m^2/s^2 -> m/s)
      const base = baseAtoms(q.unit);
      if (base.every((a) => a.def !== undefined)) atoms = powAtoms(base, n);
      toBase = true;
    }
    if (atoms === null) {
      throw new FathomError(
        `can't raise ${q.unit.str} to the power ${n}: the result would need fractional units`,
        pos,
      );
    }
    res = combineAtoms(atoms);
    res = { unit: res.unit, scale: res.scale, toBase };
    cache.set(n, res);
  }
  const v = res.toBase ? q.v * q.unit.factor : q.v;
  return make(v ** n, res);
}

/** Convert value `b` (a Quantity) into unit `u`'s scale (same dimension assumed). */
export function valueIn(b, u) {
  return b.unit === u || b.unit.str === u.str ? b.v : (b.v * b.unit.factor) / u.factor;
}

/** SI value of a quantity. */
export function siValue(q) {
  return q.v * q.unit.factor;
}

/** Description used in error messages: "speed (km/h)" or "a plain number". */
export function describeValue(x) {
  if (x instanceof Quantity) return `${dimName(x.unit.dimKey)} (${x.unit.str})`;
  if (typeof x === 'number') return 'a plain number';
  return null;
}
