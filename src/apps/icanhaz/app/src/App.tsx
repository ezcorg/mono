// SPDX-License-Identifier: AGPL-3.0-only
import { createSignal, createMemo, createEffect, on, onMount, onCleanup, For, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";

// Mirrors the Rust `consent::CapabilityDto` (serde tag = "kind").
type FsRights = { read: boolean; write: boolean; create: boolean; delete: boolean; watch: boolean };
type PathGrant = { path: string; rights: FsRights };
type Capability =
  | { kind: "filesystem"; roots: PathGrant[] }
  | { kind: "process"; image: string; args: string[]; guest_chooses_argv: boolean }
  | { kind: "terminal"; shell: string | null; jailed: boolean }
  | { kind: "sockets"; endpoints: string[]; may_listen: boolean }
  | { kind: "inference"; models: string[] }
  | { kind: "foreign"; path: string; summary: string }
  | { kind: "component"; provides: string; provider: string | null; delegated: string[]; source: string | null };
type ScopeText = { when: string[]; allow: string[] };
export type Pending = {
  id: string;
  requester: string;
  summary: string;
  reason: string;
  capability: Capability;
  scope: { when: string; allow: string };
  text: ScopeText;
  offers: ComponentInfo[];
  /** Whether "remember" would be kept for this request: only for a page that
   *  proved its pairing key (`PendingRequest::rememberable` in the broker). */
  rememberable: boolean;
  /** Whether the grant lasts until revoked whatever is picked here
   *  (`PendingRequest::fixed_lifetime`). */
  fixed_lifetime: boolean;
};
// Mirror the Rust command DTOs.
/** A live grant (`consent::GrantDto`). */
type GrantView = {
  /** The grant's bearer token. Kept only to name the grant to `revoke_grant`
   *  and `narrow_grant`: never rendered, not even into an attribute. */
  id: string;
  holder: string;
  summary: string;
  /** What it is of, without its scope (`process (echo)`, `local-storage-client`). */
  what: string;
  via: string[];
  icon: string;
  expires_in_secs: number;
  forever: boolean;
  /** The registered application holding it, and the plugin it is held for. */
  app: string | null;
  subject: string | null;
  /** The application providing the kind, for a kind one provides. */
  provided_by: string | null;
  kind: string;
  scope: ScopeText;
  scope_cel: { when: string; allow: string };
  /** Its clauses run in its application (an event filter it evaluates). */
  opaque: boolean;
};
/** A registered application (`applications::ApplicationView`). */
type ApplicationView = { name: string; fingerprint: string; configured: boolean; remote: boolean; grants: number };
type CapabilityView = {
  id: string;
  icon: string;
  description: string;
  interfaces: string[];
  /** Its providers: the components exporting its interface, the shipped one first. */
  served_by: ComponentInfo[];
  /** The grant kind it is used with when that is another (`watch`: filesystem). */
  granted_as: string | null;
  /** Capabilities its providers ask through (`annotate`: inference), and the reverse. */
  relies_on: string[];
  used_by: string[];
  configurable: boolean;
};
/** What the Capabilities tab is showing: the list, one native capability, one
 *  store component, or one configuration another host declared here. */
type Page = { view: "list" } | { view: "capability"; id: string } | { view: "component"; hash: string } | { view: "foreign"; id: string };
/** Configuration that belongs to Settings rather than to a capability. */
const SETTINGS_CONFIG = new Set(["registry", "registries"]);
/** The grant kinds a store component serves, read off the gates it imports. */
const servesKinds = (c: ComponentInfo): string[] =>
  c.imports.flatMap((i) => {
    const m = /^icanhaz:nocap\/gate-([a-z]+)@/.exec(i);
    return m ? [m[1]!] : [];
  });
const shortIface = (x: string) => x.replace(/@.*$/, "");
// Mirrors `icanhaz_host::configuration` (ezco:ezcap/forms as JSON): a unit input
// type is its name, `select` carries its options; values are externally tagged.
type InputType = "str" | "boolean" | "number" | "datetime" | "daterange" | "file" | "binary" | "secret" | { select: string[] };
type Value =
  | { str: string }
  | { boolean: boolean }
  | { number: number }
  | { select: string }
  | { datetime: string }
  | { daterange: [string, string] }
  | { secret: string };
type Field = {
  name: string;
  input_type: InputType;
  optional: boolean;
  default: Value | null;
  description: string | null;
  /** Text of several lines (a list one per line, a policy): a text area. */
  multiline?: boolean;
};
/** A text area's rows: its lines, at least three, at most fourteen (then it scrolls). */
const rowsFor = (text: string) => Math.min(14, Math.max(3, text.split("\n").length + 1));
type Configured = { name: string; value: Value | null; set: boolean };
type Instance = { name: string; owner: string; values: Configured[] };
export type ConfigurationView = {
  capability: string;
  instance_noun: string;
  owner_prefix: string;
  single: boolean;
  fields: Field[];
  description: string | null;
  icon: string;
  instances: Instance[];
  writable: boolean;
};
type SiteView = { origin: string; kinds: string[] };
/** Mirrors `icanhaz_host::annotate::ModelResolution`: the model annotate asks and who serves it. */
type ModelResolution = {
  model: string;
  configured: boolean;
  /** The stored rubric does not parse: the model shown is the default. */
  unparsed: boolean;
  provider: [string, string] | null;
  offered: [string, string][];
};
/** "an annotate", "a filesystem": the article by the word's first sound (its first letter, here). */
const article = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

type Provenance = { source: string; revision: string | null; build: string | null; builder: string | null };
type ComponentInfo = {
  hash: string;
  name: string | null;
  size: number;
  imports: string[];
  exports: string[];
  added: number;
  provenance: Provenance | null;
  reproducible: boolean;
  /** Who besides you may see it: `private` (only you) or `shared` (pages,
   *  peers and applications too); null only before the store migrated it. */
  visibility: Visibility | null;
  /** What it is read by (`components::title_of`): what it provides, never the toolchain's `root`. */
  title: string;
  /** The capabilities whose interface it exports, and those it wraps (imports and exports again). */
  provides?: string[];
  wraps?: string[];
  /** One of the components built into the daemon. */
  shipped?: boolean;
};
/** Where a component came from, in a few words. */
const componentOrigin = (c: ComponentInfo): string =>
  c.shipped
    ? "shipped with icanhaz"
    : c.provenance
      ? `fetched from ${c.provenance.source}`
      : `added ${new Date(c.added * 1000).toLocaleDateString()}`;
/** A component's title, from the daemon (one function there). */
const titleOf = (c: ComponentInfo) => c.title || c.hash.slice(7, 19);
/** What a component is for, in a few words: "provides inference", "wraps filesystem". */
const roleOf = (c: ComponentInfo): string => {
  const wraps = c.wraps ?? [];
  const provides = (c.provides ?? []).filter((p) => !wraps.includes(p));
  const parts = [
    ...(provides.length > 0 ? [`provides ${provides.join(", ")}`] : []),
    ...(wraps.length > 0 ? [`wraps ${wraps.join(", ")}`] : []),
  ];
  return parts.length > 0 ? parts.join(" · ") : `exports ${c.exports.map(shortIface).filter((e) => !e.endsWith("/types")).join(", ")}`;
};
type Visibility = "private" | "shared";
/** The visibility choice, in the window's words. */
const VISIBILITIES: [Visibility, string][] = [
  ["private", "only you"],
  ["shared", "pages and peers too"],
];
/** Where a component came from, for the human deciding whether to run it. */
const origin = (c: ComponentInfo): string =>
  c.provenance
    ? `${c.provenance.source}${c.provenance.revision ? ` @ ${c.provenance.revision.replace(/^sha256:/, "").slice(0, 12)}` : ""}${c.reproducible ? " · reproducible" : ""}`
    : "no provenance";
type ErrorEntry = { id: number; message: string };
type AppInfo = { version: string; ws: string; wt: string; root: string };

type Tab = "capabilities" | "grants" | "sites" | "hosts" | "settings";
const TABS: [Tab, string][] = [
  ["capabilities", "Capabilities"],
  ["grants", "Grants"],
  ["sites", "Sites"],
  ["hosts", "Hosts"],
  ["settings", "Settings"],
];

// A persisted default grant lifetime (Settings) used to seed the consent dropdown.
const TTL_KEY = "icanhaz.defaultTtlSecs";
const defaultTtl = () => Number(localStorage.getItem(TTL_KEY)) || 3600;

type FsCap = Extract<Capability, { kind: "filesystem" }>;
type ProcCap = Extract<Capability, { kind: "process" }>;
type TermCap = Extract<Capability, { kind: "terminal" }>;
type SockCap = Extract<Capability, { kind: "sockets" }>;
type InfCap = Extract<Capability, { kind: "inference" }>;

const RIGHTS: (keyof FsRights)[] = ["read", "write", "create", "delete", "watch"];
const TTLS: [string, number][] = [
  ["10 minutes", 600],
  ["1 hour", 3600],
  ["8 hours", 28800],
  ["1 day", 86400],
];

export function App() {
  const [pending, setPending] = createSignal<Pending[]>([]);
  // A store, not a signal: every poll changes each grant's countdown, and a
  // replaced array would remount every row, closing a "narrow" field mid-edit.
  // `reconcile` by id keeps each row's object and updates only what changed.
  const [grants, setGrants] = createStore<GrantView[]>([]);
  const [applications, setApplications] = createSignal<ApplicationView[]>([]);
  const [caps, setCaps] = createSignal<CapabilityView[]>([]);
  const [config, setConfig] = createSignal<ConfigurationView[]>([]);
  const [components, setComponents] = createSignal<ComponentInfo[]>([]);
  const [sites, setSites] = createSignal<SiteView[]>([]);
  const [approvedHosts, setApprovedHosts] = createSignal<string[]>([]);
  const [unknownHosts, setUnknownHosts] = createSignal<SiteView[]>([]);
  const [errors, setErrors] = createSignal<ErrorEntry[]>([]);
  const [info, setInfo] = createSignal<AppInfo | null>(null);
  const [ttl, setTtl] = createSignal(defaultTtl());
  const [tab, setTab] = createSignal<Tab>("grants");
  const [page, setPage] = createSignal<Page>({ view: "list" });
  const [annotateModel, setAnnotateModel] = createSignal<ModelResolution | null>(null);
  const [showShipped, setShowShipped] = createSignal(false);
  // A page opens at its top, not where the last one was scrolled to.
  createEffect(on(page, () => window.scrollTo(0, 0), { defer: true }));
  const [newHost, setNewHost] = createSignal("");

  const capIcon = (id: string) => caps().find((c) => c.id === id)?.icon ?? "🔑";

  // ---- the Grants tab, grouped by who holds each grant ----------------------
  // A grant held by an application is listed under it, and under
  // the plugin (subject) it is held for; any other grant under its holder (a
  // site's origin, "a local program", this machine's operator, a peer). The
  // groups are keyed by strings, so `For` keeps a group's rows across polls
  // (a row's object is kept by the store) and a "narrow" field stays open.
  const holderKey = (g: GrantView) => (g.app !== null ? `app:${g.app}` : `holder:${g.holder}`);
  const holderKeys = createMemo(() => [...new Set(grants.map(holderKey))]);
  const subjectsOf = (key: string) => [...new Set(grants.filter((g) => holderKey(g) === key).map((g) => g.subject ?? ""))];
  const grantsOf = (key: string, subject: string) =>
    grants.filter((g) => holderKey(g) === key && (g.subject ?? "") === subject);
  /** A component by hash, by its name when the store knows it. */
  const componentName = (hash: string) => {
    const c = components().find((c) => c.hash === hash);
    return c ? titleOf(c) : hash.slice(7, 19);
  };

  const refresh = async () => {
    try {
      const [p, g, c, s, ah, uh, er, cf, cm, ap] = await Promise.all([
        invoke<Pending[]>("list_pending"),
        invoke<GrantView[]>("list_grants"),
        invoke<CapabilityView[]>("list_capabilities", { lang: null }),
        invoke<SiteView[]>("list_pairings"),
        invoke<string[]>("list_hosts"),
        invoke<SiteView[]>("list_unknown_hosts"),
        invoke<ErrorEntry[]>("list_errors"),
        invoke<ConfigurationView[]>("list_configuration"),
        invoke<ComponentInfo[]>("list_components"),
        invoke<ApplicationView[]>("list_applications"),
      ]);
      // Preserve object identity for pending ids so an in-progress card keeps its edits.
      setPending((prev) => {
        const byId = new Map(prev.map((x) => [x.id, x]));
        return p.map((f) => byId.get(f.id) ?? f);
      });
      // Every second the poll hands back fresh arrays of fresh objects. Anything
      // keyed on them (a `For` row, a `Show` with a callback) would remount, and a
      // form open inside would vanish mid-edit. Replace a list only when it changed.
      const stable = <T,>(set: (f: (prev: T) => T) => void, next: T) =>
        set((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setGrants(reconcile(g, { key: "id" }));
      stable(setAnnotateModel, await invoke<ModelResolution | null>("annotate_model"));
      stable(setApplications, ap);
      stable(setCaps, c);
      stable(setSites, s);
      stable(setApprovedHosts, ah);
      stable(setUnknownHosts, uh);
      stable(setErrors, er);
      stable(setConfig, cf);
      stable(setComponents, cm);
    } catch {
      /* transient — the backend may still be starting */
    }
  };

  const dismissError = async (id: number) => {
    await invoke("dismiss_error", { id });
    refresh();
  };
  const clearPairings = async () => {
    await invoke("clear_pairings");
    refresh();
  };
  const clearHosts = async () => {
    await invoke("clear_hosts");
    refresh();
  };
  const setDefaultTtl = (secs: number) => {
    setTtl(secs);
    localStorage.setItem(TTL_KEY, String(secs));
  };

  const revoke = async (id: string) => {
    try {
      await invoke("revoke_grant", { id });
    } finally {
      refresh();
    }
  };
  const forget = async (origin: string) => {
    try {
      await invoke("forget_pairing", { origin });
    } finally {
      refresh();
    }
  };
  const addHost = async (origin?: string) => {
    const o = (origin ?? newHost()).trim();
    if (!o) return;
    await invoke("add_host", { origin: o });
    if (!origin) setNewHost("");
    refresh();
  };
  const removeHost = async (origin: string) => {
    await invoke("remove_host", { origin });
    refresh();
  };

  onMount(() => {
    refresh();
    invoke<AppInfo>("app_info").then(setInfo).catch(() => {});
    const timer = setInterval(refresh, 1000);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <main class="wrap">
      <style>{CSS}</style>
      <h1>icanhaz</h1>

      {/* Backend errors (e.g. the daemon failing to bind a port) surface here. */}
      <For each={errors()}>
        {(e) => (
          <div class="err">
            <span class="grow">{e.message}</span>
            <button class="err-x" onClick={() => dismissError(e.id)} title="dismiss">×</button>
          </div>
        )}
      </For>

      {/* Pending requests stay pinned at the top when present — they're time-sensitive. */}
      <Show when={pending().length > 0}>
        <p class="dim intro">// approve only what you recognise, narrowed to just the access it needs</p>
        <For each={pending()}>{(req) => <RequestCard req={req} onResolved={refresh} />}</For>
      </Show>

      <nav class="tabs">
        <For each={TABS}>
          {([id, label]) => (
            <button class="tab" classList={{ active: tab() === id }} onClick={() => { setTab(id); setPage({ view: "list" }); }}>
              {label}
            </button>
          )}
        </For>
      </nav>

      <Show when={tab() === "capabilities"}>
        <Show when={page().view === "list"}>
          <p class="intro">
            What an application or a page can be granted: a kind of permission, with its settings. <code>watch</code> and{" "}
            <code>workspace</code> come with a filesystem grant.
          </p>
          <For each={caps()} fallback={<p class="empty">No capabilities installed.</p>}>
            {(c) => (
              <button class="row nav" onClick={() => setPage({ view: "capability", id: c.id })}>
                <span class="ico">{c.icon}</span>
                <div class="grow">
                  <div class="row-title">{c.id}</div>
                  <div class="desc dim">{c.description}</div>
                  <ProviderLine c={c} />
                </div>
                <div class="row-meta">
                  <Show when={c.configurable}><span class="chip">settings</span></Show>
                  <span class="chev">›</span>
                </div>
              </button>
            )}
          </For>
          <div class="section-label">components</div>
          <p class="intro">A component is code that provides a capability's interface: WebAssembly, kept by its hash. Adding one grants nothing.</p>
          {/* The shipped components are the code behind the capabilities above,
              one each: one quiet line, not seven rows of the same weight as the
              capabilities (host B 3). A component someone added is a full row. */}
          <Show when={components().some((c) => c.shipped)}>
            <div class="shipped-line dim">
              {components().filter((c) => c.shipped).length} shipped with icanhaz, one behind each capability above:{" "}
              <button class="link" aria-expanded={showShipped()} onClick={() => setShowShipped(!showShipped())}>
                {showShipped() ? "hide" : "show"}
              </button>
            </div>
          </Show>
          <For
            each={components().filter((c) => !c.shipped || showShipped())}
            fallback={<Show when={!components().some((c) => c.shipped)}><p class="empty">No components in the store.</p></Show>}
          >
            {(c) => (
              <button class="row nav" onClick={() => setPage({ view: "component", hash: c.hash })}>
                <span class="ico">🧩</span>
                <div class="grow">
                  <div class="row-title">{titleOf(c)}</div>
                  <div class="desc dim">
                    {roleOf(c)} · {componentOrigin(c)}
                    {(c.visibility ?? "private") === "shared" ? " · shared" : ""}
                  </div>
                </div>
                <div class="row-meta"><span class="chev">›</span></div>
              </button>
            )}
          </For>
          <Show when={config().some((cfg) => !caps().some((c) => c.id === cfg.capability) && !SETTINGS_CONFIG.has(cfg.capability))}>
            <div class="section-label">from other hosts on this machine</div>
            <p class="dim intro">// settings applications declared here (for themselves or their plugins). They read the values back; keys stay in the store.</p>
            <For each={config().filter((cfg) => !caps().some((c) => c.id === cfg.capability) && !SETTINGS_CONFIG.has(cfg.capability))}>
              {(cfg) => (
                <button class="row nav" onClick={() => setPage({ view: "foreign", id: cfg.capability })}>
                  <span class="ico">{cfg.icon}</span>
                  <div class="grow">
                    <div class="row-title">{cfg.capability}</div>
                    <Show when={cfg.description}>{(d) => <div class="desc dim">{d()}</div>}</Show>
                  </div>
                  <div class="row-meta"><span class="chip">settings</span><span class="chev">›</span></div>
                </button>
              )}
            </For>
          </Show>
        </Show>

        <Show when={page().view === "capability" ? caps().find((c) => c.id === (page() as { id: string }).id) : undefined}>
          {(c) => (
            <div class="page">
              <button class="back" onClick={() => setPage({ view: "list" })}>‹ capabilities</button>
              <div class="page-head">
                <span class="ico big">{c().icon}</span>
                <div class="grow">
                  <div class="page-title">{c().id}</div>
                  <div class="dim">{c().description}</div>
                </div>
              </div>
              <Show when={c().relies_on.length > 0 || c().used_by.length > 0}>
                <div class="about">
                  <Show when={c().relies_on.length > 0}>
                    <div>
                      <span class="dim">relies on</span>{" "}
                      <For each={c().relies_on}>
                        {(r) => <button class="link" onClick={() => setPage({ view: "capability", id: r })}>{capIcon(r)} {r}</button>}
                      </For>
                      <span class="dim"> · asks its questions through it</span>
                    </div>
                  </Show>
                  <Show when={c().used_by.length > 0}>
                    <div>
                      <span class="dim">used by</span>{" "}
                      <For each={c().used_by}>
                        {(u) => <button class="link" onClick={() => setPage({ view: "capability", id: u })}>{capIcon(u)} {u}</button>}
                      </For>
                    </div>
                  </Show>
                  <Show when={c().relies_on.includes("inference") ? annotateModel() : null}>
                    {(m) => (
                      <>
                        <div>
                          <span class="dim">model</span> <code>{m().model}</code>{" "}
                          <span class="dim">
                            (
                            {m().configured
                              ? "its `model` setting"
                              : m().unparsed
                                ? "the default: the stored rubric does not parse"
                                : "the default; not set up yet"}
                            )
                          </span>
                        </div>
                        <Show
                          when={m().provider}
                          fallback={
                            <div class="warn">
                              warning:{" "}
                              {m().offered.length === 0
                                ? "inference has no backend configured: every call this makes will fail until one is added."
                                : `no inference backend serves ${m().model}: every call this makes will fail. Set \`model\` below to one inference offers (${[...new Set(m().offered.map(([, model]) => model))].join(", ")}), or add a backend that serves it.`}
                            </div>
                          }
                        >
                          {(p) => (
                            <div>
                              <span class="dim">served by</span>{" "}
                              <button class="link" onClick={() => setPage({ view: "capability", id: "inference" })}>
                                inference's backend <b>{p()[0]}</b>
                              </button>{" "}
                              <span class="dim">({p()[1]})</span>
                            </div>
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                </div>
              </Show>
              <div class="section-label">interfaces</div>
              <p class="dim small">// what a page or component talks to when it holds {article(c().granted_as ?? c().id)} grant</p>
              <For each={c().interfaces} fallback={<p class="empty small">No component in the store serves this kind yet.</p>}>
                {(i) => <div class="row sub"><code class="grow">{i}</code></div>}
              </For>
              <div class="section-label">provided by</div>
              <p class="dim small">
                {c().granted_as
                  ? `// used with a ${c().granted_as} grant: the daemon enforces it at the ${c().granted_as} gate, and these components offer this interface over it`
                  : c().served_by.length > 0 && !c().served_by[0]!.exports.some((e) => e.startsWith(`icanhaz:nocap/${c().id}@`))
                    ? `// a component's own capability: a grant of it is used through the component below`
                    : `// enforced by the daemon, offered through the components below; the shipped one by default, a wrapper when chosen at consent`}
              </p>
              <For each={c().served_by} fallback={<p class="empty small warn">No provider installed: a grant of {c().id} could be issued, but nothing could serve it.</p>}>
                {(comp) => (
                  <button class="row sub nav" onClick={() => setPage({ view: "component", hash: comp.hash })}>
                    <span class="grow"><b>{titleOf(comp)}</b> <span class="dim">{roleOf(comp)} · {componentOrigin(comp)}</span></span>
                    <span class="chev">›</span>
                  </button>
                )}
              </For>
              <Show when={config().find((cfg) => cfg.capability === c().id)}>
                {(cfg) => (
                  <>
                    <div class="section-label">settings</div>
                    <ConfigurationPanel cfg={cfg()} onChanged={refresh} />
                  </>
                )}
              </Show>
            </div>
          )}
        </Show>

        <Show when={page().view === "component" ? components().find((c) => c.hash === (page() as { hash: string }).hash) : undefined}>
          {(c) => (
            <div class="page">
              <button class="back" onClick={() => setPage({ view: "list" })}>‹ capabilities</button>
              <div class="page-head">
                <span class="ico big">🧩</span>
                <div class="grow">
                  <div class="page-title">{titleOf(c())}</div>
                  <div class="dim">a component · {roleOf(c())} · {Math.round(c().size / 1024)} KB · {componentOrigin(c())}</div>
                </div>
              </div>
              <div class="about">
                <div><span class="dim">hash</span> <code>{c().hash}</code></div>
                <div><span class="dim">from</span> {origin(c())}</div>
                <Show when={c().provenance?.build}>{(b) => <div><span class="dim">built by</span> <code>{b()}</code></div>}</Show>
                <Show when={(c().provides ?? []).length > 0}>
                  <div><span class="dim">provides</span> {(c().provides ?? []).map((k) => `${capIcon(k)} ${k}`).join("  ")}</div>
                </Show>
                <Show when={servesKinds(c()).length > 0}>
                  <div><span class="dim">consumes</span> the {servesKinds(c()).join(", ")} gate</div>
                </Show>
              </div>
              <div class="section-label">visible to</div>
              <p class="dim small">// who besides you may list it and read its bytes: pages, peers fetching it from this machine, applications. Publishing it in the registry is separate.</p>
              <div class="row sub">
                <select
                  value={c().visibility ?? "private"}
                  onChange={async (e) => {
                    await invoke("set_component_visibility", { hash: c().hash, visibility: e.currentTarget.value });
                    refresh();
                  }}
                >
                  <For each={VISIBILITIES}>{([v, label]) => <option value={v}>{label} ({v})</option>}</For>
                </select>
              </div>
              <div class="section-label">exports</div>
              <p class="dim small">// the interfaces a grant provided through this component is used through</p>
              <For each={c().exports}>{(e) => <div class="row sub"><code class="grow">{e}</code></div>}</For>
              <div class="section-label">imports</div>
              <p class="dim small">// what it needs from the daemon: WASI, the raw host layer behind the gates it consumes, or another capability lent to it</p>
              <For each={c().imports}>{(i) => <div class="row sub"><code class="grow">{i}</code></div>}</For>
            </div>
          )}
        </Show>

        <Show when={page().view === "foreign" ? config().find((cfg) => cfg.capability === (page() as { id: string }).id) : undefined}>
          {(cfg) => (
            <div class="page">
              <button class="back" onClick={() => setPage({ view: "list" })}>‹ capabilities</button>
              <div class="page-head">
                <span class="ico big">{cfg().icon}</span>
                <div class="grow">
                  <div class="page-title">{cfg().capability}</div>
                  <Show when={cfg().description}>{(d) => <div class="dim">{d()}</div>}</Show>
                </div>
              </div>
              <div class="section-label">settings</div>
              <ConfigurationPanel cfg={cfg()} onChanged={refresh} />
            </div>
          )}
        </Show>
      </Show>

      <Show when={tab() === "grants"}>
        <p class="dim intro">// who holds what. Narrow adds a limit to a grant in place; revoke ends it.</p>
        <For each={holderKeys()} fallback={<p class="empty">No active grants.</p>}>
          {(key) => {
            const isApp = key.startsWith("app:");
            const name = key.slice(key.indexOf(":") + 1);
            return (
              <div class="holder">
                <div class="holder-head">
                  <b>{name}</b>{" "}
                  <span class="dim">
                    {isApp ? "an application" : /^https?:\/\//.test(name) ? "a site" : ""}
                  </span>
                </div>
                <For each={subjectsOf(key)}>
                  {(subject) => (
                    <div classList={{ group: isApp }}>
                      <Show when={isApp}>
                        <div class="subject" title={subject}>
                          <Show when={subject} fallback={<span class="dim">for itself</span>}>
                            <span class="dim">for </span><b>{plugin(subject).name}</b>
                            <Show when={plugin(subject).publisher}>
                              {(p) => <span class="dim"> · publisher {p().slice(0, 12)}…</span>}
                            </Show>
                          </Show>
                        </div>
                      </Show>
                      <For each={grantsOf(key, subject)}>
                        {(g) => <GrantRow g={g} componentName={componentName} onRevoke={() => revoke(g.id)} onChanged={refresh} />}
                      </For>
                    </div>
                  )}
                </For>
              </div>
            );
          }}
        </For>
      </Show>

      <Show when={tab() === "sites"}>
        <p class="dim intro">// sites you chose to remember. Revoking a grant also forgets its site.</p>
        <For each={sites()} fallback={<p class="empty">No remembered sites.</p>}>
          {(s) => (
            <div class="row">
              <div class="grow">
                <b>{s.origin}</b>{" "}
                <span class="kinds">
                  <For each={s.kinds}>{(k) => <span title={k}>{capIcon(k)}</span>}</For>
                </span>
              </div>
              <button class="mini danger" onClick={() => forget(s.origin)}>forget</button>
            </div>
          )}
        </For>
      </Show>

      <Show when={tab() === "hosts"}>
        <p class="dim intro">// only approved hosts may request. Others are recorded below (no notification) for you to approve.</p>

        <Show when={unknownHosts().length > 0}>
          <div class="section-label">requested access</div>
          <For each={unknownHosts()}>
            {(u) => (
              <div class="row">
                <div class="grow">
                  <b>{u.origin}</b>{" "}
                  <span class="kinds"><For each={u.kinds}>{(k) => <span title={k}>{capIcon(k)}</span>}</For></span>
                </div>
                <button class="mini" onClick={() => addHost(u.origin)}>approve</button>
              </div>
            )}
          </For>
        </Show>

        <div class="section-label">approved hosts</div>
        <div class="add-host">
          <input
            placeholder="https://example.com"
            value={newHost()}
            onInput={(e) => setNewHost(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && addHost()}
          />
          <button class="mini" onClick={() => addHost()}>add</button>
        </div>
        <For each={approvedHosts()} fallback={<p class="empty">No approved hosts.</p>}>
          {(o) => (
            <div class="row">
              <b class="grow">{o}</b>
              <button class="mini danger" onClick={() => removeHost(o)}>remove</button>
            </div>
          )}
        </For>

        {/* Applications sit with hosts: both are who may ask this machine for
            grants (a site by its origin, a program by its key), and a sixth
            tab would not fit the window's width. */}
        <div class="section-label">applications</div>
        <p class="dim small">// applications registered with their own key. What they hold, for themselves and their plugins, is under Grants.</p>
        <For each={applications()} fallback={<p class="empty">No registered applications.</p>}>
          {(a) => <ApplicationRow app={a} onChanged={refresh} />}
        </For>
      </Show>

      <Show when={tab() === "settings"}>
        <div class="section-label">default grant lifetime</div>
        <div class="row">
          <span class="grow dim">new approvals start at this expiry</span>
          <select value={ttl()} onChange={(e) => setDefaultTtl(+e.currentTarget.value)}>
            <For each={TTLS}>{([label, secs]) => <option value={secs} selected={secs === ttl()}>{label}</option>}</For>
          </select>
        </div>

        <div class="section-label">stored trust</div>
        <div class="row">
          <span class="grow">Remembered sites</span>
          <button class="mini danger" onClick={clearPairings}>forget all</button>
        </div>
        <div class="row">
          <span class="grow">Approved hosts</span>
          <button class="mini danger" onClick={clearHosts}>clear all</button>
        </div>

        <Show when={config().find((cfg) => cfg.capability === "registry")}>
          {(cfg) => (
            <>
              <div class="section-label">this daemon's registry</div>
              <p class="dim small">// {cfg().description}</p>
              <ConfigurationPanel cfg={cfg()} onChanged={refresh} />
            </>
          )}
        </Show>
        <Show when={config().find((cfg) => cfg.capability === "registries")}>
          {(cfg) => (
            <>
              <div class="section-label">other registries</div>
              <p class="dim small">// {cfg().description}</p>
              <ConfigurationPanel cfg={cfg()} onChanged={refresh} />
            </>
          )}
        </Show>

        <div class="section-label">about</div>
        <Show when={info()}>
          {(i) => (
            <div class="about">
              <div><span class="dim">version</span> {i().version}</div>
              <div><span class="dim">websocket</span> <code>ws://{i().ws}</code></div>
              <div><span class="dim">webtransport</span> <code>https://{i().wt}</code></div>
              <div><span class="dim">jail root</span> <code>{i().root}</code></div>
            </div>
          )}
        </Show>
      </Show>
    </main>
  );
}

// One declared configuration: its configured instances as rows, and a form
// (generated from the `forms` schema) to add one or edit one in place.
/** Under a capability in the list: who provides it, in one line (B3). */
function ProviderLine(props: { c: CapabilityView }) {
  const first = () => props.c.served_by[0];
  return (
    <Show
      when={first()}
      fallback={<div class="provider warn">warning: no provider installed: a grant of it could not be served</div>}
    >
      {(p) => (
        <div class="provider dim">
          {props.c.granted_as ? `with a ${props.c.granted_as} grant · ` : ""}
          {p().shipped ? "through the " : "through "}
          {titleOf(p())} ({componentOrigin(p())})
          {props.c.served_by.length > 1 ? ` and ${props.c.served_by.length - 1} more` : ""}
          {props.c.relies_on.length > 0 ? ` · relies on ${props.c.relies_on.join(", ")}` : ""}
        </div>
      )}
    </Show>
  );
}

export function ConfigurationPanel(props: { cfg: ConfigurationView; onChanged: () => void }) {
  type Draft = Record<string, string | boolean>;
  const [editing, setEditing] = createSignal<string | null>(null); // instance name, "" = new
  const [name, setName] = createSignal("");
  const [draft, setDraft] = createSignal<Draft>({});
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  const isSelect = (t: InputType): t is { select: string[] } => typeof t === "object" && "select" in t;
  const text = (v: Value | null): string => {
    if (!v) return "";
    if ("str" in v) return v.str;
    if ("select" in v) return v.select;
    if ("datetime" in v) return v.datetime;
    if ("number" in v) return String(v.number);
    if ("boolean" in v) return v.boolean ? "yes" : "no";
    return "";
  };
  const blank = (): Draft => {
    const d: Draft = {};
    for (const f of props.cfg.fields) {
      if (f.input_type === "boolean") d[f.name] = f.default && "boolean" in f.default ? f.default.boolean : false;
      else if (isSelect(f.input_type)) d[f.name] = text(f.default) || f.input_type.select[0] || "";
      else d[f.name] = f.input_type === "secret" ? "" : text(f.default);
    }
    return d;
  };
  const open = (inst: Instance | null) => {
    setError(null);
    setName(inst?.name ?? "");
    const d = blank();
    for (const v of inst?.values ?? []) {
      const f = props.cfg.fields.find((f) => f.name === v.name);
      if (!f || f.input_type === "secret") continue;
      d[v.name] = f.input_type === "boolean" ? (v.value && "boolean" in v.value ? v.value.boolean : false) : text(v.value);
    }
    setDraft(d);
    setEditing(inst?.name ?? "");
    // A list (or its error, or a question in flight) belongs to the backend
    // it was asked for: another backend's form, or a new one, starts clean.
    setAsking(null);
    setFound(null);
    setFindErr(null);
    setPicked(new Set<string>());
  };
  // ---- B5: model discovery, beside an inference backend's `models` ----------
  // Asks the saved backend (its stored key and URL) which models its account
  // lists. Never blocks the form: the field stays editable, "cancel" drops
  // the answer, and what is ticked is merged into the field, never replacing
  // what was typed. Offered on inference's `models` only: the one field a
  // provider can list values for.
  const discoverable = (f: Field) => props.cfg.capability === "inference" && f.name === "models";
  const [asking, setAsking] = createSignal<number | null>(null);
  /** A listed model, and what the daemon says beside its id (its
   * lifecycle when not `active`: `deprecated`), if anything. */
  type Listed = { id: string; note: string | null };
  const [found, setFound] = createSignal<Listed[] | null>(null);
  const [picked, setPicked] = createSignal<Set<string>>(new Set());
  const [findErr, setFindErr] = createSignal<string | null>(null);
  const [filter, setFilter] = createSignal("");
  /** Why discovery cannot run for the backend being edited, if it cannot.
   *
   * The daemon asks the *saved* backend, so a draft that changes what the
   * answer depends on (the kind, the base URL, the key) would list the
   * saved one's models under the new settings (m93 H10): the button waits
   * for the save. Why a saved backend is refused (no key stored, the key
   * refused) is the daemon's to say, after asking: not guessed here. */
  const whyNot = (): string | null => {
    const inst = props.cfg.instances.find((i) => i.name === editing());
    if (!inst) return "save the backend first: discovery asks it with its stored key";
    const saved = (field: string) => text(inst.values.find((v) => v.name === field)?.value ?? null);
    const unsaved =
      String(draft()["kind"] ?? "") !== saved("kind") ||
      String(draft()["base_url"] ?? "").trim() !== saved("base_url") ||
      String(draft()["api_key"] ?? "").trim() !== "";
    if (unsaved) return "save first: discovery asks the saved backend, not these changes";
    if (String(draft()["kind"] ?? "") === "echo") return "the echo loopback has no models listing";
    return null;
  };
  const listed = (raw: unknown) =>
    String(raw ?? "")
      .split(/[,\n]/)
      .map((m) => m.trim())
      .filter((m) => m !== "");
  const discover = async () => {
    const ticket = Date.now();
    setAsking(ticket);
    setFound(null);
    setFindErr(null);
    try {
      const models = await invoke<Listed[]>("discover_models", { instance: editing() });
      if (asking() !== ticket) return; // cancelled, or asked again
      setFound(models);
      setPicked(new Set<string>());
    } catch (e) {
      if (asking() === ticket) setFindErr(String(e));
    } finally {
      if (asking() === ticket) setAsking(null);
    }
  };
  const addPicked = () => {
    const have = listed(draft()["models"]);
    const merged = [...have, ...[...picked()].filter((m) => !have.includes(m))];
    setDraft({ ...draft(), models: merged.join("\n") + "\n" });
    setFound(null);
  };

  const secretSet = (field: string) =>
    props.cfg.instances.find((i) => i.name === editing())?.values.find((v) => v.name === field)?.set ?? false;
  const value = (f: Field): Value | null => {
    const raw = draft()[f.name];
    if (f.input_type === "boolean") return { boolean: raw === true };
    const s = typeof raw === "string" ? raw.trim() : "";
    // Text of several lines is kept exactly as typed (its line breaks and
    // a last newline included), so it round-trips byte for byte with the
    // command line's `@file:` and `--field`; only all-blank is empty.
    if (f.multiline && f.input_type === "str") return { str: s === "" ? "" : String(raw) };
    if (isSelect(f.input_type)) return { select: s };
    if (f.input_type === "number") return s === "" ? null : { number: Number(s) };
    if (f.input_type === "secret") return { secret: s }; // blank keeps the stored secret
    if (f.input_type === "datetime") return { datetime: s };
    return { str: s };
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const inputs = props.cfg.fields
        .map((f) => ({ name: f.name, value: value(f) }))
        .filter((i): i is { name: string; value: Value } => i.value !== null);
      await invoke("set_configuration", { capability: props.cfg.capability, instance: props.cfg.single ? "default" : name(), inputs });
      setEditing(null);
      props.onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (instance: string) => {
    if (!confirm(`Remove ${props.cfg.instance_noun} "${instance}"?`)) return;
    try {
      await invoke("remove_configuration", { capability: props.cfg.capability, instance });
      if (editing() === instance) setEditing(null);
      props.onChanged();
    } catch (e) {
      setError(String(e));
    }
  };
  // A text of several lines reads as its name and line count in the row
  // (the whole rubric made the row a wall); the form shows it whole.
  const summary = (inst: Instance) =>
    inst.values
      .filter((v) => v.value !== null && !(v.value && "boolean" in v.value) && text(v.value) !== "")
      .map((v) => {
        if (!props.cfg.fields.find((f) => f.name === v.name)?.multiline) return text(v.value);
        const lines = text(v.value).split("\n").map((l) => l.trim()).filter((l) => l !== "");
        // A short list (a backend's models) reads whole; a long text by its size.
        const joined = lines.join(", ");
        if (joined.length <= 60) return joined;
        return `${v.name}: ${lines.length} line${lines.length === 1 ? "" : "s"}`;
      })
      .join(" · ");

  return (
    <div class="config">
      <div class="config-head">
        <span class="section-label">{props.cfg.single ? props.cfg.instance_noun : `${props.cfg.instance_noun}s`}</span>
        <Show when={props.cfg.writable} fallback={<span class="dim">store unavailable — read-only</span>}>
          <Show when={!props.cfg.single || props.cfg.instances.length === 0}>
            <button class="mini" disabled={editing() === ""} onClick={() => open(null)}>
              {props.cfg.single ? "set up" : `add ${props.cfg.instance_noun}`}
            </button>
          </Show>
        </Show>
      </div>
      <For each={props.cfg.instances} fallback={<p class="empty small">No {props.cfg.instance_noun} configured.</p>}>
        {(inst) => (
          <div class="row sub" classList={{ active: editing() === inst.name }}>
            <div class="grow">
              <b>{inst.name}</b> <span class="dim">{summary(inst)}</span>
            </div>
            <div class="row-meta">
              <button class="mini" disabled={!props.cfg.writable} onClick={() => open(inst)}>edit</button>
              <button class="mini danger" disabled={!props.cfg.writable} onClick={() => remove(inst.name)}>remove</button>
            </div>
          </div>
        )}
      </For>
      <Show when={editing() !== null}>
        <form class="form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Show when={!props.cfg.single}>
            <div class="field">
              <label class="field-name" for={`cfg-${props.cfg.capability}-name`}>name</label>
              <input
                id={`cfg-${props.cfg.capability}-name`}
                value={name()}
                disabled={editing() !== ""}
                placeholder={`e.g. local`}
                onInput={(e) => setName(e.currentTarget.value)}
              />
              <span class="field-desc dim">how this {props.cfg.instance_noun} is referred to here</span>
            </div>
          </Show>
          <For each={props.cfg.fields}>
            {(f) => (
              <div class="field" classList={{ check: f.input_type === "boolean" }}>
                <label class="field-name" for={`cfg-${props.cfg.capability}-${f.name}`}>
                  {f.name}
                  {f.optional ? <span class="dim"> (optional)</span> : ""}
                </label>
                <Show when={isSelect(f.input_type)}>
                  <select
                    id={`cfg-${props.cfg.capability}-${f.name}`}
                    value={String(draft()[f.name] ?? "")}
                    onChange={(e) => setDraft({ ...draft(), [f.name]: e.currentTarget.value })}
                  >
                    <For each={isSelect(f.input_type) ? f.input_type.select : []}>
                      {(o) => <option value={o} selected={draft()[f.name] === o}>{o}</option>}
                    </For>
                  </select>
                </Show>
                <Show when={f.input_type === "boolean"}>
                  <input
                    id={`cfg-${props.cfg.capability}-${f.name}`}
                    type="checkbox"
                    checked={draft()[f.name] === true}
                    onChange={(e) => setDraft({ ...draft(), [f.name]: e.currentTarget.checked })}
                  />
                </Show>
                <Show when={f.multiline && f.input_type === "str"}>
                  <textarea
                    id={`cfg-${props.cfg.capability}-${f.name}`}
                    class="multiline"
                    rows={rowsFor(String(draft()[f.name] ?? ""))}
                    spellcheck={false}
                    value={String(draft()[f.name] ?? "")}
                    onInput={(e) => setDraft({ ...draft(), [f.name]: e.currentTarget.value })}
                  />
                </Show>
                <Show when={!isSelect(f.input_type) && f.input_type !== "boolean" && !(f.multiline && f.input_type === "str")}>
                  <input
                    id={`cfg-${props.cfg.capability}-${f.name}`}
                    type={f.input_type === "secret" ? "password" : f.input_type === "number" ? "number" : "text"}
                    autocomplete={f.input_type === "secret" ? "off" : undefined}
                    value={String(draft()[f.name] ?? "")}
                    placeholder={f.input_type === "secret" && secretSet(f.name) ? "unchanged — leave blank to keep" : ""}
                    onInput={(e) => setDraft({ ...draft(), [f.name]: e.currentTarget.value })}
                  />
                </Show>
                <Show when={f.description}>{(d) => <span class="field-desc dim">{d()}</span>}</Show>
                <Show when={discoverable(f)}>
                  <div class="field-desc discover">
                    <button
                      type="button"
                      class="mini"
                      disabled={asking() !== null || whyNot() !== null}
                      aria-describedby={whyNot() ? `discover-why-${props.cfg.capability}` : undefined}
                      onClick={discover}
                    >
                      discover
                    </button>
                    {/* Words beside the button, not a tooltip: read with it. */}
                    <Show when={whyNot()}>
                      {(w) => <span class="dim why-not" id={`discover-why-${props.cfg.capability}`}> {w()}</span>}
                    </Show>
                    <span aria-live="polite">
                      <Show when={asking() !== null}>
                        <span class="dim"> asking {String(draft()["kind"] ?? "the backend")}… </span>
                      </Show>
                    </span>
                    <Show when={asking() !== null}>
                      <button type="button" class="mini" onClick={() => setAsking(null)}>cancel</button>
                    </Show>
                    <div class="form-err" aria-live="polite">{findErr() ?? ""}</div>
                    <Show when={found()}>
                      {(ids) => (
                        <div class="found">
                          <Show when={ids().length > 12}>
                            <input
                              type="text"
                              aria-label="filter the listed models"
                              placeholder="filter"
                              value={filter()}
                              onInput={(e) => setFilter(e.currentTarget.value)}
                            />
                          </Show>
                          <Show when={ids().length > 0} fallback={<div class="dim">the provider listed no models</div>}>
                            <div class="found-list">
                              <For each={ids().filter((m) => m.id.includes(filter()))}>
                                {(m) => (
                                  <label class="found-item">
                                    <input
                                      type="checkbox"
                                      checked={picked().has(m.id) || listed(draft()["models"]).includes(m.id)}
                                      disabled={listed(draft()["models"]).includes(m.id)}
                                      onChange={(e) => {
                                        const next = new Set(picked());
                                        if (e.currentTarget.checked) next.add(m.id);
                                        else next.delete(m.id);
                                        setPicked(next);
                                      }}
                                    />{" "}
                                    {m.id}
                                    {/* The word, not a colour alone; unticked like any
                                        other (nothing is ticked for the operator). */}
                                    <Show when={m.note}>{(note) => <span class="note"> {note()}</span>}</Show>
                                  </label>
                                )}
                              </For>
                            </div>
                          </Show>
                          <button type="button" class="mini" disabled={picked().size === 0} onClick={addPicked}>
                            add {picked().size || ""}
                          </button>{" "}
                          <button type="button" class="mini" onClick={() => setFound(null)}>close</button>
                        </div>
                      )}
                    </Show>
                  </div>
                </Show>
              </div>
            )}
          </For>
          <Show when={error()}>{(e) => <div class="form-err">{e()}</div>}</Show>
          <div class="actions">
            <button type="submit" class="approve" disabled={busy()}>
              {editing() === "" ? "Add" : "Save"}
            </button>
            <button type="button" disabled={busy()} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      </Show>
    </div>
  );
}

function fmtDur(secs: number): string {
  if (secs >= 86400) return `${Math.round(secs / 86400)}d`;
  if (secs >= 3600) return `${Math.round(secs / 3600)}h`;
  if (secs >= 60) return `${Math.round(secs / 60)}m`;
  return `${secs}s`;
}

/** A plugin subject, `@ezco/noshorts@<publisher fingerprint>`, split for
 *  showing: the publisher is the 32 hex digits after the last `@`. */
function plugin(subject: string): { name: string; publisher: string | null } {
  const m = /^(.+)@([0-9a-f]{32})$/.exec(subject);
  return m ? { name: m[1]!, publisher: m[2]! } : { name: subject, publisher: null };
}

// One live grant in the Grants tab: what it is of, its scope as sentences,
// what provides it, and its two actions. "Narrow…" opens a field for one CEL
// clause, checked as it is typed (the scope it would leave is shown in place of
// the current one) and applied with `narrow_grant`: the same grant, tighter.
function GrantRow(props: { g: GrantView; componentName: (hash: string) => string; onRevoke: () => void; onChanged: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [clause, setClause] = createSignal("");
  const [preview, setPreview] = createSignal<ScopeText | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  // An event grant's clauses (an opaque kind) are filters its application runs
  // on each event, so the clause goes to `when`; every other grant's clause
  // limits each call, so it goes to `allow`.
  const narrowing = (text: string) => (props.g.opaque ? { when: text } : { allow: text });
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  const check = (text: string) => {
    clearTimeout(checkTimer);
    if (!text.trim()) {
      setPreview(null);
      setError(null);
      return;
    }
    checkTimer = setTimeout(async () => {
      try {
        setPreview(await invoke<ScopeText>("check_grant_narrowing", { id: props.g.id, narrowing: narrowing(text) }));
        setError(null);
      } catch (e) {
        setPreview(null);
        setError(String(e));
      }
    }, 250);
  };
  onCleanup(() => clearTimeout(checkTimer));
  const close = () => {
    clearTimeout(checkTimer);
    setOpen(false);
    setClause("");
    setPreview(null);
    setError(null);
  };
  const apply = async () => {
    if (!clause().trim()) return;
    setBusy(true);
    try {
      await invoke<ScopeText>("narrow_grant", { id: props.g.id, narrowing: narrowing(clause()) });
      close();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      props.onChanged();
    }
  };
  const shown = () => preview() ?? props.g.scope;
  const placeholder = () =>
    props.g.opaque
      ? 'only on some events, e.g. request.host == "www.youtube.com"'
      : props.g.kind === "inference"
        ? "add a limit, e.g. state.tokens < 20000"
        : "add a limit: one clause over call.args";

  return (
    <div class="row top" classList={{ sub: props.g.app !== null }}>
      <span class="ico">{props.g.icon}</span>
      <div class="grow">
        <span class="chip" title={props.g.kind}><bdi>{props.g.what}</bdi></span>
        <Show when={props.g.via.length > 0}>
          <span class="dim"> via {props.g.via.map(props.componentName).join(" → ")}</span>
        </Show>
        <Show when={props.g.via.length === 0 && props.g.provided_by}>
          {(app) => <span class="dim"> provided by {app()}</span>}
        </Show>
        <Show when={shown().when.length > 0}>
          <ul class="sentences" title={props.g.scope_cel.when}>
            <For each={shown().when}>{(t) => <li><span class="dim">when </span>{t}</li>}</For>
          </ul>
        </Show>
        <Show when={shown().allow.length > 0}>
          <ul class="sentences" title={props.g.scope_cel.allow}>
            <For each={shown().allow}>{(t) => <li>{t}</li>}</For>
          </ul>
        </Show>
        <Show when={open()}>
          <form class="narrow-form" onSubmit={(e) => { e.preventDefault(); apply(); }}>
            <input
              class="narrow"
              classList={{ bad: !!error() }}
              placeholder={placeholder()}
              value={clause()}
              ref={(el) => queueMicrotask(() => el.focus())}
              onInput={(e) => { setClause(e.currentTarget.value); check(e.currentTarget.value); }}
              onKeyDown={(e) => e.key === "Escape" && close()}
            />
            <Show when={props.g.opaque}>
              <p class="dim small">// {props.g.app ?? "its application"} runs this on each event and decides whether the clause makes sense to it; here it is only checked to be one expression</p>
            </Show>
            <Show when={error()}>{(e) => <div class="form-err">{e()}</div>}</Show>
            <div class="actions">
              <button type="submit" class="mini approve" disabled={busy() || !clause().trim() || !!error()}>narrow</button>
              <button type="button" class="mini" disabled={busy()} onClick={close}>cancel</button>
            </div>
          </form>
        </Show>
        {/* Below the grant rather than beside it: the scope's sentences get the
            row's whole width. */}
        <div class="grant-actions">
          <span class="dim">{props.g.forever ? "until revoked" : `expires in ${fmtDur(props.g.expires_in_secs)}`}</span>
          <button class="mini" disabled={open()} onClick={() => setOpen(true)}>narrow…</button>
          <button class="mini danger" onClick={props.onRevoke}>revoke</button>
        </div>
      </div>
    </div>
  );
}

// A registered application in the Hosts tab: its key's fingerprint, what it
// holds, whether it may connect from another machine, and "remove", which
// first says what removing does.
function ApplicationRow(props: { app: ApplicationView; onChanged: () => void }) {
  const [confirming, setConfirming] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const setRemote = async (box: HTMLInputElement) => {
    setError(null);
    try {
      await invoke("set_application_remote", { name: props.app.name, remote: box.checked });
    } catch (e) {
      // The listing has not changed, so nothing would redraw the box: put it back.
      box.checked = props.app.remote;
      setError(String(e));
    } finally {
      props.onChanged();
    }
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("remove_application", { name: props.app.name });
      setConfirming(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      props.onChanged();
    }
  };
  const held = () => `${props.app.grants} grant${props.app.grants === 1 ? "" : "s"}`;

  return (
    <div class="row top">
      <div class="grow">
        <b>{props.app.name}</b> <span class="dim">holds {held()}</span>
        <div class="dim small">key {props.app.fingerprint}{props.app.configured ? " · from the daemon's configuration" : ""}</div>
        <label class="toggle" classList={{ disabled: props.app.configured }}>
          <input
            type="checkbox"
            checked={props.app.remote}
            disabled={props.app.configured || busy()}
            onChange={(e) => setRemote(e.currentTarget)}
          />
          may connect from another machine
        </label>
        <p class="dim small">
          {props.app.configured
            ? "// set in the daemon's configuration: mark it `,remote` there"
            : "// on: it may connect over iroh from anywhere, proving its key; off: only from this machine"}
        </p>
        <Show when={confirming()}>
          <div class="cap scope confirm">
            <div>
              Removing {props.app.name} revokes every grant it holds ({held()}), for itself and its plugins, and forgets
              its key: it has to register again, and is asked about everything again.
              {props.app.configured ? " It is in the daemon's configuration, so it is back at the next start." : ""}
            </div>
            <div class="actions">
              <button class="mini danger" disabled={busy()} onClick={remove}>remove and revoke</button>
              <button class="mini" disabled={busy()} onClick={() => setConfirming(false)}>cancel</button>
            </div>
          </div>
        </Show>
        <Show when={error()}>{(e) => <div class="form-err">{e()}</div>}</Show>
      </div>
      <div class="row-meta">
        <button class="mini danger" disabled={confirming()} onClick={() => setConfirming(true)}>remove</button>
      </div>
    </div>
  );
}

export function RequestCard(props: { req: Pending; onResolved: () => void }) {
  // An editable copy of the requested capability — the human narrows this in place.
  const [cap, setCap] = createSignal<Capability>(structuredClone(props.req.capability));
  const [ttl, setTtl] = createSignal(defaultTtl());
  const [remember, setRemember] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  // An extra `allow` clause the human appends; checked live against the kind's
  // interface, and shown back as sentences before it is applied.
  const [extra, setExtra] = createSignal("");
  // Store components the human chose to provide the grant through, outermost first.
  // A component kind starts with the requester's suggested provider ticked:
  // without a component to run it, there is nothing to grant.
  const [via, setVia] = createSignal<string[]>(
    props.req.capability.kind === "component" && props.req.capability.provider
      ? [props.req.capability.provider]
      : [],
  );
  const toggleVia = (hash: string, on: boolean) =>
    setVia((v) => (on ? [...v.filter((h) => h !== hash), hash] : v.filter((h) => h !== hash)));
  // A component this request had fetched into the store arrives private; the
  // human may share it on approval. The choice is what is stored.
  const fetched = (): string | null =>
    props.req.capability.kind === "component" && props.req.capability.source && props.req.capability.provider
      ? props.req.capability.provider
      : null;
  const [visibility, setVisibility] = createSignal<Visibility>("private");
  const [extraText, setExtraText] = createSignal<ScopeText | null>(null);
  const [extraError, setExtraError] = createSignal<string | null>(null);
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  const check = (allow: string) => {
    clearTimeout(checkTimer);
    if (!allow.trim()) {
      setExtraText(null);
      setExtraError(null);
      return;
    }
    checkTimer = setTimeout(async () => {
      try {
        setExtraText(await invoke<ScopeText>("check_narrowing", { id: props.req.id, narrowing: { allow } }));
        setExtraError(null);
      } catch (e) {
        setExtraText(null);
        setExtraError(String(e));
      }
    }, 250);
  };
  onCleanup(() => clearTimeout(checkTimer));
  const restricted = () => props.req.text.when.length + props.req.text.allow.length > 0;
  const shown = () => extraText() ?? props.req.text;

  const decide = async (allow: boolean) => {
    setBusy(true);
    try {
      // Send the narrowed capability and clauses; the broker clamps the former
      // to a subset of the request and conjoins the latter onto its scope.
      await invoke("decide", {
        id: props.req.id,
        allow,
        grant: allow ? cap() : null,
        narrowing: allow && extra().trim() ? { allow: extra() } : null,
        via: allow ? via() : null,
        // Never sent where it would not be kept (the broker drops it too).
        remember: props.req.rememberable && remember(),
        ttlSecs: ttl(),
      });
      const arrived = fetched();
      if (allow && arrived && visibility() !== "private") {
        await invoke("set_component_visibility", { hash: arrived, visibility: visibility() });
      }
    } finally {
      setBusy(false);
      props.onResolved();
    }
  };

  // Every right cleared leaves nothing to approve: that is a Deny.
  const nothingLeft = () => {
    const c = cap();
    return c.kind === "filesystem" && !c.roots.some((r) => RIGHTS.some((k) => r.rights[k]));
  };

  return (
    <div class="card">
      <div class="who">
        <b>{props.req.requester}</b> <span class="dim">wants</span> <span class="chip">{props.req.summary}</span>
      </div>
      <Show when={props.req.reason}>
        <div class="reason">{props.req.reason}</div>
      </Show>
      <CapabilityEditor orig={props.req.capability} cap={cap} setCap={setCap} />
      <div class="cap scope">
        <div class="cap-title">{restricted() || extra().trim() ? "only" : "no further limits proposed"}</div>
        <Show when={shown().when.length > 0}>
          <ul class="sentences" title={props.req.scope.when}>
            <For each={shown().when}>{(t) => <li><span class="dim">when </span>{t}</li>}</For>
          </ul>
        </Show>
        <Show when={shown().allow.length > 0}>
          <ul class="sentences" title={props.req.scope.allow}>
            <For each={shown().allow}>{(t) => <li>{t}</li>}</For>
          </ul>
        </Show>
        <input
          id={`narrow-${props.req.id}`}
          class="narrow"
          classList={{ bad: !!extraError() }}
          placeholder="add a limit, e.g. state.tokens < 20000"
          value={extra()}
          onInput={(e) => { setExtra(e.currentTarget.value); check(e.currentTarget.value); }}
        />
        <Show when={extraError()}>{(e) => <div class="form-err">{e()}</div>}</Show>
      </div>
      <Show when={props.req.offers.length > 0}>
        <div class="cap">
          <div class="cap-title">provide through</div>
          <p class="dim small">// components from the store that can sit in front of this capability; the native provider is the default. Ticked ones run outermost first.</p>
          <For each={props.req.offers}>
            {(c) => (
              <label class="toggle">
                <input type="checkbox" checked={via().includes(c.hash)} onChange={(e) => toggleVia(c.hash, e.currentTarget.checked)} />
                <span class="path">{titleOf(c)}</span>
                <span class="dim">{c.exports.map((x) => x.replace(/@.*$/, "")).join(", ")}</span>
                <span class="dim small">{origin(c)}</span>
              </label>
            )}
          </For>
        </div>
      </Show>
      <Show when={fetched()}>
        <div class="cap">
          <div class="cap-title">the fetched component is visible to</div>
          <p class="dim small">// it was fetched into the store for this request; who besides you may list it and read its bytes</p>
          <select value={visibility()} onChange={(e) => setVisibility(e.currentTarget.value as Visibility)}>
            <For each={VISIBILITIES}>{([v, label]) => <option value={v}>{label} ({v})</option>}</For>
          </select>
        </div>
      </Show>
      <div class="controls">
        <label>
          expires{" "}
          <Show when={!props.req.fixed_lifetime} fallback={<span class="dim">when revoked</span>}>
            <select onChange={(e) => setTtl(+e.currentTarget.value)}>
              <For each={TTLS}>{([label, secs]) => <option value={secs} selected={secs === 3600}>{label}</option>}</For>
            </select>
          </Show>
        </label>
        {/* Offered only where it would be kept: an approval is remembered
            for the key a page proved with its request. Without one the box
            is there, off, with the reason beside it, so the prompt does not
            offer what would do nothing. */}
        <label class="rem" classList={{ off: !props.req.rememberable }}>
          <input
            type="checkbox"
            disabled={!props.req.rememberable}
            checked={props.req.rememberable && remember()}
            onChange={(e) => setRemember(e.currentTarget.checked)}
          />{" "}
          remember this site
        </label>
        <Show when={!props.req.rememberable}>
          <span class="dim small norem">// not on offer: only a page that proves its pairing key is remembered, and one on this machine only from a port of yours</span>
        </Show>
      </div>
      <div class="actions">
        <button class="approve" disabled={busy() || !!extraError() || nothingLeft()} onClick={() => decide(true)}>
          Approve
        </button>
        <button class="deny" disabled={busy()} onClick={() => decide(false)}>
          Deny
        </button>
      </div>
    </div>
  );
}

function CapabilityEditor(props: { orig: Capability; cap: () => Capability; setCap: (c: Capability) => void }) {
  const fs = () => props.cap() as FsCap;
  const proc = () => props.cap() as ProcCap;
  const term = () => props.cap() as TermCap;
  const sock = () => props.cap() as SockCap;

  const setRight = (i: number, key: keyof FsRights, val: boolean) => {
    const c = props.cap();
    if (c.kind !== "filesystem") return;
    props.setCap({ ...c, roots: c.roots.map((r, idx) => (idx === i ? { ...r, rights: { ...r.rights, [key]: val } } : r)) });
  };
  const setArgv = (val: boolean) => {
    const c = props.cap();
    if (c.kind === "process") props.setCap({ ...c, guest_chooses_argv: val });
  };
  const rootActive = (r: PathGrant) => RIGHTS.some((k) => r.rights[k]);

  return (
    <div class="cap">
      <Show when={props.cap().kind === "filesystem"}>
        <div class="cap-title">filesystem — untick to narrow, clear a row to exclude it</div>
        <For each={fs().roots}>
          {(r, i) => (
            <div class="root" classList={{ excluded: !rootActive(r) }}>
              <span class="path">{r.path}</span>
              <span class="rightset">
                <For each={RIGHTS}>
                  {(key) => (
                    <label class="right">
                      <input type="checkbox" checked={r.rights[key]} onChange={(e) => setRight(i(), key, e.currentTarget.checked)} />
                      {key}
                    </label>
                  )}
                </For>
              </span>
            </div>
          )}
        </For>
      </Show>

      <Show when={props.cap().kind === "process"}>
        <div class="cap-title">run program</div>
        <code class="cmd">
          <span class="prompt">$ </span>
          {proc().image}
          {proc().args.length ? " " + proc().args.join(" ") : ""}
        </code>
        <label class="toggle" classList={{ disabled: !(props.orig as ProcCap).guest_chooses_argv }}>
          <input
            type="checkbox"
            checked={proc().guest_chooses_argv}
            disabled={!(props.orig as ProcCap).guest_chooses_argv}
            onChange={(e) => setArgv(e.currentTarget.checked)}
          />
          let the site change these arguments
        </label>
      </Show>

      <Show when={props.cap().kind === "terminal"}>
        <div class="cap-title">terminal — your login shell</div>
        <Show when={term().shell}>{(s) => <code class="cmd"><span class="prompt">$ </span>{s()}</code>}</Show>
        {/* No "sandbox" switch: nothing in the daemon sandboxes a shell, so
            one here would promise what is not done. */}
        <Show when={(props.orig as TermCap).jailed}>
          <p class="dim small">// it asked for a sandboxed shell; there is none yet, so this is a full shell as you</p>
        </Show>
      </Show>

      <Show when={props.cap().kind === "sockets"}>
        <div class="cap-title">network{sock().may_listen ? " — may listen" : ""}</div>
        <For each={sock().endpoints}>{(e) => <div class="root"><span class="path">{e}</span></div>}</For>
      </Show>

      <Show when={props.cap().kind === "foreign"}>
        <div class="cap-title">on behalf of another host</div>
        <div class="root">
          <span class="path">{(props.cap() as Extract<Capability, { kind: "foreign" }>).path}</span>
        </div>
        <div class="dim">{(props.cap() as Extract<Capability, { kind: "foreign" }>).summary}</div>
      </Show>

      <Show when={props.cap().kind === "component"}>
        <div class="cap-title">a capability from the store</div>
        <div class="root">
          <span class="path">{(props.cap() as Extract<Capability, { kind: "component" }>).provides}</span>
        </div>
        <p class="dim small">// nothing native provides this; it runs from the component(s) ticked under "provide through"</p>
        <Show when={(props.cap() as Extract<Capability, { kind: "component" }>).source}>
          {(src) => <div class="dim">fetched from {src()}</div>}
        </Show>
        <Show when={(props.cap() as Extract<Capability, { kind: "component" }>).delegated.length > 0}>
          <div class="dim">lent {(props.cap() as Extract<Capability, { kind: "component" }>).delegated.length} of the requester's grant(s) for what it imports</div>
        </Show>
      </Show>

      <Show when={props.cap().kind === "inference"}>
        <div class="cap-title">language model</div>
        <Show
          when={(props.cap() as InfCap).models.length > 0}
          fallback={<div class="root"><span class="path">any configured model</span></div>}
        >
          <For each={(props.cap() as InfCap).models}>{(m) => <div class="root"><span class="path">{m}</span></div>}</For>
        </Show>
      </Show>
    </div>
  );
}

const CSS = `
:root {
  color-scheme: light dark;
  --fg: CanvasText;
  --bg: Canvas;
  --accent: #3fb950;
  --danger: #f85149;
  /* Amber that reads on its background: 5.9:1 on white, 5.3:1 on a row's
     panel in light mode (host B 5; #d29922 was 2.5:1); the lighter one on
     dark, 6.6:1. */
  --warn: light-dark(#8a5a00, #d29922);
  --border: color-mix(in srgb, CanvasText 22%, transparent);
  --panel: color-mix(in srgb, CanvasText 5%, Canvas);
  --inset: color-mix(in srgb, CanvasText 9%, transparent);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); }
.wrap { font: 13px/1.55 ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; max-width: 42rem; margin: 0 auto; padding: 1.25rem 1.1rem; color: var(--fg); }
h1 { font-size: .95rem; margin: 0 0 .8rem; font-weight: 700; }
.dim { opacity: .55; font-weight: 400; }
.intro { margin: .1rem 0 1rem; }
.empty { opacity: .55; border: 1px dashed var(--border); border-radius: 8px; padding: 1rem; }
.card { border: 1px solid var(--border); border-radius: 8px; padding: .85rem .9rem; margin: .7rem 0; background: var(--panel); }
.who b { font-weight: 700; }
.chip { background: var(--inset); padding: .05rem .4rem; border-radius: 4px; }
.reason { opacity: .8; margin: .45rem 0; border-left: 2px solid var(--border); padding-left: .6rem; }
.cap { margin: .55rem 0; }
.cap-title { opacity: .55; font-size: .8em; text-transform: uppercase; letter-spacing: .06em; margin-bottom: .4rem; }
.scope { border-top: 1px dashed var(--border); padding-top: .5rem; }
.sentences { margin: 0 0 .4rem; padding-left: 1.1rem; }
.sentences li { padding: .05rem 0; }
.narrow { width: 100%; font: inherit; padding: .3rem .45rem; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: inherit; }
.narrow.bad { border-color: var(--danger); }
.cmd { display: block; background: var(--inset); padding: .4rem .55rem; border-radius: 6px; white-space: pre-wrap; word-break: break-all; }
.cmd .prompt { opacity: .45; }
.root { display: flex; gap: .55rem; align-items: baseline; flex-wrap: wrap; padding: .2rem 0; }
.root.excluded { opacity: .4; text-decoration: line-through; }
.path { background: var(--inset); padding: 0 .3rem; border-radius: 4px; }
.rightset { display: inline-flex; gap: .55rem; flex-wrap: wrap; }
.right { display: inline-flex; align-items: center; gap: .22rem; font-size: .85em; opacity: .9; cursor: pointer; }
.right input, .rem input, .toggle input { accent-color: var(--accent); }
.toggle { display: flex; align-items: center; gap: .4rem; margin-top: .45rem; font-size: .9em; cursor: pointer; }
.toggle.disabled { opacity: .5; cursor: default; }
.controls { display: flex; gap: 1.1rem; align-items: center; margin: .75rem 0 .6rem; flex-wrap: wrap; font-size: .9em; }
select { font: inherit; padding: .2rem .3rem; border-radius: 6px; border: 1px solid var(--border); background: var(--panel); color: inherit; }
.rem { display: inline-flex; align-items: center; gap: .3rem; }
.rem.off { opacity: .5; cursor: default; }
.actions { display: flex; gap: .5rem; }
button { font: inherit; padding: .35rem 1rem; border-radius: 6px; border: 1px solid var(--border); cursor: pointer; background: var(--panel); color: inherit; }
button:disabled { opacity: .5; cursor: default; }
.approve { background: var(--accent); color: #06130a; border-color: transparent; font-weight: 700; }
.deny:hover:not(:disabled) { border-color: var(--danger); color: var(--danger); }
.tabs { display: flex; gap: .1rem; border-bottom: 1px solid var(--border); margin: 1.3rem 0 .8rem; }
.tab { font: inherit; background: none; border: none; border-bottom: 2px solid transparent; border-radius: 0; padding: .35rem .65rem; opacity: .5; cursor: pointer; color: inherit; }
.tab:hover:not(:disabled) { opacity: .8; }
.tab.active { opacity: 1; border-bottom-color: var(--accent); font-weight: 700; }
.row { display: flex; align-items: center; gap: .6rem; border: 1px solid var(--border); border-radius: 8px; padding: .5rem .7rem; margin: .4rem 0; background: var(--panel); }
.ico { font-size: 1.1rem; line-height: 1; flex: none; }
.grow { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.row-title { font-weight: 700; }
button.row.nav { width: 100%; text-align: left; cursor: pointer; font: inherit; }
button.row.nav:hover { border-color: color-mix(in srgb, CanvasText 45%, transparent); }
.chev { opacity: .45; font-size: 1.2em; line-height: 1; }
.back { background: none; border: none; padding: 0; opacity: .6; cursor: pointer; margin: .2rem 0 .6rem; }
.back:hover { opacity: 1; }
.page-head { display: flex; align-items: center; gap: .8rem; margin-bottom: .4rem; }
.page-title { font-weight: 700; font-size: 1.05rem; }
.ico.big { font-size: 1.7rem; }
.page .config { margin-left: 0; padding-left: 0; border-left: none; }
.page .row.sub code { font-size: .9em; }
.desc { font-size: .88em; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.row-meta { display: inline-flex; align-items: center; gap: .7rem; font-size: .88em; flex: none; }
.mini { padding: .2rem .75rem; font-size: .85em; }
.mini.danger:hover:not(:disabled) { border-color: var(--danger); color: var(--danger); }
.kinds { display: inline-flex; gap: .25rem; }
.section-label { font-size: .72rem; text-transform: uppercase; letter-spacing: .07em; opacity: .5; margin: 1rem 0 .3rem; font-weight: 700; }
.err { display: flex; align-items: center; gap: .6rem; border: 1px solid var(--danger); border-radius: 8px; padding: .5rem .7rem; margin: .5rem 0; background: color-mix(in srgb, var(--danger) 12%, transparent); }
.err-x { font: inherit; background: none; border: none; color: inherit; cursor: pointer; font-size: 1.1rem; line-height: 1; padding: 0 .2rem; opacity: .7; }
.err-x:hover { opacity: 1; }
.about { font-size: .9em; }
.about > div { padding: .12rem 0; overflow-wrap: anywhere; }
.about .dim { display: inline-block; min-width: 6.5rem; }
.config { margin: -.1rem 0 .9rem .9rem; padding-left: .8rem; border-left: 2px solid var(--border); }
.config-head { display: flex; align-items: center; justify-content: space-between; gap: .6rem; }
.config-head .section-label { margin: .4rem 0 .2rem; }
.row.sub { padding: .35rem .6rem; margin: .3rem 0; }
.row.sub.active { border-color: var(--accent); }
.empty.small { padding: .5rem .7rem; margin: .3rem 0; font-size: .9em; }
p.small { font-size: .85em; margin: .2rem 0 .4rem; }
.form { display: flex; flex-direction: column; gap: .55rem; border: 1px solid var(--border); border-radius: 8px; padding: .7rem .8rem; margin: .4rem 0; background: var(--panel); }
.field { display: grid; grid-template-columns: 7rem 1fr; gap: .15rem .6rem; align-items: center; }
.field.check { grid-template-columns: 7rem auto; justify-content: start; }
.field-name { font-weight: 700; }
.field-desc { grid-column: 2; font-size: .85em; }
.field input:not([type=checkbox]), .field select { width: 100%; font: inherit; padding: .3rem .45rem; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: inherit; }
.field input[type=checkbox] { accent-color: var(--accent); justify-self: start; }
.field:has(textarea) { align-items: start; }
.field:has(textarea) .field-name { padding-top: .3rem; }
.field textarea { width: 100%; font: inherit; line-height: 1.45; padding: .3rem .45rem; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: inherit; resize: vertical; white-space: pre-wrap; }
.form-err { color: var(--danger); font-size: .9em; }
.warn { color: var(--warn); opacity: 1; }
.provider { font-size: .9em; }
.shipped-line { margin: .2rem 0 .6rem; }
.link { font: inherit; background: none; border: none; padding: 0; color: inherit; text-decoration: underline; cursor: pointer; margin-right: .6rem; }
.form .actions { margin-top: .2rem; }
.discover { display: block; }
.found { border: 1px solid var(--border); border-radius: 6px; padding: .4rem .5rem; margin-top: .3rem; background: var(--bg); }
.found-list { max-height: 12rem; overflow-y: auto; margin: .2rem 0 .4rem; }
.found-item { display: block; }
.found-item .note { color: var(--warn); font-size: .9em; }
.found input[type=text] { width: 100%; font: inherit; margin-bottom: .3rem; }
@media (max-width: 30rem) { .field, .field.check { grid-template-columns: 1fr; } .field-desc { grid-column: 1; } }
.row.top { align-items: flex-start; }
.row.top .sentences { margin: .3rem 0 0; }
div.small { font-size: .85em; }
.holder { margin: .9rem 0 .3rem; }
.holder-head { margin-bottom: .2rem; }
.group { margin: .1rem 0 .5rem .9rem; padding-left: .8rem; border-left: 2px solid var(--border); }
.subject { font-size: .9em; margin: .35rem 0 .1rem; overflow-wrap: anywhere; }
.narrow-form { display: flex; flex-direction: column; gap: .35rem; margin-top: .45rem; }
.grant-actions { display: flex; align-items: center; gap: .5rem; margin-top: .35rem; font-size: .88em; }
.grant-actions .dim { margin-right: auto; }
.confirm .actions { margin-top: .5rem; }
.add-host { display: flex; gap: .5rem; margin: .5rem 0; }
.add-host input { flex: 1; min-width: 0; font: inherit; padding: .35rem .5rem; border-radius: 6px; border: 1px solid var(--border); background: var(--panel); color: inherit; }
`;
