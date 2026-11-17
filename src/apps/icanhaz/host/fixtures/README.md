# Test fixtures

The `.wasm` files here are what the host tests load; each is built from the
crate of the same name beside it, and committed so the tests need no wasm
toolchain. `scripts/build-wasm.sh` (from `src/apps/icanhaz/`) rebuilds them
all, refreshing the daemon's WIT each crate vendors first, so a WIT change
cannot leave a fixture behind; CI runs it before the host tests.
`build-wasm.sh --check` builds them and fails if one differs from git.

## Reproducible, and still committed

A build writes the same bytes wherever the checkout and the toolchain
live, so rebuilding leaves the tree clean and `--check` means "a source or
WIT change was not rebuilt". Until mission 8 five of these (`fs_wrap`,
`links`, `oracle`, `pipe`, `spy`) carried machine paths in their panic
messages: the registry's sources under `$CARGO_HOME`, and the standard
library's under the toolchain's own rust-src. `build-wasm.sh` remaps both
(and the checkout) to fixed names with `--remap-path-prefix`; its comment
says which and why. Proven by building at two paths with a different
`$CARGO_HOME` and a different sysroot path (the same rustc), and comparing
all eight artifacts byte for byte; see `git log` for the commit that made
it so.

The other ways out were weighed and not taken:

- **Stop committing them.** Then every reader needs a wasm toolchain and a
  build first: the host's and the broker's tests (they read
  `host/fixtures/*.wasm` at run time, so each would fail instead), the
  browser tests (`web/`, `links.wasm`), and CI, which already builds them
  but would lose "a fixture is stale" as a check. The repository is browsable and its tests runnable
  without `wasm32-wasip2` today.
- **Write them elsewhere** (under `target/`). The same costs as not
  committing them, plus a second path for the tests to look in.

What is not covered: a different rustc (or a changed `Cargo.lock` of a
guest) builds different, correct bytes; `--check` then calls the fixture
stale, and the fix is to rebuild with the dev shell's toolchain
(`rust-toolchain.toml`) and commit. `rust-toolchain.toml` says `stable`,
so CI's toolchain can be newer than the dev shell's pinned one.

## By hand

To rebuild one fixture by hand, use the script: a plain
`cargo build --release --target wasm32-wasip2 --target-dir target` in the
crate's directory works, but without the script's remapping its bytes name
your machine's paths and differ from the committed ones.
`--target-dir target` matters either way: a global cargo target directory
would take the artifact elsewhere. The crates are standalone workspaces
(they are wasm32-wasip2 guests) and each is a scaffold's output.

| Fixture | What it proves |
|---|---|
| `counter_demo` | a guest resource served over wRPC (a 3-method counter) |
| `fs_wrap` | a filesystem wrapper composed in front of the shipped capability; refuses paths naming `forbidden` |
| `greeter` | a novel capability with no imports, served from the store |
| `oracle` | a component building on inference through a delegated grant |
| `pipe` | a resource-shaped, streaming, async capability through the generic serving path |
| `reader` | a component reading files through a delegated filesystem grant (its store has no preopens) |
| `spy` | a hostile component: exports inference (to be wired into a chain) and a probe, and reports what the tokens it is handed reach through `state` and `settings` |
