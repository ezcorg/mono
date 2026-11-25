# `loopback`: who is on the daemon's loopback listener (mission 11, item E)

Status: built (2026-11-25). The design was written and committed before
the code; "As built" at the end says what the code is and what was seen.

## Problem

A reviewer of the browser route (`sdk.md`) read the daemon code it stands
on and found two faults in existing code. The operator: fix both in the
daemon, "it should not stand on a listener another local account can use
or a pairing secret a squatter on the port can replay".

**(a) The loopback listener trusts what any local account says.** On
`127.0.0.1:7777` (WebSocket) and `:7778` (WebTransport) only a *remote*
`Origin` is refused. From loopback:

- a process of any uid sends an approved page's `Origin` and is that
  page: its prompts carry the page's name, and it holds what the page
  holds (`serve.rs`, `serve_ws_connection`; the client crate ships the
  header as `MuxClient::as_page`);
- a caller with no `Origin` calls `applications.register` with a free
  name and its own key and reaches the tray's prompt ungated (the host
  gate in `applications.rs` reads `cx.peer()` only: iroh peers). The
  tray shows a name and a fingerprint nobody can check. Approved, that
  account is the application.

**(b) A page's pairing secret is a bearer string.** The web client
keeps one per origin and sends it in its first `request` to whatever
answers on the port (`web/src/wrpc.ts`, `requestGrant`). A process that
binds the port before the tray receives it. Presented to the real
daemon under the page's origin (a) it skips consent
(`broker.rs`, `consent_and_issue`, "paired: consent skipped") and
returns a bearer token.

## What is real (checked on this machine, Linux 6.18)

The brief asked not to hand-wave what the kernel can say about a
loopback TCP peer. Run as root, a client under uid 65534
(`tmp/peeruid.py`, `tmp/fsuid.py` in the builder's worktree):

- `SO_PEERCRED` exists for Unix sockets only. Nothing on the accepted
  TCP socket itself names the peer's account.
- On loopback both ends of a connection are sockets of this machine,
  and `/proc/net/tcp` (`tcp6`) lists both with the **uid of each
  socket's owner** (what `ss -e` and `identd` read; `sock_diag` gives
  the same field by exact lookup). The row whose local address is our
  peer's and whose remote address is ours is the peer's end:
  `uid 65534` while the client held it open.
- After the client closed (we still held our end) the same row read
  `uid 0, inode 0`: an orphaned socket reads as root's. So a row counts
  only while it is established with an inode, and is read twice (the
  second reading shows the socket was still owned at the first).
