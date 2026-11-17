// SPDX-License-Identifier: AGPL-3.0-only
//! A plugin page's `request` event, delivered to exactly one plugin.
//!
//! The admin API's page route (`crate::web::plugin_pages`) builds a
//! `request` event for `https://pages.witm.invalid/<path>` and hands it
//! here with the id of the plugin it names. It is not the chain: no other
//! plugin is asked, and no other plugin sees the event or what the named
//! one answers (`youtube.md`, "Mission 7: plugin pages on the proxy's own
//! origin").
//!
//! How a page run relates to the failure policy and the breakers
//! (`docs/agent-2026-11-13/recovery.md`):
//!
//! - It is a plugin run like any other for the limits: the plugin's own
//!   fuel, memory and `--timeout-ms`, resolved per run as the chain does.
//! - A failure is a failure whatever the plugin's recovery policy: there
//!   is no event to fail open to (no upstream to pass the request on to),
//!   so the run is made fail-closed and its failure is the fixed 502.
//! - It is not counted toward any breaker, and a tripped breaker does not
//!   stop it: a page is the operator looking, not traffic, and a breaker
//!   keyed by host has no host to key it by.
//! - Tenants do not apply: the page runs with the plugin's global enabled
//!   flag and configuration, as anonymous traffic does.

use bytes::Bytes;
use http_body_util::BodyExt as _;

use super::*;

/// What came of a page request.
#[derive(Debug)]
pub enum PageDelivery {
    /// No such plugin, or it is disabled, or no `handle-event(request)`
    /// grant of its admits the event: no grant, or one whose authority is
    /// held but unavailable (the mirror's lease lapsed, its copy not
    /// trusted), which a page answers alike.
    NotServed,
    /// The plugin ran and has no page there: it handed the request back,
    /// or returned `none`.
    NoPage,
    /// The plugin answered: its status, headers, and the whole body, read
    /// within the cap and the plugin's time.
    Answered {
        status: u16,
        headers: hyper::HeaderMap,
        body: Bytes,
    },
    /// The plugin failed (an error, a trap, a limit, its time), or its
    /// answer could not be taken (a body over the cap, one that did not
    /// end in time, one the host could not read).
    Failed,
    /// [`MAX_PAGE_RUNS`] of the plugin's pages are running already: not run.
    Busy,
}

/// The most page runs of one plugin at once (critique finding 12): a
/// page is the operator looking, and a caller asking for many at once
/// must not take a plugin's instances (and the machine) from its traffic.
pub const MAX_PAGE_RUNS: usize = 4;

/// Page runs in flight, by registry and plugin id. A static rather than a
/// registry field so the registry's struct is untouched; the registry's
/// address keeps two registries (tests) apart.
fn in_flight() -> &'static std::sync::Mutex<HashMap<(usize, String), usize>> {
    static IN_FLIGHT: std::sync::OnceLock<std::sync::Mutex<HashMap<(usize, String), usize>>> =
        std::sync::OnceLock::new();
    IN_FLIGHT.get_or_init(Default::default)
}

/// One page run counted in flight until dropped.
struct PageSlot {
    key: (usize, String),
}

impl PageSlot {
    fn take(registry: &PluginRegistry, plugin_id: &str) -> Option<Self> {
        let key = (
            registry as *const PluginRegistry as usize,
            plugin_id.to_string(),
        );
        let mut running = PluginRegistry::lock_cache(in_flight());
        let n = running.entry(key.clone()).or_default();
        if *n >= MAX_PAGE_RUNS {
            return None;
        }
        *n += 1;
        Some(Self { key })
    }
}

impl Drop for PageSlot {
    fn drop(&mut self) {
        let mut running = PluginRegistry::lock_cache(in_flight());
        if let Some(n) = running.get_mut(&self.key) {
            *n = n.saturating_sub(1);
            if *n == 0 {
                running.remove(&self.key);
            }
        }
    }
}

/// How long a page's answer may take when `--timeout-ms` is `0`
/// (unbounded): a page that never answers must not hold the operator's
/// request for ever.
pub const PAGE_DEADLINE_WHEN_UNBOUNDED: Duration = Duration::from_secs(60);

/// [`PAGE_DEADLINE_WHEN_UNBOUNDED`], or a test's shorter one.
fn unbounded_page_deadline() -> Duration {
    #[cfg(test)]
    {
        let ms = TEST_DEADLINE_MS.load(std::sync::atomic::Ordering::Relaxed);
        if ms > 0 {
            return Duration::from_millis(ms);
        }
    }
    PAGE_DEADLINE_WHEN_UNBOUNDED
}

