# The tray app (mission 8, item B)

The maintainer's six observations of the tray (`src/apps/icanhaz/app`),
what was true behind each, and what changed. Shots are in
`/work/handoff/shots-8/` (`B<n>-…-before.png`, `B<n>-…-after.png`).

## B1: text of several lines

`ezco:ezcap/forms` (the settings schema, `src/rust/ezcap/wit/ezcap.wit`)
has no kind for text of several lines: `str`, `boolean`, `number`,
`select`, `datetime`, `daterange`, `file`, `binary`, `secret`. Adding a
case to `input-type` would change that package, which every application
declares its plugin world against and whose digest its held grants name
(W2): every held grant of an application would stop. So no WIT changed:
`Field::multiline` is a daemon-side attribute beside `private` and
`destination` (a wire declaration never has one), and a multi-line value
is a `str` like before. Cap: 64 KiB (`MAX_MULTILINE`). Declared
multi-line: annotate's `labels`, `heuristics`, `rules`, `policy`, `goals`;
inference's `models` (one per line; commas still separate, so stored
values parse as before).

**The trailing-newline rule**: a multi-line value is kept exactly as
given, its last newline included, by the tray (other text fields are
still trimmed), by `@file:` and by `--field`; the parsers skip blank
lines, so a last newline changes nothing they read.

**The round trip, run on the release binaries** (`tmp/b1-roundtrip.sh`
in the builder's worktree): a three-line file with its last newline
(138 bytes) → `icanhaz capability configure annotate default
labels=@file:…` → daemon → `icanhaz capability settings annotate
--field labels` → equal; then the release tray showed the three lines in
a text area (`B1-labels-after.png`), saved unchanged, and `--field`
again → equal byte for byte. The annotator reads three labels from it
(`three_lines_are_three_labels`).

## B2: annotate relies on inference

From data: a capability's providers' imports name another capability's
interface (`annotate`'s component imports `icanhaz:nocap/inference`), so
`list_capabilities` gives `relies_on` and the reverse `used_by`; the
page links both ways. Which model and which backend:
`annotate::resolve_model`, the rubric parser over the stored settings
(the default model when none) and `Providers::resolve`, the lookup every
inference call makes. Blank `model` means the rubric's default
(`claude-haiku-5-5`), not inference's first: that is what the annotator
does. No backend serving it reads in the warning colour with the models
inference offers. Shots: `B2-annotate-after.png` (no backend serves the
default), `B2-annotate-served-after.png` (after B5's discovery added it to
`work`), `B2-inference-after.png` ("used by annotate").

## B4: "— consent"

Gone from the window title, `index.html`, the `<h1>`, the tray icon's
tooltip, both notifications' titles and the fallback approval page's
`<title>` and `<h1>`. Nothing else (web, docs, tests) quoted them.

## B5: discovery

Yes, for Anthropic (`GET /v1/models`: `data[].id`, `has_more`, `last_id`
→ `after_id`, `limit` 1 to 1000) and OpenAI-compatible backends (`GET
<base>/models`, one list), read from both providers' documentation on
2026-11-17 (Anthropic's page; OpenAI's published OpenAPI spec, its page
being a script). Anthropic's page now shows `Authorization: Bearer` and
`anthropic-version: 2026-10-21` in its example; discovery sends what the
messages call already sends (`x-api-key`, `2023-06-01`), which the key
works with. `discover::discover_models` is bounded (10 s, 5 pages, 500
ids, 1 MiB a page, ids validated), stores nothing, and is the operator's
only: the tray in process, `icanhaz capability models <backend>` over
`icanhaz:nocap/operator`. **Not tested here: the real endpoints.** This
VM's egress proxy puts the real key on `POST
api.anthropic.com/v1/messages` only, so a real `GET /v1/models` cannot
authenticate; the tests and the shots use local fakes. To try it: the
README's two commands.

## B3: what is true

- A component's `name` is the decoded world's name (`components::inspect`),
  and the decoder names every decoded component's world `root`: the
  name an author gave the world is not in the binary. So the list read
  "root" seven times, and would for any component (the critique of B,
  5, corrected this line).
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
  capabilities it provides, "(not shipped, <hash>)" after them for a
  component the daemon does not ship; else its first non-`types` export;
  else the hash; never the world name), filled in by
  `ComponentStore::list` with `provides`, `wraps` and `shipped`, so the
  tray's lists, pages, a grant's "via" and the consent prompt all use it.
  The wire's `component-info` is unchanged (the browser's stubs); the
  command line's `capability list` calls the same function without the
  shipped name (so annotate reads `icanhaz:annotate/annotate` there).

## B6: what still says witmproxy, and why

icanhaz speaks of applications, never of one in particular. `grep -rci
witm src/apps/icanhaz` (node_modules and target excluded): **639
mentions in 84 files before, 167 in 47 files after.** What was reworded:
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
| `wit/*.wit` (`nocap`, `broker`, `operator`, `configuration`, `applications`) and their vendored copies under `capabilities/`, `examples/`, `host/fixtures/*/wit/deps/` | 2 to 3 per file | Doc comments only, in the WIT every shipped component and fixture is built from. Not reworded in this round: whether a doc change moves a component's bytes depends on whether it imports that interface (adding `discover-models` to `operator.wit` moved none, B5), and a moved hash would stop what stored chains and grants name; each file wants that check. |
| `wit/deps/ezco-ezcap-0.1.0/package.wit` | 3 | A copy of `ezco:ezcap`, shared with witmproxy, whose own subject it partly is. |
| `broker/migrations/001_configuration_and_state.sql` | 1 | A comment in an applied migration: sqlx checks each applied migration's checksum at open, so editing it would refuse every existing store. |
| `docs/next.md` | 15 | The pairing's own roadmap (W2, `witmproxy:host` as a declaration of its own): a cross-reference about the pairing, which the brief allows in docs about it. |

Nothing on the wire was renamed: no stored grant, declaration or
application record changes.
