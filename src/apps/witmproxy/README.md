# witmproxy <sup>⚠️ `under construction` 👷</sup>

A WASM-in-the-middle proxy, written in Rust.

## Quick Start

### 1. Installation and setup

```sh
# Install via shell script
curl -fsSL https://witmproxy.rs/install.sh | sh

# Or install from crates.io
cargo install witmproxy

# First run: installs daemon and attaches to logs
witm
# Run detached (start daemon without attaching to logs)
witm -d
```

On first run, `witm` automatically:
1. Installs the proxy as a system daemon (using launchd on macOS, systemd on Linux, or Windows Services)
2. Starts the daemon service
3. Attaches to the daemon's log output (unless `-d`/`--detach` is specified)

> **Linux:** Daemon management commands (`install`, `start`, `stop`, `restart`, `uninstall`) require root privileges. Run them with `sudo`. The `status` and `logs` commands do not require root.
>
> **macOS:** Uses user-level launchd, so no `sudo` is needed for daemon management.

### 2. Daemon management

```sh
# View daemon status (no sudo required)
witm service status

# Control the daemon (Linux: prefix with sudo)
witm service start    # Start the daemon
witm service stop     # Stop the daemon
witm service restart  # Restart the daemon

# View logs (no sudo required)
witm service logs          # Show last 50 lines of logs
witm service logs -f       # Follow logs in real-time (like tail -f)
witm service logs -l 100   # Show last 100 lines

# Manage installation (Linux: prefix with sudo)
witm service install    # Manually install the daemon
witm service uninstall  # Remove the daemon from the system
```

### Running more than one witmproxy

A host can run several daemons side by side, each a named *instance* with
state of its own. `--instance <name>` (or `WITM_INSTANCE`) on any command
selects one; without it every command means the default instance, which is
what a single-daemon install already is. witmproxy only keeps instances
apart: which exist and what they bind is yours to decide (or a tool's, such
as rig).

```sh
# A second daemon on its own ports (Linux: prefix with sudo)
witm service install --instance agent-1 \
  --proxy-bind-addr 10.207.0.1:3129 --web-bind-addr 127.0.0.1:3130 -y
witm service start --instance agent-1
witm service status --instance agent-1   # the unit is ez-witmproxy@agent-1.service
witm service logs -f --instance agent-1

# Each instance is its own server, with its own accounts and login. As the
# uid that runs it, on its machine, no login is needed (see "Add plugins").
witm plugin add @ezco/noop --instance agent-1
witm auth login --instance agent-1 --email admin@localhost   # anyone else, or from elsewhere
witm tenant list --instance agent-1

# Every instance on this host: name, root, unit state, bound addresses
witm service list
```

Per instance: the state directory (`/var/lib/witmproxy/instances/<name>` on
Linux, `~/.witmproxy/instances/<name>` elsewhere) holding its `config.toml`,
`policy.toml`, database, CA (`certs/`), `services.json` and logs; the
database key (its key file, or for an older install the keychain entry
`witmproxy@<name>`); the service unit
(`ez-witmproxy@<name>.service` on Linux, launchd label
`co.ez.witmproxy.<name>` on macOS); and the login token
(`~/.witmproxy/instances/<name>/auth.json`). Shared: the `witm` binary, and
the OS system-proxy setting — `witm proxy enable --instance <name>` points it
at that instance's proxy address, and only one instance can be the system
proxy at a time.

A name is 1 to 63 characters of `a-z`, `0-9`, `.`, `_` and `-`, starting
with a letter or digit.

#### Yours, not the host's: `--user`

On Linux a witmproxy is the host's by default: root installs it, its state
is under `/var/lib/witmproxy`, it runs as a system unit from boot. `--user`
(or `WITM_USER=1`) on any command means one of *your* witmproxys instead:
no root, state under `~/.local/state/witmproxy` (`instances/<name>` under
that), a `systemctl --user` unit in `~/.config/systemd/user`, the login
token in the instance's root. The two scopes are two namespaces, so your
`agent-1` and the host's `agent-1` never touch, and `witm service list
--user` lists yours.

```sh
witm service install --user --instance agent-1 \
  --proxy-bind-addr 127.0.0.1:3129 --web-bind-addr 127.0.0.1:3130 -y
