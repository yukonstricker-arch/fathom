// Fathom — lexer.
//
// Notable rules:
//  * A unit may follow a number literal: `9.81 m/s^2`, `5km`, `1 J/(kg*K)`.
//    The unit is a contiguous run (no spaces inside), so `10 m / 2` divides.
//  * After the keyword `to`, a unit is expected: `speed to km/h`.
//  * Newlines end statements, except inside ( ) and [ ].
//  * Strings support interpolation: "speed: {v to km/h}".

import { FathomError } from './errors.js';

export const KEYWORDS = new Set([
  'let', 'var', 'fn', 'return', 'if', 'else', 'while', 'for', 'in', 'break', 'continue',
  'true', 'false', 'nil', 'and', 'or', 'not', 'to', 'unit', 'try', 'catch',
]);

const SUPERSCRIPTS = { '⁰': 0, '¹': 1, '²': 2, '³': 3, '⁴': 4, '⁵': 5, '⁶': 6, '⁷': 7, '⁸': 8, '⁹': 9 };

const ID_START = /[\p{L}_]/u;
const ID_PART = /[\p{L}\p{Nd}_]/u;

function isDigit(c) {
  return c >= '0' && c <= '9';
}

function isIdStart(c) {
  return c !== undefined && c !== '' && ID_START.test(c);
}

function isIdPart(c) {
  return c !== undefined && c !== '' && ID_PART.test(c);
}

export class Token {
  constructor(type, value, line, col, len) {
    this.type = type; // 'num' | 'str' | 'ident' | 'unit' | 'newline' | 'eof' | keyword | operator
    this.value = value;
    this.line = line;
    this.col = col;
    this.len = len;
  }
}

// Longest operators first.
const OPERATORS = [
  '..=', '|>', '??', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '..',
  '+', '-', '*', '/', '%', '^', '=', '<', '>', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';',
];

export class Lexer {
  constructor(source) {
    this.src = source;
    this.i = 0;
    this.line = 1;
    this.col = 1;
    this.tokens = [];
    this.brackets = []; // stack of '(' '[' '{' to decide if newlines matter
  }

  error(msg, line = this.line, col = this.col, len = 1) {
    return new FathomError(msg, { line, col, len }, 'syntax');
  }

  peek(o = 0) {
    return this.src[this.i + o];
  }

  /** Read one code point (handles astral characters). */
  peekCp() {
    const cp = this.src.codePointAt(this.i);
    return cp === undefined ? undefined : String.fromCodePoint(cp);
  }

  advance(n = 1) {
    for (let k = 0; k < n; k++) {
      const c = this.src[this.i++];
      if (c === '\n') {
        this.line++;
        this.col = 1;
      } else {
        this.col++;
      }
    }
  }

  advanceCp() {
    const c = this.peekCp();
    this.i += c.length;
    this.col++;
    return c;
  }

  newlinesMatter() {
    const n = this.brackets.length;
    return n === 0 || this.brackets[n - 1] === '{';
  }

  push(type, value, line, col, len) {
    const t = new Token(type, value, line, col, len);
    this.tokens.push(t);
    return t;
  }

  /** Tokenize the whole source. */
  tokenize() {
    for (;;) {
      const t = this.next();
      if (t === null) continue;
      if (t.type === 'eof') break;
    }
    return this.tokens;
  }

