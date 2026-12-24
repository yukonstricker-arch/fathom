# The Fathom Language Guide

Fathom is a small, fast scripting language where **numbers carry units**. It is
built for calculations that touch the real world — physics and engineering,
data sizes and bandwidth, money and time, recipes and road trips — where the
classic bug is not a crash but a wrong number: adding metres to feet, forgetting
a factor of 8 between bits and bytes, or dividing by hours instead of seconds.

In Fathom those mistakes are caught, and conversions happen automatically:

```fathom
let distance = 42.195 km             # a marathon
let time = 2 h + 35 min
print(distance / time to km/h)       # => 16.3335483870968 km/h
print(time / distance to min/mi)     # => 5.91179808034127 min/mi
```

Ask for something that doesn't make sense and Fathom says so, instead of
printing a plausible-looking wrong number:

```fathom
let distance = 42.195 km
let time = 2 h + 35 min
print(distance / time to min/mi)
# error: cannot convert speed (km/h) to time/length (min/mi)
```

Speed is distance per time; a running pace is time per distance. Mixing them
up is exactly the kind of slip Fathom exists to catch.

Every example in this guide is run by the test suite, and the `# =>` comments
show the real output.

---

## 1. Running Fathom

```bash
fathom                        # interactive REPL
fathom program.fathom         # run a file
fathom -e 'print(5 km to mi)' # run a snippet
fathom --check program.fathom # find errors without running
fathom --units                # list every built-in unit
```

Fathom needs Node.js 18 or newer and has no dependencies. Programs use the
`.fathom` file extension. The REPL shows the value of each expression. Press
Ctrl+C to interrupt a long-running computation; this also starts a fresh
session, so earlier definitions are forgotten.

---

## 2. Basics

```fathom
# Comments start with '#'.
let name = "Ada"          # let: a value that never changes
var count = 0             # var: a variable you can reassign
count += 1
print("hello, {name}! count = {count}")   # => hello, Ada! count = 1
```

Statements end at a newline (or `;`). A line continues automatically when it
ends with an operator or a comma, or when brackets are still open, and a line
may start with `|>` to continue a pipeline. A trailing `\` also continues a line.

### Values

| type | examples |
|---|---|
| number | `42`, `3.14`, `1_000_000`, `6.02e23`, `.5` |
| quantity | `5 km`, `9.81 m/s^2`, `3 m²`, `1 J/(kg*K)` |
| string | `"text"`, `"total: {x + 1}"` |
| bool | `true`, `false` |
| nil | `nil` |
| list | `[1, 2, 3]` |
| map | `{name: "Ada", "with space": 1, [key_expr]: 2}` |
| range | `0..10` (excludes 10), `1..=10` (includes 10) |
| function | `fn(x) x * 2` |

All numbers are 64-bit floating point. Whole numbers are exact up to 2^53, and
numbers are printed with up to 15 significant digits, so `0.1 + 0.2` prints as
`0.3` (though it is not *exactly* equal to `0.3`, as in every language with
binary floating point).

```fathom
print(7 / 2, 7 % 3, 2 ^ 10, -7 % 3)   # => 3.5 1 1024 2
print(0.1 + 0.2, 1 / 3)               # => 0.3 0.333333333333333
```

`%` is a floored modulo (the result has the sign of the divisor), and `^` is
the power operator. Division by zero is an error rather than `inf`.

### Strings

Strings are written in double quotes and can span lines. `{expression}` inside
a string inserts a value; write `\{` and `\}` for literal braces. Escapes:
`\n \t \r \0 \\ \" \{ \} \u{1F600}`.

```fathom
let t = 21.5 s
print("lap time: {t}, that is {t to min}")   # => lap time: 21.5 s, that is 0.358333333333333 min
print("braces: \{like this\}", "tab:\tx")     # => braces: {like this} tab:	x
print("ab" + "cd", "-" * 5, len("héllo"))     # => abcd ----- 5
```

### Booleans are strict

Conditions must be `true` or `false` — Fathom never guesses whether `0`, `""`
or an empty list counts as false. `and`, `or` and `not` work on booleans, and
`??` supplies a default for `nil`:

```fathom
let x = 0
print(x != 0, not (x > 5), x > -1 and x < 1)   # => false true true
let nickname = nil
print(nickname ?? "anonymous")               # => anonymous
```

