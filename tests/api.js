// Tests of the JavaScript API and REPL behaviour.

import { Interpreter, runSource, formatError } from '../src/index.js';
import { fmtNum } from '../src/values.js';
import { UnitRegistry } from '../src/units.js';

function eq(actual, expected, what = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what} expected ${e}, got ${a}`);
}

function throwsWith(fn, text) {
  try {
    fn();
  } catch (e) {
    if (!String(e.message).includes(text)) throw new Error(`expected error containing ${JSON.stringify(text)}, got ${JSON.stringify(e.message)}`);
    return;
  }
  throw new Error(`expected an error containing ${JSON.stringify(text)}`);
}

function repl() {
  let out = '';
  const i = new Interpreter({ out: (t) => { out += t; } });
  return { i, run: (s) => i.run(s, { repl: true }), out: () => out };
}

export const apiTests = [
  ['run returns the last value', () => {
    const r = runSource('let x = 2\nx * 21');
    eq(r.value, 42);
    eq(r.error, null);
  }],
  ['output is captured', () => {
    eq(runSource('print("a")\nprint(1, 2)').output, 'a\n1 2\n');
  }],
  ['REPL keeps definitions between entries', () => {
    const r = repl();
    r.run('let a = 5');
    r.run('fn twice(x) x * 2');
    eq(r.run('twice(a)'), 10);
  }],
  ['REPL allows redefinition across entries', () => {
    const r = repl();
    r.run('let a = 1');
    r.run('let get_a = fn() a');
    r.run('let a = 2');
    eq(r.run('a'), 2);
    eq(r.run('get_a()'), 1);
  }],
  ['REPL forgets names from a failed entry', () => {
    const r = repl();
    r.run('let ok = 1');
    throwsWith(() => r.run('let bad = 1 / 0'), 'division by zero');
    throwsWith(() => r.run('bad'), "undefined variable 'bad'");
    eq(r.run('ok'), 1);
  }],
  ['REPL keeps names that got a value before the failure', () => {
    const r = repl();
    throwsWith(() => r.run('let first = 1; let second = 1 / 0'), 'division by zero');
    eq(r.run('first'), 1);
    throwsWith(() => r.run('second'), "undefined variable 'second'");
  }],
  ['REPL restores a shadowed name after a failure', () => {
    const r = repl();
    r.run('let v = "old"');
    throwsWith(() => r.run('let v = 1 / 0'), 'division by zero');
    eq(r.run('v'), 'old');
  }],
  ['REPL recovers after a compile error inside a loop', () => {
    const r = repl();
    throwsWith(() => r.run('for i in 0..2 { undefined_thing }'), 'undefined variable');
    throwsWith(() => r.run('break'), "'break' can only be used inside a loop");
  }],
  ['REPL units persist', () => {
    const r = repl();
    r.run('unit widget');
    eq(r.run('str(3 widget * 2)'), '6 widget');
  }],
  ['separate interpreters have separate units', () => {
    const a = new Interpreter({ out() {} });
    const b = new Interpreter({ out() {} });
    a.run('unit coin');
    b.run('unit coin = 2 g');
    eq(a.run('str(2 coin)'), '2 coin');
    eq(b.run('str(2 coin to g)'), '4 g');
  }],
  ['incomplete input is flagged for the REPL', () => {
    for (const src of ['fn f() {', 'let x = [1,', 'print("abc', 'let y = 1 +', 'if x {\n print(1)']) {
      const r = runSource(src);
      if (!r.exception || r.exception.incomplete !== true) throw new Error(`not flagged incomplete: ${src}`);
    }
    const r = runSource('let x = )');
    if (r.exception.incomplete) throw new Error('complete input flagged incomplete');
  }],
  ['call a Fathom function from JS', () => {
    const i = new Interpreter({ out() {} });
    const f = i.run('fn(a, b) a * b');
    eq(i.call(f, 6, 7), 42);
  }],
  ['number formatting', () => {
    eq(fmtNum(3), '3');
    eq(fmtNum(0.1 + 0.2), '0.3');
    eq(fmtNum(1e21), '1e21');
    eq(fmtNum(1.5e-7), '1.5e-7');
    eq(fmtNum(-2.5), '-2.5');
    eq(fmtNum(NaN), 'nan');
    eq(fmtNum(123456789.123), '123456789.123');
  }],
  ['error formatting shows the line and a caret', () => {
    const src = 'let a = 1\nlet b = a + 2 s';
    const r = runSource(src, { filename: 'f.fathom' });
    const lines = r.error.split('\n');
    eq(lines[0], 'error: cannot add a plain number and time (s)');
    eq(lines[1], '  --> f.fathom:2:11');
    eq(lines[3], ' 2 | let b = a + 2 s');
    eq(lines[4], '   |           ^');
  }],
  ['built-in unit names do not collide and all resolve', () => {
    const names = UnitRegistry.builtinNames();
    eq(new Set(names).size, names.length, 'unique names');
    const reg = new UnitRegistry();
    for (const n of names) {
      const r = runSource(`print(str(1 ${n}))`);
      if (r.error) throw new Error(`unit ${n}: ${r.error}`);
    }
    if (reg.lookup('km').factor !== 1000) throw new Error('km factor');
  }],
  ['every built-in unit round-trips through display', () => {
    // displaying a quantity and reading it back gives the same value
    for (const n of UnitRegistry.builtinNames()) {
      const r = runSource(`let q = 2.5 ${n}\nlet s = str(q)\nprint(s)`);
      if (r.error) throw new Error(r.error);
      if (!r.output.includes(' ')) continue; // dimensionless units (deg, percent) print as plain numbers
      const back = runSource(`print(${r.output.trim()} == 2.5 ${n})`);
      if (back.error || back.output.trim() !== 'true') throw new Error(`round trip failed for ${n}: ${r.output} ${back.error ?? back.output}`);
    }
  }],
  ['deep recursion within the limit works', () => {
    const r = runSource('fn d(n) if n == 0 { 0 } else { 1 + d(n - 1) }\nd(1000)', { maxDepth: 3000 });
    eq(r.error, null);
    eq(r.value, 1000);
  }],
  ['the step limit stops runaway programs', () => {
    const r = runSource('var i = 0\nwhile true { i += 1 }', { maxSteps: 1000 });
    if (!r.error.includes('step limit')) throw new Error(r.error);
  }],
  ['runtime state resets after an error inside a jump', () => {
    const i = new Interpreter({ out() {} });
    throwsWith(() => i.run('fn f() { let x = if true { 1 / 0 } else { 2 }\n x }\nf()'), 'division by zero');
    eq(i.run('fn g() { for k in 0..3 { if k == 1 { return k } } }\ng()'), 1);
  }],
  ['formatError handles non-Fathom errors', () => {
    eq(formatError(new Error('boom')), 'internal error: boom');
  }],
];
