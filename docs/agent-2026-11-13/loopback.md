# `loopback`: who is on the daemon's loopback listener (mission 11, item E)

Status: design (2026-11-25), written before the code. "As built" at the
end is filled in as each part lands.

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
approved origin is that page (a prompt under the page's name; after
(b), nothing without one), and one with no origin is "a local program"
and reaches the tray with `register`. A page's identity on a shared
machine cannot be proved by the daemon alone there. CI runs these
crates on macOS over loopback TCP, so refusing every unplaced peer
there would stop its tests and the Mac's pages; the per-user secret
would cover native callers only and needs every client to find the
file. The fix for macOS is the same lookup through `pcblist_n`.
(3) **Something this user runs that forwards into loopback** (`ssh -L`,
a container's port proxy run by this user) makes whoever is behind it
this user. Before, that caller needed no forwarder. (4) On Linux a
daemon without `/proc` serves no loopback TCP peer but as a stranger.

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

1. *The check before presenting.* The page sends a fresh nonce
   (`broker.pairing-challenge(nonce)`, new). The daemon answers with
   its identity (the Ed25519 key in `identity.pub`), a nonce of its own
   bound to this connection, and its signature over both nonces and the
   origin it sees. The page verifies it with WebCrypto (Ed25519:
   Chromium 137, Firefox 129, Safari 17; the web client's tests run
   Chromium 153). An answer that does not verify gets nothing more.
2. *What is presented.* For that identity the page keeps a
   non-extractable Ed25519 key in IndexedDB (made at first contact; one
   per daemon identity, so a second daemon never sees the first one's
   key). In `request`'s `pairing` field it sends the public key and a
   signature over the daemon's identity, the daemon's nonce and its own
   origin.
3. *What the daemon accepts.* A nonce it issued, on this connection,
   once, within a minute; a signature by a key it recorded for this
   origin; the want and scope byte-equal to what was approved, as
   today. At an approval the person chose to remember, it records the
   public key. No secret crosses the wire, at pairing or after.

A process squatting on the port learns a public key and a signature
over a nonce the real daemon never issued. If it claimed the daemon's
identity its challenge did not verify and it got nothing; if it showed
its own, the page used another key. Nothing it holds is accepted
anywhere, now or later. *Residue:* plain `ws://` is not an
authenticated channel. A process that holds the port **while** the real
daemon answers elsewhere, and can reach it under the page's origin
(after (a): only as this user, or where the kernel keeps no record),
can carry a live page's calls across and read the tokens that come
back. Only an authenticated channel closes that (WebTransport with the
pinned certificate hash is one).

*On the wire:* one function added to `icanhaz:nocap/broker`
(`pairing-challenge`), and the `pairing` strings of `request` and
`grant` mean something else (a proof in, a marker out). The WIT is
vendored into every guest crate (`build-wasm.sh` copies it), and the
bearer secret stops being accepted. *Who speaks it:* only `icanhaz-web`
(`wrpc.ts`) presents or stores a pairing; witmproxy, the command line
and the Rust client pass `none`; the tray lists and forgets pairings
in-process.

**What lands in this mission, and what does not.** The key proof is a
protocol addition with a browser half; in these hours it is designed
here and **not built**. What lands closes the fault the other way:
**the daemon accepts no bearer pairing and mints none** (stored ones
are dropped at start), and the web client presents none, stores none
and deletes the one it holds. A page's approval is therefore **not
remembered** until the key proof exists: every grant of a page is
asked at the tray (what the review of `sdk.md` asked of the browser
route anyway). The "remember" choice in a page's prompt does nothing
meanwhile.

**One entry.** `Pairings::presented` is the only place a string
offered as a pairing is turned into "this request rides an earlier
approval", and `consent_and_issue` asks it once. Today it answers
"no" to every string; the key proof goes behind the same door. The
property: over arbitrary requests (origins, wants, scopes, and as
`pairing` nothing, anything a daemon ever returned, a secret an older
daemon stored, noise) every grant issued was decided by the consent
surface at that request, and no reply carries a secret.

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