---

## 3. Units

### Writing quantities

A unit goes directly after a number literal. The unit itself is written
without spaces: `m/s^2`, `kg*m/s^2`, `J/(kg*K)`. You may also use `·` for
multiplication and superscripts like `m²` or `s⁻¹`.

```fathom
let g = 9.81 m/s^2
let area = 120 m²
let heat = 4184 J/(kg*K)
print(g, area, heat)                 # => 9.81 m/s^2 120 m^2 4184 J/(kg*K)
```

Because units are only written after numbers, they never clash with variable
names: you can have a variable called `m` and still write `5 m`. To give a
computed number a unit, multiply: `n * 1 km`.

A unit sticks to its number, so `1 / 4 s` is one over *four seconds*:

```fathom
print(1 / 4 s, 1 m / 4)              # => 0.25 s^-1 0.25 m
print(12 inch == 1 ft, 12 inch < 1 ft)   # => true false
```

### Arithmetic follows the rules of physics

* `+`, `-` and comparisons need the same *dimension*. The result uses the
  unit of the left side.
* `*` and `/` combine units. Units of the same kind are merged, and when
  everything cancels the result is a plain number.
* `^` raises units to powers; `sqrt` halves them.

```fathom
print(3 km + 250 m)                  # => 3.25 km
print(250 m + 3 km)                  # => 3250 m
print(100 km / 2 h)                  # => 50 km/h
print(60 km/h * 30 min)              # => 30 km
print(2 m * 3 m, sqrt(16 m^2))       # => 6 m^2 4 m
print(1 km / 1 m)                    # => 1000
print(5 km > 3 mi, 1 h == 60 min)    # => true true
```

Mixing dimensions is an error with a precise message:

```fathom
let speed = 30 m/s
let total = speed + 10 m
# error: cannot add speed (m/s) and length (m)
```

### Converting with `to`

`x to unit` expresses a quantity in another unit of the same dimension.
`to` binds looser than arithmetic, so `a + b to km` converts the sum.

```fathom
print(26.2 mi to km)                 # => 42.1648128 km
print(100 km/h to m/s)               # => 27.7777777777778 m/s
print(3 km + 200 m to mi)            # => 1.98838781515947 mi
print(1 kWh to MJ)                   # => 3.6 MJ
print(9.81 m/s^2 * 75 kg to N)       # => 735.75 N
print(1.5 GB / (100 Mbps) to s)      # => 120 s
```

Fathom keeps a quantity in the units you used and only converts when asked
(or when it has to, to merge units of the same kind).

### Dimensionless units: angles and percentages

Units such as `deg`, `rad`, `turn`, `percent` and `ppm` have no dimension.
They turn into plain numbers immediately (angles become radians), and `to`
shows a number in them:

```fathom
print(sin(30 deg))                   # => 0.5
print(250 * 8 percent)               # => 20
print(asin(0.5) to deg)              # => 30 deg
print(0.075 to percent)              # => 7.5 percent
```

### Your own units

`unit name` creates a brand new dimension; `unit name = amount` defines a unit
in terms of existing ones. Unit declarations go at the top level of a program,
before the units are used.

```fathom
unit usd                        # money is its own dimension
unit eur = 1.08 usd
unit hour_of_work = 1 h
let rate = 85 usd/hour_of_work
print(rate * 6 h)               # => 510 usd
print(510 usd to eur)           # => 472.222222222222 eur

unit dozen = 12                 # a plain-number unit
print(3 dozen)                  # => 36
```

### Temperatures

Celsius and Fahrenheit have offsets, so they are functions, not units.
Temperatures are stored in kelvin:

```fathom
let boiling = celsius(100)
print(boiling, to_fahrenheit(boiling))   # => 373.15 K 212
print(to_celsius(fahrenheit(-40)))       # => -40
```

### Unit helpers

```fathom
let v = 72 km/h
print(magnitude(v), unit_of(v), dim(v))      # => 72 km/h speed
print(magnitude(v to m/s))                   # => 20
print(round(2.345 kg, 1), fixed(1 m / 3, 3)) # => 2.3 kg 0.333 m
```

The full list of built-in units is in [units.md](units.md).

---

## 4. Control flow

