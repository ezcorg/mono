// SPDX-License-Identifier: AGPL-3.0-only
/// Context identifying the tenant for a given connection/request.
#[derive(Debug, Clone)]
pub struct TenantContext {
    pub tenant_id: Option<String>,
    /// The address the connection came from, for policy rules that name a
    /// source by address rather than by tenant.
    pub peer: Option<std::net::IpAddr>,
    /// The connection came over the proxy's Unix socket, which has no peer
    /// address: the policy names such a client `unix`.
    pub unix: bool,
    /// The plugins whose CONNECT scope could not be evaluated for this
    /// connection (critique 1 of item 4's second pass): every event of the
    /// intercepted connection is a scope error for them, under their
    /// policy, whatever that event's own scope says. A hostile plugin must
    /// not reach a host its connect grant never matched by making the
    /// connect scope error and the request scope `true`.
    pub connect_errored: std::sync::Arc<std::collections::HashSet<String>>,
}

impl TenantContext {
    /// Create an anonymous tenant context (no tenant identified).
    /// Used for backward compatibility and unauthenticated connections.
    pub fn anonymous() -> Self {
        Self {
            tenant_id: None,
            peer: None,
            unix: false,
            connect_errored: Default::default(),
        }
    }

    /// Create a tenant context for a specific tenant.
    pub fn new(tenant_id: String) -> Self {
        Self {
            tenant_id: Some(tenant_id),
            peer: None,
            unix: false,
            connect_errored: Default::default(),
        }
    }

    /// This context with the connection's peer address recorded.
    pub fn with_peer(mut self, peer: std::net::IpAddr) -> Self {
        self.peer = Some(peer);
        self
    }

    /// This context for a connection that came over the proxy's Unix socket.
    pub fn over_unix(mut self) -> Self {
        self.unix = true;
        self
    }

    /// This context for a connection whose CONNECT scope errored for
    /// `errored` (see `connect_errored`).
    pub fn with_connect_errored(mut self, errored: std::collections::HashSet<String>) -> Self {
        self.connect_errored = std::sync::Arc::new(errored);
        self
    }

    /// Returns true if this is an anonymous (unidentified) tenant.
    pub fn is_anonymous(&self) -> bool {
        self.tenant_id.is_none()
    }
}
