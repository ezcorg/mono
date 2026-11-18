# `icanhaz call`: calling what an application serves, with no compiled stubs

Status: built (2026-11-18) from this design, written before the code; "As built" at the end says what differs. The maintainer's
decision (mission 8): the icanhaz command line names no application. A
command that was compiled against one application's WIT is replaced by
one that calls whatever any registered application serves through the
daemon.

```
icanhaz call <application> <interface> <function> [<argument>…]
             [--pin <value>] [--timeout <seconds>] [--consent-timeout <seconds>]
             [--daemon <locator>]

icanhaz call notes example:notes/store@0.1.0 get '"shopping"'
icanhaz call notes example:notes/store put '"shopping"' '{title: "Shopping", tags: ["home"], body: some("milk")}'
```

## Where the types come from

From the daemon, never from the command line's own build: the
application's **current declaration that serves the interface** (the
bytes the application declared; the daemon already decodes every call
by them before it admits one). The command asks the daemon for that
declaration's WIT and digest, finds the interface (the version may be
left out when the declaration serves one) and the function, and builds
the signature with the daemon's own store-free reader
(`wit_value::sig_of`), so the command and the gate cannot disagree
about a type.

The read is `declared-wit(application, interface)` on the **operator
interface**: the command line runs as the daemon's user on its own
socket, and what an application serves is the operator's to see (the
window lists it). It is a read of types and nothing else: it issues no
grant and skips no consent. Over a transport with no operator rights
(loopback TCP, a remote daemon) the command says so and stops.
TODO: `--wit <path>` for those, types from a file as a compiled caller
has them; the daemon's gate decodes by its own declaration either way.

## How arguments and results are written

**WAVE**, the component model's own value notation, one argument per
word in the function's parameter order, parsed against the parameter's
type; results are printed as WAVE, one per line. Not JSON: JSON has no
faithful form for a `variant`, an `option<option<T>>`, a `u64`, `flags`
or a `result`, and every mapping of those is an invention the reader
must learn; WAVE has each, is type-directed (so `"a"` cannot be mistaken
for an enum case), escapes control characters in strings, and is what
`wasmtime run --invoke` and `wasm-tools` already print. The parser and
printer are the `wasm-wave` crate's, over the daemon's own `Ty` and
`Value` (its `WasmType` and `WasmValue` traits), not a second value
model.

A wrong count, or an argument that does not parse as its parameter's
type, is an error before anything is sent: it names the parameter, its
WIT type, and what was given.

## What is refused

A function whose signature holds a **resource** (own or borrow), a
**stream**, a **future** or an **error-context**: the daemon's reader
is value-only, a one-shot command cannot hold a handle or feed a
stream honestly, and pretending (a resource printed as a number) would
be a lie. The error says which parameter or result and why: "`open`
returns a resource (`cursor`); `icanhaz call` calls value-only
functions". An unknown application, an interface the application does
not serve now, an unknown function: each its own sentence, with the
functions the interface does have.

## The grant and consent

The same as any caller's; the operator's seat gives no shortcut. The
command asks for a grant with `broker.request-scoped` for
`<interface>.<function>` of that application (the daemon sets the
declaration's digest; `--pin` for an interface that requires one),
waits for the decision (the window's prompt, or an owned daemon's
policy) up to `--consent-timeout` (120 s), makes the one call under the
grant, and releases the grant, whatever the outcome. A refusal prints
the daemon's sentence and exits 2; a deadline exits 3 and releases
what it holds. Nothing is cached between runs: the next call asks
again (a pairing or a standing approval at the daemon is the human's
way to stop being asked).

## Deadlines and bounds

Connecting 5 s; consent 120 s; the call 30 s (`--timeout`); every one a
flag. Arguments, encoded, at most 1 MiB (the daemon's own cap on a
forwarded call's parameters, by its constant: checked before sending,
so the error is the command's and not a dropped stream; the design
first said 4 MiB, which is the cap on results). Results at most 4 MiB encoded;
past it the call is abandoned and the error says the size. Output goes
to stdout as WAVE text (strings escaped, so a hostile application
cannot write terminal escapes), errors to stderr; `--json` is a TODO
and deliberately absent.

## Hostile parties

- **A hostile application** being called: its results are decoded by
  the declaration it registered, bounded, and printed escaped; it
  cannot make the command call anything else or keep the grant (it is
  released by the caller).
- **A hostile caller of the command** is the daemon's own user.
- **A page, a peer, a plugin**: nothing new is reachable; `declared-wit`
  is the operator's, behind the one operator gate; the call path is the
  existing one, behind the existing grant.

## What tests must show

Against a **fixture application** registered in the test (never a real
one): a function of each shape (strings, integers at their bounds,
`list<u8>`, a record, a variant, an option of an option, flags, a
`result` in both arms, a tuple, no result) round-trips through the
command; a resource-returning and a stream-taking function are refused
with their sentences before any request; wrong count and wrong type
name the parameter; consent refused exits 2 and holds no grant after;
consent never answered exits 3 and holds no grant after; a provider
that never answers hits `--timeout`; a 5 MiB result is abandoned;
`declared-wit` from a non-operator transport is refused; the grant is
gone after a successful call (`grants list` is empty).

## As built

- `WasmValue` is implemented on a thin pair (`call::Typed`: a `Value`
  with its `Ty`), not on `Value` alone: the printer asks a value for its
  field, case and flag names, and `Value` keeps those as indices into
  its type. Still one value model.
- Flags may be written after the arguments (the live run found the
  argument list swallowing `--pin`).
- Resource and stream functions are refused, and tested on the WIT
  directly: the daemon lets no application declare one, so no fixture
  can serve it. A function with no result is not tested for the same
  reason (the daemon serves only functions that end in a `result`).
- After a consent deadline (exit 3) the request stays parked at the
  daemon; a human who approves it later grants to a connection that is
  gone (SESSION.md).
