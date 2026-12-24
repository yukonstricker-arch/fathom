// Fathom — compiler.
//
// The AST is turned into a tree of JavaScript closures ("closure compilation").
// All variables are resolved at compile time to (depth, slot) pairs, so a
// variable read at run time is just an array access. Plain-number arithmetic
// is inlined; quantities, strings and lists go through ops.js.
//
// Control flow (break / continue / return) uses a global signal that blocks
// and loops check after each statement that could jump. A jump from inside an
// expression (e.g. `let x = if c { return 1 } else { 2 }`) is the rare case:
// it is turned into a JS exception (JUMP) that the enclosing loop or function
// catches.

import { FathomError } from './errors.js';
import { Quantity, combineAtoms, exactUnit, editDistance } from './units.js';
import { Closure, Builtin, Range, typeName, display, equals, isKey } from './values.js';
import * as ops from './ops.js';

// --- run-time state shared by all compiled code ------------------------------

const NONE = 0;
const BREAK = 1;
const CONTINUE = 2;
const RETURN = 3;

let signal = NONE;
let retVal = null;
let depth = 0;
let maxDepth = 5000;
let fuel = Infinity; // optional step budget (loop iterations + calls)

const JUMP = { jump: true }; // thrown for jumps out of expressions; never escapes a function

export function resetRuntime(options = {}) {
  signal = NONE;
  retVal = null;
  depth = 0;
  maxDepth = options.maxDepth ?? 5000;
  fuel = options.maxSteps ?? Infinity;
}

function outOfFuel(pos) {
  const e = new FathomError('step limit reached (the program ran too long)', pos);
  e.fatal = true; // try/catch can't swallow this
  return e;
}

function isStackOverflow(e) {
  return e instanceof RangeError && /call stack|too much recursion/i.test(e.message);
}

/** Convert a thrown JS value into a FathomError, or null if it is an internal error. */
export function asFathomError(e, pos = null) {
  if (e instanceof FathomError) return e;
  if (isStackOverflow(e)) return new FathomError('stack overflow: recursion is too deep', pos);
  return null;
}

function rerr(msg, pos) {
  return new FathomError(msg, pos, 'runtime');
}

function what(x) {
  if (x instanceof Quantity) return `a quantity (${display(x)})`;
  if (x === null) return 'nil';
  return `a ${typeName(x)}`;
}

// --- calling -----------------------------------------------------------------

function arityError(info, n, pos) {
  const want = info.required === info.nparams ? `${info.nparams}` : `${info.required} to ${info.nparams}`;
  const s = info.nparams === 1 && info.required === 1 ? '' : 's';
  return rerr(`${info.name}() takes ${want} argument${s} but got ${n}`, pos);
}

function runBody(info, e, pos) {
  if (++depth > maxDepth) {
    depth--;
    throw rerr(`stack overflow: more than ${maxDepth} nested calls`, pos).withHint('check that your recursion has a base case');
  }
  if (--fuel < 0) {
    depth--;
    throw outOfFuel(pos);
  }
  let v;
  try {
    v = info.body(e);
  } catch (err) {
    depth--;
    if (err === JUMP) {
      // only `return` can reach a function boundary
      signal = NONE;
      const r = retVal;
      retVal = null;
      return r;
    }
    if (err instanceof FathomError) {
      err.addFrame(info.name, pos);
      throw err;
    }
    if (isStackOverflow(err)) {
      const fe = rerr('stack overflow: recursion is too deep', pos).withHint('check that your recursion has a base case');
      fe.addFrame(info.name, pos);
      throw fe;
    }
    throw err;
  }
  depth--;
  if (signal !== NONE) {
    signal = NONE;
    v = retVal;
    retVal = null;
  }
  return v;
}

// A new environment: slot 0 holds the parent, the rest start uninitialized.
function env0(size, parent) {
  const e = new Array(size);
  e[0] = parent;
  return e;
}

function env1(size, parent, a) {
  const e = new Array(size);
  e[0] = parent;
  e[1] = a;
  return e;
}

function env2(size, parent, a, b) {
  const e = new Array(size);
  e[0] = parent;
  e[1] = a;
  e[2] = b;
  return e;
}

export function invoke(f, args, pos) {
  const info = f.info;
  const n = args.length;
  if (n !== info.nparams && (n < info.required || n > info.nparams)) throw arityError(info, n, pos);
  const e = env0(info.size, f.env);
  for (let i = 0; i < n; i++) e[i + 1] = args[i];
  for (let i = n; i < info.nparams; i++) e[i + 1] = info.defaults[i](e);
  return runBody(info, e, pos);
}

/** Fast path for built-ins that call a one-argument function many times (map, filter...). */
export function call1(f, x, pos) {
  if (f instanceof Closure && f.info.nparams === 1) return runBody(f.info, env1(f.info.size, f.env, x), pos);
  return callValue(f, [x], pos);
}

export function callBuiltin(b, args, pos) {
  if (args.length < b.min || args.length > b.max) {
    const want = b.min === b.max ? `${b.min}` : b.max === Infinity ? `at least ${b.min}` : `${b.min} to ${b.max}`;
    throw rerr(`${b.name}() takes ${want} argument${want === '1' ? '' : 's'} but got ${args.length}`, pos);
  }
  let r;
  try {
    r = b.fn(args, pos);
  } catch (e) {
    if (e instanceof FathomError && e.pos === null) e.pos = pos;
    throw e;
  }
  return r === undefined ? null : r;
}