`if` is an expression: it produces the value of the branch that runs (or
`nil` when there is no `else`). The braces are required, the parentheses are
not.

```fathom
let temp = celsius(31)
let feel = if temp > celsius(30) { "hot" } else if temp > celsius(15) { "mild" } else { "cold" }
print(feel)                                   # => hot
```

Loops:

```fathom
var n = 1
while n < 100 { n *= 2 }
print(n)                                      # => 128

for i in 0..3 { print(i) }
# => 0
# => 1
# => 2

for i, fruit in ["apple", "pear"] { print(i, fruit) }
# => 0 apple
# => 1 pear

for key, value in {a: 1, b: 2} { print(key, value) }
# => a 1
# => b 2
```

`for` walks lists, ranges, strings (by character) and maps (by key). With two
names you get index-and-value (or key-and-value). `break` leaves a loop and
`continue` skips to the next iteration.

---

## 5. Functions

```fathom
fn area(w, h) { w * h }               # block body: the last expression is the result
fn square(x) x * x                    # one-line body
let double = fn(x) x * 2              # a function value (lambda)

print(area(3 m, 4 m), square(5), double(21))   # => 12 m^2 25 42
```

* Use `return` to leave early; the last expression is returned otherwise.
* Parameters may have defaults, which can use earlier parameters:
  `fn box(w, h = w)`.
* Functions declared with `fn name` can be called before their declaration,
  so functions can call each other in any order.
* Functions are closures: they remember the variables around them.
* Calling with the wrong number of arguments is an error.

```fathom
fn greet(name, greeting = "hello") { "{greeting}, {name}" }
print(greet("Ada"), greet("Alan", "hi"))       # => hello, Ada hi, Alan

fn make_counter() {
  var count = 0
  fn() {
    count += 1
    count
  }
}
let next = make_counter()
next()
print(next())                                  # => 2
```

### Pipes

`x |> f(a, b)` means `f(x, a, b)`, so data can flow left to right:

```fathom
let total = [3, 8, 1, 9]
  |> filter(fn(x) x > 2)
  |> map(fn(x) x * 10)
  |> sum
print(total)                                   # => 200
```

A lambda whose body starts with `{name: ...}` returns a map:
`map(xs, fn(x) {value: x, double: x * 2})`.

---

## 6. Lists, maps and ranges

Lists and maps are mutable and are shared by reference.

```fathom
var xs = [10, 20, 30]
push(xs, 40)
xs[0] = 5
print(xs, xs[-1], len(xs))                     # => [5, 20, 30, 40] 40 4
print(slice(xs, 1, 3), reverse(xs))            # => [20, 30] [40, 30, 20, 5]
print(sort([3 m, 2 ft, 1 yd]))                 # => [2 ft, 1 yd, 3 m]

var person = {name: "Ada", born: 1815}
person.field = "mathematics"
print(person.name, person["born"], keys(person))  # => Ada 1815 ["name", "born", "field"]
print(get(person, "died", "unknown"), has(person, "born"))  # => unknown true
```

Reading a missing map key or an out-of-range index is an error; use `get`
with a default when a value may be missing. Map keys can be strings, numbers
or bools. `==` compares lists and maps by content.

---

## 7. Errors

Runtime errors stop the program with the message, the line, and a pointer to
the problem. `try`/`catch` handles them; the caught value is the error message
(or whatever value was passed to `error`).

```fathom
fn safe_divide(a, b) {
  try { a / b } catch { nil }
}
print(safe_divide(1, 0) ?? "undefined")        # => undefined

try {
  error({code: 404})
} catch e {
  print("failed with", e.code)                 # => failed with 404
}

try { 5 kg + 2 m } catch message { print(message) }  # => cannot add mass (kg) and length (m)
```

`assert(condition, message)` raises an error when the condition is false.

---

## 8. Built-in functions