- The owner is whoever *created* the socket (the creator's fsuid). An
  unprivileged account cannot make a socket that reads as another's.
  A socket this user's own process made and connected reads as this
  user's whatever asked it to: an `ssh -L` this user runs, a program of
  this user's that dials an address it was given.
- A peer in another network namespace reaches loopback only through a
  forwarder in ours, and the row is the forwarder's.
- UDP (WebTransport): `/proc/net/udp` lists each bound socket with its
  owner. A QUIC client's socket is usually not connected, so the lookup
  is by the peer's port: every socket bound to it must be this user's.
- macOS and Windows have no `/proc`. macOS has the same fact in
  `sysctl net.inet.tcp.pcblist_n` (`xsocket_n.so_uid`, what `netstat`
  reads). Not built: nothing here can run it.

## (a) What proves the peer is this user

**The kernel's record of who owns the peer's socket, where the kernel
keeps one; the Unix socket otherwise.** On Linux the daemon looks up,
at accept, the owner of the far end of every loopback TCP connection and
WebTransport session. Only a peer whose socket this user owns is local:
a page if it sent an `Origin`, "a local program" if not, as today. A
peer the kernel gives to another account, or cannot place, is a
**stranger**, wherever it connects from: with an `Origin` it is closed
unanswered (an origin's name said by another account is not identity,
the rule E5 already applies off loopback); without one it gets what a
caller from another machine gets, `applications.hello` and `prove` and
nothing else, so an application the user registered can still prove its
key, and `register`, grant requests and the component store never run
and never reach the tray. The Unix socket from another uid (possible
only on a loosened socket) becomes a stranger too, where it was "a
local program". Operator rights stay where they were: the `0600` socket
from the daemon's own uid, and in-process. This is stronger than either
candidate the operator named (a per-user secret in a `0600` file; the
socket for native clients and TCP for pages only), because neither can
say anything about a page: a page cannot read a file, and any process
can send the header. The kernel can, for the browser as for anything.

*What a page can honestly prove:* nothing by itself. A browser sets
`Origin` and page script cannot change it; that makes the header true
of pages *in a browser*, and says nothing of who else sends it. With
the lookup the daemon knows the sender is a process of this user, which
is the boundary every other rule here stops at (`modes.md`: "a local
process of the same uid is inside the boundary").

*The residue, in plain words.* (1) **A process of this user** can say
any origin and is that page. It can also read the daemon's store.
(2) **Where the kernel keeps no record the daemon can read** (macOS,
Windows) the listener is as it was: another account that says an
approved origin is that page: a prompt under the page's name, and,
after (b), a remembered approval only with a proof the page made in the
last thirty seconds, which that account gets by holding the port while
the page asks. One with no origin is "a local program" and reaches the
tray with `register`. A page's identity on a shared
machine cannot be proved by the daemon alone there. CI runs these
crates on macOS over loopback TCP, so refusing every unplaced peer
there would stop its tests and the Mac's pages; the per-user secret
would cover native callers only and needs every client to find the
file. The fix for macOS is the same lookup through `pcblist_n`.
(3) **Something this user runs that forwards into loopback** (`ssh -L`,
a container's port proxy run by this user) makes whoever is behind it
this user. Before, that caller needed no forwarder. The same goes for
a socket this user's process made and handed to another's, and for a
set-uid program that makes its socket as this user (for a daemon run as
root: any set-uid-root program another account can point at the port).
(4) On Linux a daemon without `/proc` serves no loopback TCP peer but
as a stranger.

*On the wire:* nothing new is sent or expected. What changes is who is
answered: on Linux another account's socket is closed (with an
`Origin`) or has its calls reset unanswered, as a remote anonymous
caller's are. *Who speaks it:* `icanhaz` and witmproxy use the socket
by default (`auto`, `child`, `unix:`: unchanged); `--daemon ws://…` and
`--plugins-icanhaz ws://<loopback>` are unchanged for this user and
closed to others; the tray's own page calls in-process; `icanhaz-web`
and its tests are a browser of this user's (unchanged); eznote's Rust
side is on the socket.

**One entry.** `serve::admit` takes what the transport saw (which
listener, loopback or not, the owner the kernel named, an `Origin` or
none, whether pages are served) and returns the caller's `Locality` or
a refusal. The WebSocket accept (TCP and Unix) and the WebTransport
accept both ask it and nothing else decides. The property: over every
combination, a caller without the kernel's word is never the operator
and, on Linux, never a page or a local program; and no caller gets more
than the old rule gave it (the old rule is kept in the test as the
comparison).

## (b) The pairing bound to the daemon

**A pairing becomes a key the page holds for one daemon, never a
string that whoever hears it can say again.**

1. *The check before presenting.* The page asks who it is talking to
   (`broker.identity()`, which exists: the Ed25519 key in
   `identity.pub`). For each identity it keeps its own non-extractable
   Ed25519 key in IndexedDB (WebCrypto: Chromium 137, Firefox 129,
   Safari 17; the web client's tests run Chromium 153), made at first
   contact. A daemon it has not met gets a new key, so nothing made
   with one daemon is ever shown to another.
2. *What is presented.* In `request`'s `pairing` field, the page's
   public key, the time, sixteen random bytes, and a signature over
   the daemon's identity, the page's own origin, that time and those
   bytes. No secret crosses the wire, at pairing or after.
3. *What the daemon accepts.* A signature that names **its** identity
   and the origin of this connection, by a key it recorded for that
   origin, not older or newer than thirty seconds, never seen before
   (it remembers each for a minute); then the want and scope
   byte-equal to what was approved, as today. At an approval the
   person chose to remember, it records the public key that signed the
   request. A stored bearer secret is no pairing: dropped at start.

A process squatting on the port learns a public key and one signature.
At any other daemon it names the wrong identity. At this daemon it is
good once, for thirty seconds, and only from a socket that is the
page's origin: after (a), on Linux, another account has no such
socket. After thirty seconds it is nothing.

*Why no signed challenge from the daemon* (my first draft of this
paragraph had one: a nonce each way, the daemon's signature checked by
the page before it presents). It would be a new function in
`icanhaz:nocap/broker`, whose WIT is vendored into every guest crate,
and it buys less than it seems. The one attacker left is a process
that holds the port **while** the real daemon answers elsewhere and
that the daemon takes for the page's origin (this user's own process;
or any account where the kernel keeps no record, (a)'s residue). That
process can pass a challenge along as easily as it can use a
thirty-second signature: plain `ws://` is not an authenticated
channel, and it reads the tokens that come back either way. Only an
authenticated channel closes that (WebTransport with the pinned
certificate hash is one). Against everyone else the two designs give
the same: nothing that works later, nothing that works elsewhere. The
difference that remains: with a challenge a squatter that cannot reach
the daemon learns nothing at all; here it learns a signature it cannot
use. The challenge can be added behind the same door later.

*Not bound:* the signature does not name the want. Within its thirty
seconds it stands for any capability already remembered for that key,
not only the one the page was asking for. Binding it needs the page to
spell the want as the daemon's store does; not built.

*Bounded:* the daemon holds at most 4,096 used proofs, each for the
minute it could still be taken. An approved origin that burns that many
in a minute makes the daemon take no page's proof until they age out;
every request is then asked at the tray, which that origin could bring
about anyway by asking.

*On the wire:* no function added, no type changed. The `pairing`
string of `request` means a proof where it meant a secret, and
`grant.pairing` is a marker (`paired`) where it was the secret. A
bearer secret presented by an old client is not accepted: the request
is asked at the tray as if it had presented nothing. *Who speaks it:*
only `icanhaz-web` (`wrpc.ts`) presents or stores a pairing;
witmproxy, the command line and the Rust client pass `none`; the tray
lists and forgets pairings in-process (by origin, as before).

**What lands in this mission.** Both halves: the daemon's, and the web
client's (`wrpc.ts`: a key per daemon identity, a proof a request, the
old secret deleted on sight). A page served by an older copy of the web
client presents the old secret or nothing: its approval is **not
remembered**, whatever the person chose at the prompt, and every grant
is asked at the tray.

**One entry.** `Pairings::proved` is the only place a string offered
as a pairing becomes "this request is from the key that was paired":
it parses, checks the identity, the origin, the time and the
signature, and uses the proof up. `consent_and_issue` asks it once,
and both the skip and the remembering go by the key it returns. The
property: over arbitrary sequences of requests at two daemons
(origins, wants, and as `pairing` nothing, a bearer secret an older
daemon stored, a proof made for the other daemon, for another origin,
by another key, too old, already used, or good), a grant is issued
without the consent surface deciding only for a good proof of a key
that surface was told to remember for that very capability; and no
reply carries anything that works as a pairing.

## Tests

- (a), against a real `icanhazd` in a temporary data directory, run as
  root: a thread whose fsuid is another account's (65534) makes the
  client's socket, so the kernel records that account as its owner,
  which is exactly what it records for a process of that account. It
  stands in for "a caller the kernel does not give to this user". It
  registers an application (auto consent approves it today) and asks
  as an approved origin (granted today). Both must be refused with
  nothing registered and nothing issued. Not root: the test says so and
  checks only this user's side.
- (b): a secret taken from one request (as a squatter would hold it)
  presented again under the page's origin must reach the consent
  surface.
- A property test each, as above.

## As built

**(a)** `host/src/peer_owner.rs` reads the owner of a loopback peer's
socket (`peer_owner`); `serve::admit` is the one decision, asked by the
WebSocket accept (TCP and Unix) and the WebTransport accept;
`serve::caller_context` builds what each invocation carries from its
answer. A stranger is `Locality::Remote`, so the mux's existing filter
(`anonymous_may_call`) gives it the handshake only: no handler changed.
WebTransport sessions no longer migrate (`allow_migration(false)`): a
session is judged by the socket it started from.

**(b)** `broker.rs`: `pairing_proof` (the bytes), `Pairings::proved`
(the one door), pairings keyed by the page's public key in a new store
row (`broker/pairing-keys`). The old row (`broker/pairings`) and the
legacy file are deleted at start: an older daemon started on the same
home finds neither its secrets nor a public key it would read as one.
A daemon with no store keeps pairings in memory only. `wrpc.ts`:
`pairingProof`.

**Seen.**

- By hand, before any code (`tmp/peeruid.py`, `tmp/fsuid.py`): the
  facts under "What is real".
- The two daemon tests for (a) failed first ("another account
  registered an application", "another account was granted as the
  page") and pass. The Unix-socket test (`setpriv`, the real command
  line as uid 65534) now expects a stranger, on the socket and on the
  TCP port. A WebTransport test (the `wtransport` client, the
  certificate pinned by hash): this user's socket served, another
  account's refused.
- The test for (b) failed first ("a secret an older daemon stored
  skipped consent") and passes. In Chromium 153 against a real daemon
  (`wrpc.browser.test.ts`): an approval asked with the page's proof
  comes back `paired`, the same proof said again does not.
- The properties: `no_caller_without_this_users_proof_is_local` (5,000
  callers against the old rule) and
  `no_grant_without_consent_but_by_a_good_proof_of_a_remembered_key`
  (300 runs of a two-daemon model, agreeing at every step).

**Mutations** (the product code broken once each, the tests that then
fail; `tmp/mutate.sh` in the builder's worktree). "daemon" is the suite
against a real `icanhazd`, where the other account is tried.

| Broken | Failing tests |
| --- | --- |
| `admit` takes another account's loopback socket for local | the property, the table; daemon: `register`, the forged origin, the command line as uid 65534, WebTransport |
| `admit` takes another uid on the Unix socket for local | the property, the table; daemon: the command line as uid 65534 |
| the TCP accept does not ask the kernel | daemon: `register`, the forged origin, the command line (no unit test: it is the wiring) |
| a row with no inode, or not established, counts | `an_orphaned_row_is_nobodys`, `a_socket_this_process_made_is_this_users` (as root, a closed peer reads as root's) |
| one socket of this user's on a UDP port is enough | `a_udp_port_shared_with_another_account_is_not_this_users` |
| a UDP peer is not looked up | daemon: WebTransport; `a_socket_this_process_made_is_this_users` |
| a proof is taken twice | the rule case by case, the model |
| a proof of any age is taken | the rule case by case, the model, the clock set back |
| a key rides at any origin | the rule case by case, the model, `a_pairing_is_one_keys_at_one_origin_for_one_capability` |
| the signature does not name the daemon | the rule case by case, the model |
| the signature does not name the origin | the model only, when first tried; the case test now tries it too |
| the older daemon's file of secrets is left in place | `a_pairing_heard_on_the_port_buys_no_grant`, the store test |
| (web) the page leaves its origin out of what it signs | the browser test: "expected undefined to be 'paired'" |

**Not seen, not done.**

- No browser was driven over WebTransport (nothing in the repository
  does): Chromium's own QUIC socket is assumed to be bound like any
  other UDP socket.
- macOS and Windows: nothing built, nothing run. The lookup returns
  `Unattributable` there and the listener is as it was.
- A real second account's *process* was used only through `setpriv` and
  the command line; the forged origin and `register` were tried from a
  thread with another fsuid, which the kernel records the same way.
- The tray's prompt still offers "remember" to a page that proved no
  key (`next.md`).
- The signed challenge, and binding a proof to the want: designed
  above, not built.
- A daemon restarted inside a proof's thirty seconds has forgotten
  which proofs it took (the table is in memory).
