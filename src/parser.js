// Fathom — parser. Produces a plain-object AST; every node has {type, line, col}.
//
// Precedence, lowest to highest:
//   |>   ??   or   and   not   == != < <= > >=   .. ..=   to   + -   * / %   unary -   ^   postfix

import { FathomError } from './errors.js';
import { Lexer, KEYWORDS } from './lexer.js';

const COMPARE_OPS = new Set(['==', '!=', '<', '<=', '>', '>=']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=']);

export class Parser {
  constructor(tokens) {
    this.toks = tokens;
    this.p = 0;
  }

  // --- token helpers -------------------------------------------------------

  get tok() {
    return this.toks[this.p];
  }

  peekType(o = 0) {
    const t = this.toks[this.p + o];
    return t ? t.type : 'eof';
  }

  at(type) {
    return this.toks[this.p].type === type;
  }

  advance() {
    const t = this.toks[this.p];
    if (t.type !== 'eof') this.p++;
    return t;
  }

  accept(type) {
    if (this.at(type)) return this.advance();
    return null;
  }

  describe(t) {
    switch (t.type) {
      case 'eof': return 'end of input';
      case 'newline': return 'end of line';
      case 'num': return `number ${t.value}`;
      case 'str': return 'string';
      case 'ident': return `'${t.value}'`;
      case 'unit': return 'unit';
      default: return `'${t.type}'`;
    }
  }

  error(msg, t = this.tok) {
    const e = new FathomError(msg, { line: t.line, col: t.col, len: t.len || 1 }, 'syntax');
    if (t.type === 'eof') e.incomplete = true; // REPL: keep reading lines
    return e;
  }

  expect(type, what) {
    if (this.at(type)) return this.advance();
    throw this.error(`expected ${what ?? `'${type}'`} but found ${this.describe(this.tok)}`);
  }

  skipNewlines() {
    while (this.at('newline')) this.p++;
  }

  /** Is `type` the next token once newlines are skipped? (does not consume) */
  nextAfterNewlines(type) {
    let q = this.p;
    while (this.toks[q].type === 'newline') q++;
    return this.toks[q].type === type;
  }

  node(type, t, props) {
    return { type, line: t.line, col: t.col, len: t.len || 1, ...props };
  }

  // --- program & statements ----------------------------------------------

  parseProgram() {
    const start = this.tok;
    const body = this.statements('eof');
    this.expect('eof', 'end of input');
    return this.node('Program', start, { body });
  }

  /** Statements until `end` (not consumed). */
  statements(end) {
    const out = [];
    for (;;) {
      while (this.at('newline') || this.at(';')) this.advance();
      if (this.at(end) || this.at('eof')) break;
      out.push(this.statement());
      if (this.at('newline') || this.at(';')) continue;
      if (this.at(end) || this.at('eof')) break;
      throw this.error(`expected a new line or ';' after the statement, found ${this.describe(this.tok)}`);
    }
    return out;
  }

  block() {
    const open = this.expect('{', "'{'");
    const body = this.statements('}');
    if (!this.at('}')) throw this.error(`expected '}' to close the block opened on line ${open.line}`);
    this.advance();
    return this.node('Block', open, { body });
  }

  statement() {
    const t = this.tok;
    switch (t.type) {
      case 'let':
      case 'var': {
        this.advance();
        const name = this.expect('ident', 'a variable name');
        this.expect('=', "'=' (variables must be given a value)");
        this.skipNewlines();
        const init = this.expr();
        return this.node('Let', t, { name: name.value, mutable: t.type === 'var', init, nameTok: name });
      }
      case 'fn':
        if (this.peekType(1) === 'ident') {
          this.advance();
          const name = this.advance();
          const params = this.params();
          const body = this.fnBody();
          return this.node('FnDecl', t, { name: name.value, params, body });
        }
        break;
      case 'unit': {
        this.advance();
        const name = this.expect('ident', 'a unit name');
        let value = null;
        if (this.accept('=')) {
          this.skipNewlines();
          value = this.expr();
        }
        return this.node('UnitDecl', t, { name: name.value, value, nameTok: name });
      }
      case 'return': {
        this.advance();
        let value = null;
        if (!this.at('newline') && !this.at(';') && !this.at('}') && !this.at('eof')) value = this.expr();
        return this.node('Return', t, { value });
      }
      case 'break':
        this.advance();
        return this.node('Break', t, {});
      case 'continue':
        this.advance();
        return this.node('Continue', t, {});
      case 'while': {
        this.advance();
        const cond = this.expr();
        const body = this.block();
        return this.node('While', t, { cond, body });
      }
      case 'for': {
        this.advance();
        const a = this.expect('ident', 'a loop variable name');
        let b = null;
        if (this.accept(',')) b = this.expect('ident', 'a second loop variable name');
        this.expect('in', "'in'");
        const iter = this.expr();
        const body = this.block();
        return this.node('For', t, { names: b ? [a.value, b.value] : [a.value], iter, body });
      }
      case 'try': {
        this.advance();
        const body = this.block();
        let name = null;
        if (!this.nextAfterNewlines('catch')) throw this.error("expected 'catch' after the try block");
        this.skipNewlines();
        this.advance(); // catch
        if (this.at('ident')) name = this.advance().value;
        const handler = this.block();
        return this.node('Try', t, { body, name, handler });
      }
      case 'else':
        throw this.error("'else' without a matching 'if'");
      case 'catch':
        throw this.error("'catch' without a matching 'try'");
    }

    const expr = this.expr();
    if (ASSIGN_OPS.has(this.tok.type)) {
      const opTok = this.advance();
      if (expr.type !== 'Ident' && expr.type !== 'Index' && expr.type !== 'Field') {
        throw this.error("can only assign to a variable, an index like xs[0], or a field like m.name", opTok);
      }
      this.skipNewlines();
      const value = this.expr();
      return this.node('Assign', opTok, { op: opTok.type, target: expr, value });
    }
    return this.node('ExprStmt', t, { expr });
  }

  params() {
    this.expect('(', "'(' to start the parameter list");
    const params = [];
    const seen = new Set();
    let sawDefault = false;
    while (!this.at(')')) {
      const name = this.expect('ident', 'a parameter name');
      if (seen.has(name.value)) throw this.error(`duplicate parameter '${name.value}'`, name);
      seen.add(name.value);
      let def = null;
      if (this.accept('=')) {
        def = this.expr();
        sawDefault = true;
      } else if (sawDefault) {
        throw this.error(`parameter '${name.value}' needs a default value because an earlier one has one`, name);
      }
      params.push({ name: name.value, def, line: name.line, col: name.col });
      if (!this.accept(',')) break;
    }
    this.expect(')', "')' to close the parameter list");
    return params;
  }

  // --- expressions -------------------------------------------------------

  expr() {
    return this.pipe();
  }

  pipe() {
    let left = this.coalesce();
    while (this.at('|>') || (this.at('newline') && this.nextAfterNewlines('|>'))) {
      this.skipNewlines();
      const op = this.advance();
      this.skipNewlines();
      const right = this.postfix();
      if (right.type === 'Call') {
        left = this.node('Call', op, { callee: right.callee, args: [left, ...right.args] });
      } else {
        left = this.node('Call', op, { callee: right, args: [left] });
      }
    }
    return left;
  }

  coalesce() {
    let left = this.or();
    while (this.at('??')) {
      const op = this.advance();
      this.skipNewlines();
      left = this.node('Logical', op, { op: '??', left, right: this.or() });
    }
    return left;
  }

  or() {
    let left = this.and();
    while (this.at('or')) {
      const op = this.advance();
      this.skipNewlines();
      left = this.node('Logical', op, { op: 'or', left, right: this.and() });
    }
    return left;
  }

  and() {
    let left = this.not();
    while (this.at('and')) {
      const op = this.advance();
      this.skipNewlines();
      left = this.node('Logical', op, { op: 'and', left, right: this.not() });
    }
    return left;
  }

  not() {
    if (this.at('not')) {
      const op = this.advance();
      return this.node('Not', op, { operand: this.not() });
    }
    return this.comparison();
  }

  comparison() {
    const left = this.range();
    if (COMPARE_OPS.has(this.tok.type)) {
      const op = this.advance();
      this.skipNewlines();
      const right = this.range();
      if (COMPARE_OPS.has(this.tok.type)) {
        throw this.error("comparisons can't be chained; write  a < b and b < c", this.tok);
      }
      return this.node('Compare', op, { op: op.type, left, right });
    }
    return left;
  }

  range() {
    const left = this.conversion();
    if (this.at('..') || this.at('..=')) {
      const op = this.advance();
      const right = this.conversion();
      return this.node('Range', op, { start: left, end: right, inclusive: op.type === '..=' });
    }
    return left;
  }

  conversion() {
    let left = this.additive();
    while (this.at('to')) {
      const op = this.advance();
      const unit = this.expect('unit', 'a unit');
      left = this.node('Convert', op, { expr: left, atoms: unit.value, unitTok: unit });
    }
    return left;
  }

  additive() {
    let left = this.multiplicative();
    while (this.at('+') || this.at('-')) {
      const op = this.advance();
      this.skipNewlines();
      left = this.node('Binary', op, { op: op.type, left, right: this.multiplicative() });
    }
    return left;
  }

  multiplicative() {
    let left = this.unary();
    while (this.at('*') || this.at('/') || this.at('%')) {
      const op = this.advance();
      this.skipNewlines();
      left = this.node('Binary', op, { op: op.type, left, right: this.unary() });
    }
    return left;
  }

  unary() {
    if (this.at('-')) {
      const op = this.advance();
      const operand = this.unary();
      // fold negative literals so `-5 m` is a constant
      if (operand.type === 'Num') return { ...operand, value: -operand.value, line: op.line, col: op.col };
      if (operand.type === 'QtyLit') return { ...operand, value: -operand.value, line: op.line, col: op.col };
      return this.node('Neg', op, { operand });
    }
    if (this.at('+')) {
      throw this.error("unary '+' is not supported; just write the number");
    }
    return this.power();
  }

  power() {
    const base = this.postfix();
    if (this.at('^')) {
      const op = this.advance();
      this.skipNewlines();
      const exp = this.unary(); // right associative: 2^3^2 = 2^(3^2); allows 2^-1
      return this.node('Binary', op, { op: '^', left: base, right: exp });
    }
    return base;
  }

  postfix() {
    let e = this.primary();
    for (;;) {
      if (this.at('(')) {
        const open = this.advance();
        const args = [];
        while (!this.at(')')) {
          args.push(this.expr());
          if (!this.accept(',')) break;
        }
        if (!this.at(')')) throw this.error(`expected ',' or ')' in the argument list, found ${this.describe(this.tok)}`);
        this.advance();
        e = this.node('Call', open, { callee: e, args });
      } else if (this.at('[')) {
        const open = this.advance();
        const index = this.expr();
        this.expect(']', "']'");
        e = this.node('Index', open, { obj: e, index });
      } else if (this.at('.')) {
        const dot = this.advance();
        const name = this.expect('ident', 'a field name after "."');
        e = this.node('Field', dot, { obj: e, name: name.value });
      } else {
        return e;
      }
    }
  }

  primary() {
    const t = this.tok;
    switch (t.type) {
      case 'num':
        this.advance();
        if (t.unit) return this.node('QtyLit', t, { value: t.value, atoms: t.unit });
        return this.node('Num', t, { value: t.value });
      case 'str':
        this.advance();
        return this.template(t);
      case 'true':
      case 'false':
        this.advance();
        return this.node('Bool', t, { value: t.type === 'true' });
      case 'nil':
        this.advance();
        return this.node('Nil', t, {});
      case 'ident':
        this.advance();
        return this.node('Ident', t, { name: t.value });
      case '(': {
        this.advance();
        const e = this.expr();
        this.expect(')', "')'");
        return e;
      }
      case '[':
        return this.list();
      case '{':
        return this.map();
      case 'if':
        return this.ifExpr();
      case 'fn': {
        this.advance();
        const params = this.params();
        const body = this.fnBody();
        return this.node('Fn', t, { name: null, params, body });
      }
      case 'unit':
        throw this.error('units come right after a number, e.g. 5 km (unit declarations must start a line)');
      case 'to':
        throw this.error("'to' converts a value: write  x to km");
      case 'eof':
        throw this.error('unexpected end of input');
      case 'newline':
        throw this.error('expected an expression but the line ended');
      default:
        throw this.error(`expected an expression but found ${this.describe(t)}`);
    }
  }

  /** A function body: a block, or a single expression (fn(x) x * 2). */
  fnBody() {
    if (this.at('{') && !this.looksLikeMap()) return this.block();
    if (this.at('newline') || this.at('eof')) throw this.error("expected '{' or an expression for the function body");
    const e = this.expr();
    return this.node('Block', e, { body: [this.node('ExprStmt', e, { expr: e })] });
  }

  /**
   * At '{': is this a map literal rather than a block? Blocks never start with
   * `name:` (Fathom has no labels), so `fn(p) {x: p}` can return a map.
   */
  looksLikeMap() {
    let q = this.p + 1;
    while (this.toks[q].type === 'newline') q++;
    const t = this.toks[q];
    if (t.type === 'ident' || t.type === 'str' || (t.type === 'num' && !t.unit) || KEYWORDS.has(t.type)) {
      return this.toks[q + 1].type === ':';
    }
    if (t.type === '[') {
      let depth = 0;
      for (; q < this.toks.length; q++) {
        const k = this.toks[q].type;
        if (k === '[') depth++;
        else if (k === ']' && --depth === 0) return this.toks[q + 1].type === ':';
        else if (k === 'eof') return false;
      }
    }
    return false;
  }

  template(t) {
    const parts = t.value;
    if (parts.length === 1 && typeof parts[0] === 'string') return this.node('Str', t, { value: parts[0] });
    const out = [];
    for (const part of parts) {
      if (typeof part === 'string') out.push(part);
      else {
        const sub = new Parser(part);
        const e = sub.expr();
        if (!sub.at('eof')) throw sub.error(`unexpected ${sub.describe(sub.tok)} in string interpolation`);
        out.push(e);
      }
    }
    return this.node('Template', t, { parts: out });
  }

  list() {
    const open = this.advance();
    const items = [];
    this.skipNewlines();
    while (!this.at(']')) {
      items.push(this.expr());
      this.skipNewlines();
      if (!this.accept(',')) break;
      this.skipNewlines();
    }
    if (!this.at(']')) throw this.error(`expected ',' or ']' in the list, found ${this.describe(this.tok)}`);
    this.advance();
    return this.node('List', open, { items });
  }

  map() {
    const open = this.advance();
    const entries = [];
    this.skipNewlines();
    while (!this.at('}')) {
      const kt = this.tok;
      let key;
      if (kt.type === 'ident' || KEYWORDS.has(kt.type)) {
        this.advance();
        key = this.node('Str', kt, { value: kt.value });
      } else if (kt.type === 'str' || (kt.type === 'num' && !kt.unit)) {
        key = this.primary();
      } else if (kt.type === '[') {
        this.advance();
        key = this.expr();
        this.expect(']', "']' after the computed key");
      } else {
        throw this.error(`expected a map key (a name, string, number or [expression]) but found ${this.describe(kt)}`);
      }
      this.expect(':', "':' after the map key");
      this.skipNewlines();
      const value = this.expr();
      entries.push({ key, value });
      this.skipNewlines();
      if (!this.accept(',')) break;
      this.skipNewlines();
    }
    if (!this.at('}')) throw this.error(`expected ',' or '}' in the map, found ${this.describe(this.tok)}`);
    this.advance();
    return this.node('Map', open, { entries });
  }

  ifExpr() {
    const t = this.advance();
    const cond = this.expr();
    if (!this.at('{')) throw this.error(`expected '{' after the if condition, found ${this.describe(this.tok)}`);
    const then = this.block();
    let otherwise = null;
    if (this.at('else') || (this.at('newline') && this.nextAfterNewlines('else'))) {
      this.skipNewlines();
      this.advance(); // else
      if (this.at('if')) {
        const inner = this.ifExpr();
        otherwise = this.node('Block', inner, { body: [this.node('ExprStmt', inner, { expr: inner })] });
      } else {
        otherwise = this.block();
      }
    }
    return this.node('If', t, { cond, then, otherwise });
  }
}

export function parse(source) {
  const tokens = new Lexer(source).tokenize();
  return new Parser(tokens).parseProgram();
}
