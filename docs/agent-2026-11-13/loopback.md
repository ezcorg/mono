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
- UDP (WebTransport): `/proc/net/udp` lists each socket with its
  owner and, when it is connected, its remote address. A datagram's
  sender need not still have a socket when the table is read, so a row
  merely *bound* to the peer's port number proves nothing. (My first
  rule was "every socket on that port number is this user's". The
  critique walked through it: another account binds
  `127.0.0.2:<the daemon's own port number>`, sends, closes; what is
  left on that number is the daemon's listener, this user's.) So a UDP
  peer is this user's only by **its own row connected to the daemon**,
  with no other socket that could send from its address (one bound
  there, or to every address, on its port number; after the host's
  review, a socket on that number at *another* address is nobody).
- What a real browser's QUIC socket looks like: Chromium 153 holding a
  WebTransport session to the daemon has one row,
  `127.0.0.1:33416 -> 127.0.0.1:47778`, state `01`, this user's: a
  connected socket (`tmp/wt/` in the builder's worktree: a page served
  from loopback, the table sampled meanwhile). Against the fixed daemon
  its session opens and stays open. The `wtransport` crate's client
  binds and does not connect: such a client is a stranger now.
- **Firefox's is not connected.** The same probe with the VM's Firefox
  (155.0, Playwright's build): its QUIC socket is one row,
  `0.0.0.0:40754 -> 0.0.0.0:0`, state `07`: bound, not connected. The
  session gets as far as the CONNECT (the pinned certificate is
  accepted) and the daemon refuses it ("WebTransport refused: an origin
  claimed … by another account is not identity", peer
  `127.0.0.1:40754`); the page sees "WebTransport connection rejected".
  So on Linux a page in Firefox gets no WebTransport from this daemon
  and uses the WebSocket, which `connect()` falls back to by itself
  unless a caller forces WebTransport. That is the price of fix 1 for
  Firefox; an unconnected row cannot be told from a port another
  account just left.
- The tables are not snapshots: the kernel walks them a buffer at a
  time, and I take it a row can be passed over while other sockets come
  and go (not shown; one test run read as if it had). That fails closed
  (a peer with no row is not this user's); the lookup looks again,
  three times in all, for a peer it did not find at all.
- "Linux" here is `target_os = "linux"`. Android has the same files and
  is built as another target: it gets the fallback below.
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
the page asks. And with no port to hold: that account signs its
request with a key of its own, the prompt shows the page's name, and an
approval with "remember" pairs *that* key for that capability for good
(the old secret went to the same asker). One with no origin is "a local
program" and reaches the tray with `register`. A page's identity on a
shared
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
accept both ask it and nothing else decides who a caller of the
daemon's interfaces is. One more loopback listener exists, and after
the critique it asks the same owner question before it answers: the
page of `ICANHAZ_CONSENT=surface` (`broker/src/approve.rs`), which
decides this user's prompts and which any account could fetch (with the
nonce that gates a decision in it). Another account's socket is closed
unanswered there too. The lookup itself runs in each connection's own
task, on a blocking thread, never in an accept loop. The property: over every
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
remembered**, and every grant is asked at the tray. The prompt does not
offer it either (E fix 5, below): "remember" is on offer only for a
request that proved a key.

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

**(a)** `broker/src/peer_owner.rs` reads the owner of a loopback peer's
socket (`peer_owner`: for TCP the peer's end of the connection, for UDP
the peer's own socket connected to the daemon); it is asked from each
connection's own task on a blocking thread. `serve::admit` is the one
decision, asked by the
WebSocket accept (TCP and Unix) and the WebTransport accept;
`serve::caller_context` builds what each invocation carries from its
answer. A stranger is `Locality::Remote`, so the mux's existing filter
(`anonymous_may_call`) gives it the handshake only: no handler changed.
WebTransport sessions no longer migrate (`allow_migration(false)`): a
session is judged by the socket it started from. The consent page of
`ICANHAZ_CONSENT=surface` (`approve.rs`) asks `peer_owner` at its own
accept and answers this user's socket only.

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
| a UDP peer is not looked up | daemon: WebTransport; `a_socket_this_process_made_is_this_users` |
| a proof is taken twice | the rule case by case, the model |
| a proof of any age is taken | the rule case by case, the model, the clock set back |
| a key rides at any origin | the rule case by case, the model, `a_pairing_is_one_keys_at_one_origin_for_one_capability` |
| the signature does not name the daemon | the rule case by case, the model |
| the signature does not name the origin | the model only, when first tried; the case test now tries it too |
| the older daemon's file of secrets is left in place | `a_pairing_heard_on_the_port_buys_no_grant`, the store test |
| (web) the page leaves its origin out of what it signs | the browser test: "expected undefined to be 'paired'" |

**The critique's round** (a fresh reviewer attacked the two fixes
together; `tmp/critic/` in the builder's worktree has its scripts). One
blocker: over WebTransport the lookup "by port" could be vacated, so
(a) was not closed there. Each fix with a test that failed first:

| Finding | Fix | Failed first |
| --- | --- | --- |
| 1. a UDP port another account just left read as this user's | a UDP peer is placed only by its own row connected to the daemon, alone on its port number | "a vacated port: the daemon's own socket vouched for the peer" (unit, and the critique's walk against the real table); "an unconnected socket was given standing: Ok(0)" (daemon) |
| 2. the `surface` consent page answered any account | its accept asks `peer_owner` | "another account was sent the nonce that gates a decision" |
| 3. the lookup ran on the accept loop | each connection's own task, on a blocking thread | no test (it would have to time the kernel's tables) |
| 5. the prompt offered "remember" where nothing would be kept | the pending request says whether it would be (`rememberable`: a page that proved its key; a foreign want, whose asker keeps the choice); the tray's box is off with the reason beside it, the `surface` page has no "Approve & remember", and the broker drops a "remember" sent anyway | written with the fix; the mutation "always on offer" fails `remember_is_offered_only_to_a_page_that_proved_its_key` |
| 6. the root-only tests passed silently without root | each records `ran` or `skipped`; the gate ends with `ROOT_TESTS: n ran …, m skipped …` | (the gate's line) |
| 7. the second reading was held by no test | `judge` takes its reader; a test hands it tables that change | (new cases; the mutation below) |
| 7. an unreadable `tcp6`/`udp6` read as "no IPv6" | only "not found" does | (new case; the mutation below) |
| 7. `Pairings::load` unlinked a path it had not looked at | removed only if it reads as an older daemon's file | "a file that was never looked at was removed" |
| 7. (web) two first requests each made a key | settled in one transaction | three proofs, two keys |
| 7. (web) a proof was made on any transport | only on a page's own socket | "expected 'v1.…' to be undefined" |

Mutations of the round's fixes (`tmp/mutate2.sh`):

| Broken | Failing tests |
| --- | --- |
| a UDP row merely bound to the peer's port is enough | the unit test, `a_socket_this_process_made_is_this_users`; daemon: the vacated-port walk, WebTransport |
| other sockets are allowed beside the peer's own on its port | none at first (an unconnected neighbour already fails "connected"); a case with two connected sockets was added and catches it |
| one reading used twice | `the_two_readings_are_two` |
| a table that cannot be read is an empty one | `a_table_that_cannot_be_read_is_not_an_empty_one` |
| the consent page answers whoever connects | daemon: `the_consent_page_answers_this_user_only` |
| (web) the client as it was | the two new browser tests |
| "remember" is always on offer | `remember_is_offered_only_to_a_page_that_proved_its_key` |
| a "remember" sent where it is not on offer is kept | none at first (nothing is paired without a key anyway); the test now also asks for the approval's budget, which the choice ties to the origin, and catches it |
| (tray) the box is never off and the choice always sent | `App.test.tsx`: "is off, with the reason, …" |

Fix 5 as pictures (the real tray under Xvfb, asked by
`host/examples/page_prompt.rs`; `shots-11/E-remember.sh`):
`E5-remember-key-after.png` (a page that proved its key: the box on
offer), `E5-remember-nokey-after.png` (one that proved none: the box
off, "not on offer: only a page that proves its pairing key is
remembered"), and the two `-before` from a tray built before the fix
(the box on offer in both).

One run of the daemon suite refused this user's own socket once (a
plain local call: "the stream was reset") and never again. Not
explained. A table walked while sockets come and go can show a row
twice as well as not at all, and since fix 1 two rows read as two
sockets, which is a refusal: the same inode is now counted once.

**The host's review** (review 25, ten findings: "both fixes stop at the
socket"). What each came to. Finding 1's daemon test failed first
("nobody serves the origin's port, and its approval was remembered");
the others' tests were written with their fixes, and each fix was then
broken once to see its test fail (`tmp/mutate-h.sh`): the port's holder
ignored (the broker's test and the daemon's), a refusal after the
CONNECT is answered (the WebTransport test: "refused only after the
session opened"), any socket on the number counted, the accept not
asking (the test that needs no root), no share of the used table, any
`Host`, a proof dated ahead, names told to a stranger, an older shape
of the legacy file kept. Not held by a test: a stranger's share of
streams and the handshake's deadline.

1. *A loopback origin belongs to whoever holds its port.*
   `http://localhost:5173` is not a name anyone owns: when the
   development server stops, another account can bind the port and
   serve its own script into the user's open tab, and that script is
   the origin, with the page's key. The socket to the daemon is the
   browser's, so `admit` cannot see it. The pairing's door can:
   `Pairings::proved` now takes who holds the origin's port
   (`peer_owner::port_holder`: every listener on it at a loopback or
   wildcard address, read as the peer's owner is), asked at each
   request, since the holder changes while a page's socket lives. For
   an origin whose host is `localhost`, under `.localhost`, in
   `127.0.0.0/8` or `[::1]`, a proof is taken only while **every
   listener on that port is this user's**. With another account's
   listener there, or none, no proof is taken and nothing is
   remembered: the page is asked at the tray for each grant, and its
   prompt does not offer "remember". Why the door and not `admit`: a
   page whose server stopped is still the page that was loaded, and
   should go on working by being asked; and a development server
   published from a container is root's listener, which would
   otherwise shut such pages out entirely. *What remains:* the prompt
   still carries the origin's name whoever serves it, so another
   account on the port can raise prompts under an approved name; a
   script that other account served goes on running in the tab after
   this user's server is back on the port, and its proofs count again
   then; and where the kernel keeps no record (macOS, Windows) nothing
   changes.
2. *The page never authenticates the daemon.* True of
   `@joinezco/icanhaz-web` as it stands: it takes `identity()` from
   whatever answers and makes a key for it. My argument above against a
   signed challenge ("whoever can relay a challenge…") does not hold on
   Linux after (a): another account's socket to the real daemon is a
   stranger's, so it cannot relay, and a check of the daemon's key
   closes the squatter case there. Such a check exists without a new
   function on the wire, in the SDK's page route (item D,
   `icanhaz-sdk/src/pin.ts`: the page remembers the first identity it
   met and has the daemon certify the grant it was just given with a
   fresh nonce, checked against that key). **Not moved into the web
   client, and not built another way: unfinished.** A page built on
   `icanhaz-web` alone has no check. Why the SDK's check does not move
   as it is: it certifies a grant, so it comes after the first request
   (the squatter sees one request's words); `certify` refuses a clause
   on a kind with no admission environment (a terminal), so it serves
   pages whose first grant is files and not every page; and each check
   leaves a certified, persisted grant behind. What every page needs is
   one small answer from the daemon before anything else is said:
   `broker.attest(nonce) -> { identity, signature }`, the signature
   under a domain of its own (`icanhaz-daemon-attest-v1`, apart from
   the application handshake's) over the page's nonce and the origin
   the daemon sees; the page remembers the first identity it met at
   that address and refuses another, with both named. That is a new
   function in `icanhaz:nocap/broker`, vendored into every guest
   (`build-wasm.sh`): by the operator's rule it is designed here and
   not landed. No failing test of it is written either. `next.md` has
   it by name.
3. *Connections and the lookup's cost.* A connection must finish its
   WebSocket handshake in ten seconds; a listener serves at most 1,024
   at once; at most eight owner lookups run at a time (the rest wait in
   their own tasks, not in the runtime's blocking pool); a stranger's
   socket has eight streams, not 64, until it proves a key; a row the
   table shows twice is one socket. Not done: the exact lookup through
   `sock_diag` (each lookup still reads every row: 4 ms idle, a third
   of a second with 60,000 sockets), and a cap per peer address (on
   loopback every peer has the same one).
4. *WebTransport refused after the session was accepted.* It decides on
   the request now and answers a refusal with a 403, so the page's
   `ready` rejects and `connect()` falls back to the WebSocket; the web
   client also makes its first call before it hands a WebTransport
   session out, and falls back if that fails. And only a socket that
   could send as the peer counts on its port number (one at the peer's
   own address, or at every address): another account binding the
   number at another loopback address no longer has this user's page
   refused.
5. *The root-only tests.* The gate **fails** when one was skipped,
   unless `ICANHAZ_ALLOW_ROOT_SKIP=1` (CI sets it and says why). Each
   checks this user's side first, root or not; a stranger's refusal
   must be the reset at the socket, and a page's the socket closed with
   nothing served; the WebTransport test is recorded under its own
   name. And a test that needs no root shows the accept asks and goes
   by the answer (`the_accept_goes_by_the_owner_of_the_peers_socket`,
   over a stand-in for the kernel's answer). Not done: running the root
   tests in a user namespace in CI.
6. *One origin filled the table of used proofs.* Each origin has a
   share (64 of the 4,096).
7. *The consent page.* A request must name the page by its own address
   (`Host`), a decision must carry the page's own `Origin`, and the
   head and body read are bounded. Not done: its owner check is the
   same lookup but not literally `serve::admit` (that lives in the host
   crate, above the broker's).
8. *A proof dated ahead.* Taken from thirty seconds old to two seconds
   ahead.
9. *A stranger's `hello`* is answered alike for every name; `prove`
   then fails for an unknown one as for a wrong key. The daemon's
   identity is in the answer, as it is in `identity.pub`: no secret.
10. *What the migration left.* The legacy file is removed whenever it
    is a JSON object (an older shape too); the store row's delete is
    tried three times and the daemon does not start over it. Not done:
    a daemon with a data directory still does not touch the user's
    legacy file (by design), and a page's old IndexedDB secret goes
    when it next asks.

**Not seen, not done.**

- A browser over WebTransport was driven by hand only (Chromium 153
  and Firefox, the probes above), not in a test.
- No test shows an accept not waiting on another connection's lookup:
  the lookup reads the kernel's real tables and the listener takes no
  seam for it, so the test would have to time it.
- macOS and Windows: nothing built, nothing run. The lookup returns
  `Unattributable` there and the listener is as it was.
- A real second account's *process* was used only through `setpriv` and
  the command line; the forged origin and `register` were tried from a
  thread with another fsuid, which the kernel records the same way.
- `latest_ms` never goes back: a clock stepped forward and then
  corrected leaves every proof "outside its window" until time catches
  up or the daemon restarts. It fails closed (pages are asked).
- The signed challenge, and binding a proof to the want: designed
  above, not built.
- A daemon restarted inside a proof's thirty seconds has forgotten
  which proofs it took (the table is in memory).