witm service start --user --instance agent-1
systemctl --user status ez-witmproxy@agent-1
```

A user service runs while you are logged in. To have it survive logout and
start at boot, let your session manager linger: `loginctl enable-linger`.
On systemd 256 and later that is yours to grant; an older logind asks an
admin (`sudo loginctl enable-linger $USER`). `service install --user` and
`service status --user` say when it does not.

Off Linux every witmproxy is a user's already (`~/.witmproxy`, a
LaunchAgent in `~/Library/LaunchAgents`), so `--user` changes nothing
there. A LaunchAgent lives as long as the login session; macOS has no
linger. A system-level install there (a LaunchDaemon with `UserName`, for a
daemon that must outlive logout) is not written yet.

#### On a Unix socket

`--proxy-bind-addr unix:<absolute path>` puts the proxy on a Unix socket
instead of a port: `0600` from the moment it has its name, so only your
account (and root) can connect, where a loopback port is open to every
local user. It is then the proxy's only listener. Its clients have no
address, so the policy names them `unix` (`src = ["unix"]`) and no `ip:`
rule reaches them. A proxy variable cannot name a socket, so what uses one
connects to it directly (a VM's holder relaying its guest, say), and `witm
proxy enable` refuses such an instance.

### Certificate Installation

The `witm ca install` command installs the witmproxy root certificate into your system's trust store. This command may prompt for `sudo` on both Linux and macOS.

### 3. Add plugins

Plugins are how you can extend `witmproxy` with whatever functionality your heart desires.

```sh
witm plugin add @ezco/noop # add a plugin from the witmproxy.rs registry
witm plugin add ./path/to/component.wasm # add a local plugin
```

A plugin is a signed component (wasmsign2), checked against the public key
it declares; that key is its identity, which its grants and storage belong
to. Ed25519 and SLH-DSA-SHA2-128s keys are both accepted, the second
post-quantum: what `witm plugin new` makes.

Either order works on a fresh install: `witm plugin add` before the first
`witm run` creates the data directory and the database `run` then opens
(and `run` still creates the admin account and prints its password once);
with the proxy running, `plugin add` goes through its management API with
no `witm auth login`. The running proxy writes a fresh token `0600` to
`operator.token` in its data directory at each start, once it serves,
and removes it when it stops (Unix only); a login stored for it does not
stand in front of it; `witm` uses it only when that file and the directory are its
own uid's and closed to others (otherwise it warns and names the fix,
`chmod 700 <dir>`). Other users, other machines, and web pages get nothing
from it: they log in with `witm auth login` as before.

With no `--db-password`, whichever command first opens a new database
decides where its key goes, under a lock, and records it beside the
database (`witmproxy.key-source`); every later command follows that
record. `--db-key-source auto` (the default, also `DB_KEY_SOURCE`): the
native keychain if it is reachable (it accepts a write and reads it back
within 2 s; on Linux the Secret Service on the session bus; a prompt is
never waited for), else `witmproxy.key` (`0600`) beside the database.
`witm service install` creates a new database's key in the file unless
`--db-key-source` names another (it provisions in your session, but the
service starts at boot with no keychain). Every keychain read is bounded
the same way: one that does not answer in 2 s is "not reachable".
`--db-key-source keychain` fails if there is none; `file` always takes
the file. The creator logs the choice and why once. A database recorded
as `keychain` that is opened with no keychain fails with one error that
names the fix; one that exists with nothing recording its key is
refused, not given a new one.

```sh
witm db key show                  # where the key is (never the key)
witm db key move --to file        # e.g. before running it as a service at boot
witm db key move --to keychain
```

The move reads the key from where it is recorded, writes it to the other,
checks it by opening the database, updates the record and removes the old
copy last; it needs the keychain reachable either way, and a failure
leaves the database openable.

### When a plugin fails: fail closed or fail open

A plugin fails when it cannot be started (its component is missing, or a
limit such as `--max-memory-mb` is too low for it), traps, runs out of
time (`--timeout-ms`, or its body relay's idle bound) or of a limit,
returns an error, or its scope cannot be evaluated for the event. What
then happens is the operator's choice, per plugin; a manifest cannot ask:

- **`fail-closed`** (the default): the request is refused with a 502 whose
  body is one fixed sentence. The plugin's id and its error go to the log,
  not to the page.
- **`fail-open`**: the event goes on as the plugin received it, and the
  rest of the chain runs. For a body the plugin read, the host kept what it
  read (up to `--plugin-recovery-buffer-bytes`, 16 MiB per event, and
  `--plugin-recovery-total-bytes`, 256 MiB for all events together) and
  replays it: for a content plugin that is the *decoded* body it was
  handed. Past either cap the plugin runs on, and a failure then refuses
  the request. Side effects (storage writes, log lines, tokens spent) are
  not undone. An upstream body that failed under the plugin still fails
  the client's response.

```sh
witm plugin add ./ytfilter.signed.wasm --recovery fail-open
witm plugin recovery ezco/ytfilter                       # show it
witm plugin recovery ezco/ytfilter --mode fail-closed    # or inherit
witm plugin recovery ezco/ytfilter --buffer-bytes 4194304
witm plugin list                                         # each value: set here or inherited
```

`witm run --plugin-recovery fail-open|fail-closed` is the default for
plugins that set nothing (`--max-event-recovery-buffer-bytes` still works,
as an alias of `--plugin-recovery-buffer-bytes`). With the proxy running,
`witm plugin recovery` goes through its admin API (`PUT
/api/plugins/{ns}/{name}/recovery`, in the Swagger page at `/swagger`) and
takes effect at the plugin's next event, without a restart and without
touching its grants; with no proxy it writes the database, read at the
next start.

**A returned error now fails open under `fail-open`.** It used to refuse
the request whatever the policy. An error says "I could not do my job";
a plugin that wants to block a request answers it (a response, or
`none`). So a plugin that blocks by returning an error stops blocking
when set to fail open, and the command says so when you set it.

**What fail-closed does not cover.** The policy governs a plugin that was
run and failed. Whether a content plugin is run on a response is decided
before that, and a site controls some of it: a response with no
`Content-Type`, an error status (only 2xx except 204 is offered), or a
`Content-Encoding` the host does not decode is not offered to content
plugins at all. A plugin that cannot start and a scope that errors are
failures now; those other gaps remain. An operator who needs a content
filter to hold against the site it filters should know them.

Fail-open is for plugins whose target is not their adversary: a site that
can make the plugin fail on its own pages gets those pages unfiltered.

**The breaker.** After repeated failures of one plugin on one host, the
outcome those failures had is applied there without running the plugin,
for a cool-down: a fail-open plugin is skipped, a fail-closed one refuses
(the same 502, never a pass). Keyed by tenant, plugin and the host of the
client's request (read by the proxy before any plugin runs). Only the
site's own or the user's requests count (`Sec-Fetch-Site: same-origin` or
`none`, or a client that sends none), one at a time, and never a failure
that was the upstream's or a fail-open failure that could not be
recovered. Defaults: on for fail-open plugins, 5 failures in 120 s, 600 s
cool-down; off for fail-closed plugins (`--plugin-breaker
fail-open-only|all|off`, `--plugin-breaker-failures`,
`--plugin-breaker-window-secs`, `--plugin-breaker-cooldown-secs <s>|manual`,
and per plugin `witm plugin recovery --breaker on|off|inherit ...`).
After the cool-down one request probes: success closes it, a failure opens
it again. One warning when it opens, one line when it closes; `witm plugin
list` shows what is tripped (for the tenants you may read), and

```sh
witm plugin breaker reset ezco/ytfilter --host www.youtube.com   # or every host
```

closes it (`POST /api/plugins/{ns}/{name}/breaker/reset`). The state is in
memory: a restart, a plugin update or a change of its recovery settings
closes its breakers.

### Who decides what a plugin gets: icanhaz

A plugin's manifest proposes its capabilities and their scopes. With
`--plugins-icanhaz` set, witmproxy is an *application* at
[icanhaz](../icanhaz/README.md): it asks for each capability on the plugin's
behalf, a human decides there (and may narrow it), and the daemon **holds**
the grant, so the tray lists, narrows and revokes it, and it outlives a
restart of either side. The plugin's settings are edited there too (the tray
app, or `witm plugin configure`); witmproxy reads them back within seconds. Where
the daemon runs:

```sh
witm run                                        # `auto`, the default: the user's daemon, else a child, else none
witm run --plugins-icanhaz off                  # no daemon: plugins get what they propose
witm run --plugins-icanhaz child                # an icanhazd this witm starts and stops
witm run --plugins-icanhaz ws://127.0.0.1:7777  # one somebody else runs (the tray app)
witm run --plugins-icanhaz 'iroh:<node id>?addr=203.0.113.7:4433'  # one on another machine (build with --features remote)
```

icanhaz is always a program of its own (`icanhazd`, or the tray app); the
shipped capability components travel inside it, so a copied `icanhazd`
needs nothing else.

**`auto`** resolves once, at start, and logs what it chose and why:

- the user's daemon (the tray, or `icanhazd` run as this user) when this
  data directory has bound to it before (a pin recorded for its socket):
  then it is the user's daemon whether or not it runs now, and its absence
  is an outage (the saved grants serve under `--plugins-icanhaz-lease`,
  calls that need the daemon fail, nothing falls to a child);
- else the user's daemon when `<icanhaz home>/icanhazd.sock` (the home is
  `$ICANHAZ_DATA_DIR`, else `~/.icanhaz`) is there and passes every check:
  the home owned by witm's user and not writable by group or others, the
  socket that user's with no access for group or others, the process on it
  running as that user, `identity.pub` beside it trusted and proved by the
  daemon in the session handshake. Its human decides the plugins'
  capabilities;
- else a child, when one ran in this data directory before or an `icanhazd`
  is found (`--plugins-icanhaz-bin`, beside `witm`, on `PATH`): the install
  decides;
- else none, as `off`, said once at warn.

A socket that fails a check is named with the check and its fix, and witm
goes on as if there were no user's daemon. `auto` never steps down for an
absence: a revocation at the tray holds even when the tray is closed. It
steps down for a removal: at a proxy's start, a recorded daemon whose
socket does not answer and that is **no longer installed** (its home or
`identity.pub` gone, or every program its `<home>/daemon.json` names
gone; the tray and `icanhazd` write that record when they start serving)
is forgotten (its pin and the saved copy of its grants removed, said
once at warn), and `auto` resolves as with no record: a child, else
none. Every doubt (a malformed record, one with group access, a home
others can write, an unreadable path) is an outage, said with its reason.
A one-off command (`witm plugin add`) never steps down. At a start whose
binding changed (a step down, a step up, a first bind), the new daemon is
asked, in the background, for each installed plugin it holds nothing for,
as `plugin add` asks (a child approves, the tray asks its human); what it
holds already is left as it is. `--plugins-icanhaz child` or `off` steps
down on purpose (and says the recorded daemon is ignored). A daemon
appearing while a child serves is used at the next start. A root `witm` finds root's daemon only; it reaches a user's tray with
`--plugins-icanhaz unix:<path>` and `--plugins-icanhaz-pin`.

For a child (`child`, or `auto` resolved to one):

- `--plugins-icanhaz-dir` holds the daemon's data (default
  `<instance root>/icanhaz`, made `0700`);
- `--plugins-icanhaz-bind` names a loopback TCP port where the `icanhaz`
  command line reaches it (default: none), with a local program's rights
  only. A child is always reachable, by its own user only, on the Unix
  socket `<dir>/icanhazd.sock` (`0600`), the operator's connection (the
  daemon checks the peer's uid; the client checks the socket's owner):
  `icanhaz … --daemon unix:<dir>/icanhazd.sock`, or, with nothing to look
  up, `witm icanhaz <args>` (`witm icanhaz grants list`; for a `--user`
  instance `witm icanhaz --user grants list`: witm's own flags go after
  `icanhaz`, as after every witm subcommand), which runs the
  `icanhaz` beside `witm` (else on `PATH`) against whichever daemon this
  instance uses, starting none, and says which on stderr. Where there are
  no Unix sockets (Windows), a child listens on a free loopback port
  instead;
- `--plugins-icanhaz-consent` is how it decides: `auto` (default) approves
  what witmproxy's installed plugins ask for, as their manifests propose
  (`inference` and the annotator included: in an owned daemon the install
  is the consent), and refuses every other request (registering an
  application, any other native kind, any request not from witmproxy's
  proved session), `surface` asks on a loopback approval page, `deny`
  refuses;
- `--plugins-icanhaz-bin` (child, and `auto` when it starts one) names
  `icanhazd` (default: beside `witm`, else on `PATH`); one named that is not
  a file fails the start. The child exits by itself if witmproxy dies.

**witmproxy's key, and the daemon's.** witmproxy has an SLH-DSA-SHA2-128f
(post-quantum) key pair, `<instance root>/icanhaz-application.key` (`0600`,
beside the CA key, generated on first use). A daemon knows witmproxy by its
public half, and every socket witmproxy opens proves it
(`applications.hello`/`prove`) against the daemon identity witmproxy
pinned, before anything else is sent; a daemon that fails gets nothing and
is believed in nothing. A key file from before holds an Ed25519 key: the
first start moves it to `icanhaz-application.ed25519.key` and generates the
SLH-DSA key in its place, and every daemon that knew witmproxy by the old
key goes on with what it granted (a child is told the new key succeeds it;
a daemon somebody else runs is moved with `applications.rekey`, and one
told witmproxy's key in its configuration keeps binding it by the old one,
logged, until that configuration names the new key).

- `child`: the child is started with witmproxy's public key
  (`ICANHAZ_APPLICATION`), so nobody can register the name `witmproxy` there,
  and witmproxy pins the identity on the child's ready line (read from the
  pipe of the process it started). A restarted child is pinned afresh.
- A daemon somebody else runs (the tray, or your own `icanhazd`): on this
  machine, reach it over its Unix socket,
  `--plugins-icanhaz unix:$HOME/.icanhaz/icanhazd.sock`, which only you can
  open and nobody can relay; `ws://` on a loopback IP literal
  (`ws://127.0.0.1:7777`, `ws://[::1]:7777`) is the fallback. Host names
  (`localhost` included) and addresses beyond loopback are refused at start.
  A forward (`ssh -L`, a tailnet) is refused like any relay, since the
  handshake names the connection it runs on; a daemon on another machine is
  reached over iroh instead (below).
  witmproxy trusts one identity for it, known before it connects: the one
  you give (`--plugins-icanhaz-pin <identity>`; `icanhaz identity` prints it
  where the daemon runs), else the one it recorded once that daemon proved
  it (`<instance root>/icanhaz-pins.json`, by address), else the daemon's
  own `identity.pub` (in `--plugins-icanhaz-dir`, the socket's directory, or
  `~/.icanhaz`). With none it refuses to start and says so. At first
  contact it registers (the tray asks you, showing witmproxy's key
  fingerprint, which witmproxy logs too) and accepts the reply only if that
  identity signed it. A daemon answering as another identity is refused,
  naming it; if you replaced it on purpose, check it with `icanhaz identity`
  and start witmproxy with `--plugins-icanhaz-pin <identity>`. witmproxy
  never re-pins by itself.