/** Call any Fathom function value (used by builtins such as map and sort). */
export function callValue(f, args, pos) {
  if (f instanceof Closure) return invoke(f, args, pos);
  if (f instanceof Builtin) return callBuiltin(f, args, pos);
  throw rerr(`expected a function but got ${what(f)}`, pos);
}

function notCallable(f, calleeNode, pos) {
  const name = calleeNode.type === 'Ident' ? `'${calleeNode.name}'` : 'this value';
  return rerr(`${name} is ${what(f)}, not a function`, pos);
}

// --- indexing ----------------------------------------------------------------

function hasSurrogates(s) {
  return /[\uD800-\uDFFF]/.test(s);
}

function checkIndex(i, len, pos, what) {
  if (typeof i !== 'number' || !Number.isInteger(i)) {
    throw rerr(`${what} index must be a whole number, got ${display(i, true)}`, pos);
  }
  const k = i < 0 ? i + len : i;
  if (k < 0 || k >= len) {
    throw rerr(`index ${i} is out of range for a ${what} of length ${len}`, pos);
  }
  return k;
}

export function indexValue(obj, key, pos) {
  if (Array.isArray(obj)) return obj[checkIndex(key, obj.length, pos, 'list')];
  if (obj instanceof Map) {
    const v = obj.get(key);
    if (v === undefined) throw missingKey(obj, key, pos);
    return v;
  }
  if (typeof obj === 'string') {
    if (!hasSurrogates(obj)) return obj[checkIndex(key, obj.length, pos, 'string')];
    const chars = Array.from(obj);
    return chars[checkIndex(key, chars.length, pos, 'string')];
  }
  if (obj instanceof Range) return obj.start + checkIndex(key, obj.length, pos, 'range');
  throw rerr(`can't index into ${what(obj)}`, pos);
}

function missingKey(m, key, pos) {
  const e = rerr(`map has no key ${display(key, true)}`, pos);
  const keys = [...m.keys()];
  if (keys.length > 0 && keys.length <= 8) e.withHint(`its keys are: ${keys.map((k) => display(k, true)).join(', ')}`);
  e.withHint((e.hint ? e.hint + '. ' : '') + 'use get(m, key, default) or has(m, key) for optional keys');
  return e;
}

function setIndex(obj, key, value, pos) {
  if (Array.isArray(obj)) {
    obj[checkIndex(key, obj.length, pos, 'list')] = value;
    return;
  }
  if (obj instanceof Map) {
    if (!isKey(key)) throw rerr(`map keys must be strings, numbers or bools, not ${what(key)}`, pos);
    obj.set(key, value);
    return;
  }
  if (typeof obj === 'string') throw rerr("strings can't be changed in place; build a new string instead", pos);
  throw rerr(`can't assign into ${what(obj)} by index`, pos);
}

function getField(obj, name, pos) {
  if (obj instanceof Map) {
    const v = obj.get(name);
    if (v === undefined) throw missingKey(obj, name, pos);
    return v;
  }
  const e = rerr(`can't read field '${name}' of ${what(obj)}; fields only exist on maps`, pos);
  if (['len', 'length', 'size', 'count'].includes(name)) e.withHint('use len(x)');
  else if (Array.isArray(obj) || typeof obj === 'string') e.withHint(`functions are called directly or with a pipe: ${name}(x) or x |> ${name}()`);
  throw e;
}

// --- iteration ---------------------------------------------------------------

/** Turn a value into something the for-loop can walk: returns [keys|null, values]. */
function iterationOf(v, pos) {
  if (Array.isArray(v)) return v;
  if (v instanceof Range) return v;
  if (v instanceof Map) return v;
  if (typeof v === 'string') return Array.from(v);
  throw rerr(`can't loop over ${what(v)}`, pos).withHint(
    typeof v === 'number' ? `to count, loop over a range: for i in 0..${display(v)} { ... }` : null,
  );
}

function boolOf(v, ctx, pos) {
  if (v === true || v === false) return v;
  throw rerr(`${ctx} must be true or false, got ${what(v)}`, pos).withHint(
    typeof v === 'number' ? 'compare explicitly, e.g. x != 0' : v === null ? 'compare explicitly, e.g. x != nil' : null,
  );
}

// --- compile-time structures -------------------------------------------------

class FnCtx {
  constructor(parent, name, isTop = false) {
    this.parent = parent;
    this.name = name;
    this.isTop = isTop;
    this.loops = [];
  }
}

class Scope {
  constructor(parent, fn) {
    this.parent = parent;
    this.fn = fn;
    this.vars = new Map();
    this.size = 1; // slot 0 holds the parent environment
    this.unitDecls = new Set(); // names declared in the current compile unit
  }

  declare(name, mutable, node, compiler) {
    if (this.unitDecls.has(name)) {
      throw compiler.cerr(`'${name}' is already defined in this scope`, node).withHint(
        'use a different name, or declare it with var and assign to it with =',
      );
    }
    this.unitDecls.add(name);
    const v = { name, index: this.size++, mutable };
    this.vars.set(name, v);
    return v;
  }
}

