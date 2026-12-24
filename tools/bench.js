// Benchmarks: node tools/bench.js
// Runs each program a few times and reports the best time.
// If python3 is installed, the equivalent Python program is timed too.

import { execFileSync } from 'node:child_process';
import { Interpreter } from '../src/index.js';

const benches = [
  {
    name: 'fib(27) — recursive calls',
    fathom: `fn fib(n) { if n < 2 { return n }\n fib(n - 1) + fib(n - 2) }\nfib(27)`,
    python: `def fib(n):\n    if n < 2: return n\n    return fib(n-1) + fib(n-2)\nfib(27)`,
  },
  {
    name: 'loop — 5M iterations of arithmetic',
    fathom: `var s = 0\nvar i = 0\nwhile i < 5000000 { s += i * i % 7\n i += 1 }\ns`,
    python: `s = 0\ni = 0\nwhile i < 5000000:\n    s += i * i % 7\n    i += 1`,
  },
  {
    name: 'for-range — 5M iterations',
    fathom: `var s = 0\nfor i in 0..5000000 { s += i }\ns`,
    python: `s = 0\nfor i in range(5000000):\n    s += i`,
  },
  {
    name: 'lists — build, map, filter, sum 1M',
    fathom: `var xs = []\nfor i in 0..1000000 { push(xs, i) }\nxs |> map(fn(x) x * 2) |> filter(fn(x) x % 3 == 0) |> sum`,
    python: `xs = []\nfor i in range(1000000): xs.append(i)\nsum(filter(lambda x: x % 3 == 0, map(lambda x: x * 2, xs)))`,
  },
  {
    name: 'maps — 200k inserts and lookups',
    fathom: `var m = {}\nfor i in 0..200000 { m["k{i % 5000}"] = get(m, "k{i % 5000}", 0) + i }\nlen(m)`,
    python: `m = {}\nfor i in range(200000):\n    k = f"k{i % 5000}"\n    m[k] = m.get(k, 0) + i\nlen(m)`,
  },
  {
    name: 'units — 1M steps of a physics simulation',
    fathom: `var x = 0 m\nvar v = 0 m/s\nlet g = 9.81 m/s^2\nlet dt = 1 ms\nfor i in 0..1000000 { v += g * dt\n x += v * dt }\nx to km`,
    python: null,
  },
];

function timeFathom(src) {
  let best = Infinity;
  for (let k = 0; k < 3; k++) {
    const interp = new Interpreter({ out() {} });
    const t = performance.now();
    interp.run(src);
    best = Math.min(best, performance.now() - t);
  }
  return best;
}

function timePython(src) {
  try {
    const code = `import time\nt=time.perf_counter()\n${src}\nprint((time.perf_counter()-t)*1000)`;
    let best = Infinity;
    for (let k = 0; k < 3; k++) best = Math.min(best, Number(execFileSync('python3', ['-c', code]).toString().trim()));
    return best;
  } catch {
    return null;
  }
}

const rows = [];
for (const b of benches) {
  const f = timeFathom(b.fathom);
  const p = b.python ? timePython(b.python) : null;
  rows.push([b.name, f, p]);
  console.log(`${b.name.padEnd(44)} fathom ${f.toFixed(0).padStart(6)} ms${p !== null ? `   python ${p.toFixed(0).padStart(6)} ms   (${(p / f).toFixed(1)}x)` : ''}`);
}
