// Fathom — public API.
//
//   import { Interpreter } from './src/index.js';
//   const fathom = new Interpreter({ out: (text) => process.stdout.write(text) });
//   fathom.run('print(5 km to mi)');

import { FathomError, formatError } from './errors.js';
import { parse } from './parser.js';
import { Compiler, resetRuntime, asFathomError, callValue } from './compiler.js';
import { UnitRegistry } from './units.js';
import { makeBuiltins } from './builtins.js';
import { display } from './values.js';

export const VERSION = '1.0.0';

export class Interpreter {
  /**
   * @param {object} [options]
   * @param {(text: string) => void} [options.out]  where print() writes
   * @param {number} [options.maxDepth]  maximum call depth (default 5000)
   * @param {number} [options.maxSteps]  optional budget of loop iterations + calls
   */
  constructor(options = {}) {
    this.options = options;
    this.out = options.out ?? ((text) => process.stdout.write(text));
    this.units = new UnitRegistry();
    this.globals = makeBuiltins({ out: (text) => this.out(text) });
    this.globals.set('args', (options.args ?? []).map(String)); // command-line arguments
    this.compiler = new Compiler(this.units, this.globals);
    this.env = [null]; // top-level environment; grows as the REPL defines names
  }

  /**
   * Run a program (or one REPL entry). Returns the value of the last expression.
   * Throws FathomError on syntax, compile or runtime errors.
   */
  run(source, { repl = false } = {}) {
    const scope = this.compiler.topScope;
    const before = new Map(scope.vars);
    try {
      const ast = parse(source);
      const code = this.compiler.compileProgram(ast);
      resetRuntime(this.options);
      return code(this.env);
    } catch (e) {
      if (repl) this.rollback(before);
      const fe = asFathomError(e);
      if (fe !== null) throw fe;
      throw e;
    } finally {
      resetRuntime(this.options);
    }
  }

  /** Parse and compile without running (reports syntax errors, unknown units/variables). */
  check(source) {
    const ast = parse(source);
    this.compiler.compileProgram(ast);
  }

  /** After a failed REPL entry, forget names it declared but never initialized. */
  rollback(before) {
    const scope = this.compiler.topScope;
    for (const [name, v] of [...scope.vars]) {
      if (before.get(name) === v) continue;
      if (this.env[v.index] !== undefined) continue; // it did get a value: keep it
      if (before.has(name)) scope.vars.set(name, before.get(name));
      else scope.vars.delete(name);
    }
  }

  /** Call a Fathom function value from JavaScript. */
  call(fn, ...args) {
    return callValue(fn, args, null);
  }
}

/**
 * Convenience: run source and collect output. Never throws for Fathom errors.
 * @returns {{output: string, error: string|null, value: any}}
 */
export function runSource(source, { filename = '<input>', ...options } = {}) {
  let output = '';
  const interp = new Interpreter({ ...options, out: (t) => { output += t; } });
  try {
    const value = interp.run(source);
    return { output, error: null, value };
  } catch (e) {
    return { output, error: formatError(e, source, filename), value: null, exception: e };
  }
}

export { FathomError, formatError, display, parse };