function children(n) {
  switch (n.type) {
    case 'Program':
    case 'Block': return n.body;
    case 'Let': return [n.init];
    case 'Return': return n.value ? [n.value] : [];
    case 'While': return [n.cond, n.body];
    case 'For': return [n.iter, n.body];
    case 'Try': return [n.body, n.handler];
    case 'Assign': return [n.target, n.value];
    case 'ExprStmt': return [n.expr];
    case 'Template': return n.parts.filter((p) => typeof p !== 'string');
    case 'List': return n.items;
    case 'Map': return n.entries.flatMap((e) => [e.key, e.value]);
    case 'If': return n.otherwise ? [n.cond, n.then, n.otherwise] : [n.cond, n.then];
    case 'Logical':
    case 'Compare':
    case 'Binary': return [n.left, n.right];
    case 'Not':
    case 'Neg': return [n.operand];
    case 'Range': return [n.start, n.end];
    case 'Convert': return [n.expr];
    case 'Call': return [n.callee, ...n.args];
    case 'Index': return [n.obj, n.index];
    case 'Field': return [n.obj];
    default: return []; // literals, Ident, Break, Continue, Fn, FnDecl, UnitDecl
  }
}

/** Does this node contain break/continue/return (not counting nested functions)? */
function hasJump(n) {
  if (n._jump !== undefined) return n._jump;
  let r = n.type === 'Break' || n.type === 'Continue' || n.type === 'Return';
  if (!r) for (const c of children(n)) if (hasJump(c)) { r = true; break; }
  n._jump = r;
  return r;
}

/** Does this node create closures (fn expressions or declarations)? */
function hasFn(n) {
  if (n._fn !== undefined) return n._fn;
  let r = n.type === 'Fn' || n.type === 'FnDecl';
  if (!r) for (const c of children(n)) if (hasFn(c)) { r = true; break; }
  n._fn = r;
  return r;
}

function declaresIn(stmts) {
  return stmts.some((s) => s.type === 'Let' || s.type === 'FnDecl');
}

function posOf(n) {
  return { line: n.line, col: n.col, len: n.len || 1 };
}

// --- the compiler --------------------------------------------------------------

export class Compiler {
  /**
   * @param {import('./units.js').UnitRegistry} units
   * @param {Map<string, any>} globals  builtin names -> values
   */
  constructor(units, globals) {
    this.units = units;
    this.globals = globals;
    this.pending = []; // stack of arrays of functions whose bodies are compiled at the end of a block
    this.topFn = new FnCtx(null, '<main>', true);
    this.topScope = new Scope(null, this.topFn);
  }

  cerr(msg, node) {
    return new FathomError(msg, node ? posOf(node) : null, 'compile');
  }

  /** Compile a Program node. Returns env => value. Declarations persist in topScope (REPL). */
  compileProgram(program) {
    // reset per-unit state (a failed earlier compile may have left entries behind)
    this.topScope.unitDecls = new Set();
    this.topFn.loops = [];
    this.pending = [];
    return this.body(program.body, this.topScope, true);
  }

  // --- blocks ---------------------------------------------------------------

  /** Compile statements that run in `scope`'s environment. */
  body(stmts, scope, isProgram = false) {
    this.pending.push([]);
    // hoist function declarations so functions can call each other in any order
    const hoisted = [];
    for (const s of stmts) {
      if (s.type === 'FnDecl') {
        const slot = scope.declare(s.name, false, s, this);
        const info = this.fnInfo(s, s.name, scope);
        hoisted.push({ index: slot.index, info });
      }
    }
    const fns = [];
    const jumpy = [];
    for (const s of stmts) {
      if (s.type === 'UnitDecl') {
        if (!isProgram) throw this.cerr('unit declarations must be at the top level of the program', s);
        this.unitDecl(s);
        continue;
      }
      if (s.type === 'FnDecl') continue;
      fns.push(this.stmt(s, scope));
      jumpy.push(hasJump(s));
    }
    // now that every name in this block is known, compile nested function bodies
    const mine = this.pending.pop();
    for (const p of mine) this.fnBody(p.node, p.info, p.scope);

    const seq = makeSeq(fns, jumpy);
    if (hoisted.length === 0) return seq;
    if (hoisted.length === 1) {
      const { index, info } = hoisted[0];
      return (env) => {
        env[index] = new Closure(info, env);
        return seq(env);
      };
    }
    return (env) => {
      for (let i = 0; i < hoisted.length; i++) env[hoisted[i].index] = new Closure(hoisted[i].info, env);
      return seq(env);
    };
  }

  /** A `{ ... }` block: gets its own environment only if it declares names. */
  block(node, scope) {
    if (!declaresIn(node.body)) return this.body(node.body, scope);
    const s = new Scope(scope, scope.fn);
    const inner = this.body(node.body, s);
    const size = s.size;
    return (env) => {
      const e = env0(size, env);
      return inner(e);
    };
  }

  // --- statements -----------------------------------------------------------

  stmt(n, scope) {
    switch (n.type) {
      case 'ExprStmt': return this.expr(n.expr, scope, true);
      case 'Let': return this.letStmt(n, scope);
      case 'Assign': return this.assign(n, scope);
      case 'Return': return this.returnStmt(n, scope);
      case 'Break':
      case 'Continue': {
        if (scope.fn.loops.length === 0) {
          throw this.cerr(`'${n.type.toLowerCase()}' can only be used inside a loop`, n);
        }
        const sig = n.type === 'Break' ? BREAK : CONTINUE;
        return () => {
          signal = sig;
          return null;
        };
      }
      case 'While': return this.whileStmt(n, scope);
      case 'For': return this.forStmt(n, scope);
      case 'Try': return this.tryStmt(n, scope);
      default:
        throw this.cerr(`unexpected ${n.type}`, n);
    }
  }

