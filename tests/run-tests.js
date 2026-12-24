// Fathom test runner.
//
// 1. Every tests/cases/*.fathom file is run. Lines of the form `# => text`
//    list the expected output, one output line each, in order. A line
//    `# error: text` means the program must end with an error containing text.
// 2. tests/errors.js lists small programs and the error each must produce.
// 3. tests/api.js checks the JavaScript API (REPL behaviour, formatting...).
// 4. Every examples/*.fathom program must run without error.

import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSource } from '../src/index.js';
import { errorCases } from './errors.js';
import { apiTests } from './api.js';
import { propertyTests } from './props.js';

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;
const failures = [];

function fail(name, detail) {
  failed++;
  failures.push(`✗ ${name}\n${detail}`);
}

// --- 1. doctest cases ---------------------------------------------------------
const caseDir = join(here, 'cases');
for (const file of readdirSync(caseDir).filter((f) => f.endsWith('.fathom')).sort()) {
  const source = readFileSync(join(caseDir, file), 'utf8');
  const expected = [];
  let expectedError = null;
  for (const line of source.split('\n')) {
    const m = line.match(/#\s?=> ?(.*)$/);
    if (m) expected.push(m[1]);
    const e = line.match(/^\s*# error: (.*)$/);
    if (e) expectedError = e[1].trim();
  }
  const r = runSource(source, { filename: file, maxDepth: 3000 });
  const got = r.output.replace(/\n$/, '').split('\n');
  if (r.output === '') got.length = 0;
  let ok = true;
  const problems = [];
  const n = Math.max(expected.length, got.length);
  for (let i = 0; i < n; i++) {
    if (expected[i] !== got[i]) {
      ok = false;
      problems.push(`    line ${i + 1}: expected ${JSON.stringify(expected[i])}\n             got      ${JSON.stringify(got[i])}`);
      if (problems.length > 5) break;
    }
  }
  if (expectedError === null && r.error) {
    ok = false;
    problems.push('    unexpected error:\n' + r.error.replace(/^/gm, '      '));
  }
  if (expectedError !== null && (!r.error || !r.error.includes(expectedError))) {
    ok = false;
    problems.push(`    expected error containing ${JSON.stringify(expectedError)}, got ${r.error ? '\n' + r.error : 'no error'}`);
  }
  if (ok) passed++;
  else fail(`cases/${file}`, problems.join('\n'));
}

// --- 2. error messages --------------------------------------------------------
for (const [source, want] of errorCases) {
  const r = runSource(source, { filename: 'test', maxDepth: 3000, maxSteps: 1e6 });
  const name = `error case: ${JSON.stringify(source).slice(0, 60)}`;
  if (r.exception && !(r.exception.name === 'FathomError')) {
    fail(name, `    internal error: ${r.exception.stack}`);
  } else if (!r.error) {
    fail(name, `    expected an error containing ${JSON.stringify(want)} but the program succeeded (output: ${JSON.stringify(r.output)})`);
  } else if (!r.error.includes(want)) {
    fail(name, `    expected error containing ${JSON.stringify(want)}, got:\n${r.error.replace(/^/gm, '      ')}`);
  } else {
    passed++;
  }
}

// --- 3. API tests -------------------------------------------------------------
for (const [name, fn] of apiTests) {
  try {
    fn();
    passed++;
  } catch (e) {
    fail(`api: ${name}`, `    ${e && e.stack ? e.stack : e}`);
  }
}

// --- 3b. property tests for unit arithmetic ------------------------------------
{
  const { count, failures: pf } = propertyTests();
  if (pf.length) fail(`unit properties (${count} checks)`, pf.map((f) => '    ' + f).join('\n'));
  else passed++;
  console.log(`unit property checks: ${count} random expressions verified against SI`);
}

// --- 3c. code blocks in the documentation ------------------------------------
// Every ```fathom block in README.md and docs/*.md is run and its `# =>`
// comments checked, so the documentation can't drift from the language.
{
  const docFiles = [join(here, '..', 'README.md'), ...readdirSync(join(here, '..', 'docs')).filter((f) => f.endsWith('.md')).map((f) => join(here, '..', 'docs', f))];
  for (const file of docFiles) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const blocks = [...text.matchAll(/```fathom\n([\s\S]*?)```/g)];
    blocks.forEach((m, idx) => {
      const source = m[1];
      const line = text.slice(0, m.index).split('\n').length;
      const expected = [];
      let expectedError = null;
      for (const l of source.split('\n')) {
        const e = l.match(/#\s?=> ?(.*)$/);
        if (e) expected.push(e[1]);
        const er = l.match(/^\s*# error: (.*)$/);
        if (er) expectedError = er[1].trim();
      }
      const r = runSource(source, { filename: 'doc', maxDepth: 3000 });
      const got = r.output === '' ? [] : r.output.replace(/\n$/, '').split('\n');
      const problems = [];
      for (let i = 0; i < Math.max(expected.length, got.length); i++) {
        if (expected[i] !== got[i]) problems.push(`    output line ${i + 1}: expected ${JSON.stringify(expected[i])}, got ${JSON.stringify(got[i])}`);
      }
      if (expectedError === null && r.error) problems.push('    error:\n' + r.error.replace(/^/gm, '      '));
      if (expectedError !== null && (!r.error || !r.error.includes(expectedError))) {
        problems.push(`    expected error ${JSON.stringify(expectedError)}, got ${r.error ? '\n' + r.error : 'none'}`);
      }
      const name = `${file.split('/').slice(-2).join('/')} block ${idx + 1} (line ${line})`;
      if (problems.length) fail(name, problems.join('\n'));
      else passed++;
    });
  }
}

// --- 4. examples --------------------------------------------------------------
const exDir = join(here, '..', 'examples');
for (const file of readdirSync(exDir).filter((f) => f.endsWith('.fathom')).sort()) {
  const source = readFileSync(join(exDir, file), 'utf8');
  const r = runSource(source, { filename: file, maxDepth: 3000 });
  if (r.error) fail(`examples/${file}`, r.error.replace(/^/gm, '    '));
  else passed++;
}

for (const f of failures) console.log(f + '\n');
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
