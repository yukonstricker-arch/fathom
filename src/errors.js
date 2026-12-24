// Fathom — error type and pretty error formatting.

export class FathomError extends Error {
  /**
   * @param {string} message  human readable message
   * @param {{line:number,col:number,len?:number}|null} pos  source position
   * @param {string} kind  'syntax' | 'compile' | 'runtime'
   */
  constructor(message, pos = null, kind = 'runtime') {
    super(message);
    this.name = 'FathomError';
    this.pos = pos;
    this.kind = kind;
    this.hint = null;
    this.trace = [];      // [{name, line, col}] innermost call first
    this.traceCount = 0;  // total frames (trace is capped)
    this.value = undefined; // value passed to error(...) by user code
  }

  withHint(hint) {
    this.hint = hint;
    return this;
  }

  addFrame(name, pos) {
    this.traceCount++;
    const line = pos ? pos.line : 0;
    const col = pos ? pos.col : 0;
    const last = this.trace[this.trace.length - 1];
    if (last && last.name === name && last.line === line && last.col === col) {
      last.count++; // recursion: collapse identical frames
    } else if (this.trace.length < 10) {
      this.trace.push({ name, line, col, count: 1 });
    } else {
      this.omitted = (this.omitted || 0) + 1;
    }
  }
}

/** Lines of the source, computed lazily and cached per source string. */
let cachedSource = null;
let cachedLines = null;
function sourceLines(source) {
  if (source !== cachedSource) {
    cachedSource = source;
    cachedLines = source.split(/\r?\n/);
  }
  return cachedLines;
}

/**
 * Render an error the way the CLI and playground show it:
 *
 *   error: cannot add length (m) and time (s)
 *     --> trip.fathom:3:13
 *      |
 *    3 | let x = 3 m + 2 s
 *      |             ^
 */
export function formatError(err, source = '', filename = '<input>') {
  if (!(err instanceof FathomError)) {
    return `internal error: ${err && err.message ? err.message : String(err)}`;
  }
  const label = err.kind === 'syntax' ? 'syntax error' : 'error';
  const out = [`${label}: ${err.message}`];
  const pos = err.pos;
  if (pos && pos.line > 0) {
    const lines = sourceLines(source);
    const lineText = lines[pos.line - 1];
    out.push(`  --> ${filename}:${pos.line}:${pos.col}`);
    if (lineText !== undefined) {
      const num = String(pos.line);
      const pad = ' '.repeat(num.length);
      // Expand tabs so the caret lines up.
      const shown = lineText.replace(/\t/g, '    ');
      const before = lineText.slice(0, Math.max(0, pos.col - 1)).replace(/\t/g, '    ');
      const caretLen = Math.max(1, Math.min(pos.len || 1, Math.max(1, shown.length - before.length)));
      out.push(` ${pad} |`);
      out.push(` ${num} | ${shown}`);
      out.push(` ${pad} | ${' '.repeat(before.length)}${'^'.repeat(caretLen)}`);
    }
  }
  if (err.hint) out.push(`  hint: ${err.hint}`);
  if (err.trace.length) {
    for (const f of err.trace) {
      out.push(`  in ${f.name}() called at line ${f.line}${f.count > 1 ? ` (${f.count} times)` : ''}`);
    }
    if (err.omitted) out.push(`  ... and ${err.omitted} more calls`);
  }
  return out.join('\n');
}