  letStmt(n, scope) {
    if (n.init.type === 'Fn' && n.init.name === null) n.init.name = n.name;
    const init = this.expr(n.init, scope);
    const slot = scope.declare(n.name, n.mutable, n.nameTok ?? n, this);
    const i = slot.index;
    return (env) => {
      env[i] = init(env);
      return null;
    };
  }

  returnStmt(n, scope) {
    if (scope.fn.isTop) throw this.cerr("'return' can only be used inside a function", n);
    const value = n.value ? this.expr(n.value, scope) : null;
    if (value === null) {
      return () => {
        retVal = null;
        signal = RETURN;
        return null;
      };
    }
    return (env) => {
      retVal = value(env);
      signal = RETURN;
      return null;
    };
  }

  assign(n, scope) {
    const t = n.target;
    const pos = posOf(n);
    const value = this.expr(n.value, scope);
    const combine = n.op === '=' ? null : binaryFn(n.op.slice(0, 1));

    if (t.type === 'Ident') {
      const r = this.resolve(t.name, scope);
      if (r === null) {
        if (this.globals.has(t.name)) throw this.cerr(`can't assign to the built-in '${t.name}'`, t);
        throw this.undefinedVar(t, scope);
      }
      if (!r.v.mutable) {
        throw this.cerr(`can't assign to '${t.name}' because it was declared with let`, t).withHint(
          `declare it with var to make it changeable: var ${t.name} = ...`,
        );
      }
      const { hops } = r;
      const i = r.v.index;
      const name = t.name;
      const check = r.cross;
      const frame = (env) => {
        let e = env;
        for (let h = hops; h > 0; h--) e = e[0];
        return e;
      };
      if (combine === null) {
        if (hops === 0) {
          return (env) => {
            env[i] = value(env);
            return null;
          };
        }
        return (env) => {
          const v = value(env);
          const e = frame(env);
          if (check && e[i] === undefined) throw uninit(name, pos);
          e[i] = v;
          return null;
        };
      }
      return (env) => {
        const e = frame(env);
        const cur = e[i];
        if (cur === undefined) throw uninit(name, pos);
        e[i] = combine(cur, value(env), pos);
        return null;
      };
    }

    if (t.type === 'Index') {
      const obj = this.expr(t.obj, scope);
      const key = this.expr(t.index, scope);
      if (combine === null) {
        return (env) => {
          const o = obj(env);
          const k = key(env);
          setIndex(o, k, value(env), pos);
          return null;
        };
      }
      return (env) => {
        const o = obj(env);
        const k = key(env);
        const cur = indexValue(o, k, pos);
        setIndex(o, k, combine(cur, value(env), pos), pos);
        return null;
      };
    }

    // Field
    const obj = this.expr(t.obj, scope);
    const name = t.name;
    return (env) => {
      const o = obj(env);
      if (!(o instanceof Map)) throw rerr(`can't set field '${name}' on ${what(o)}; fields only exist on maps`, pos);
      const v = combine === null ? value(env) : combine(getField(o, name, pos), value(env), pos);
      o.set(name, v);
      return null;
    };
  }

  whileStmt(n, scope) {
    const pos = posOf(n);
    const cond = this.expr(n.cond, scope);
    const loop = { needsCatch: false };
    scope.fn.loops.push(loop);
    let body;
    let size = 0;
    const reuse = declaresIn(n.body.body) && !hasFn(n.body);
    if (reuse) {
      const s = new Scope(scope, scope.fn);
      body = this.body(n.body.body, s);
      size = s.size;
    } else {
      body = this.block(n.body, scope);
    }
    scope.fn.loops.pop();
    const jumpy = hasJump(n.body);
    const needsCatch = loop.needsCatch;

    return (env) => {
      const e = reuse ? env0(size, env) : env;
      for (;;) {
        const c = cond(env);
        if (c !== true) {
          if (c === false) break;
          boolOf(c, 'a while condition', pos);
        }
        if (--fuel < 0) throw outOfFuel(pos);
        if (needsCatch) {
          try {
            body(e);
          } catch (err) {
            if (err !== JUMP) throw err;
          }
        } else {
          body(e);
        }
        if (jumpy && signal !== NONE) {
          if (signal === BREAK) {
            signal = NONE;
            break;
          }
          if (signal === CONTINUE) {
            signal = NONE;
            continue;
          }
          return null; // RETURN: keep the signal, let the function handle it
        }
      }
      return null;
    };
  }

