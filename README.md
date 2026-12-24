<p align="center">
  <img src="logo/fathom-logo.svg" alt="Fathom — numbers that know their units" width="420">
</p>

**Fathom** is a lightweight, fast scripting language where **numbers know their units**.

Write `5 km`, `9.81 m/s^2` or `1.5 GB` and Fathom keeps track of what your numbers
*mean*. It converts automatically, and it stops you when a calculation stops
making sense — adding a length to a time, forgetting the factor of 8 between
bits and bytes, or treating a pace as a speed.

```fathom
let trip = 3 km + 450 m
let time = 40 min
print(trip / time to km/h)            # => 5.175 km/h

let download = 1.5 GB
let speed = 100 Mbps                  # bits, not bytes — Fathom knows
print(download / speed to s)          # => 120 s
```

```fathom
let speed = 30 m/s
print(speed + 10 m)
# error: cannot add speed (m/s) and length (m)
```

![The Fathom playground: the downloads example in the editor, with its output on the right](docs/screenshot.png)

> The name: a **fathom** is a unit of depth (six feet), and *to fathom*
> something is to understand it. The logo is a sailor's lead line — the
> weighted, marked rope used to measure depth in fathoms.

## What it's for

Fathom is a general-purpose scripting language (variables, functions, closures,
loops, lists, maps, pipes, error handling), specialised for the calculations
where real-world units matter:

* **engineering and physics** — forces, energy, pressure, orbits
* **data and infrastructure** — file sizes, bandwidth, storage, transfer times
* **everyday estimates** — trips, fuel, recipes, solar panels, budgets
* **money and custom units** — declare `unit usd`, `unit eur = 1.08 usd`
* **teaching** — dimensional analysis that explains its own mistakes

It is small (a single dependency-free package of about 4,500 lines), starts instantly,
and runs anywhere JavaScript does: the command line, or a web page.

## How to run it

