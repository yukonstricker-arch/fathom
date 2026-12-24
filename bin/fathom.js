#!/usr/bin/env node
// Fathom command-line tool.
//
//   fathom                 interactive REPL
//   fathom FILE [ARGS...]  run a program (ARGS are available as `args`)
//   fathom -e CODE         run a snippet
//   fathom --check FILE    check a program for errors without running it
//   fathom --units         list the built-in units

import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import { VERSION, Interpreter, parse, formatError } from '../src/index.js';
import { UnitRegistry } from '../src/units.js';

const WORKER = new URL('../src/cli-worker.js', import.meta.url);
const STACK_MB = 256; // thread stack for programs: deep recursion is fine
const MAX_DEPTH = 100000;

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = paint('31');
const dim = paint('2');
const cyan = paint('36');
const bold = paint('1');

const USAGE = `Fathom ${VERSION} — a lightweight scripting language where numbers know their units.

Usage:
  fathom                   start the interactive REPL
  fathom FILE [ARGS...]    run a program; ARGS are available as the list \`args\`
  fathom -e CODE           run CODE
  fathom --check FILE      report errors in FILE without running it
  fathom --units           list the built-in units
  fathom --version         print the version
  fathom --help            show this help

Example:
  fathom -e 'print(100 km / 1.5 h to mph)'
`;

function startWorker(data, onMessage, onFail) {
  const w = new Worker(WORKER, { workerData: { maxDepth: MAX_DEPTH, ...data }, resourceLimits: { stackSizeMb: STACK_MB } });
  w.on('message', (m) => onMessage(w, m));
  w.on('error', (e) => onFail(w, e));
  return w;
}

function runProgram(source, filename, args) {
  startWorker(
    { mode: 'run', source, filename, args },
    (w, m) => {
      if (m.type === 'out') process.stdout.write(m.text);
      else if (m.type === 'error') process.stderr.write(red(m.text));
      else if (m.type === 'done') process.exitCode = m.code;
    },
    (w, e) => {
      process.stderr.write(red(`fathom: the program crashed: ${e && e.message ? e.message : e}\n`));
      process.exitCode = 1;
    },
  );
}

function readSource(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    process.stderr.write(red(`fathom: can't read '${path}': ${e.code === 'ENOENT' ? 'no such file' : e.message}\n`));
    process.exit(2);
  }
}

function listUnits() {
  const groups = UnitRegistry.builtinsByDimension();
  for (const [dimName, defs] of groups) {
    console.log(bold(dimName));
    const names = defs.map((d) => d.name);
    let line = ' ';
    for (const n of names) {
      if (line.length + n.length + 1 > 78) {
        console.log(line);
        line = ' ';
      }
      line += ' ' + n;
    }
    if (line.trim()) console.log(line);
  }
}

function checkProgram(path) {
  const source = readSource(path);
  const interp = new Interpreter({ out: () => {} });
  try {
    interp.check(source);
    console.log(`${path}: ok`);
  } catch (e) {
    process.stderr.write(red(formatError(e, source, path) + '\n'));
    process.exitCode = 1;
  }
}

function isIncomplete(src) {
  try {
    parse(src);
    return false;
  } catch (e) {
    return e.incomplete === true;
  }
}

const REPL_HELP = `Type Fathom code to run it. Values of expressions are shown.
  Multi-line input continues automatically while a block or bracket is open.
  Ctrl+C interrupts a running program (and resets the session).

Commands:
  :help     this help
  :units    list the built-in units
  :reset    forget all definitions
  :quit     exit (or Ctrl+D)

Try:
  5 km + 300 m
  100 km/h to m/s
  let g = 9.81 m/s^2
  sqrt(2 * 20 m / g)
`;