  forStmt(n, scope) {
    const pos = posOf(n);
    const iter = this.expr(n.iter, scope);
    const s = new Scope(scope, scope.fn);
    const names = n.names;
    if (names.length === 2 && names[0] === names[1]) throw this.cerr('the two loop variables need different names', n);
    for (const name of names) s.declare(name, false, n, this);
    const loop = { needsCatch: false };
    scope.fn.loops.push(loop);
    const body = this.body(n.body.body, s);
    scope.fn.loops.pop();
    const size = s.size;
    const two = names.length === 2;
    const fresh = hasFn(n.body); // closures may capture the loop variable: new env per iteration
    const jumpy = hasJump(n.body);
    const needsCatch = loop.needsCatch;

    // Runs one iteration; returns true if the loop should stop.
    const step = (e) => {
      if (--fuel < 0) throw outOfFuel(pos);
      if (needsCatch) {
        try {
          body(e);
        } catch (err) {
          if (err !== JUMP) throw err;
        }
      } else {
        body(e);
      }
      if (signal !== NONE) {
        if (signal === CONTINUE) {
          signal = NONE;
          return false;
        }
        if (signal === BREAK) signal = NONE;
        return true; // BREAK, or RETURN (signal stays set)
      }
      return false;
    };

    return (env) => {
      const it = iterationOf(iter(env), pos);
      let e = env0(size, env);
      if (it instanceof Range) {
        const end = it.end;
        for (let i = it.start, k = 0; i < end; i++, k++) {
          if (fresh) e = env0(size, env);
          if (two) {
            e[1] = k;
            e[2] = i;
          } else {
            e[1] = i;
          }
          if (step(e)) break;
        }
      } else if (it instanceof Map) {
        for (const [k, v] of Array.from(it)) {
          if (fresh) e = env0(size, env);
          e[1] = k;
          if (two) e[2] = v;
          if (step(e)) break;
        }
      } else {
        for (let i = 0; i < it.length; i++) {
          if (fresh) e = env0(size, env);
          if (two) {
            e[1] = i;
            e[2] = it[i];
          } else {
            e[1] = it[i];
          }
          if (step(e)) break;
        }
      }
      return null;
    };
  }

  tryStmt(n, scope) {
    const body = this.block(n.body, scope);
    const s = new Scope(scope, scope.fn);
    if (n.name) s.declare(n.name, false, n, this);
    const handler = this.body(n.handler.body, s);
    const size = s.size;
    const hasName = n.name !== null;
    return (env) => {
      const savedDepth = depth;
      try {
        return body(env);
      } catch (err) {
        if (err === JUMP) throw err;
        const fe = asFathomError(err);
        if (fe === null || fe.fatal) throw err;
        depth = savedDepth;
        const e = env0(size, env);
        if (hasName) e[1] = fe.value !== undefined ? fe.value : fe.message;
        return handler(e);
      }
    };
  }

  // --- units ----------------------------------------------------------------

  /** Resolve unit atoms from the lexer into [{def, exp}], reporting unknown units. */
  unitAtoms(atoms, scope) {
    return atoms.map((a) => {
      const def = this.units.lookup(a.name);
      if (def === null) {
        const e = new FathomError(`unknown unit '${a.name}'`, { line: a.line, col: a.col, len: a.len }, 'compile');
        let hint = null;
        if (scope && this.resolve(a.name, scope) !== null) {
          hint = `'${a.name}' is a variable; to multiply write a space and '*', e.g. 2 * ${a.name}`;
        }
        if (!hint) hint = this.units.suggest(a.name);
        if (!hint) hint = `declare it first, e.g.  unit ${a.name}  (a new kind of thing) or  unit ${a.name} = 12 inch`;
        throw e.withHint(hint);
      }
      return { def, exp: a.exp };
    });
  }

  quantityLiteral(value, atoms, scope) {
    const res = combineAtoms(this.unitAtoms(atoms, scope));
    return res.unit === null ? value * res.scale : new Quantity(value * res.scale, res.unit);
  }

  unitDecl(n) {
    const name = n.name;
    const at = n.nameTok ?? n;
    if (this.units.has(name)) throw this.cerr(`unit '${name}' is already defined`, at);
    if (this.units.isReservedName(name)) throw this.cerr(`'${name}' is the name of a dimension; choose another unit name`, at);
    if (n.value === null) {
      this.units.defineBase(name);
      return;
    }
    const v = this.constEval(n.value);
    let factor;
    let dim;
    if (typeof v === 'number') {
      factor = v;
      dim = {};
    } else {
      factor = v.v * v.unit.factor;
      dim = v.unit.dim;
    }
    if (!(factor > 0) || !Number.isFinite(factor)) {
      throw this.cerr(`a unit must be a positive, finite amount (got ${display(v)})`, n.value);
    }
    this.units.defineDerived(name, factor, dim, typeof v === 'number' ? null : v.unit);
  }

  /** Evaluate a constant expression made of numbers and units (for `unit x = ...`). */
  constEval(n) {
    const pos = posOf(n);
    switch (n.type) {
      case 'Num': return n.value;
      case 'QtyLit': return this.quantityLiteral(n.value, n.atoms, null);
      case 'Neg': return ops.neg(this.constEval(n.operand), pos);
      case 'Binary': {
        const f = binaryFn(n.op);
        return f(this.constEval(n.left), this.constEval(n.right), pos);
      }
      case 'Convert': {
        const u = this.targetUnit(n);
        return ops.convert(this.constEval(n.expr), u, pos);
      }
      default:
        throw this.cerr('a unit definition may only use numbers, units and arithmetic, e.g. unit mile = 5280 ft', n);
    }
  }

  targetUnit(n) {
    const u = exactUnit(this.unitAtoms(n.atoms, null));
    if (u === null) throw this.cerr('that unit cancels out completely, so there is nothing to convert to', n.unitTok ?? n);
    return u;
  }

  // --- names ----------------------------------------------------------------

  resolve(name, scope) {
    let hops = 0;
    for (let s = scope; s !== null; s = s.parent, hops++) {
      const v = s.vars.get(name);
      if (v !== undefined) return { v, hops, cross: s.fn !== scope.fn };
    }
    return null;
  }