  skipSpaceAndComments() {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\r') {
        this.advance();
      } else if (c === '#') {
        while (this.i < this.src.length && this.peek() !== '\n') this.advance();
      } else if (c === '\\' && (this.peek(1) === '\n' || (this.peek(1) === '\r' && this.peek(2) === '\n'))) {
        // explicit line continuation
        this.advance(this.peek(1) === '\n' ? 2 : 3);
      } else {
        return;
      }
    }
  }

  /** Produce the next token (also appended to this.tokens). Returns null for skipped input. */
  next() {
    this.skipSpaceAndComments();
    const line = this.line;
    const col = this.col;
    if (this.i >= this.src.length) {
      if (this.brackets.length) {
        // let the parser report the unclosed bracket with a good position
      }
      this.pushNewline(line, col);
      return this.push('eof', null, line, col, 1);
    }
    const c = this.peek();

    if (c === '\n') {
      this.advance();
      if (this.newlinesMatter()) this.pushNewline(line, col);
      return null;
    }
    if (isDigit(c) || (c === '.' && isDigit(this.peek(1)) && !this.prevIsValue())) {
      return this.number();
    }
    if (c === '"') return this.string();

    const cp = this.peekCp();
    if (isIdStart(cp)) {
      const word = this.identifier();
      if (KEYWORDS.has(word)) {
        const last = this.tokens[this.tokens.length - 1];
        // after '.', any word is a field name: route.to, config.in
        if (last !== undefined && last.type === '.') return this.push('ident', word, line, col, word.length);
        const t = this.push(word, word, line, col, word.length);
        // `to` converts, except as a map key: {from: "A", to: "B"}
        if (word === 'to' && !this.nextNonSpaceIs(':')) this.unitAfterTo(t);
        return t;
      }
      return this.push('ident', word, line, col, word.length);
    }

    // friendly errors for operators from other languages
    const two = c + (this.peek(1) ?? '');
    if (two === '&&') throw this.error("use 'and' instead of '&&'", line, col, 2);
    if (two === '||') throw this.error("use 'or' instead of '||'", line, col, 2);
    if (two === '**') throw this.error("use '^' for powers, e.g. 2^10", line, col, 2);
    if (two === '=>' ) throw this.error("lambdas are written fn(x) x * 2", line, col, 2);
    if (two === '//') throw this.error("comments start with '#'", line, col, 2);
    if (c === '!' && this.peek(1) !== '=') throw this.error("use 'not' instead of '!'", line, col, 1);

    for (const op of OPERATORS) {
      if (this.src.startsWith(op, this.i)) {
        this.advance(op.length);
        if (op === '(' || op === '[' || op === '{') this.brackets.push(op);
        else if (op === ')' || op === ']' || op === '}') this.brackets.pop();
        return this.push(op, op, line, col, op.length);
      }
    }
    throw this.error(`unexpected character '${cp}'`, line, col, 1);
  }

  pushNewline(line, col) {
    const last = this.tokens[this.tokens.length - 1];
    if (last === undefined || last.type === 'newline') return;
    this.push('newline', null, line, col, 1);
  }

  nextNonSpaceIs(ch) {
    let j = this.i;
    while (this.src[j] === ' ' || this.src[j] === '\t') j++;
    return this.src[j] === ch;
  }

  prevIsValue() {
    const last = this.tokens[this.tokens.length - 1];
    return last !== undefined && (last.type === 'ident' || last.type === 'num' || last.type === ')' || last.type === ']');
  }

  identifier() {
    let s = '';
    while (this.i < this.src.length) {
      const c = this.peekCp();
      if (!isIdPart(c)) break;
      s += this.advanceCp();
    }
    return s;
  }

  number() {
    const line = this.line;
    const col = this.col;
    const start = this.i;
    const digits = () => {
      let any = false;
      while (isDigit(this.peek()) || (this.peek() === '_' && isDigit(this.peek(1)) && any)) {
        this.advance();
        any = true;
      }
      return any;
    };
    digits();
    if (this.peek() === '.' && isDigit(this.peek(1))) {
      this.advance();
      digits();
    }
    if ((this.peek() === 'e' || this.peek() === 'E')) {
      const sign = this.peek(1) === '+' || this.peek(1) === '-' ? 1 : 0;
      if (isDigit(this.peek(1 + sign))) {
        this.advance(1 + sign);
        digits();
      }
    }
    const text = this.src.slice(start, this.i);
    const value = Number(text.replace(/_/g, ''));
    if (!Number.isFinite(value)) throw this.error(`number '${text}' is too large`, line, col, text.length);
    const len = this.i - start;
    const tok = this.push('num', value, line, col, len);
    tok.unit = this.maybeUnit();
    if (tok.unit) tok.len = this.i - start;
    return tok;
  }

  /** After a number: optional spaces then a unit (unless the word is a keyword). */
  maybeUnit() {
    const save = { i: this.i, line: this.line, col: this.col };
    while (this.peek() === ' ' || this.peek() === '\t') this.advance();
    const c = this.peekCp();
    if (!isIdStart(c)) {
      Object.assign(this, save);
      return null;
    }
    // look at the whole word: keywords end the number (e.g. `if x > 5 and y`)
    const wordStart = { i: this.i, line: this.line, col: this.col };
    const word = this.identifier();
    Object.assign(this, wordStart);
    if (KEYWORDS.has(word)) {
      Object.assign(this, save);
      return null;
    }
    return this.unitExpr();
  }

  /** After `to`: a unit is required. */
  unitAfterTo(tok) {
    while (this.peek() === ' ' || this.peek() === '\t') this.advance();
    const line = this.line;
    const col = this.col;
    const c = this.peekCp();
    if (!(isIdStart(c) || (c === '(' && isIdStart(this.src[this.i + 1])))) {
      throw this.error("expected a unit after 'to' (for example: to km/h)", line, col, 1);
    }
    const atoms = this.unitExpr();
    this.push('unit', atoms, line, col, this.col - col);
  }

  /**
   * unit_expr   := unit_factor (('*' | '·' | '/') unit_factor)*
   * unit_factor := NAME ('^' INT | superscript)? | '(' unit_expr ')' ('^' INT)?
   * Returns a flat list of atoms {name, exp, line, col}.
   */
  unitExpr() {
    let atoms = this.unitFactor();
    for (;;) {
      const c = this.peek();
      if ((c === '*' || c === '·' || c === '/') && this.unitFactorStartsAt(this.i + 1)) {
        this.advance();
        const f = this.unitFactor();
        if (c === '/') for (const a of f) a.exp = -a.exp;
        atoms = atoms.concat(f);
      } else {
        return atoms;
      }
    }
  }

  unitFactorStartsAt(j) {
    const cp = this.src.codePointAt(j);
    if (cp === undefined) return false;
    const c = String.fromCodePoint(cp);
    if (isIdStart(c)) return true;
    // '(' starts a unit group only if a unit name follows: `3 m/(2 s)` is division.
    if (c === '(') {
      const cp2 = this.src.codePointAt(j + 1);
      return cp2 !== undefined && isIdStart(String.fromCodePoint(cp2));
    }
    return false;
  }

  unitFactor() {
    const line = this.line;
    const col = this.col;
    let atoms;
    if (this.peek() === '(') {
      this.advance();
      atoms = this.unitExpr();
      if (this.peek() !== ')') throw this.error("expected ')' to close the unit", this.line, this.col, 1);
      this.advance();
    } else {
      if (!isIdStart(this.peekCp())) throw this.error('expected a unit name', line, col, 1);
      const name = this.identifier();
      atoms = [{ name, exp: 1, line, col, len: [...name].length }];
    }
    const exp = this.unitExponent();
    if (exp !== 1) for (const a of atoms) a.exp *= exp;
    return atoms;
  }

  unitExponent() {
    if (this.peek() === '^') {
      const neg = this.peek(1) === '-';
      const d = this.peek(neg ? 2 : 1);
      if (isDigit(d)) {
        this.advance(neg ? 2 : 1);
        let s = '';
        while (isDigit(this.peek())) {
          s += this.peek();
          this.advance();
        }
        const n = Number(s);
        return neg ? -n : n;
      }
      return 1;
    }
    let neg = false;
    let s = '';
    let j = this.i;
    if (this.src[j] === '⁻') {
      neg = true;
      j++;
    }
    while (SUPERSCRIPTS[this.src[j]] !== undefined) {
      s += SUPERSCRIPTS[this.src[j]];
      j++;
    }
    if (s === '') return 1;
    this.advance(j - this.i);
    const n = Number(s);
    return neg ? -n : n;
  }

  string() {
    const line = this.line;
    const col = this.col;
    this.advance(); // opening quote
    const parts = []; // strings and token arrays (interpolations)
    let buf = '';
    for (;;) {
      if (this.i >= this.src.length) {
        const e = this.error('unterminated string (missing the closing ")', line, col, 1);
        e.incomplete = true;
        throw e;
      }
      const c = this.peek();
      if (c === '"') {
        this.advance();
        break;
      }
      if (c === '\\') {
        const escLine = this.line;
        const escCol = this.col;
        this.advance();
        const e = this.peek();
        this.advance();
        switch (e) {
          case 'n': buf += '\n'; break;
          case 't': buf += '\t'; break;
          case 'r': buf += '\r'; break;
          case '0': buf += '\0'; break;
          case '\\': buf += '\\'; break;
          case '"': buf += '"'; break;
          case '{': buf += '{'; break;
          case '}': buf += '}'; break;
          case 'u': {
            if (this.peek() !== '{') throw this.error('expected \\u{XXXX}', escLine, escCol, 2);
            this.advance();
            let hex = '';
            while (/[0-9a-fA-F]/.test(this.peek() ?? '')) {
              hex += this.peek();
              this.advance();
            }
            if (this.peek() !== '}' || hex === '' || hex.length > 6) throw this.error('bad \\u{...} escape', escLine, escCol, 2);
            this.advance();
            const cp = parseInt(hex, 16);
            if (cp > 0x10ffff) throw this.error('bad \\u{...} escape: code point too large', escLine, escCol, 2);
            buf += String.fromCodePoint(cp);
            break;
          }
          default:
            throw this.error(`unknown escape '\\${e ?? ''}' (to write a backslash use \\\\)`, escLine, escCol, 2);
        }
        continue;
      }
      if (c === '{') {
        if (buf) parts.push(buf);
        buf = '';
        parts.push(this.interpolation());
        continue;
      }
      if (c === '}') {
        throw this.error("unmatched '}' in string (write \\} for a literal brace)", this.line, this.col, 1);
      }
      buf += c;
      this.advance();
    }
    if (buf || parts.length === 0) parts.push(buf);
    const tok = this.push('str', parts, line, col, this.col - col);
    return tok;
  }

  /** Lex the tokens of `{ expr }` inside a string. Returns the token list. */
  interpolation() {
    const openLine = this.line;
    const openCol = this.col;
    this.advance(); // '{'
    const saved = this.tokens;
    const savedBrackets = this.brackets;
    this.tokens = [];
    this.brackets = ['(']; // newlines inside an interpolation don't matter
    let depth = 0;
    const unterminated = () => {
      const e = this.error("unterminated '{' in string (missing '}', or write \\{ for a literal brace)", openLine, openCol, 1);
      e.incomplete = true;
      return e;
    };
    for (;;) {
      this.skipSpaceAndComments();
      if (this.i >= this.src.length) throw unterminated();
      const c = this.peek();
      if (c === '}' && depth === 0) {
        this.advance();
        break;
      }
      let t;
      try {
        t = this.next();
      } catch (e) {
        // `"a {b"` : the closing quote was taken as the start of a new string
        if (e.incomplete) throw unterminated();
        throw e;
      }
      if (t === null) continue;
      if (t.type === '{') depth++;
      else if (t.type === '}') depth--;
      else if (t.type === 'eof') throw unterminated();
    }
    const toks = this.tokens.filter((t) => t.type !== 'newline');
    if (toks.length === 0) throw this.error('empty {} in string (write \\{ for a literal brace)', openLine, openCol, 1);
    toks.push(new Token('eof', null, this.line, this.col - 1, 1));
    this.tokens = saved;
    this.brackets = savedBrackets;
    return toks;
  }
}

export function tokenize(source) {
  return new Lexer(source).tokenize();
}