**Where grants live.** In every mode with a daemon, a plugin's local
storage and clock capabilities and its event capabilities are
grants the daemon holds for witmproxy, one per capability, for the plugin
(the tray shows `<plugin id> (witmproxy)`). witmproxy declares its plugin
kinds there by WIT, so the daemon type-checks a narrowing as witmproxy would;
event scopes run over witmproxy's own event environment and are checked
here. The logger is witmproxy's own to grant and is never sent. Calls are
still admitted in-process, from witmproxy's copy of what the daemon holds,
which follows a change feed: a narrowing or a revocation at the tray reaches
the plugin's next call in about 15 ms on loopback. A narrowing whose `when`
does not compile here disables the capability. Grants and per-plugin
storage belong to the plugin *and its publisher key* (the tray shows
`<namespace>/<name>@<key fingerprint> (witmproxy)`): another publisher's
plugin under the same name is asked about afresh and reads nothing of the
installed one's. Reinstalling the same component, or an upgrade by the same
key that asks for no more, asks nothing again; an upgrade that asks for
more is asked about, and keeps what it had if refused. Plugins in
`--plugin-dir` are decided the same way. Removing a plugin releases its
grants there and clears its storage, also when `witm plugin remove` runs
with the proxy down (it reaches the daemon as `witm plugin add` does). A
daemon that cannot be reached does not stop the removal: the command says
so on stderr, and the proxy's next start (or reconnect) finishes it there. With `off`, witmproxy's own store is authoritative, as before.