Requires [Node.js](https://nodejs.org) 18 or newer. There are no dependencies to install.

```bash
git clone https://github.com/yukonstricker-arch/fathom.git
cd fathom
node bin/fathom.js examples/hello.fathom     # run a program
node bin/fathom.js                           # interactive REPL
npm test                                     # run the test suite
npm link                                     # optional: install the `fathom` command
```

```
fathom                   start the interactive REPL
fathom FILE [ARGS...]    run a program; ARGS are available as the list `args`
fathom -e CODE           run CODE
fathom --check FILE      report errors in FILE without running it
fathom --units           list the built-in units
```

To try it without installing anything, open **`playground/index.html`** in a
browser (shown in the screenshot above). It runs the same interpreter in the
page, with all the example programs and a quick reference.

## A tour

```fathom
# Variables: `let` is fixed, `var` can change
let g = 9.81 m/s^2
var total = 0 m

# Functions; the last expression is the result
fn fall_time(height) sqrt(2 * height / g)
print(round(fall_time(100 m), 2))                # => 4.52 s

# Units combine, cancel and convert
print(60 km/h * 30 min)                          # => 30 km
print(1 km / 1 m)                                # => 1000
print(26.2 mi to km)                             # => 42.1648128 km

# Your own units
unit usd
unit eur = 1.08 usd
print(fixed(45 L * 1.79 eur/L to usd, 2))        # => 86.99 usd

# Lists, maps and pipes
let planets = [{name: "Mars", radius: 3389.5 km}, {name: "Earth", radius: 6371 km}]
for p in planets {
  print(p.name, round(4 / 3 * pi * p.radius ^ 3 to km^3))
}
# => Mars 163115609799 km^3
# => Earth 1083206916846 km^3
let words = "the cat sat on the mat" |> split |> filter(fn(w) len(w) > 2)
print(words |> join(", "))                       # => the, cat, sat, the, mat

# Errors are values you can catch
try { 5 kg + 2 m } catch e { print("caught:", e) }   # => caught: cannot add mass (kg) and length (m)
```

Read the full **[language guide](docs/guide.md)** and the list of
**[built-in units](docs/units.md)** (over 370 names: SI with prefixes,
imperial, data, time, money-ready custom units). Every code example in this
README and the docs is executed by the test suite.

## Design

* **Units are part of the value.** `5 km` is stored as 5 kilometres, printed
  the way you wrote it, and converted only when needed.
* **Strict where it matters.** No adding plain numbers to lengths, no truthy
  integers, no `"a" + 1`. Conditions must be booleans.
* **Helpful errors.** Every error names the line, points at the problem and
  usually suggests a fix (`did you mean 'km'?`, `'s' is a unit; units go right
  after a number`, …).
* **Fast.** Source is compiled to a tree of JavaScript closures with every
  variable resolved to a slot ahead of time; plain-number arithmetic runs at
  native speed and unit arithmetic is cached per unit pair.
* **Safe to experiment.** Runaway recursion becomes a clean error, Ctrl+C
  interrupts the REPL, and the playground runs code in a worker with a Stop button.

## Performance

Measured with `node tools/bench.js` (Node 22 vs. CPython 3.13, same machine,
best of three):

| benchmark | Fathom | Python | |
|---|---|---|---|
| `while` loop, 5M iterations of arithmetic | 167 ms | 406 ms | **2.4× faster** |
| `for` over a range, 5M iterations | 109 ms | 258 ms | **2.4× faster** |
| 200k map inserts and lookups | 41 ms | 35 ms | 0.9× |
| `fib(27)`, recursive calls | 22 ms | 16 ms | 0.7× |
| build/map/filter/sum 1M-element list | 172 ms | 97 ms | 0.6× |
| 1M-step physics simulation **with units** | 178 ms | — | |

Timings vary by about ±20% between runs. Unit-carrying arithmetic costs about
twice as much as plain numbers.

## Project layout

```
bin/fathom.js        command-line tool and REPL
src/lexer.js         tokens, unit suffixes, string interpolation
src/parser.js        recursive-descent parser → AST
src/compiler.js      scope resolution and closure compilation
src/units.js         unit registry, dimensions, conversions
src/ops.js           operators for every type
src/builtins.js      the standard library
src/values.js        value types, printing, equality
examples/            showcase programs
tests/               test suite (run: npm test)
tools/               fuzzer, benchmarks, playground builder, docs generator
playground/          the browser playground (single HTML file)
editors/vscode/      syntax highlighting for VS Code
logo/                logo in SVG and PNG
```

## Testing

```bash
npm test                    # test cases, error messages, API, docs, examples
node tools/fuzz.js 50000    # random-mutation fuzzing: no internal crashes allowed
```

The suite includes 9,000 randomly generated unit expressions checked against an
independent SI calculation, and more than 100 tests of error messages. The fuzzer
has run hundreds of thousands of mutated programs without an internal error.

## How this repository was restored

Fathom was first built in a temporary cloud workspace that was reclaimed before
anything was pushed. This repository was rebuilt from the two copies that
survived: the published browser playground, and the full record of the session
that wrote the code.

**Copied exactly from the published playground**

* The interpreter's code in `src/` (all modules except `cli-worker.js`). The
  playground embeds a bundled copy of it.
* The seven programs in `examples/`.
* `playground/template.html`.

As a check, rebuilding the playground from this repository gives a page that is
byte-for-byte identical to the published one.

**Copied from the original session's code**

`bin/fathom.js`, `src/cli-worker.js`, everything in `tests/` and `tools/`,
`docs/guide.md`, `logo/fathom-mark.svg`, `editors/vscode/` (except the grammar),
`package.json`, `LICENSE` and `.gitignore`. Each was copied as originally written,
with every later change from that session applied in order.

**Restored by a script rather than copied**

* The `import` and `export` lines in `src/`. The bundler had removed them, so
  they were put back from the bundle's module list, in the original order. The
  code that runs is unchanged.
* Generated files, rebuilt with the original scripts: `docs/units.md`,
  `playground/index.html` and `playground/fragment.html`, the logo SVGs with the
  wordmark and all logo PNGs, and the VS Code grammar.

**Written new for this repository**

* In this README: the screenshot, the *How to run it* section with the real
  clone address, the benchmark table (re-measured on the new machine), and this
  section.
* `docs/screenshot.png`.

Nothing from the original project is known to be missing.

## License

MIT