#[cfg(test)]
static TEST_DEADLINE_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Shorten [`PAGE_DEADLINE_WHEN_UNBOUNDED`] for the tests (process-wide;
/// only a test of an unbounded plugin's page reads it).
#[cfg(test)]
pub fn page_deadline_when_unbounded_for_test(deadline: Duration) {
    TEST_DEADLINE_MS.store(
        u64::try_from(deadline.as_millis()).unwrap_or(u64::MAX),
        std::sync::atomic::Ordering::Relaxed,
    );
}

impl PluginRegistry {
    /// Deliver `request` (a page request the host built) to the plugin
    /// `plugin_id` alone, outside the chain, and read its answer: a body of
    /// at most `body_cap` bytes, the whole answer (its `handle` and its
    /// body) within the plugin's `--timeout-ms`.
    pub async fn deliver_page(
        &self,
        plugin_id: &str,
        request: WasiRequest,
        body_cap: usize,
    ) -> PageDelivery {
        let event: Box<dyn Event> = Box::new(request);
        let plugins = self.plugins();
        let Some(plugin) = plugins.get(plugin_id).filter(|p| p.enabled) else {
            return PageDelivery::NotServed;
        };
        // Its own `request` grant decides, through the mirror when the
        // grants are icanhaz's. A scope that cannot be evaluated is "not
        // served" here, not the plugin's failure: there is no traffic of
        // the plugin's to refuse, and the caller learns nothing either way.
        match plugin.scope_verdict_with(&*event, self.mirror.as_deref()) {
            ScopeVerdict::Match => {}
            ScopeVerdict::NoMatch => return PageDelivery::NotServed,
            ScopeVerdict::Error(why) => {
                debug!(
                    target: "plugins",
                    plugin_id = %plugin_id,
                    error = %why,
                    "a plugin page's scope could not be evaluated; not served"
                );
                return PageDelivery::NotServed;
            }
        }

        let Some(_slot) = PageSlot::take(self, plugin_id) else {
            return PageDelivery::Busy;
        };

        // The plugin's own limits, fail-closed whatever its policy says.
        let mut limits = self.limits_for(&self.overrides_of(plugin));
        limits.recovery = RecoveryPolicy::FailClosed;
        // One deadline for the whole page, `handle` and body (host review
        // H7-4): the plugin's timeout, or the page deadline when the
        // plugin's is `0` (unbounded), which then becomes the run's own
        // timeout too, so the epoch deadline is armed to it and a guest
        // that never yields is cut as well.
        let deadline = match limits.timeout_ms {
            0 => {
                let deadline = unbounded_page_deadline();
                limits.timeout_ms = u64::try_from(deadline.as_millis()).unwrap_or(u64::MAX);
                deadline
            }
            ms => Duration::from_millis(ms),
        };
        let started = Instant::now();

        let ran = tokio::time::timeout(
            deadline,
            self.run_page(plugin, event, &limits, deadline, started, body_cap),
        )
        .await
        .unwrap_or_else(|_| Err(anyhow::anyhow!("the page took longer than {deadline:?}")));
        match ran {
            Ok(delivery) => delivery,
            Err(e) => {
                warn!(
                    target: "plugins",
                    plugin_id = %plugin_id,
                    error = %format!("{e:#}"),
                    "a plugin page failed; answered with the fixed 502"
                );
                PageDelivery::Failed
            }
        }
    }

    /// The run itself: an error is the plugin's failure.
    async fn run_page(
        &self,
        plugin: &Arc<WitmPlugin>,
        event: Box<dyn Event>,
        limits: &ResolvedLimits,
        deadline: Duration,
        started: Instant,
        body_cap: usize,
    ) -> Result<PageDelivery> {
        let plugin_id = plugin.id();

        // Started as the chain starts a plugin (`handle_event_from`), but
        // with no breaker admission, no recording and no fail-open path.
        let component = plugin
            .component
            .as_ref()
            .context("find the plugin's component")?;
        let pre = self
            .instance_pre_for(&plugin_id, component)
            .context("resolve the plugin's imports")?;
        let (plugin_instance, mut store) = self
            .runtime
            .instantiate_from_pre(&pre, limits, self.breaches_for(&plugin_id))
            .await
            .context("start the plugin")?;
        let event_data = event
            .into_event_data(&mut store)
            .context("hand the page request over")?;

        let subject = plugin.subject();
        let storage = self.local_storage_for(&subject);
        storage.update_limits(limits);
        let served = self.served_for(&subject);
        let provider = CapabilityProvider::build(crate::wasm::ProviderOf {
            capabilities: &plugin.capabilities,
            local_storage: Some(storage),
            limits,
            breaches: self.breaches_for(&plugin_id),
            grants: &self.grants,
            plugin_id: plugin_id.as_str(),
            mirror: self.mirror.as_deref().map(|m| (m, subject.as_str())),
            served: served.as_ref(),
        });
        let cap_resource = store
            .data_mut()
            .table
            .push(provider)
            .context("hand the plugin its capabilities")?;

        #[cfg(test)]
        {
            *Self::lock_cache(&self.runs)
                .entry(plugin_id.clone())
                .or_default() += 1;
        }
        // The report would feed a breaker; a page feeds none.
        let mut report = RunReport {
            page: true,
            ..RunReport::default()
        };
        let (step, mut store) = self
            .run_plugin_in_store(
                &plugin_id,
                plugin_instance,
                store,
                event_data,
                cap_resource,
                plugin.configuration.clone(),
                EventKind::Request,
                limits,
                None,
                None,
                &mut report,
            )
            .await
            .context("run the plugin")?;

        // ------------------------------------------------------------------
        // What it answered
        // ------------------------------------------------------------------
        let event = match step {
            GuestStep::Terminate => return Ok(PageDelivery::NoPage),
            GuestStep::Next(event) => event,
        };
        if event.kind() != EventKind::Response {
            // The request handed back: "not for me".
            return Ok(PageDelivery::NoPage);
        }
        let WasmEvent::Response(answer) = event
            .into_event_data(&mut store)
            .context("take the plugin's answer")?
        else {
            anyhow::bail!("the plugin's answer is not a response");
        };
        let response = store
            .data_mut()
            .http()
            .table
            .delete(answer.response)
            .context("take the plugin's response")?;
        let response = response
            .into_http(&mut store, async { Ok(()) })
            .map_err(|e| anyhow::anyhow!("{e:?}"))
            .context("read the plugin's response")?;
        let (parts, body) = response.into_parts();
        let body = body
            .map_err(crate::proxy::utils::wasi_error_to_code)
            .boxed_unsync();

        // A body the guest writes is pulled through a channel that moves
        // only while its store is driven: driven here until the body has
        // been read (or given up on), then dropped with the guest's tasks.
        let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
        let driver = tokio::spawn(async move {
            store
                .run_concurrent(async move |_| {
                    let _ = done_rx.await;
                })
                .await
        });
        let left = deadline.saturating_sub(started.elapsed());
        let read = tokio::time::timeout(left, read_capped(body, body_cap)).await;
        drop(done_tx);
        // A guest whose body writer was stopped (a trap, the epoch
        // deadline) ends its stream as if the body were complete: the
        // store's driver says so, and such a body is the plugin's failure,
        // not a short page.
        let driven = tokio::time::timeout(Duration::from_secs(1), driver).await;
        if matches!(driven, Ok(Ok(Err(_))) | Ok(Err(_))) {
            anyhow::bail!("the plugin stopped while writing the page's body");
        }
        let body = match read {
            Err(_elapsed) => anyhow::bail!("the page's body did not end within {deadline:?}"),
            Ok(Err(why)) => return Err(why.context("read the page's body")),
            Ok(Ok(body)) => body,
        };
        Ok(PageDelivery::Answered {
            status: parts.status.as_u16(),
            headers: parts.headers,
            body,
        })
    }
}

/// `event`, as a plugin's run returned it, unless it names the reserved
/// host outside a page run: a plugin in the chain that rewrote a request
/// (or a response's request) to `pages.witm.invalid` is forging a page
/// request for the plugins after it. The chain would not match it to any
/// of them anyway (`verdict_for`); this makes it the forger's failure,
/// under its policy, so the log names who did it.
pub(super) fn not_forged(event: Box<dyn Event>, page_run: bool) -> Result<Box<dyn Event>> {
    if !page_run && crate::proxy::reserved::is_reserved_event(&*event) {
        anyhow::bail!("the plugin returned an event for the reserved page host");
    }
    Ok(event)
}

/// The whole of `body`, or an error once it passes `cap` bytes (read no
/// further than the frame that passed it).
async fn read_capped(
    mut body: http_body_util::combinators::UnsyncBoxBody<
        Bytes,
        wasmtime_wasi_http::p3::bindings::http::types::ErrorCode,
    >,
    cap: usize,
) -> Result<Bytes> {
    let mut out = bytes::BytesMut::new();
    while let Some(frame) = body.frame().await {
        let frame = frame
            .map_err(|e| anyhow::anyhow!("{e:?}"))
            .context("read a frame of the page's body")?;
        if let Ok(data) = frame.into_data() {
            if out.len() + data.len() > cap {
                anyhow::bail!("the page's body is over {cap} bytes");
            }
            out.extend_from_slice(&data);
        }
    }
    Ok(out.freeze())
}