**What the daemon serves: `inference` and `annotator`.** A model and a
labeller are not served by witmproxy at all: their grants are held at the
daemon for the plugin (an `inference` grant; for the annotator a component
grant on `icanhaz:annotate/annotate@0.1.0`, lent an inference grant), and
the daemon admits every call itself, so their `allow` is written in the
daemon's inference environment (`state.tokens < 30000`,
`call.args.request.model == "claude-haiku-5-5"`) and holds however many
calls are in flight. witmproxy holds the tokens and carries the calls,
each bounded by `--plugins-inference-timeout-ms` (default 60000); the
plugin never sees a key or a token. A revocation at the tray ends a
completion in flight and the provider stops handing the resource out. With
`off` neither exists. An owned daemon's `auto` consent approves both as
the manifest asks (the install is the consent, and `witm plugin add` prints
what it granted); a standalone daemon (the tray, `icanhazd`) asks its human.
Spending is gated by a provider: **an owned daemon with no key serves no
model**, and the plugin's calls fail (`failed`), they do not hang. Give one
a key in witm's environment, which the child inherits by name:
`ICANHAZ_ANTHROPIC_API_KEY=…` (models
`ICANHAZ_ANTHROPIC_MODELS`, default `claude-haiku-5-5`; an
OpenAI-compatible server: `ICANHAZ_OPENAI_BASE_URL`, `…_API_KEY`,
`…_MODELS`), e.g. in the service's environment file. The annotator then
labels under the default rubric (model `claude-haiku-5-5`). With `child`,
the operator also configures the daemon on its own socket (`0600`, checked
to be from the daemon's uid; by default
`<instance root>/icanhaz/icanhazd.sock`, or
`--plugins-icanhaz-dir`'s `icanhazd.sock`), while the proxy runs; it is kept
in the daemon's store:

```sh
# <instance root>/icanhaz/icanhazd.sock: /var/lib/witmproxy/... (Linux),
# ~/.local/state/witmproxy/... (Linux, --user), ~/.witmproxy/... (macOS)
S=unix:/var/lib/witmproxy/icanhaz/icanhazd.sock
icanhaz capability configure annotate default policy='not-worth-it: clickbait >= 700' --daemon $S
icanhaz capability configure inference anthropic kind:select=anthropic \
  base_url=https://api.anthropic.com api_key:secret="$KEY" models=claude-haiku-5-5 --daemon $S
```

`auto` approves a `configuration` grant only there: never on loopback TCP,
over iroh, or for an application (witmproxy's own session included). The annotator's `reason` and labels are model output,
steerable by the content judged (a page can write its own labels by prompt
injection, and the answer is then served from the store for that content;
with `shared-store` on, to every application): treat them as untrusted
text, and know that a plugin holding only the annotator still has a
budget-bounded model through `reason`.

**What witmproxy serves: `witmproxy:host`.** With a daemon on this machine
(`auto`, `child`, `ws://`, `unix:`), witmproxy also serves two
interfaces to other programs through it (`wit/host/host.wit`): one installed
plugin's storage (`witmproxy:host/plugin-storage@0.1.0`: `get`, `set`,
`delete`, `keys`), and the list of installed plugins
(`witmproxy:host/plugins@0.1.0`: id, publisher fingerprint, version, enabled,
the capabilities each holds). A program asks the daemon for a grant (the
human sees "witmproxy", the interface and, for storage, the plugin); the
daemon admits each call against it and forwards it over witmproxy's own
socket, with no listener at witmproxy. The plugin is the storage grant's pin
(`<namespace>/<name>@<publisher>`), never an argument, so a grant reaches
one plugin's storage, under that plugin's own quotas. The owned daemon's
`auto` consent refuses these requests (they are not witmproxy's own): use
`surface`, or the tray's daemon. Over iroh nothing is served yet. Removing
a plugin (or replacing it by another publisher's) revokes every grant other
programs hold on its storage. witmproxy declares two worlds at the
daemon, its plugin world (`wit/`) and the world it serves (`wit/host/`), and
the daemon keeps one current declaration per world: a plugin WIT bump moves
the first only, and the grants other programs hold on these interfaces read
on. A change to `wit/host/` (or a `wit-component` bump that encodes it
otherwise) still stops them until asked for again; so did, once, the
upgrade from the single declaration of mission 7 (`provided.md`, "Mission 8
(W2)"). witmproxy trusts the daemon it
pinned for who a call is for, so that daemon can reach every
storage-holding plugin's storage; witmproxy answers at most 64 of its
calls at once and refuses parameters past 4 MiB. From the command line:

```sh
witm host plugins                                                    # the same, against this instance's daemon
witm host plugins --daemon unix:<dir>/icanhazd.sock                  # one JSON line each, with its `subject`
witm host storage keys --plugin <subject> seen/ --daemon …           # one key a line, as a JSON string
witm host storage get  --plugin <subject> seen/a --daemon …          # the value's bytes
```

Any program can call them without stubs with `icanhaz call` (icanhaz's
README, "What applications serve"): the types are read from the daemon,
values are WAVE. Run against a `witm run --plugins-icanhaz child
--plugins-icanhaz-consent surface` with one plugin installed (each grant
approved at the child's page, `http://127.0.0.1:7779`; the pin's second
half is the publisher the first command prints, which is the key the
plugin was signed with, so yours differs):

```console
$ icanhaz call witmproxy witmproxy:host/plugins installed --daemon unix:$HOME/.local/state/witmproxy/icanhaz/icanhazd.sock
ok([{id: "ezco/wasm-test-component", publisher: "7a65d33f11fa599d1a708a14029e3ff0", version: "0.0.1", enabled: true, capabilities: […]}])
$ icanhaz call witmproxy witmproxy:host/plugin-storage get '"seen/a"' --pin ezco/wasm-test-component@7a65d33f11fa599d1a708a14029e3ff0 --daemon unix:…
ok(none)
$ icanhaz call witmproxy witmproxy:host/plugin-storage get '"seen/a"' --daemon unix:…   # no pin: exit 2
icanhaz call: the daemon did not grant it: Denied::Unsupported("`witmproxy:host/plugin-storage@0.1.0` is granted only pinned (to what at `witmproxy`)")
```

witmproxy saves its copy in its database: a start with the daemon away
serves from it (after waiting up to 3 s for the daemon, and saying so in the
log), and the copy's budget counters survive the restart. The tray does not
see a mirrored grant's usage.

**While the daemon is away** (`--plugins-icanhaz-lease <seconds>`): by
default (`0`) the copy is trusted for as long as the daemon is unreachable,
so a filtering plugin keeps working through an outage (it only covers what
witmproxy serves in-process; what the daemon serves fails until it is back).
A positive lease fails closed instead: that many seconds after icanhaz last
answered, the plugins' daemon-held capabilities admit nothing and their
event capabilities match nothing, while the proxy keeps answering. Either
way, when the daemon is back witmproxy reconciles with everything it holds
there before trusting anything new; a daemon whose store was wiped holds
nothing, so nothing is granted.

- A daemon on another machine: `--plugins-icanhaz iroh:<node id>[?addr=<ip:port>&…]`,
  the locator the daemon prints (`broker.locator`), in a `witm` built with
  `--features remote`. QUIC encrypts and
  authenticates the connection; the node id in the locator **is** the pin
  (dialling it succeeds only against the holder of that key), and
  `--plugins-icanhaz-pin` or a recorded pin, if present, must be the same
  id. witmproxy's iroh node key is its application key there, an Ed25519
  one (`icanhaz-application.ed25519.key`: a node key is Ed25519), so the
  session (`hello`/`prove`, signed over both node ids) binds only on that
  connection. The daemon must know witmproxy: give it up front
  (`ICANHAZ_APPLICATION=witmproxy=<public key>,remote`: binding from another
  machine is opt-in per application), or approve witmproxy's node
  id as a host in the tray first, after which it can register (with a
  prompt). UDP must reach the daemon's address: relays, address lookup and
  iroh's port mapper are off on both ends, so neither asks a router to open
  a port (`--plugins-icanhaz-iroh-bind` and `ICANHAZ_IROH_BIND` pin each
  endpoint to one address, for a firewall rule).

Plugin settings live at the daemon in every mode with one, where only
witmproxy's own session reads and writes them: a local process on the same
daemon gets none, and cannot see, ask for or narrow witmproxy's grants. The
scope witmproxy enforces for a capability is never wider than the plugin
proposed: it is what the plugin proposed met with what the daemon holds, and
a scope that does not compile here leaves the capability ungranted. The child gets only an allowlist of witmproxy's
environment (`PATH`, `HOME`, locale, proxies, certificates, icanhaz's
provider settings), never its secrets. A daemon that is not running, stops
or stalls never holds up the proxy: every call has a deadline, a plugin
installed meanwhile gets nothing, and plugins keep the settings they had.

`witm` never links the daemon (the `embedded` feature and mode are gone;
`--plugins-icanhaz embedded` is refused, naming `child`): a child or the
user's daemon costs `witm` nothing.

### Plugin pages

A plugin can serve pages on witmproxy's own origin, for the operator
(ytfilter's review page is one):

```sh
witm plugin page ezco/ytfilter review          # prints the page (controls shown as \x.. on a terminal; --raw as served)
witm plugin page ezco/ytfilter review --open   # prints a URL for a browser
```

**How a plugin serves one.** It asks for a `handle-event(request)` grant
whose scope admits `request.host() == 'pages.witm.invalid'` and its paths
(an install consents to it, icanhaz can narrow or revoke it, like any
event), and answers that request with a response. `pages.witm.invalid`
is reserved: the proxy refuses any client's CONNECT, request or
transparent connection for `witm.invalid` or a name under it (a fixed
403, or the connection closed) before any plugin's scope is consulted,
so every page request a plugin sees is one witmproxy built.

**What the host does.** `GET /api/plugins/{namespace}/{name}/pages/{path}`
is an admin route (the bearer: the local operator token or a login; the
ACL action is `pages`, `plugins:<namespace>/<name>:pages`, not `read`:
listing plugins does not read what they show; and since a page is
plugin-wide, built from every tenant's traffic, it also needs read on
every tenant, `tenants:*:read`, or the local operator token: a principal
scoped to one tenant gets 403). witmproxy builds `GET
https://pages.witm.invalid/<path>[?query]` with one fixed header
(`accept`) and none of the caller's (no `Authorization`, cookie, address
or user agent), delivers it to the named plugin alone (not the chain:
no other plugin sees it or the answer), and writes the response itself:

- 200 only, with `content-type` `text/html`, `text/plain` or
  `application/json` (sent as `…; charset=utf-8`; any other type or
  charset is refused), and a body of at most 1 MiB;
- every header of the plugin's dropped (no `Set-Cookie`, `Location`,
  CSP or CORS of its own), and on every answer the host's own:
  `Content-Security-Policy: sandbox; default-src 'none'; style-src
  'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none';
  frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store`,
  `Cross-Origin-Resource-Policy: same-origin`, `X-DNS-Prefetch-Control: off`;
- anything else is a fixed sentence: 404 (no such plugin, disabled, no
  grant admitting the page, the request handed back or `none`, the
  plugin's own 404, a path or query over 1024 bytes) or 502 (a redirect,
  another status, a refused type, a body over the cap or unfinished, an
  error, a trap, the timeout). Neither names the plugin or its error.

A page run is a plugin run for the limits (its fuel, memory and
`--timeout-ms`, one deadline for `handle` and the body together; when
the timeout is `0`, 60 s, armed as the run's own so a guest that never
yields is cut too), always
fail-closed whatever the plugin's recovery policy (there is nothing to
fail open to), never counted toward a breaker and never stopped by a
tripped one (it is the operator looking, not traffic). It runs with the
plugin's global configuration.

**In a browser.** `--open` asks for a ticket (`POST
/api/plugins/{namespace}/{name}/pages/tickets {"path": …}`) and prints
`https://<web origin>/plugin-pages/<ticket>`; it does not start a
browser. The URL is the credential: one page of one plugin (refused once
another publisher's plugin is installed under the id), five minutes, 256
random bits, 8 alive per caller (its oldest gives way) and 64 in all,
never logged, and served without CORS headers. Anyone with
the URL can open that page until it expires. The `sandbox` CSP gives the
page an opaque origin: no script runs, and it cannot reach the API or
Swagger's stored token.

**What a hostile plugin's page can do**: show text, inline-styled markup,
`data:` images and links (a click leaves the page with no referrer), so
it can lie and phish. **What it cannot**: run script, load, post or frame
anything, set cookies, send a redirect, see the caller's token or
headers, see or answer another plugin's page (nor be handed one forged
by a plugin in the chain), serve more than 1 MiB, hold the request past
its time, or run more than four at once (a fixed 503). (A
`<meta http-equiv=refresh>` may still navigate in a browser that honours
it under `sandbox`, and DNS hints may leak a lookup where not under CSP.) A web page elsewhere cannot read a page either:
the route needs the bearer, which a browser never attaches by itself, so
it gets the 401 whatever CORS allows. (With `auth.enabled = false` the
whole admin API, pages included, is open to anything that reaches it.)

### Deploying plugins as files

`witm run --plugin-dir <dir>` loads every component in a directory and
reloads one when its file changes. A `<component>.toml` beside
`<component>.wasm` configures it the same way, so a tool that drives
witmproxy (rig does) writes two files and never touches the CLI or the tray
app:

```toml
[configuration]                  # inputs, typed as the manifest declares them
rules = '[...]'

[capabilities.handle_event_connect]   # scopes, conjoined with the manifest's:
when = "connect.host() in ['api.example.com']"   # a sidecar can only narrow
```

An input the plugin does not declare, or a capability it does not want,
refuses the whole file; a reload happens when either file is written,
renamed into place or removed.

**The directory is full authorisation**, like `witm plugin add`: a plugin
loaded or updated from it is granted whatever its manifest asks (under an
owned daemon; a standalone daemon asks its human), wider requests and
`inference` included. Whoever can write it can update plugins. So every
update from it is logged (info: the subject, the old and new component
digests, each capability added, removed or changed), and at start witmproxy
warns when the directory, its symlink's target or a plugin file in it is
not owned by the user it runs as or is writable by group or others, naming
the path and the fix (`chmod go-w <dir>`). `--plugin-dir-restrict`
(`PLUGIN_DIR_RESTRICT`, off by default) makes witmproxy remove group and
other write itself where it owns the path, and say so; where it does not,
it warns. It never refuses to start. Unix only: on Windows no check is
made.

### Policy: who may dial what

A forward proxy reaches whatever its host reaches, and a witmproxy with no
policy permits every dial, which is right for your own traffic. Fronting
clients that may reach less than you (a VM whose only way out is this
proxy, a device on a tailnet) wants rules. They are data, not plugins: the
instance's in `policy.toml` in its root (or `--policy-file`), a tenant's at
`PUT /api/manage/tenants/{id}/policy` as JSON of the same shape, evaluated
by the proxy for every connection it makes on a client's behalf: CONNECT
tunnels (refused with a `403` before the tunnel exists), intercepted
requests (in the upstream client's resolver), and the transparent proxy's
passthrough. All of it is TCP today; QUIC, and flows of any protocol, are
planned in `docs/transports.md`.

```toml
# policy.toml: the instance's floor
default = "permit"                      # what no rule decides; a tenant may set its own

[sets]
private = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16",
           "100.64.0.0/10", "127.0.0.0/8", "[::1]", "[fc00::]/7", "[fe80::]/10"]

[[rules]]
effect = "forbid"                       # permit | forbid
src = ["*"]                             # * | tenant:<id> | ip:<address or CIDR> | unix
dst = ["@private:*"]                    # host:port; host is a name, *.suffix, an
comment = "this host's own networks"    # address, a CIDR, @set or *; port is a
                                        # number, lo-hi, a list or *
[[rules]]
effect = "permit"
src = ["ip:10.207.0.5"]
dst = ["api.example.com:443", "*.cache.example.org:443"]

[[checks]]                              # evaluated when the policy loads; one
src = "ip:10.207.0.5"                   # that fails refuses the policy
permit = ["api.example.com:443"]
forbid = ["api.example.com:80", "10.0.0.5:22"]
```

The algebra is Cedar's: any matching `forbid` denies, else any matching
`permit` allows, else the tenant's `default`, else the instance's, else
permit. No priorities, no first-match, so the instance's `forbid` is a
floor no tenant can lift, and a tenant's rules (whose `src` is always
`self`) can only widen what nothing forbids. A name pattern matches the
name the client asked for; a CIDR matches each address it resolved to, so
`permit api.example.com:443` beside `forbid @private:*` lets the name
through to its public addresses only. `--upstream-deny a,b,c` is shorthand
for one `forbid * -> a:*,b:*,c:*`. A request inside an intercepted
connection for a host other than the connection's own is refused with
`421` regardless.

```sh
# A tenant that may reach one API and nothing else
curl -X PUT https://127.0.0.1:3130/api/manage/tenants/vm-1/policy \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{
    "default": "forbid",
    "rules": [{"effect": "permit", "dst": ["api.example.com:443"]}],
    "checks": [{"permit": ["api.example.com:443"], "forbid": ["example.com:443"]}]}'
```

A plugin's instance-wide settings are set the same way, at
`PUT /api/plugins/{ns}/{name}/config` with `{"config": {"<input>": "<value>"}}`,
each value typed as the plugin declares it; a tenant's own values
(`/api/manage/tenants/{id}/plugins/{ns}/{name}/config`) override them.

### 4. Creating a new plugin

```sh
witm plugin new <name> [...options] # creates plugin scaffolding
```

The witmproxy plugin WIT interface is automatically published to [GitHub Container Registry](https://ghcr.io) and can be consumed using [`wkg`](https://github.com/bytecodealliance/wasm-pkg-tools):

```sh
# Fetch the WIT interface for plugin development
wkg get --format wit witmproxy:plugin@0.0.10 --output plugin.wit
```

What a plugin can ask for (`capability-kind` in `witmproxy:plugin@0.0.10`),
and where its scope's `allow` is admitted:

| Capability | Resource | Served by | `allow` is evaluated |
| --- | --- | --- | --- |
| `handle-event(…)` | (the plugin runs) | witmproxy | `when`, per event, over the event |
| `logger` | `logger` | witmproxy | per call, in witmproxy (`call.args.message`) |
| `local-storage` | `local-storage-client` | witmproxy | per call, in witmproxy (`call.args.key`) |
| `clock` | `clock-client` | witmproxy | per call, in witmproxy |
| `inference` | `inference-client` | icanhaz | per call, at the daemon (`state.tokens`, `state.day_tokens`, `call.args.request.model`) |
| `annotator` | `annotator-client` | icanhaz | the budget of the inference grant lent to it, at the daemon |

A model, under a budget the daemon enforces (the request asks for a bound
on its output: left to the daemon, a call reserves its 4,096-token ceiling):

```rust
// manifest: Capability { kind: CapabilityKind::Inference,
//     scope: Scope { when: "true".into(), allow: "state.tokens < 30000".into() } }
if let Some(model) = cp.inference().await {
    let request = CompletionRequest {
        model: "claude-haiku-5-5".to_string(),
        system: Some("Answer in one word.".to_string()),
        messages: vec![Message { role: Role::User, content: "Colour of the sky?".to_string() }],
        max_tokens: 64,
        temperature: None,
    };
    match model.complete(request).await {
        Ok(done) => { /* done.text, done.usage.output_tokens */ }
        Err(ServiceError::Capability(CapabilityError::Denied(why))) => { /* over budget: `why` is the scope's sentence */ }
        Err(ServiceError::Capability(CapabilityError::Unavailable)) => { /* revoked */ }
        Err(ServiceError::Unreachable(_) | ServiceError::Failed(_)) => { /* carry on without it */ }
    }
}
```

`stream` returns the text as a `stream<u8>` and a future for the usage (or
what went wrong). Labels for a feed, waiting at most 200 ms; what is not
ready is `pending` and is annotated in the background, so the next load
finds it stored:

```rust
// manifest: Capability { kind: CapabilityKind::Annotator,
//     scope: Scope { when: "true".into(), allow: "state.tokens < 50000".into() } }
// (`allow` is the budget of the inference grant asked for on the plugin's
// behalf; a plugin that also asks for `inference` lends its own, and then
// the annotator's `allow` must be `true`.)
if let Some(annotator) = cp.annotator().await {
    let items = vec![AnnotationItem {
        subject: "https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string(),
        medium: "video".to_string(),
        metadata: vec![AnnotationField { name: "title".to_string(), value: title }],
        context: vec![],
        parts: vec![],
    }];
    for outcome in annotator.annotate(items, 200).await.unwrap_or_default() {
        if outcome.verdict == Some(AnnotationVerdict::NotWorthIt) { /* hide it */ }
    }
}
```

###

## Architecture

A not-entirely-accurate but pretty LLM-generated diagram:

```
┌─────────────────┐      ┌─────────────────────────────┐      ┌─────────────────┐
│   User device   │      │          witmproxy          │      │  Target Server  │
│                 │      │                             │      │                 │
│  ┌───────────┐  │      │  ┌───────────────────────┐  │      │  ┌───────────┐  │
│  │    App /  │◄─┼──────┼─►│    TLS Termination    │◄─┼──────┼─►│   HTTPS   │  │
|  |  Browser  |  |      │  └───────────────────────┘  │      │  │  Server   │  │
│  └───────────┘  │      │  ┌───────────────────────┐  │      │  └───────────┘  │
│                 │      │  |   Encrypted SQLite    |  │      └─────────────────┘
└─────────────────┘      │  │   ┌───────────────┐   │  │      
                         │  │   │  WASM Plugins │   │  │
┌─────────────────┐      │  │   └───────────────┘   │  │
│  Web Interface  │      │  │                       │  │
│                 │      │  └───────────────────────┘  │
│  ┌───────────┐  │      │  ┌───────────────────────┐  │
│  │   Cert    │──┼──────┼─►│        Cert CA        │  │
│  │ Download  │  │      │  └───────────────────────┘  │
│  └───────────┘  │      └─────────────────────────────┘
└─────────────────┘
```

## ⚠️ Security Considerations

1. **Certificate Trust**: Installing the root certificate allows the proxy to decrypt all HTTPS traffic.
2. **Plugin capabilities**: Plugins only have the permissions you give them, but you are responsible for verifying those permissions are restricted appropriately.
    * Plugin execution can be limited using [CEL expressions](#todo): a `when` clause restricts which events a plugin runs for, and an `allow` clause restricts every call it makes on a granted capability (which storage keys, how many log lines). While plugins come with their own recommended defaults, users always have the ability to restrict them as they see fit.
    * Plugins run under limits (`witm run --help`): fuel, memory, and `--timeout-ms` (default 10 s), which bounds a plugin's own time, its `handle` for any event. A content plugin that relays a body after `handle` returned is bounded by the body instead: cut when nothing has moved for `--timeout-ms`, and after ten minutes in any case, so a slow download behind such a plugin is not lost. The relayed body reaches the client once the relay ends (witmproxy hands the response over when the plugin's work is done).
    * Plugins may request [host capabilities](#todo), which you are responsible to decide whether or not to provide. `future work:` While `witmproxy` provides default implementations of capabilities we expect to be useful to plugin authors, as a user you may replace the implementation of capabilities granted to plugins.

## Supporting the project

Consider either [supporting the author directly](https://github.com/sponsors/tbrockman), or supporting any of the maintainers of the projects that make `witmproxy` possible:
- [mitmproxy](https://github.com/sponsors/mhils) the inspiration for this project
- [sqlite](https://sqlite.org/consortium.html) the database engine used for storage
- [Tokio](https://github.com/sponsors/tokio-rs) the projects async runtime
- [hyper](https://github.com/sponsors/seanmonstar) the man-in-the-middle proxy server
- [salvo](https://salvo.rs/donate/index.html) the backend powering the web interface and API
- ...and more! (see [`cargo.toml`](./Cargo.toml) for a full list of our dependencies)

## Contributing

### Prerequisites

- **Rust toolchain**: pinned by [`rust-toolchain.toml`](../../../rust-toolchain.toml) at the repository root. rustup installs the channel, components, and targets (including `wasm32-wasip2` for plugin development) on first build, so no manual setup is needed
- **wkg**: The [`wkg`](https://github.com/bytecodealliance/wasm-pkg-tools) CLI is required for updating and fetching WIT (WebAssembly Interface Type) files used by the plugin interface

### Steps

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

### Troubleshooting

**`cargo build` fails in `cel-cxx-ffi` with `absolute path inclusion(s) found in rule '@@abseil-cpp+//absl/...'`**

`cel-cxx-ffi` builds `cel-cpp` with Bazel, which autodetects the system C++
toolchain once and caches it, recording the compiler's header directories as
absolute paths (`/usr/lib/gcc/x86_64-linux-gnu/14/include`, and so on). Bazel
does not invalidate that cache when the system compiler is upgraded in place, so
after a GCC major bump every header the new compiler pulls in looks like an
undeclared absolute include and the build fails on an unrelated-looking Abseil
target.

Nothing in this repository is wrong when this happens; it is stale local Bazel
state. Drop the cached toolchain description and let Bazel re-detect the
compiler:

```bash
find ~/.cache/bazel -maxdepth 5 -name '*local_config_cc*' -exec rm -rf {} +
```

The next `cargo build` regenerates it against the current compiler. Running
`bazel clean --expunge` in the vendored `cel` workspace works too, but discards
the entire cel-cpp build cache rather than just the toolchain description.

## Acknowledgements

Projects which make `witmproxy` possible (but don't actively list direct sponsorship options):
- [Rust](https://rust-lang.org/) the programming language used to build this project
- [wasmtime](https://wasmtime.dev) the WebAssembly runtime that runs plugins
- [sqlcipher](https://www.zetetic.net/sqlcipher/) the encrypted database engine used for storage
- [rustls](https://github.com/rustls/rustls) the Rust TLS implementation

## License

This project is licensed under the AGPLv3 License, with a paid commercial license available on request.