| group | functions |
|---|---|
| output & checks | `print(...)`, `assert(cond, msg?)`, `error(value)` |
| types | `type(x)`, `str(x)`, `num(s)`, `int(x)` |
| collections | `len`, `push(list, ...)`, `pop`, `insert(list, i, x)`, `remove(coll, key)`, `keys`, `values`, `has(map, key)`, `get(coll, key, default?)`, `contains(coll, x)`, `index_of(coll, x)`, `slice(coll, start, end?)`, `reverse`, `sort(list, key_fn?)`, `list(x)`, `range(start?, end, step?)`, `zip(a, b)` |
| functional | `map(list, f)`, `filter(list, f)`, `reduce(list, f, start?)`, `any(list, f?)`, `all(list, f?)` |
| math | `sum`, `min`, `max`, `abs`, `floor`, `ceil`, `round(x, digits?)`, `fixed(x, digits)`, `sqrt`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2(y, x)`, `exp`, `log(x, base?)`, `log10`, `random()`, `random_int(lo, hi)` |
| units | `magnitude(q)`, `unit_of(q)`, `dim(q)`, `celsius(n)`, `fahrenheit(n)`, `to_celsius(t)`, `to_fahrenheit(t)` |
| strings | `upper`, `lower`, `trim`, `split(s, sep?)`, `join(list, sep?)`, `replace(s, old, new)`, `starts_with`, `ends_with` |
| time | `clock()` — seconds since the program started, as a quantity |
| constants | `pi`, `tau`, `inf`, `args` (command-line arguments) |

`floor`, `ceil`, `round`, `abs`, `min`, `max`, `sum` and `sort` work on
quantities too. Trigonometry and logarithms need plain numbers (or angles).

```fathom
let t0 = clock()
let lengths = [12 inch, 2 ft, 50 cm]
print(max(lengths), sum(lengths) to m)         # => 2 ft 1.4144 m
print(type(clock() - t0))                      # => quantity
```

---

## 9. Precedence

From loosest to tightest binding:

| operators | notes |
|---|---|
| `\|>` | pipe |
| `??` | nil default |
| `or` | |
| `and` | |
| `not` | |
| `== != < <= > >=` | cannot be chained |
| `..` `..=` | ranges |
| `to` | unit conversion |
| `+ -` | |
| `* / %` | |
| unary `-` | |
| `^` | right-associative; `-2^2` is `-4` |
| calls `f()`, indexing `x[i]`, fields `m.key` | |

---

## 10. Design notes

* **Units are checked when the program runs.** Every value carries its unit,
  so mistakes are caught at the exact operation that would produce nonsense.
* **Nothing is converted silently.** No truthy numbers, no string + number,
  no plain number added to a length.
* **Names are resolved before the program runs.** Misspelled variables and
  unknown units are reported before any code executes.
* **Errors explain themselves** and point at the line, often with a hint.
* **Fast.** Programs compile to closures with every variable resolved to a
  slot; plain arithmetic runs at native JavaScript speed. Loops run roughly
  2–3× faster than CPython.

## 11. Grammar

```
program    = { statement (NEWLINE | ";") }
statement  = "let" NAME "=" expr | "var" NAME "=" expr
           | "fn" NAME "(" params ")" body | "unit" NAME [ "=" expr ]
           | "return" [ expr ] | "break" | "continue"
           | "while" expr block | "for" NAME [ "," NAME ] "in" expr block
           | "try" block "catch" [ NAME ] block
           | target ( "=" | "+=" | "-=" | "*=" | "/=" ) expr | expr
params     = [ NAME [ "=" expr ] { "," NAME [ "=" expr ] } ]
body       = block | expr
block      = "{" { statement } "}"
expr       = pipe
pipe       = coalesce { "|>" postfix }
coalesce   = or { "??" or }
or         = and { "or" and }
and        = not { "and" not }
not        = "not" not | compare
compare    = range [ ("==" | "!=" | "<" | "<=" | ">" | ">=") range ]
range      = convert [ (".." | "..=") convert ]
convert    = sum { "to" UNIT }
sum        = product { ("+" | "-") product }
product    = unary { ("*" | "/" | "%") unary }
unary      = "-" unary | power
power      = postfix [ "^" unary ]
postfix    = primary { "(" args ")" | "[" expr "]" | "." NAME }
primary    = NUMBER [ UNIT ] | STRING | "true" | "false" | "nil" | NAME
           | "(" expr ")" | list | map | if | "fn" "(" params ")" body
if         = "if" expr block [ "else" ( if | block ) ]
UNIT       = factor { ("*" | "/" | "·") factor }      (no spaces inside)
factor     = NAME [ "^" INT | superscript ] | "(" UNIT ")"
```