function repl() {
  const PROMPT = cyan('› ');
  const MORE = cyan('… ');
  console.log(`${bold('Fathom ' + VERSION)} — numbers that know their units.`);
  console.log(dim('Type :help for help, :quit to exit.'));

  let worker = null;
  let busy = false;
  let closing = false;
  let buffer = '';
  let warnedExit = false;
  const queue = [];

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: PROMPT, historySize: 500 });

  const onMessage = (w, m) => {
    if (w !== worker) return; // a worker we already replaced
    if (m.type === 'out') process.stdout.write(m.text);
    else if (m.type === 'error') process.stderr.write(red(m.text));
    else if (m.type === 'result') {
      if (m.echo !== null) console.log(dim(m.echo));
      busy = false;
      next();
    }
  };
  const onFail = (w, e) => {
    if (w !== worker) return;
    process.stderr.write(red(`the session crashed (${e && e.message ? e.message : e}); starting a fresh one\n`));
    worker = spawn();
    busy = false;
    next();
  };
  const spawn = () => startWorker({ mode: 'repl', args: [] }, onMessage, onFail);
  worker = spawn();

  function submit(src) {
    busy = true;
    worker.postMessage({ type: 'eval', source: src });
  }

  function next() {
    if (queue.length) submit(queue.shift());
    else if (closing) worker.terminate();
    else rl.prompt();
  }

  function command(cmd) {
    switch (cmd) {
      case ':help':
      case ':h':
        console.log(REPL_HELP);
        break;
      case ':units':
        listUnits();
        break;
      case ':reset':
        worker.terminate();
        worker = spawn();
        console.log(dim('session reset'));
        break;
      case ':quit':
      case ':q':
      case ':exit':
        rl.close();
        return;
      default:
        console.log(red(`unknown command ${cmd} (try :help)`));
    }
    if (!busy) rl.prompt();
  }

  rl.on('line', (line) => {
    warnedExit = false;
    if (buffer === '' && /^:\w+\s*$/.test(line.trim())) {
      command(line.trim());
      return;
    }
    buffer += (buffer ? '\n' : '') + line;
    if (buffer.trim() !== '' && isIncomplete(buffer)) {
      rl.setPrompt(MORE);
      if (!busy) rl.prompt();
      return;
    }
    const src = buffer;
    buffer = '';
    rl.setPrompt(PROMPT);
    if (src.trim() === '') {
      if (!busy) rl.prompt();
      return;
    }
    if (busy) queue.push(src);
    else submit(src);
  });

  rl.on('SIGINT', () => {
    if (busy) {
      worker.terminate();
      worker = spawn();
      busy = false;
      queue.length = 0;
      console.log(red('\ninterrupted — the session was reset'));
      rl.prompt();
    } else if (buffer || rl.line) {
      buffer = '';
      rl.write(null, { ctrl: true, name: 'u' }); // clear the typed line
      console.log();
      rl.setPrompt(PROMPT);
      rl.prompt();
    } else if (warnedExit) {
      rl.close();
    } else {
      warnedExit = true;
      console.log(dim('\n(press Ctrl+C again or Ctrl+D to exit)'));
      rl.prompt();
    }
  });

  rl.on('close', () => {
    closing = true;
    if (buffer.trim() !== '') {
      queue.push(buffer); // run what was typed (it will report the syntax error)
      buffer = '';
    }
    if (!busy) {
      if (queue.length) next();
      else worker.terminate();
    }
    if (process.stdin.isTTY) console.log();
  });

  rl.prompt();
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function main(argv) {
  const [first, ...rest] = argv;
  if (first === undefined) {
    if (process.stdin.isTTY) repl();
    else runProgram(readStdin(), '<stdin>', []);
    return;
  }
  switch (first) {
    case '-h':
    case '--help':
      process.stdout.write(USAGE);
      return;
    case '-v':
    case '--version':
      console.log(`fathom ${VERSION}`);
      return;
    case '--units':
      listUnits();
      return;
    case '-e':
      if (rest.length === 0) {
        process.stderr.write(red('fathom: -e needs some code to run\n'));
        process.exitCode = 2;
        return;
      }
      runProgram(rest[0], '<-e>', rest.slice(1));
      return;
    case '--check':
      if (rest.length === 0) {
        process.stderr.write(red('fathom: --check needs a file\n'));
        process.exitCode = 2;
        return;
      }
      checkProgram(rest[0]);
      return;
    case '-':
      runProgram(readStdin(), '<stdin>', rest);
      return;
    default:
      if (first.startsWith('-')) {
        process.stderr.write(red(`fathom: unknown option ${first}\n\n`) + USAGE);
        process.exitCode = 2;
        return;
      }
      runProgram(readSource(first), first, rest);
  }
}

main(process.argv.slice(2));
