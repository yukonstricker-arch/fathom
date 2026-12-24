// Builds the browser playground: node tools/build-playground.js
//
// Bundles src/*.js into one script (each module in its own function scope),
// embeds it and the example programs into playground/template.html, and writes:
//   playground/index.html     a complete page you can open directly
//   playground/fragment.html  the same page without <html>/<head>/<body> (for hosts that add them)

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORDER = ['errors.js', 'units.js', 'values.js', 'ops.js', 'compiler.js', 'builtins.js', 'lexer.js', 'parser.js', 'index.js'];

function bundleModule(file) {
  let src = readFileSync(join(root, 'src', file), 'utf8');
  const head = [];
  const exportsList = [];

  // imports -> destructuring from already-loaded modules
  src = src.replace(/^import \* as (\w+) from '\.\/([\w-]+\.js)';$/gm, (_, name, mod) => {
    head.push(`const ${name} = __mods['${mod}'];`);
    return '';
  });
  src = src.replace(/^import \{([^}]+)\} from '\.\/([\w-]+\.js)';$/gm, (_, names, mod) => {
    const parts = names.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/, ': '));
    head.push(`const { ${parts.join(', ')} } = __mods['${mod}'];`);
    return '';
  });
  if (/^import /m.test(src)) throw new Error(`${file}: unsupported import`);

  // exports
  src = src.replace(/^export \{([^}]+)\};$/gm, (_, names) => {
    for (const n of names.split(',').map((s) => s.trim()).filter(Boolean)) exportsList.push(n.replace(/\s+as\s+/, ': '));
    return '';
  });
  src = src.replace(/^export (function|class|const|let) (\w+)/gm, (_, kind, name) => {
    exportsList.push(name);
    return `${kind} ${name}`;
  });
  if (/^export /m.test(src)) throw new Error(`${file}: unsupported export`);

  return `// ---- src/${file}\n(function () {\n${head.join('\n')}\n${src}\n__mods['${file}'] = { ${exportsList.join(', ')} };\n})();\n`;
}

export function bundle() {
  return `'use strict';\nconst __mods = {};\n${ORDER.map(bundleModule).join('\n')}`;
}

const WORKER_GLUE = `
// ---- playground worker
const { Interpreter, formatError } = __mods['index.js'];
self.onmessage = (event) => {
  const { source } = event.data;
  let buf = '';
  let total = 0;
  let last = Date.now();
  const LIMIT = 2000000;
  const flush = () => {
    if (buf) self.postMessage({ type: 'out', text: buf });
    buf = '';
    last = Date.now();
  };
  const out = (text) => {
    total += text.length;
    if (total > LIMIT) {
      flush();
      const e = new Error('output limit reached (2 MB); stopping');
      e.outputLimit = true;
      throw e;
    }
    buf += text;
    if (buf.length > 16384 || Date.now() - last > 40) flush();
  };
  const interp = new Interpreter({ out, maxDepth: 20000 });
  const t0 = performance.now();
  try {
    interp.run(source);
    flush();
    self.postMessage({ type: 'done', ok: true, ms: performance.now() - t0 });
  } catch (e) {
    flush();
    const text = e && e.outputLimit ? e.message : formatError(e, source, 'playground');
    const line = e && e.pos ? e.pos.line : 0;
    self.postMessage({ type: 'done', ok: false, error: text, line, ms: performance.now() - t0 });
  }
};
`;

function examples() {
  const order = ['hello', 'physics', 'downloads', 'road_trip', 'solar', 'recipe', 'algorithms'];
  const files = readdirSync(join(root, 'examples')).filter((f) => f.endsWith('.fathom')).map((f) => f.replace('.fathom', ''));
  const names = [...order.filter((n) => files.includes(n)), ...files.filter((n) => !order.includes(n)).sort()];
  return names.map((name) => ({ name, source: readFileSync(join(root, 'examples', name + '.fathom'), 'utf8') }));
}

function main() {
  const workerSource = bundle() + WORKER_GLUE;
  if (/<\/script/i.test(workerSource)) throw new Error('bundle contains </script');
  const exampleJson = JSON.stringify(examples()).replace(/</g, '\\u003c');
  const mark = readFileSync(join(root, 'logo', 'fathom-mark.svg'), 'utf8')
    .replace(/<\?xml[^>]*>/, '')
    .replace('width="128" height="128"', 'width="36" height="36" aria-hidden="true"')
    .replace(' role="img" aria-label="Fathom logo"', '')
    .replace(/<title>.*?<\/title>/, '');
  const builtinNames = JSON.stringify(Object.keys(__builtinNamesHack()));

  let page = readFileSync(join(root, 'playground', 'template.html'), 'utf8');
  page = page
    .replace('/*@WORKER_SOURCE@*/', () => workerSource)
    .replace('/*@EXAMPLES@*/', () => exampleJson)
    .replace('/*@BUILTINS@*/', () => builtinNames)
    .replace('<!--@MARK@-->', () => mark);
  if (/@(WORKER_SOURCE|EXAMPLES|BUILTINS|MARK)@/.test(page)) throw new Error('unfilled placeholder');
  writeFileSync(join(root, 'playground', 'fragment.html'), page);

  const titleMatch = page.match(/<title>.*?<\/title>/);
  const full = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n${titleMatch[0]}\n<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(readFileSync(join(root, 'logo', 'fathom-mark.svg'), 'utf8'))}">\n</head>\n<body>\n${page.replace(titleMatch[0], '')}\n</body>\n</html>\n`;
  writeFileSync(join(root, 'playground', 'index.html'), full);
  console.log(`wrote playground/index.html (${(full.length / 1024).toFixed(0)} KB) and playground/fragment.html`);
}

// Built-in names for syntax highlighting, read from the real standard library.
function __builtinNamesHack() {
  const src = readFileSync(join(root, 'src', 'builtins.js'), 'utf8');
  const names = {};
  for (const m of src.matchAll(/(?:def|math1|str1)\('(\w+)'/g)) names[m[1]] = true;
  for (const m of src.matchAll(/g\.set\('(\w+)'/g)) names[m[1]] = true;
  return names;
}

main();
