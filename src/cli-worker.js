// Fathom — CLI worker thread. Runs programs on a thread with a large stack so
// deep recursion works, and so a runaway REPL entry can be interrupted.

import { parentPort, workerData } from 'node:worker_threads';
import { Interpreter, formatError, display } from './index.js';

let buf = '';
let lastFlush = Date.now();

function flush() {
  if (buf) {
    parentPort.postMessage({ type: 'out', text: buf });
    buf = '';
  }
  lastFlush = Date.now();
}

function out(text) {
  buf += text;
  // batch output for speed, but keep slow programs feeling live
  if (buf.length > 65536 || Date.now() - lastFlush > 50) flush();
}

const interp = new Interpreter({ out, maxDepth: workerData.maxDepth, args: workerData.args });

function report(e, source, filename) {
  flush();
  const internal = !(e && e.name === 'FathomError');
  const text = internal ? `internal error: ${e && e.stack ? e.stack : e}` : formatError(e, source, filename);
  parentPort.postMessage({ type: 'error', text: text + '\n' });
}

if (workerData.mode === 'run') {
  let code = 0;
  try {
    interp.run(workerData.source);
  } catch (e) {
    report(e, workerData.source, workerData.filename);
    code = 1;
  }
  flush();
  parentPort.postMessage({ type: 'done', code });
} else {
  // REPL: evaluate entries sent by the main thread, one at a time
  parentPort.on('message', (msg) => {
    if (msg.type !== 'eval') return;
    let echo = null;
    let ok = true;
    try {
      const v = interp.run(msg.source, { repl: true });
      if (v !== null && v !== undefined) echo = display(v, true);
    } catch (e) {
      report(e, msg.source, '<repl>');
      ok = false;
    }
    flush();
    parentPort.postMessage({ type: 'result', echo, ok });
  });
  parentPort.postMessage({ type: 'ready' });
}
