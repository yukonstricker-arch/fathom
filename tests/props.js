// Property tests: random unit arithmetic checked against an independent
// calculation done directly in SI base units.

import { Interpreter } from '../src/index.js';
import { UnitRegistry, Quantity, siValue, dimKeyOf } from '../src/units.js';

let seed = 99;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const num = () => Number((rand() * 100 + 0.5).toPrecision(4));

const names = UnitRegistry.builtinNames();
const defs = names.map((n) => UnitRegistry.builtinDef(n));
const dimensional = defs.filter((d) => d.dimKey !== '');
const byDim = new Map();
for (const d of dimensional) {
  if (!byDim.has(d.dimKey)) byDim.set(d.dimKey, []);
  byDim.get(d.dimKey).push(d);
}
const dimsWithMany = [...byDim.values()].filter((v) => v.length > 1);

function addDims(a, b, sign = 1) {
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = (out[k] || 0) + sign * b[k];
  return out;
}

function close(a, b) {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1e-300);
}

function check(interp, src, expectedSI, expectedDim, failures) {
  let v;
  try {
    v = interp.run(src);
  } catch (e) {
    failures.push(`${src}: threw ${e.message}`);
    return;
  }
  const key = dimKeyOf(expectedDim);
  if (key === '') {
    const got = v instanceof Quantity ? siValue(v) : v;
    if (typeof got !== 'number' || !close(got, expectedSI)) failures.push(`${src}: expected ${expectedSI}, got ${got}`);
    return;
  }
  if (!(v instanceof Quantity)) {
    failures.push(`${src}: expected a quantity, got ${v}`);
    return;
  }
  if (v.unit.dimKey !== key) failures.push(`${src}: expected dimension ${key}, got ${v.unit.dimKey}`);
  else if (!close(siValue(v), expectedSI)) failures.push(`${src}: expected SI ${expectedSI}, got ${siValue(v)} (${v.v} ${v.unit.str})`);
}

export function propertyTests() {
  const failures = [];
  const interp = new Interpreter({ out() {} });
  let count = 0;

  for (let i = 0; i < 1500; i++) {
    // products and quotients of three random units
    const [u1, u2, u3] = [pick(dimensional), pick(dimensional), pick(dimensional)];
    const [a, b, c] = [num(), num(), num()];
    const si = (a * u1.factor * b * u2.factor) / (c * u3.factor);
    const dim = addDims(addDims(u1.dim, u2.dim), u3.dim, -1);
    check(interp, `(${a} ${u1.name}) * (${b} ${u2.name}) / (${c} ${u3.name})`, si, dim, failures);
    count++;

    // addition and conversion within one dimension
    const group = pick(dimsWithMany);
    const [x, y, z] = [pick(group), pick(group), pick(group)];
    check(interp, `${a} ${x.name} + ${b} ${y.name}`, a * x.factor + b * y.factor, x.dim, failures);
    check(interp, `${a} ${x.name} - ${b} ${y.name} to ${z.name}`, a * x.factor - b * y.factor, x.dim, failures);
    count += 2;

    // comparisons agree with SI values
    const lt = a * x.factor < b * y.factor;
    const got = interp.run(`${a} ${x.name} < ${b} ${y.name}`);
    if (got !== lt && !close(a * x.factor, b * y.factor)) failures.push(`${a} ${x.name} < ${b} ${y.name}: expected ${lt}`);
    count++;

    // squares and square roots
    check(interp, `sqrt((${a} ${u1.name}) ^ 2)`, a * u1.factor, u1.dim, failures);
    check(interp, `(${a} ${u1.name} * ${b} ${u2.name}) ^ 2`, (a * u1.factor * b * u2.factor) ** 2, addDims(addDims(u1.dim, u2.dim), addDims(u1.dim, u2.dim)), failures);
    count += 2;

    if (failures.length > 10) break;
  }
  return { count, failures };
}