  undefinedVar(n, scope) {
    const e = this.cerr(`undefined variable '${n.name}'`, n);
    if (this.units.has(n.name)) {
      return e.withHint(`'${n.name}' is a unit; units go right after a number without spaces inside, e.g. 1 ${n.name} or 10 m/${n.name}`);
    }
    // suggest a similarly named variable (the program's own names first, then built-ins)
    const names = new Set();
    for (let s = scope; s !== null; s = s.parent) for (const k of s.vars.keys()) names.add(k);
    for (const k of this.globals.keys()) names.add(k);
    let best = null;
    let bestD = 3;
    for (const k of names) {
      const d = editDistance(n.name, k);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best !== null && bestD <= (n.name.length <= 3 ? 1 : 2)) e.withHint(`did you mean '${best}'?`);
    return e;
  }

  ident(n, scope) {
    const r = this.resolve(n.name, scope);
    if (r === null) {
      if (this.globals.has(n.name)) {
        const g = this.globals.get(n.name);
        return () => g;
      }
      throw this.undefinedVar(n, scope);
    }
    const i = r.v.index;
    const name = n.name;
    const pos = posOf(n);
    if (!r.cross) {
      switch (r.hops) {
        case 0: return (env) => env[i];
        case 1: return (env) => env[0][i];
        case 2: return (env) => env[0][0][i];
        default: {
          const hops = r.hops;
          return (env) => {
            let e = env;
            for (let h = hops; h > 0; h--) e = e[0];
            return e[i];
          };
        }
      }
    }
    // captured from an enclosing function: it might not be initialized yet
    switch (r.hops) {
      case 1: return (env) => {
        const v = env[0][i];
        if (v === undefined) throw uninit(name, pos);
        return v;
      };
      case 2: return (env) => {
        const v = env[0][0][i];
        if (v === undefined) throw uninit(name, pos);
        return v;
      };
      default: {
        const hops = r.hops;
        return (env) => {
          let e = env;
          for (let h = hops; h > 0; h--) e = e[0];
          const v = e[i];
          if (v === undefined) throw uninit(name, pos);
          return v;
        };
      }
    }
  }

  // --- functions --------------------------------------------------------------

  fnInfo(node, name, scope) {
    const info = {
      name: name ?? 'fn',
      anonymous: name === null || name === undefined,
      nparams: node.params.length,
      required: node.params.filter((p) => p.def === null).length,
      defaults: [],
      body: null,
      size: 0,
      line: node.line,
    };
    // compiled at the end of the enclosing block (see body())
    this.pending[this.pending.length - 1].push({ node, info, scope });
    return info;
  }

  fnBody(node, info, scope) {
    const fn = new FnCtx(scope.fn, info.name);
    const s = new Scope(scope, fn);
    this.pending.push([]); // for fn expressions inside default values
    node.params.forEach((p, idx) => {
      // a default may use earlier parameters (compiled before this one is declared)
      if (p.def !== null) info.defaults[idx] = this.expr(p.def, s);
      s.declare(p.name, true, p, this);
    });
    info.body = this.body(tailify(node.body.body), s);
    for (const p of this.pending.pop()) this.fnBody(p.node, p.info, p.scope);
    info.size = s.size;
  }

  // --- expressions ----------------------------------------------------------

  expr(n, scope, stmtCtx = false) {
    switch (n.type) {
      case 'Num': {
        const v = n.value;
        return () => v;
      }
      case 'QtyLit': {
        const v = this.quantityLiteral(n.value, n.atoms, scope);
        return () => v;
      }
      case 'Str': {
        const v = n.value;
        return () => v;
      }
      case 'Bool': {
        const v = n.value;
        return () => v;
      }
      case 'Nil': return () => null;
      case 'Ident': return this.ident(n, scope);
      case 'Template': return this.template(n, scope);
      case 'List': return this.list(n, scope);
      case 'Map': return this.map(n, scope);
      case 'Binary': return this.binary(n, scope);
      case 'Compare': return this.compare(n, scope);
      case 'Logical': return this.logical(n, scope);
      case 'Not': {
        const f = this.expr(n.operand, scope);
        const pos = posOf(n);
        return (env) => {
          const v = f(env);
          if (v === true) return false;
          if (v === false) return true;
          return !boolOf(v, "the operand of 'not'", pos);
        };
      }
      case 'Neg': {
        const f = this.expr(n.operand, scope);
        const pos = posOf(n);
        return (env) => {
          const v = f(env);
          return typeof v === 'number' ? -v : ops.neg(v, pos);
        };
      }
      case 'Range': {
        const a = this.expr(n.start, scope);
        const b = this.expr(n.end, scope);
        const inclusive = n.inclusive;
        const pos = posOf(n);
        return (env) => {
          const s = a(env);
          const e = b(env);
          if (!Number.isInteger(s) || !Number.isInteger(e)) {
            throw rerr(`range bounds must be whole numbers, got ${display(s, true)} and ${display(e, true)}`, pos);
          }
          return new Range(s, inclusive ? e + 1 : e, inclusive);
        };
      }
      case 'Convert': {
        const f = this.expr(n.expr, scope);
        const u = this.targetUnit(n);
        const pos = posOf(n);
        return (env) => ops.convert(f(env), u, pos);
      }
      case 'Call': return this.call(n, scope);
      case 'Index': {
        const o = this.expr(n.obj, scope);
        const k = this.expr(n.index, scope);
        const pos = posOf(n);
        return (env) => {
          const obj = o(env);
          const key = k(env);
          if (Array.isArray(obj) && typeof key === 'number' && key >= 0 && key < obj.length && Number.isInteger(key)) {
            return obj[key];
          }
          return indexValue(obj, key, pos);
        };
      }
      case 'Field': {
        const o = this.expr(n.obj, scope);
        const name = n.name;
        const pos = posOf(n);
        return (env) => {
          const obj = o(env);
          if (obj instanceof Map) {
            const v = obj.get(name);
            if (v !== undefined) return v;
          }
          return getField(obj, name, pos);
        };
      }
      case 'If': return this.ifExpr(n, scope, stmtCtx);
      case 'Fn': {
        const info = this.fnInfo(n, n.name, scope);
        return (env) => new Closure(info, env);
      }
      default:
        throw this.cerr(`unexpected ${n.type} in expression`, n);
    }
  }

