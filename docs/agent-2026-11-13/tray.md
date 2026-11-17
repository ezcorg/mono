# The tray app (mission 8, item B)

The maintainer's six observations of the tray (`src/apps/icanhaz/app`),
what was true behind each, and what changed. Shots are in
`/work/handoff/shots-8/` (`B<n>-…-before.png`, `B<n>-…-after.png`).

## B3: what is true

- A component's `name` is the decoded world's name (`components::inspect`);
  every component built the usual way (all seven shipped ones) calls its
  world `root`. So the list read "root" seven times.
- A registry "capability" (`capabilities::registry()`: filesystem,
  terminal, process, watch, inference, workspace) is a row in a table of
  ids, icons and descriptions. Four of them are grant kinds the daemon
  enforces natively behind a gate (`icanhaz:nocap/gate-<kind>`:
  filesystem, process, terminal, inference). `watch` and `workspace` are
  not kinds: they are interfaces used *with a filesystem grant*, and
  their components consume `gate-filesystem`.
- What a component adds is the interface a grant is used through:
  `icanhaz:nocap/<id>`. Each shipped component exports exactly its
  capability's interface (`annotate` exports `icanhaz:annotate/annotate`
  and its `types`); `shipped_name` is the capability's id.
- Gate imports: filesystem, watch and workspace import `gate-filesystem`;
  process, terminal and inference their own gate; annotate none (it
  imports `icanhaz:nocap/inference`, the grant it is lent).
- The tray asked `interfaces_of(<id>)` for providers: the exports of
  components importing `gate-<id>`. No component imports a `gate-watch`
  (there is none), so `watch` and `workspace` showed no provider, while
  `filesystem` listed all three components. A bug in the lookup: a
  capability's provider is the component exporting its interface. Fixed:
  `components::capabilities_provided`, `ComponentInfo::provides`.
- `annotate` is a capability (a grant kind, `component`, of a novel
  interface the daemon ships a provider for, with the daemon's own
  settings), but it was listed under "from other hosts on this machine"
  with applications' declarations: the tray only knew the registry's
  six. It is now listed with the others, from data (a shipped component
  with a novel export).
- Titles: `components::title_of` (the shipped name; else the
  capabilities it provides; else its first non-`types` export; else a
  world name an author chose, never `root`; else the hash), filled in by
  `ComponentStore::list` with `provides`, `wraps` and `shipped`, so the
  tray's lists, pages, a grant's "via" and the consent prompt all use it.
  The wire's `component-info` is unchanged (the browser's stubs); the
  command line's `capability list` calls the same function without the
  shipped name (so annotate reads `icanhaz:annotate/annotate` there).

## B6: what still says witmproxy, and why

icanhaz speaks of applications, never of one in particular. `grep -rci
witm src/apps/icanhaz` (node_modules and target excluded): **639
mentions in 84 files before, 168 in 48 files after.** What was reworded:
every UI string (the Hosts tab's "programs registered with their own
key", the "from other hosts" intro), every comment and doc line that used
witmproxy as *the* application (now "an application", "a plugin host's",
"a filtering proxy, say"), the README's examples (`--holder
<application>`, `proxy (application)`), and every test fixture and test
name (the application `witmproxy` is `proxy` in the tests, its kinds
`proxy:plugin/…`, its declarations `proxy:@ezco/noshorts`). No code
matches on the name: every literal outside the CLI below was a test's.

What stays, each with its reason:

| where | mentions | why it stays |
|---|---|---|
| `host/src/bin/icanhaz.rs`, the `icanhaz witmproxy …` subcommand | 41 | A client of what witmproxy serves (`witmproxy:host/plugin-storage`, `plugins`), generated from witmproxy's own WIT (`../../witmproxy/wit/host`). It *is* icanhaz knowing witmproxy: a finding, not a wording. Making it generic (`icanhaz provided call <interface> <function>`, typed from the declaration the daemon holds) is design work, listed in `next.md` already ("a generic `icanhaz provided`"); the lead decides. |
| `README.md`, "What applications serve" | 9 | Documents that subcommand; goes with it. |
| `host/src/wit_value_stubs_tests.rs` | 10 | A test of the stub generator against a real application's WIT, read from witmproxy's tree at build time. Pointing it at `fixtures/kvapp` would lose the real interface's shapes; it is a test's data, the one place the dependency is honest. |
| `wit/*.wit` (`nocap`, `broker`, `operator`, `configuration`, `applications`) and their vendored copies under `capabilities/`, `examples/`, `host/fixtures/*/wit/deps/` | 2 to 3 per file | Doc comments only. They are compiled into every component built from the WIT (the shipped seven and the fixtures): rewording them changes the shipped components' hashes, which stored chains, grants provided through a component, and the committed fixtures name. Left for the next WIT change that moves those anyway. |
| `wit/deps/ezco-ezcap-0.1.0/package.wit` | 3 | A copy of `ezco:ezcap`, shared with witmproxy, whose own subject it partly is. |
| `broker/migrations/001_configuration_and_state.sql` | 1 | A comment in an applied migration: sqlx checks each applied migration's checksum at open, so editing it would refuse every existing store. |
| `docs/next.md` | 15 | The pairing's own roadmap (W2, `witmproxy:host` as a declaration of its own): a cross-reference about the pairing, which the brief allows in docs about it. |

Nothing on the wire was renamed: no stored grant, declaration or
application record changes.
