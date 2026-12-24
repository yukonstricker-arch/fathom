// Fuzzer: mutates the example and test programs and checks that Fathom only
// ever fails with a proper FathomError (never an internal JavaScript error).
//
//   node tools/fuzz.js [iterations] [seed]

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSource } from '../src/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const iterations = Number(process.argv[2] ?? 20000);
let seed = Number(process.argv[3] ?? 12345);

function rand() {
  // mulberry32: deterministic so failures can be reproduced
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const seeds = [];
for (const dir of ['examples', 'tests/cases']) {
  for (const f of readdirSync(join(root, dir))) {
    if (f.endsWith('.fathom')) seeds.push(readFileSync(join(root, dir, f), 'utf8'));
  }
}

const SNIPPETS = [
  '{', '}', '(', ')', '[', ']', ',', ':', '.', '..', '..=', '|>', '??', '=', '==', '+', '-', '*', '/', '%', '^',
  'fn', 'fn(x) x', 'let', 'var', 'if', 'else', 'while', 'for', 'in', 'to', 'to km', 'return', 'break', 'continue',
  'try', 'catch', 'unit', 'unit q', 'nil', 'true', 'not', 'and', 'or', '"', '"{', '}"', '\\', '#', '\n', ';',
  '5 km', '1 m/s^2', '0', '-1', '1e309', 'x', 'print', 'len', '2 kg*m', ' m', '/s', '^2', 'µ', '😀', '\t',
  'return 1', 'if true { break }', 'fn f() { return }', '[1, 2][5]', 'sqrt(-1)', '1/0', '{a: 1}.b',
];

function mutate(src) {
  let s = src;
  const n = 1 + Math.floor(rand() * 4);
  for (let k = 0; k < n; k++) {
    const i = Math.floor(rand() * (s.length + 1));
    switch (Math.floor(rand() * 6)) {
      case 0: { // delete a span
        const len = Math.floor(rand() * 8);
        s = s.slice(0, i) + s.slice(i + len);
        break;
      }
      case 1: // insert a snippet
      case 2:
        s = s.slice(0, i) + pick(SNIPPETS) + s.slice(i);
        break;
      case 3: { // duplicate a line
        const lines = s.split('\n');
        const j = Math.floor(rand() * lines.length);
        lines.splice(j, 0, lines[j]);
        s = lines.join('\n');
        break;
      }
      case 4: { // swap two lines
        const lines = s.split('\n');
        const a = Math.floor(rand() * lines.length);
        const b = Math.floor(rand() * lines.length);
        [lines[a], lines[b]] = [lines[b], lines[a]];
        s = lines.join('\n');
        break;
      }
      default: { // replace a character
        s = s.slice(0, i) + String.fromCharCode(32 + Math.floor(rand() * 95)) + s.slice(i + 1);
      }
    }
  }
  return s;
}

function randomProgram() {
  let s = '';
  const n = 1 + Math.floor(rand() * 30);
  for (let i = 0; i < n; i++) s += pick(SNIPPETS) + (rand() < 0.3 ? ' ' : '');
  return s;
}

let internal = 0;
let ok = 0;
let errors = 0;
const started = Date.now();
mkdirSync(join(root, 'tools', 'fuzz-failures'), { recursive: true });
for (let it = 0; it < iterations; it++) {
  const src = rand() < 0.85 ? mutate(pick(seeds)) : randomProgram();
  let r;
  try {
    r = runSource(src, { maxSteps: 20000, maxDepth: 200 });
  } catch (e) {
    r = { exception: e, error: String(e) };
  }
  if (r.exception && r.exception.name !== 'FathomError') {
    internal++;
    const file = join(root, 'tools', 'fuzz-failures', `case-${internal}.fathom`);
    writeFileSync(file, src);
    console.log(`internal error #${internal}: ${r.exception && r.exception.stack ? r.exception.stack.split('\n').slice(0, 4).join('\n') : r.exception}`);
    console.log(`  saved to ${file}`);
    if (internal >= 10) break;
  } else if (r.error) errors++;
  else ok++;
}
const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(`${iterations} programs in ${secs}s: ${ok} ran, ${errors} reported Fathom errors, ${internal} internal errors`);
process.exitCode = internal ? 1 : 0;