  template(n, scope) {
    const parts = n.parts.map((p) => (typeof p === 'string' ? p : this.expr(p, scope)));
    return (env) => {
      let s = '';
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (typeof p === 'string') s += p;
        else {
          const v = p(env);
          s += typeof v === 'string' ? v : display(v);
        }
      }
      return s;
    };
  }

  list(n, scope) {
    const items = n.items.map((x) => this.expr(x, scope));
    const len = items.length;
    return (env) => {
      const out = new Array(len);
      for (let i = 0; i < len; i++) out[i] = items[i](env);
      return out;
    };
  }

  map(n, scope) {
    const entries = n.entries.map((e) => ({ key: this.expr(e.key, scope), value: this.expr(e.value, scope), pos: posOf(e.key) }));
    return (env) => {
      const m = new Map();
      for (const e of entries) {
        const k = e.key(env);
        if (!isKey(k)) throw rerr(`map keys must be strings, numbers or bools, not ${what(k)}`, e.pos);
        m.set(k, e.value(env));
      }
      return m;
    };
  }

  binary(n, scope) {
    const l = this.expr(n.left, scope);
    const r = this.expr(n.right, scope);
    const pos = posOf(n);
    switch (n.op) {
      case '+': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a + b : ops.add(a, b, pos);
      };
      case '-': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a - b : ops.sub(a, b, pos);
      };
      case '*': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a * b : ops.mul(a, b, pos);
      };
      case '/': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' && b !== 0 ? a / b : ops.div(a, b, pos);
      };
      case '%': return (env) => ops.mod(l(env), r(env), pos);
      case '^': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a ** b : ops.pow(a, b, pos);
      };
    }
    throw this.cerr(`unknown operator ${n.op}`, n);
  }

  compare(n, scope) {
    const l = this.expr(n.left, scope);
    const r = this.expr(n.right, scope);
    const pos = posOf(n);
    switch (n.op) {
      case '==': return (env) => {
        const a = l(env);
        const b = r(env);
        return a === b || ((typeof a !== 'number' || typeof b !== 'number') && equals(a, b));
      };
      case '!=': return (env) => {
        const a = l(env);
        const b = r(env);
        return !(a === b || ((typeof a !== 'number' || typeof b !== 'number') && equals(a, b)));
      };
      case '<': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a < b : ops.lt(a, b, pos);
      };
      case '<=': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a <= b : ops.le(a, b, pos);
      };
      case '>': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a > b : ops.gt(a, b, pos);
      };
      case '>=': return (env) => {
        const a = l(env);
        const b = r(env);
        return typeof a === 'number' && typeof b === 'number' ? a >= b : ops.ge(a, b, pos);
      };
    }
    throw this.cerr(`unknown comparison ${n.op}`, n);
  }

  logical(n, scope) {
    const l = this.expr(n.left, scope);
    const r = this.expr(n.right, scope);
    const pos = posOf(n);
    const op = n.op;
    if (op === '??') {
      return (env) => {
        const a = l(env);
        return a !== null ? a : r(env);
      };
    }
    const ctx = `both sides of '${op}'`;
    if (op === 'and') {
      return (env) => {
        const a = l(env);
        if (a === false) return false;
        if (a !== true) boolOf(a, ctx, pos);
        const b = r(env);
        if (b !== true && b !== false) boolOf(b, ctx, pos);
        return b;
      };
    }
    return (env) => {
      const a = l(env);
      if (a === true) return true;
      if (a !== false) boolOf(a, ctx, pos);
      const b = r(env);
      if (b !== true && b !== false) boolOf(b, ctx, pos);
      return b;
    };
  }

  ifExpr(n, scope, stmtCtx) {
    const cond = this.expr(n.cond, scope);
    const then = this.block(n.then, scope);
    const otherwise = n.otherwise ? this.block(n.otherwise, scope) : null;
    const pos = posOf(n.cond);
    let f;
    if (otherwise === null) {
      f = (env) => {
        const c = cond(env);
        if (c === true) return then(env);
        if (c !== false) boolOf(c, 'an if condition', pos);
        return null;
      };
    } else {
      f = (env) => {
        const c = cond(env);
        if (c === true) return then(env);
        if (c !== false) boolOf(c, 'an if condition', pos);
        return otherwise(env);
      };
    }
    if (stmtCtx || !hasJump(n)) return f;
    // A jump inside an if that is used as a value: escape with an exception.
    for (const loop of scope.fn.loops) loop.needsCatch = true;
    return (env) => {
      const v = f(env);
      if (signal !== NONE) throw JUMP;
      return v;
    };
  }

  call(n, scope) {
    const callee = this.expr(n.callee, scope);
    const args = n.args.map((a) => this.expr(a, scope));
    const pos = posOf(n.callee.type === 'Ident' ? n.callee : n);
    const calleeNode = n.callee;
    const generic = (f, argv) => {
      if (f instanceof Closure) return invoke(f, argv, pos);
      if (f instanceof Builtin) return callBuiltin(f, argv, pos);
      throw notCallable(f, calleeNode, pos);
    };
    switch (args.length) {
      case 0: return (env) => {
        const f = callee(env);
        if (f instanceof Closure && f.info.nparams === 0) return runBody(f.info, env0(f.info.size, f.env), pos);
        return generic(f, []);
      };
      case 1: {
        const a0 = args[0];
        return (env) => {
          const f = callee(env);
          const x = a0(env);
          if (f instanceof Closure && f.info.nparams === 1) return runBody(f.info, env1(f.info.size, f.env, x), pos);
          return generic(f, [x]);
        };
      }
      case 2: {
        const a0 = args[0];
        const a1 = args[1];
        return (env) => {
          const f = callee(env);
          const x = a0(env);
          const y = a1(env);
          if (f instanceof Closure && f.info.nparams === 2) return runBody(f.info, env2(f.info.size, f.env, x, y), pos);
          return generic(f, [x, y]);
        };
      }
      default: return (env) => {
        const f = callee(env);
        const argv = new Array(args.length);
        for (let i = 0; i < args.length; i++) argv[i] = args[i](env);
        return generic(f, argv);
      };
    }
  }
}

// --- helpers -----------------------------------------------------------------

function uninit(name, pos) {
  return rerr(`'${name}' was used before it was given a value`, pos).withHint(
    'a function can refer to variables defined later, but must not be called until they exist',
  );
}

function binaryFn(op) {
  switch (op) {
    case '+': return ops.add;
    case '-': return ops.sub;
    case '*': return ops.mul;
    case '/': return ops.div;
    case '%': return ops.mod;
    case '^': return ops.pow;
  }
  throw new Error('bad operator ' + op);
}

// --- tail-return optimization --------------------------------------------------
//
// Inside a function body:
//   if c { ...; return a }        becomes      if c { ...; a }
//   rest...                                    else { rest... }
// and a final `return x` becomes just `x`. Returns that are already in tail
// position then cost nothing. The rewrite is skipped whenever it could change
// what a name refers to (hoisted functions, closures, or a repeated `let`).

function nil(n) {
  return { type: 'Nil', line: n.line, col: n.col, len: 1 };
}

function tailIf(ifNode) {
  return {
    ...ifNode,
    then: tailBlock(ifNode.then),
    otherwise: ifNode.otherwise ? tailBlock(ifNode.otherwise) : null,
    _jump: undefined,
    _fn: undefined,
  };
}

function tailBlock(block) {
  return { ...block, body: tailify(block.body), _jump: undefined, _fn: undefined };
}

export function tailify(stmts) {
  if (stmts.length === 0 || stmts.some((s) => s.type === 'FnDecl')) return stmts;
  for (let i = 0; i < stmts.length - 1; i++) {
    const s = stmts[i];
    if (s.type !== 'ExprStmt' || s.expr.type !== 'If' || s.expr.otherwise !== null) continue;
    const thenBody = s.expr.then.body;
    if (thenBody.length === 0 || thenBody[thenBody.length - 1].type !== 'Return') continue;
    const before = stmts.slice(0, i);
    const rest = stmts.slice(i + 1);
    // a closure created so far could refer to a later `let` of this body
    if (before.some(hasFn) || hasFn(s)) break;
    const earlier = new Set(before.filter((x) => x.type === 'Let').map((x) => x.name));
    if (rest.some((x) => x.type === 'Let' && earlier.has(x.name))) break;
    const otherwise = { type: 'Block', line: rest[0].line, col: rest[0].col, len: 1, body: rest };
    const ifNode = tailIf({ ...s.expr, otherwise });
    return [...before, { ...s, expr: ifNode, _jump: undefined, _fn: undefined }];
  }
  const last = stmts[stmts.length - 1];
  if (last.type === 'Return') {
    return [...stmts.slice(0, -1), { type: 'ExprStmt', line: last.line, col: last.col, len: last.len, expr: last.value ?? nil(last) }];
  }
  if (last.type === 'ExprStmt' && last.expr.type === 'If') {
    return [...stmts.slice(0, -1), { ...last, expr: tailIf(last.expr), _jump: undefined, _fn: undefined }];
  }
  return stmts;
}

function makeSeq(fns, jumpy) {
  const n = fns.length;
  if (n === 0) return () => null;
  if (n === 1) return fns[0];
  const anyJump = jumpy.some((j) => j);
  if (!anyJump) {
    if (n === 2) {
      const [a, b] = fns;
      return (env) => {
        a(env);
        return b(env);
      };
    }
    return (env) => {
      for (let i = 0; i < n - 1; i++) fns[i](env);
      return fns[n - 1](env);
    };
  }
  return (env) => {
    let v = null;
    for (let i = 0; i < n; i++) {
      v = fns[i](env);
      if (signal !== NONE) return v;
    }
    return v;
  };
}
