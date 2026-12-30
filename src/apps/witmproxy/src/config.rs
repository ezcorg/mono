// SPDX-License-Identifier: AGPL-3.0-only
//! Application configuration.
//!
//! Config is defined once as a set of nested structs and layered from four
//! sources with 12-factor precedence (highest wins): **CLI args → environment
//! variables → config file (`config.toml`) → defaults**. The layering, CLI
//! generation, and `--help` output are all produced by the [`conf`] derive; the
//! TOML file is supplied as a value source via [`conf::Conf::conf_builder`] +
//! `.doc(...)` (see [`crate::cli`]).
//!
//! Fields are only *required* within the subcommand whose config struct they
//! belong to. In particular [`DbConfig`] is flattened only into the config
//! structs of commands that actually open the database, so a command like
//! `witm service uninstall` never demands `DB_PASSWORD`.

use anyhow::{Context as _, Result};
use conf::Conf;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};
use std::str::FromStr;

pub use crate::util::secret::Secret;

/// Returns the system-level app directory on Linux (`/var/lib/witmproxy`).
/// On other platforms, returns `~/.witmproxy`.
pub fn system_app_dir() -> PathBuf {
    #[cfg(target_os = "linux")]
    {
        PathBuf::from("/var/lib/witmproxy")
    }
    #[cfg(not(target_os = "linux"))]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".witmproxy")
    }
}

/// The app directory of a witmproxy that is one user's: on Linux
/// `$XDG_STATE_HOME/witmproxy` (`~/.local/state/witmproxy`), where a user's
/// daemons keep their state; elsewhere `~/.witmproxy`, which is where every
/// install off Linux already lives.
pub fn user_app_dir() -> PathBuf {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".local/state")
            })
            .join("witmproxy")
    }
    #[cfg(not(target_os = "linux"))]
    {
        system_app_dir()
    }
}

/// Whose service a witmproxy is: the host's, or one user's.
///
/// A *system* witmproxy is installed by root, keeps its state under
/// `/var/lib/witmproxy`, runs as a system unit from boot, and is what every
/// Linux install has been. A *user* witmproxy is installed by a user without
/// root, keeps its state in that user's home, runs as a `systemctl --user`
/// unit (a LaunchAgent on macOS), and lives as long as the user's session
/// unless `loginctl enable-linger` keeps the user's manager running. Off
/// Linux, user is the only scope there is: a system-level install there (a
/// LaunchDaemon with `UserName`, for a daemon that must outlive logout) is
/// not written yet.
///
/// `--user` (or `WITM_USER=1`) selects the user scope on any command; the
/// system scope needs no flag, like `systemctl`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Scope {
    System,
    User,
}

impl Default for Scope {
    /// What an invocation without `--user` means: the system scope on Linux,
    /// the user scope everywhere else (where it is the only one).
    fn default() -> Self {
        if cfg!(target_os = "linux") {
            Scope::System
        } else {
            Scope::User
        }
    }
}

impl Scope {
    /// The scope this process was invoked for: `--user` anywhere on the
    /// command line, else `WITM_USER` (set and not `0`/`false`/`off`/empty),
    /// else the platform's default. Read from the raw argv, like
    /// `--instance`, because the structured parse's path defaults depend on
    /// it.
    pub fn from_invocation() -> Self {
        if cfg!(not(target_os = "linux")) {
            return Scope::User;
        }
        let flagged = std::env::args_os().skip(1).any(|a| a == "--user");
        if flagged || Self::env_requests_user() {
            Scope::User
        } else {
            Scope::System
        }
    }

    /// Whether `WITM_USER` asks for the user scope.
    pub fn env_requests_user() -> bool {
        match std::env::var("WITM_USER") {
            Ok(v) => !matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "" | "0" | "false" | "f" | "off" | "o" | "no"
            ),
            Err(_) => false,
        }
    }

    /// The app directory for this scope: [`system_app_dir`] or
    /// [`user_app_dir`].
    pub fn app_dir(self) -> PathBuf {
        match self {
            Scope::System => system_app_dir(),
            Scope::User => user_app_dir(),
        }
    }

    pub fn is_user(self) -> bool {
        self == Scope::User
    }
}

/// The database file name inside an instance's root: what a fresh daemon
/// creates when `--db-path` is unset.
#[cfg(target_os = "linux")]
const DB_FILE_NAME: &str = "witmproxy.db";
#[cfg(not(target_os = "linux"))]
const DB_FILE_NAME: &str = "db.sqlite";

/// Which of the witmproxys on this host an invocation is about.
///
/// An instance is a namespace and nothing more: it decides where a daemon
/// keeps its state, what its service unit is called, which keychain entry
/// holds its database key and where the CLI keeps the token for it. Nothing
/// orchestrates instances; the operator (or a tool such as rig) decides which
/// exist and what each binds. The *default* instance is the unnamed one every
/// existing install is: its paths and unit names are exactly what they were
/// before instances existed. A *named* instance lives under
/// `<app dir>/instances/<name>` and runs as `ez-witmproxy@<name>`.
///
/// An instance also has a [`Scope`]: the host's (`/var/lib/witmproxy`, a
/// system unit) or one user's (the user's home, a user unit). The two scopes
/// are two namespaces, so a user's `agent-1` and the host's `agent-1` never
/// touch.
///
/// The instance is read from the raw command line (`--instance` and `--user`,
/// then `WITM_INSTANCE` and `WITM_USER`) before the structured parse, like
/// `--config-path`: it decides where the config file is and what the path
/// defaults are, both of which the structured parse needs to know. See
/// [`Instance::from_invocation`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Instance {
    /// `None` is the default instance.
    name: Option<String>,
    scope: Scope,
}

/// A rejected instance name, with the rule it broke.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstanceNameError(String);

impl fmt::Display for InstanceNameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "invalid instance name {:?}: an instance name is 1 to 63 characters of a-z, 0-9, \
             '.', '_' and '-', starting with a letter or digit ({})",
            self.0,
            Instance::NAME_RULE
        )
    }
}

impl std::error::Error for InstanceNameError {}

impl Instance {
    /// What a name must match. Lowercase so unit names, directory names and
    /// keychain entries never differ by case; no `/` or leading `.`, so a name
    /// is always one directory under `instances/`.
    pub const NAME_RULE: &'static str = "^[a-z0-9][a-z0-9._-]{0,62}$";

    /// How the default instance is spelled where a name is needed: in
    /// `witm service list`, and as `--instance default`.
    pub const DEFAULT_NAME: &'static str = "default";

    /// The instance called `name`; `default` is the default instance.
    pub fn named(name: &str) -> Result<Self, InstanceNameError> {
        if name == Self::DEFAULT_NAME {
            return Ok(Self::default());
        }
        let mut chars = name.chars();
        let first_ok = chars
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
        let rest_ok = chars
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'));
        if first_ok && rest_ok && name.len() <= 63 {
            Ok(Self {
                name: Some(name.to_string()),
                scope: Scope::default(),
            })
        } else {
            Err(InstanceNameError(name.to_string()))
        }
    }

    /// This instance in `scope`.
    pub fn with_scope(mut self, scope: Scope) -> Self {
        self.scope = scope;
        self
    }

    /// The default instance of the user scope.
    pub fn user() -> Self {
        Self::default().with_scope(Scope::User)
    }

    /// The instance this process was invoked for: `--instance` anywhere on
    /// the command line, else `WITM_INSTANCE`, else the default; in the scope
    /// `--user`/`WITM_USER` select. Read from the raw argv (position-agnostic,
    /// like `--config-path`) because the structured parse's own defaults
    /// depend on it.
    pub fn from_invocation() -> Result<Self, InstanceNameError> {
        let raw = conf::find_parameter("instance", std::env::args_os())
            .or_else(|| std::env::var_os("WITM_INSTANCE"));
        let instance = match raw {
            None => Self::default(),
            Some(raw) => Self::named(&raw.to_string_lossy())?,
        };
        Ok(instance.with_scope(Scope::from_invocation()))
    }

    /// [`Self::from_invocation`] for the parser's path defaults, which cannot
    /// fail: a bad name falls back to the default instance's paths, and the
    /// structured parse then rejects the name itself before any of those paths
    /// is used.
    pub fn current() -> Self {
        Self::from_invocation().unwrap_or_default()
    }

    /// `None` for the default instance.
    pub fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    pub fn is_default(&self) -> bool {
        self.name.is_none()
    }

    pub fn scope(&self) -> Scope {
        self.scope
    }

    /// Whether this is one user's witmproxy rather than the host's.
    pub fn is_user(&self) -> bool {
        self.scope.is_user()
    }

    /// ` --user` when the scope is not the platform's default, so a hint
    /// such as `witm service start --user --instance x` names the same
    /// instance the operator did; empty otherwise.
    pub fn scope_flag(&self) -> &'static str {
        if self.scope != Scope::default() {
            " --user"
        } else {
            ""
        }
    }

    /// Where the named instances of `scope` live: `<app dir>/instances`.
    pub fn instances_dir_for(scope: Scope) -> PathBuf {
        scope.app_dir().join("instances")
    }

    /// Where the named instances of this instance's scope live.
    pub fn instances_dir(&self) -> PathBuf {
        Self::instances_dir_for(self.scope)
    }

    /// The default instance of `scope` and every directory under its
    /// [`Self::instances_dir_for`] whose name is a valid instance name, the
    /// default first and the rest sorted. A directory is an instance; nothing
    /// else registers one.
    pub fn list(scope: Scope) -> Vec<Self> {
        let mut named: Vec<Self> = std::fs::read_dir(Self::instances_dir_for(scope))
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .filter_map(|entry| Self::named(&entry.file_name().to_string_lossy()).ok())
            .filter(|instance| !instance.is_default())
            .map(|instance| instance.with_scope(scope))
            .collect();
        named.sort_by(|a, b| a.name.cmp(&b.name));
        std::iter::once(Self::default().with_scope(scope))
            .chain(named)
            .collect()
    }

    /// The state directory: the scope's app dir (`/var/lib/witmproxy` for
    /// the host's on Linux, `~/.local/state/witmproxy` for a user's there,
    /// `~/.witmproxy` elsewhere) for the default instance, `instances/<name>`
    /// under that for a named one. Holds the config, the database, the CA,
    /// `services.json` and the logs.
    pub fn root(&self) -> PathBuf {
        match &self.name {
            None => self.scope.app_dir(),
            Some(name) => self.instances_dir().join(name),
        }
    }

    /// `<root>/config.toml`, what `--config-path` defaults to.
    pub fn config_file(&self) -> PathBuf {
        self.root().join("config.toml")
    }

    /// `<root>/witmproxy.db` on Linux, `<root>/db.sqlite` elsewhere: what
    /// `--db-path` defaults to.
    pub fn db_file(&self) -> PathBuf {
        self.root().join(DB_FILE_NAME)
    }

    /// `<root>/certs`, what `--cert-dir` defaults to.
    pub fn cert_dir(&self) -> PathBuf {
        self.root().join("certs")
    }

    /// `<root>/services.json`: the addresses the daemon bound, written when
    /// it starts.
    pub fn services_file(&self) -> PathBuf {
        self.root().join("services.json")
    }

    /// Where the daemon's rolling log files go when `--log-dir` is unset:
    /// the root itself.
    pub fn log_dir(&self) -> PathBuf {
        self.root()
    }

    /// `<root>/witmproxy.log`, the un-rotated log file name the service unit
    /// passes as `--log-file`.
    pub fn log_file(&self) -> PathBuf {
        self.root().join("witmproxy.log")
    }

    /// Where `witm auth login` keeps this instance's token. For the host's
    /// witmproxy, `~/.witmproxy/auth.json` for the default instance and
    /// `~/.witmproxy/instances/<name>/auth.json` otherwise: under the home
    /// directory, since it is the operator's credential, not the daemon's
    /// state. For a user's witmproxy, `auth.json` in the instance's root,
    /// which is in that user's home already (and is, off Linux, the same
    /// path as ever).
    pub fn auth_file(&self) -> PathBuf {
        match self.scope {
            Scope::User => self.root().join("auth.json"),
            Scope::System => {
                let base = dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".witmproxy");
                match &self.name {
                    None => base.join("auth.json"),
                    Some(name) => base.join("instances").join(name).join("auth.json"),
                }
            }
        }
    }

    /// The application name the database key is filed under in the OS
    /// keychain (and the key file beside the database is named after):
    /// `witmproxy` for the default instance, `witmproxy@<name>` otherwise.
    /// The keychain entry is keyed by this name alone, so two instances must
    /// not share it. The two scopes may: the host's daemon runs as root and
    /// a user's as that user, and a keychain is per user.
    pub fn keychain_app(&self) -> String {
        match &self.name {
            None => "witmproxy".to_string(),
            Some(name) => format!("witmproxy@{name}"),
        }
    }

    /// The systemd unit name without `.service`: `ez-witmproxy` for the
    /// default instance, `ez-witmproxy@<name>` otherwise (a concrete unit file
    /// with that name, so `systemctl status ez-witmproxy@<name>` reads
    /// naturally).
    pub fn unit_name(&self) -> String {
        match &self.name {
            None => "ez-witmproxy".to_string(),
            Some(name) => format!("ez-witmproxy@{name}"),
        }
    }

    /// The launchd label: `co.ez.witmproxy` for the default instance,
    /// `co.ez.witmproxy.<name>` otherwise.
    pub fn launchd_label(&self) -> String {
        match &self.name {
            None => "co.ez.witmproxy".to_string(),
            Some(name) => format!("co.ez.witmproxy.{name}"),
        }
    }

    /// The label the `service_manager` crate derives this platform's service
    /// name from: on Linux its script name (`<organization>-<application>`)
    /// must be [`Self::unit_name`], elsewhere its qualified name must be
    /// [`Self::launchd_label`].
    pub fn service_label(&self) -> String {
        #[cfg(target_os = "linux")]
        {
            match &self.name {
                None => "co.ez.witmproxy".to_string(),
                Some(name) => format!("co.ez.witmproxy@{name}"),
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            self.launchd_label()
        }
    }

    /// The service file's name in the service manager's directory:
    /// `<unit name>.service` on Linux, `<label>.plist` on macOS.
    pub fn service_file_name(&self) -> String {
        #[cfg(target_os = "linux")]
        {
            format!("{}.service", self.unit_name())
        }
        #[cfg(target_os = "macos")]
        {
            format!("{}.plist", self.launchd_label())
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            self.service_label()
        }
    }
}

impl fmt::Display for Instance {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name.as_deref().unwrap_or(Self::DEFAULT_NAME))
    }
}

impl FromStr for Instance {
    type Err = InstanceNameError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::named(s)
    }
}

/// Utility function to expand $HOME in a PathBuf
pub fn expand_home_in_path(path: &Path) -> Result<PathBuf> {
    let home_dir = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let path_str = path
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("Invalid UTF-8 in path"))?;

    if path_str.contains("$HOME") {
        let expanded = path_str.replace("$HOME", home_dir.to_str().unwrap_or("."));
        Ok(PathBuf::from(expanded))
    } else {
        Ok(path.to_path_buf())
    }
}

// ---------------------------------------------------------------------------
// Config sections
// ---------------------------------------------------------------------------

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct ProxyConfig {
    /// The address the proxy server will bind to (default: 127.0.0.1:0), or
    /// `unix:<absolute path>`: a Unix socket only this user can open, the
    /// proxy's only listener, whose clients the policy names `unix`
    #[arg(long = "proxy-bind-addr", env = "PROXY_BIND_ADDR")]
    pub proxy_bind_addr: Option<String>,

    /// Tenant resolver strategy: ip-mapping, tailscale, or header (default: ip-mapping)
    #[arg(
        long = "tenant-resolver",
        env = "PROXY_TENANT_RESOLVER",
        default_value = "ip-mapping"
    )]
    pub tenant_resolver: crate::proxy::tenant_resolver::TenantResolverKind,

    /// Header name for header-based tenant resolution
    #[arg(long = "tenant-header", env = "PROXY_TENANT_HEADER")]
    pub tenant_header: Option<String>,

    /// Addresses the proxy never connects to on a client's behalf, as a
    /// comma-separated list of CIDRs (`10.0.0.0/8,192.168.0.0/16,::1/128`).
    /// Judged after resolution, on the address about to be dialed: a CONNECT
    /// or request whose host is or resolves only to denied addresses is
    /// refused, and denied addresses among several are skipped. For a proxy
    /// fronting clients that may reach less than it can.
    #[arg(long = "upstream-deny", env = "PROXY_UPSTREAM_DENY")]
    pub upstream_deny: Option<String>,

    /// The instance's egress policy, a TOML file: who may dial what, as
    /// `permit`/`forbid` rules over sources and `host:port` destinations
    /// (see "Policy" in the README). Unset: `policy.toml` in the instance's
    /// root when there is one, else no policy beyond `--upstream-deny`, and
    /// every dial is permitted.
    #[arg(long = "policy-file", env = "PROXY_POLICY_FILE")]
    pub policy_file: Option<PathBuf>,
}

impl ProxyConfig {
    /// Fill an unset `policy_file` with the instance's `policy.toml` when
    /// that file exists, and expand `$HOME`.
    pub fn resolve_paths(&mut self, instance: &Instance) -> Result<()> {
        if self.policy_file.is_none() {
            let default = instance.root().join("policy.toml");
            if default.exists() {
                self.policy_file = Some(default);
            }
        }
        if let Some(ref p) = self.policy_file {
            self.policy_file = Some(expand_home_in_path(p)?);
        }
        Ok(())
    }
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct AuthConfig {
    /// Enable authentication for the management API (default: true).
    /// When false, the management API is served without authentication — allowed,
    /// but only bind it to a trusted interface.
    #[arg(
        parameter,
        long = "auth-enabled",
        env = "AUTH_ENABLED",
        default_value = "true"
    )]
    pub enabled: bool,

    /// External JWKS URL for token verification
    #[arg(long = "auth-jwks-url", env = "AUTH_JWKS_URL")]
    pub jwks_url: Option<String>,

    /// JWT issuer claim
    #[arg(long = "auth-jwt-issuer", env = "AUTH_JWT_ISSUER")]
    pub jwt_issuer: Option<String>,

    /// JWT audience claim
    #[arg(long = "auth-jwt-audience", env = "AUTH_JWT_AUDIENCE")]
    pub jwt_audience: Option<String>,

    /// JWT secret for local token signing. If unset while auth is enabled, a
    /// random secret is generated and persisted to the config file on first
    /// startup. Passing a value on the command line exposes it to shell
    /// history and process listings; pass the bare flag to be prompted
    /// instead.
    #[arg(
        long = "auth-jwt-secret",
        env = "AUTH_JWT_SECRET",
        default_if_missing = ""
    )]
    pub jwt_secret: Option<Secret>,

    /// Default admin email (default: admin@localhost)
    #[arg(
        long = "auth-admin-email",
        env = "AUTH_ADMIN_EMAIL",
        default_value = "admin@localhost"
    )]
    pub admin_email: String,

    /// Default admin password (if unset, a random password is generated on
    /// first startup). Passing a value on the command line exposes it to
    /// shell history and process listings; pass the bare flag to be prompted
    /// instead.
    #[arg(
        long = "auth-admin-password",
        env = "AUTH_ADMIN_PASSWORD",
        default_if_missing = ""
    )]
    pub admin_password: Option<Secret>,
}

impl AuthConfig {
    /// Whether no usable JWT signing secret is set — either absent or the empty
    /// "prompt me" sentinel. Callers generate one in this case, so an empty
    /// sentinel that slipped past [`AppConfig::resolve_secret_prompts`] (e.g.
    /// the non-interactive daemon path) is regenerated rather than used to sign
    /// tokens.
    pub fn jwt_secret_missing(&self) -> bool {
        self.jwt_secret.as_ref().is_none_or(Secret::is_empty)
    }

    /// Whether no usable admin password is set (absent or the empty sentinel).
    pub fn admin_password_missing(&self) -> bool {
        self.admin_password.as_ref().is_none_or(Secret::is_empty)
    }
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct TransparentProxyConfig {
    /// Enable transparent proxy mode (default: false)
    #[arg(
        parameter,
        long = "transparent-enabled",
        env = "TRANSPARENT_ENABLED",
        default_value = "false"
    )]
    pub enabled: bool,

    /// Listen address for transparent proxy (default: 0.0.0.0:8080)
    #[arg(long = "transparent-listen-addr", env = "TRANSPARENT_LISTEN_ADDR")]
    pub listen_addr: Option<String>,

    /// Network interface for iptables rules (default: tailscale0)
    #[arg(long = "transparent-interface", env = "TRANSPARENT_INTERFACE")]
    pub interface: Option<String>,

    /// Automatically configure iptables rules (default: true)
    #[arg(
        parameter,
        long = "transparent-auto-iptables",
        env = "TRANSPARENT_AUTO_IPTABLES",
        default_value = "true"
    )]
    pub auto_iptables: bool,
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct DbConfig {
    /// Path to the SQLite database file. Unset (or empty): the instance's,
    /// `<instance root>/witmproxy.db` on Linux and `<instance root>/db.sqlite`
    /// elsewhere, where the default instance's root is `/var/lib/witmproxy`
    /// or `$HOME/.witmproxy` and a named instance's is `instances/<name>`
    /// under that (see `--instance`). Filled in by `resolve_paths`.
    #[arg(
        long = "db-path",
        env = "DB_PATH",
        default,
        default_help_str = "<instance root>/witmproxy.db on Linux, <instance root>/db.sqlite elsewhere"
    )]
    pub db_path: PathBuf,

    /// The database password used to encrypt the local SQLite database
    /// (SQLCipher). If unset, whichever command opens a new database first
    /// (`witm run`, `witm plugin add`, ...) creates a key where
    /// `--db-key-source` says (the keychain when reachable, else a 0600 key
    /// file beside it), and every later one uses it; an existing database
    /// keeps the key source recorded beside it (`witm db key show`). Passing
    /// a value on the command line exposes it to shell history and process
    /// listings; pass the bare flag to be prompted instead.
    //
    // Optional at parse time so commands that open the database resolve it
    // lazily via `DbConfig::resolve_password` (prompt for the bare-flag
    // sentinel, actionable error when absent).
    #[arg(long = "db-password", env = "DB_PASSWORD", default_if_missing = "")]
    pub db_password: Option<Secret>,

    /// Where a new database's key goes when no password is given: `auto`
    /// (the default) the native keychain if it is reachable (it accepts a
    /// write and reads it back within 2 s; on Linux the Secret Service on
    /// the session bus), else a 0600 key file beside the database;
    /// `keychain` (an error when not reachable); `file`. Decided once, by
    /// whichever command creates the database, and recorded beside it; an
    /// existing database always follows its record (`witm db key move`
    /// changes it).
    #[arg(long = "db-key-source", env = "DB_KEY_SOURCE")]
    pub db_key_source: Option<String>,
}

/// `--db-key-source`: where a new database's key goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySourceChoice {
    Auto,
    Keychain,
    File,
}

impl KeySourceChoice {
    /// Parse the option's value (unset: `auto`).
    pub fn parse(value: Option<&str>) -> Result<Self> {
        match value.map(str::trim) {
            None | Some("" | "auto") => Ok(Self::Auto),
            Some("keychain") => Ok(Self::Keychain),
            Some("file") => Ok(Self::File),
            Some(other) => {
                anyhow::bail!("--db-key-source {other}: not one of auto, keychain, file")
            }
        }
    }
}

impl DbConfig {
    /// Resolve the database password: an explicit non-empty value is used
    /// as-is; the empty "prompt me" sentinel (a bare `--db-password`) prompts
    /// — hidden on a TTY, one line from stdin otherwise; an absent value is
    /// an actionable error naming every way to supply it.
    ///
    /// The keychain entry is keyed by the instance (`witmproxy` for the
    /// default, `witmproxy@<name>` otherwise), never shared between two.
    pub fn resolve_password(&self, instance: &Instance) -> Result<Secret> {
        match &self.db_password {
            Some(secret) if !secret.is_empty() => Ok(secret.clone()),
            Some(_) => crate::util::secret::prompt("Database password"),
            // Nothing supplied: the source this database's marker records,
            // or, for a new database, the one `--db-key-source` chooses
            // (see `resolve_key`).
            None => {
                let dir = self
                    .db_path
                    .parent()
                    .map(std::path::Path::to_path_buf)
                    .unwrap_or_else(|| std::path::PathBuf::from("."));
                // The first command on a fresh install makes the data
                // directory: owner-only, as `witm run` makes it, whichever
                // command that is. A directory that exists is left as it is.
                if !dir.exists() {
                    crate::util::fs_secure::create_dir_secure(&dir)
                        .context("create the database's directory")?;
                }
                let choice = KeySourceChoice::parse(self.db_key_source.as_deref())
                    .context("read --db-key-source")?;
                let key = resolve_key(&dir, &self.db_path, &instance.keychain_app(), choice)
                    .context("resolve the database's key")?;
                Ok(Secret::from(key.expose()))
            }
        }
    }
}

/// The key sources of the database `app` keeps in `dir`: its keychain item,
/// its key file. The marker beside the database names one of them.
pub(crate) fn key_sources(dir: &std::path::Path, app: &str) -> Vec<ezdb::KeySource> {
    vec![
        ezdb::KeySource::Keychain {
            service: app.to_string(),
            account: "database".to_string(),
        },
        ezdb::KeySource::File(dir.join(format!("{app}.key"))),
    ]
}

/// The warning for a `--db-key-source` given on a database whose marker
/// records another source (critique A 12): the record decides; moving the
/// key is `witm db key move`.
pub(crate) fn choice_ignored(choice: KeySourceChoice, recorded: &str) -> Option<String> {
    let asked = match choice {
        KeySourceChoice::Auto => return None,
        KeySourceChoice::Keychain => "keychain",
        KeySourceChoice::File => "file",
    };
    (asked != recorded).then(|| {
        format!(
            "--db-key-source {asked} is ignored: this database's key is recorded as held by the \
             {recorded}, and an existing database follows its record. To move the key: \
             `witm db key move --to {asked}`"
        )
    })
}

/// The marker beside the database that records its key's source.
pub(crate) fn key_marker(dir: &std::path::Path, app: &str) -> std::path::PathBuf {
    dir.join(format!("{app}.key-source"))
}

/// The one decision about a database's key when no password is given
/// (`docs/agent-2026-11-13/install.md`, "Mission 8: the database key"),
/// shared by every command that opens the database, so `witm run` and
/// `witm plugin add` cannot disagree: taken under the marker's `flock`,
/// the marker written before the database is first opened.
///
/// - The marker exists: its source, alone, never created in. A recorded
///   keychain this process cannot reach is the one error that says whose
///   keychain holds the key and how to move it.
/// - No marker, the database there (from before markers): as mission 7, a
///   key a source already holds, recorded; none created.
/// - Neither: `choice` decides. `auto`: the keychain if
///   [`ezdb::probe_keychain`] says it is reachable, else the key file;
///   `keychain`: the keychain, or an error naming `--db-key-source file`;
///   `file`: the key file. Said once at info, with why.
pub(crate) fn resolve_key(
    dir: &std::path::Path,
    db_path: &std::path::Path,
    app: &str,
    choice: KeySourceChoice,
) -> Result<ezdb::Key> {
    let marker = key_marker(dir, app);
    let sources = key_sources(dir, app);
    let key_file = dir.join(format!("{app}.key"));
    let ways_out = "Set the DB_PASSWORD environment variable, pass --db-password <value>,\n  \
                    or pass a bare --db-password to be prompted.";
    let resolved = ezdb::resolve_or_create(&marker, db_path, &sources, || {
        let keychain = ezdb::KeySource::Keychain {
            service: app.to_string(),
            account: "database".to_string(),
        };
        let file = ezdb::KeySource::File(key_file.clone());
        match choice {
            KeySourceChoice::File => Ok((
                file,
                format!(
                    "a key file at {}: chosen with --db-key-source file",
                    key_file.display()
                ),
            )),
            KeySourceChoice::Keychain => match ezdb::probe_keychain(app) {
                Ok(()) => Ok((
                    keychain,
                    "the keychain: chosen with --db-key-source keychain".into(),
                )),
                Err(why) => Err(ezdb::KeyError::Exhausted(format!(
                    "  - --db-key-source keychain: the keychain is not reachable: {why}. Use \
                     --db-key-source file for a key file beside the database"
                ))),
            },
            KeySourceChoice::Auto => match ezdb::probe_keychain(app) {
                Ok(()) => Ok((keychain, "the keychain: reachable".into())),
                Err(why) => Ok((file, format!("a key file at {}: {why}", key_file.display()))),
            },
        }
    });
    let recorded = std::fs::read_to_string(&marker)
        .map(|m| m.trim().to_string())
        .unwrap_or_default();
    let resolved = match resolved {
        Ok(resolved) => resolved,
        // Rule 4: the key is in a keychain this process cannot reach (a
        // service started at boot, a shell with no session): one error, no
        // second key, nothing touched.
        // A marker that is empty or names no source: it says so, and what
        // it may hold; never advises a password, which would be a new key
        // for a database already encrypted with one (critique A 11).
        Err(e @ ezdb::KeyError::UnknownRecordedSource { .. }) => {
            anyhow::bail!("the database's key cannot be found: {e}")
        }
        Err(e) if recorded == "keychain" => {
            let why = ezdb::probe_keychain(app).err();
            match why {
                Some(why) => anyhow::bail!(
                    "the database at {}'s key is in the keychain of the session that created it \
                     (as {marker} records), and this process cannot reach a keychain: {why}. \
                     Nothing was created or changed. In a desktop session of this user, run \
                     `witm db key move --to file` (add the same --instance or --user) to keep \
                     the key in a 0600 file beside the database instead; then this start works \
                     without a keychain.",
                    db_path.display(),
                    marker = marker.display()
                ),
                None => anyhow::bail!(
                    "no database password was given and the recorded key source fails:\n{e}\n  \
                     {ways_out}"
                ),
            }
        }
        // A database with no marker and no key anywhere: none is made, a
        // fresh key could never open it (mission 7, critique 3).
        Err(_) if !marker.exists() && db_path.exists() => anyhow::bail!(
            "the database at {} exists but no password was provided, and nothing records where \
             its key is (no {app}.key-source beside it, no key in the keychain or the key \
             file).\n  {ways_out}",
            db_path.display()
        ),
        Err(e) => anyhow::bail!(
            "no database password was given and no key source is available:\n{e}\n  {ways_out}"
        ),
    };
    match &resolved.created {
        Some(why) => tracing::info!("the database's key: {why}"),
        None => tracing::debug!(source = resolved.label, "the database's key"),
    }
    if resolved.created.is_none()
        && let Some(warning) = choice_ignored(choice, resolved.label)
    {
        tracing::warn!("{warning}");
    }
    Ok(resolved.key)
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct TlsConfig {
    /// Size of generated TLS keys in bits (default: 2048)
    #[arg(long = "key-size", env = "TLS_KEY_SIZE", default_value = "2048")]
    pub key_size: u32,

    /// Size of the minted certificate cache (default: 1024)
    #[arg(long = "cache-size", env = "TLS_CACHE_SIZE", default_value = "1024")]
    pub cache_size: usize,

    /// Directory where root certificates are stored. Unset (or empty): the
    /// instance's, `<instance root>/certs`, where the default instance's root
    /// is `/var/lib/witmproxy` on Linux or `$HOME/.witmproxy` elsewhere and a
    /// named instance's is `instances/<name>` under that (see `--instance`).
    /// Filled in by `resolve_paths`.
    #[arg(
        long = "cert-dir",
        env = "TLS_CERT_DIR",
        default,
        default_help_str = "<instance root>/certs"
    )]
    pub cert_dir: PathBuf,
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct PluginConfig {
    /// Enable or disable the plugin system (default: true)
    #[arg(
        parameter,
        long = "plugins-enabled",
        env = "PLUGINS_ENABLED",
        default_value = "true"
    )]
    pub enabled: bool,

    /// How witmproxy reaches icanhaz, which decides at install time which of
    /// the capabilities a plugin wants it gets (the human sees each one at
    /// the tray, may narrow its scope, and witmproxy enforces the result)
    /// and holds plugin settings. `auto` (or unset): the user's daemon (the
    /// tray, `icanhazd`) at `<icanhaz home>/icanhazd.sock` if it is there and
    /// trusted, or if this data directory bound to it before (then whether
    /// or not it runs now); else a child, if one ran here before or an
    /// `icanhazd` is found; else none, said once. Chosen at start, logged
    /// with the reason. `off`: no daemon, every wanted capability granted as
    /// proposed. `child`: an `icanhazd` this process starts and stops. `unix:<path>` or `ws://host:port`: a
    /// daemon someone else runs (the tray app, `icanhazd`), by its socket
    /// or on loopback; witmproxy registers there once (consent at the
    /// tray) and pins the identity the daemon answers. `iroh:<node id>`:
    /// a daemon on another machine (needs the `remote` build feature); the
    /// node id is the pin. To ask the daemon an instance uses anything:
    /// `witm icanhaz grants list` (any `icanhaz` command).
    #[arg(long = "plugins-icanhaz", env = "PLUGINS_ICANHAZ")]
    pub icanhaz: Option<String>,

    /// With `--plugin-dir`: whoever can write the directory installs and
    /// updates plugins with whatever they ask, so at start witmproxy warns
    /// when the directory, its symlink target or a plugin file in it is not
    /// owned by the user it runs as, or is writable by group or others.
    /// `true`: it also removes group and other write itself where it owns
    /// the path (and says so); where it does not, it warns. Never a refusal
    /// to start. Unix only.
    #[arg(
        parameter,
        long = "plugin-dir-restrict",
        env = "PLUGIN_DIR_RESTRICT",
        default_value = "false"
    )]
    pub plugin_dir_restrict: bool,

    /// auto, child: the child's data directory (its store, components
    /// and jail). Unset: `<instance root>/icanhaz`. ws://, unix:: where the
    /// daemon keeps its data, for its identity file.
    #[arg(long = "plugins-icanhaz-dir", env = "PLUGINS_ICANHAZ_DIR")]
    pub icanhaz_dir: Option<PathBuf>,

    /// auto, child: the daemon binary. Unset: `icanhazd` beside `witm`, else on
    /// `PATH`.
    #[arg(long = "plugins-icanhaz-bin", env = "PLUGINS_ICANHAZ_BIN")]
    pub icanhaz_bin: Option<PathBuf>,

    /// auto, child: a TCP port where other clients (the `icanhaz`
    /// command line) reach the daemon; loopback only. Unset: none (a child
    /// is reached over the Unix socket `<dir>/icanhazd.sock`, which the
    /// command line takes as `--daemon unix:<path>`).
    #[arg(long = "plugins-icanhaz-bind", env = "PLUGINS_ICANHAZ_BIND")]
    pub icanhaz_bind: Option<String>,

    /// auto, child: how a child decides. `auto` (unset): approve what
    /// witmproxy's installed plugins ask for, `inference` and the annotator
    /// included (the install is the consent), and the operator's
    /// configuration on a child's own socket; refuse every other request.
    /// `surface`: ask a human on a loopback approval page. `deny`: refuse.
    #[arg(long = "plugins-icanhaz-consent", env = "PLUGINS_ICANHAZ_CONSENT")]
    pub icanhaz_consent: Option<String>,

    /// auto, ws://, unix:: trust the daemon at that address as this identity (its
    /// base64url public key, which `icanhaz identity` prints where it runs),
    /// replacing any identity recorded for it. Without it, witmproxy trusts
    /// the identity it recorded once a daemon proved it, else the identity
    /// file of a local daemon (`identity.pub` in `--plugins-icanhaz-dir`, the
    /// `unix:` socket's directory, or `~/.icanhaz`), else refuses to start.
    #[arg(long = "plugins-icanhaz-pin", env = "PLUGINS_ICANHAZ_PIN")]
    pub icanhaz_pin: Option<String>,

    /// iroh:: the address witmproxy's iroh endpoint binds (`<ip>:<port>`:
    /// an interface, or a fixed port for a firewall rule). Unset: any.
    #[arg(long = "plugins-icanhaz-iroh-bind", env = "PLUGINS_ICANHAZ_IROH_BIND")]
    pub icanhaz_iroh_bind: Option<String>,

    /// auto, child, ws://, unix:: how many seconds witmproxy's copy of
    /// its plugins' grants is trusted after icanhaz last answered. The
    /// default, 0, trusts it for as long as the daemon is away, so a filter
    /// keeps working through an outage; a positive lease fails closed
    /// instead: past it, plugins' daemon-held capabilities admit nothing and
    /// their event capabilities do not match until icanhaz answers again.
    #[arg(long = "plugins-icanhaz-lease", env = "PLUGINS_ICANHAZ_LEASE")]
    pub icanhaz_lease: Option<u64>,

    /// auto, child, ws://, unix:: the most milliseconds one call a plugin
    /// makes on a capability icanhaz serves (`inference`, `annotator`) may
    /// take, a whole streamed completion included (default: 60000). Past it
    /// the call is `unreachable`; the plugin's own event timeout usually
    /// ends it first.
    #[arg(
        long = "plugins-inference-timeout-ms",
        env = "PLUGINS_INFERENCE_TIMEOUT_MS"
    )]
    pub inference_timeout_ms: Option<u64>,

    /// Plugin execution timeout in milliseconds (default: 10000). Set to 0 for no timeout.
    ///
    /// It bounds the plugin's own time: its `handle` for any event (and a
    /// timer's leftover work). A content plugin's body relay after `handle`
    /// returned goes at the upstream's pace instead: it is cut when no body
    /// chunk has moved for this long, and after ten minutes in any case.
    #[arg(
        long = "timeout-ms",
        env = "PLUGINS_TIMEOUT_MS",
        default_value = "10000"
    )]
    pub timeout_ms: u64,

    /// Maximum memory per plugin in MB (default: 1024). Set to 0 for unlimited.
    #[arg(
        long = "max-memory-mb",
        env = "PLUGINS_MAX_MEMORY_MB",
        default_value = "1024"
    )]
    pub max_memory_mb: u64,

    /// WASM fuel limit per plugin execution (default: 0 = unlimited).
    ///
    /// `--timeout-ms` is the DoS control: it is enforced by epoch interruption,
    /// which preempts even a guest that never yields. Fuel bounds an abstract
    /// instruction count instead of wall clock; the previous default of
    /// 1,000,000 could not parse a 400 KB HTML page, so it broke content
    /// rewriting on real pages while adding nothing the timeout did not cover.
    #[arg(long = "max-fuel", env = "PLUGINS_MAX_FUEL", default_value = "0")]
    pub max_fuel: u64,

    /// Maximum table elements a plugin may allocate (default: 100000). Set to 0
    /// for unlimited. Table growth is host allocation that `max_memory_mb`,
    /// which caps guest linear memory, does not bound.
    #[arg(
        long = "max-table-elements",
        env = "PLUGINS_MAX_TABLE_ELEMENTS",
        default_value = "100000"
    )]
    pub max_table_elements: u64,

    /// Maximum concurrent WASM instances per plugin store (default: 64). Set to
    /// 0 for unlimited.
    #[arg(
        long = "max-instances",
        env = "PLUGINS_MAX_INSTANCES",
        default_value = "64"
    )]
    pub max_instances: u64,

    /// Maximum bytes a plugin may retain in host-side local storage
    /// (default: 8388608 = 8 MiB). Set to 0 for unlimited.
    ///
    /// This is HOST memory, not guest memory, so it is not covered by
    /// `max_memory_mb`; without a cap a plugin can grow the daemon's resident
    /// set without bound.
    #[arg(
        long = "max-local-storage-bytes",
        env = "PLUGINS_MAX_LOCAL_STORAGE_BYTES",
        default_value = "8388608"
    )]
    pub max_local_storage_bytes: u64,

    /// Maximum distinct keys a plugin may retain in local storage
    /// (default: 4096). Set to 0 for unlimited.
    #[arg(
        long = "max-local-storage-keys",
        env = "PLUGINS_MAX_LOCAL_STORAGE_KEYS",
        default_value = "4096"
    )]
    pub max_local_storage_keys: u64,

    /// Maximum bytes a plugin may write to the log per event
    /// (default: 65536 = 64 KiB). Set to 0 for unlimited.
    #[arg(
        long = "max-log-bytes-per-event",
        env = "PLUGINS_MAX_LOG_BYTES_PER_EVENT",
        default_value = "65536"
    )]
    pub max_log_bytes_per_event: u64,

    /// Maximum log messages a plugin may emit per event (default: 256). Set to
    /// 0 for unlimited.
    #[arg(
        long = "max-log-messages-per-event",
        env = "PLUGINS_MAX_LOG_MESSAGES_PER_EVENT",
        default_value = "256"
    )]
    pub max_log_messages_per_event: u64,

    /// Maximum bytes a plugin may write into a replacement body
    /// (default: 134217728 = 128 MiB). Set to 0 for unlimited.
    ///
    /// Bounds the amplification available from `content.set-body`: without it a
    /// plugin can answer a small request with an unbounded response stream.
    #[arg(
        long = "max-response-body-bytes",
        env = "PLUGINS_MAX_RESPONSE_BODY_BYTES",
        default_value = "134217728"
    )]
    pub max_response_body_bytes: u64,

    /// The most host memory one fail-open plugin's recording of one event
    /// may hold, so the event can be rebuilt if the plugin fails
    /// (default: 16777216 = 16 MiB; 0 = unbounded). Only fail-open plugins
    /// record, and only what they read. Past it the plugin runs on, and a
    /// failure then refuses the request. A plugin may override it
    /// (`witm plugin recovery <id> --buffer-bytes`).
    #[arg(
        long = "plugin-recovery-buffer-bytes",
        aliases = ["max-event-recovery-buffer-bytes"],
        env = "PLUGINS_RECOVERY_BUFFER_BYTES",
        env_aliases = ["PLUGINS_MAX_EVENT_RECOVERY_BUFFER_BYTES"],
        default_value = "16777216"
    )]
    pub max_event_recovery_buffer_bytes: u64,

    /// The most host memory all recordings together may hold
    /// (default: 268435456 = 256 MiB; 0 = unbounded). A recording that
    /// cannot grow within it becomes unrecoverable, as one past its own
    /// cap does.
    #[arg(
        long = "plugin-recovery-total-bytes",
        env = "PLUGINS_RECOVERY_TOTAL_BYTES",
        default_value = "268435456"
    )]
    pub recovery_total_bytes: u64,

    /// What happens when a plugin fails (cannot start, traps, runs out of
    /// time or a limit, returns an error, or its scope cannot be
    /// evaluated), for plugins with no policy of their own:
    /// `fail-closed` (default) refuses the request with a 502;
    /// `fail-open` goes on with the event as the plugin received it.
    ///
    /// `fail-open` costs host memory only for body bytes a plugin actually
    /// read, bounded by `--plugin-recovery-buffer-bytes`. It restores the
    /// event, not side effects the plugin already performed. A plugin
    /// that blocks by returning an error stops blocking under it.
    #[arg(
        long = "plugin-recovery",
        env = "PLUGINS_RECOVERY",
        default_value = "fail-closed"
    )]
    pub recovery: String,

    /// Which plugins have a breaker, which after repeated failures on one
    /// host applies their outcome without running them there:
    /// `fail-open-only` (default: a tripped fail-open plugin is skipped
    /// there), `all` (a tripped fail-closed plugin refuses there without
    /// running), `off`. Keyed (tenant, plugin, host); only the site's own
    /// or the user's requests (`Sec-Fetch-Site: same-origin`, `none`, or
    /// none at all) count, one at a time. In memory: a restart closes them.
    #[arg(
        long = "plugin-breaker",
        env = "PLUGINS_BREAKER",
        default_value = "fail-open-only"
    )]
    pub breaker: String,

    /// Which requests may count against a plugin for its breaker:
    /// `headerless-too` (default: the site's own or the user's,
    /// `Sec-Fetch-Site: same-origin` or `none`, and a request with no such
    /// header, a client that is not a browser or an older browser) or
    /// `same-origin-only` (not a request with no header: for users of older
    /// browsers, whose cross-site navigations then look like their own).
    #[arg(
        long = "plugin-breaker-count",
        env = "PLUGINS_BREAKER_COUNT",
        default_value = "headerless-too"
    )]
    pub breaker_count: String,

    /// Counted failures within the window that trip a breaker (default: 5;
    /// at least 1).
    #[arg(
        long = "plugin-breaker-failures",
        env = "PLUGINS_BREAKER_FAILURES",
        default_value = "5"
    )]
    pub breaker_failures: u64,

    /// The window a breaker counts failures in, in seconds (default: 120;
    /// at least 1).
    #[arg(
        long = "plugin-breaker-window-secs",
        env = "PLUGINS_BREAKER_WINDOW_SECS",
        default_value = "120"
    )]
    pub breaker_window_secs: u64,

    /// How long a tripped breaker stays open before one request probes the
    /// plugin again, in seconds, or `manual` (until `witm plugin breaker
    /// reset`) (default: 600).
    #[arg(
        long = "plugin-breaker-cooldown-secs",
        env = "PLUGINS_BREAKER_COOLDOWN_SECS",
        default_value = "600"
    )]
    pub breaker_cooldown_secs: String,
}

impl PluginConfig {
    /// `--plugin-breaker-count`: whether a request with no `Sec-Fetch-Site`
    /// counts. Refuses a word it does not know.
    pub fn breaker_counts_headerless(&self) -> anyhow::Result<bool> {
        match self.breaker_count.as_str() {
            "headerless-too" => Ok(true),
            "same-origin-only" => Ok(false),
            other => anyhow::bail!(
                "--plugin-breaker-count is `headerless-too` or `same-origin-only`, not `{other}`"
            ),
        }
    }

    /// The global baseline limits. Per-plugin overrides stored in the database
    /// are resolved against this; see `crate::plugins::limits`. Refuses a
    /// breaker number of zero and a breaker mode it does not know.
    pub fn resolved_limits(&self) -> anyhow::Result<crate::plugins::limits::ResolvedLimits> {
        use crate::plugins::limits::{BreakerMode, Cooldown};
        use crate::plugins::limits::{MAX_BREAKER_FAILURES, MAX_BREAKER_SECS};
        if !(1..=MAX_BREAKER_FAILURES).contains(&self.breaker_failures) {
            anyhow::bail!("--plugin-breaker-failures must be 1 to {MAX_BREAKER_FAILURES}");
        }
        if !(1..=MAX_BREAKER_SECS).contains(&self.breaker_window_secs) {
            anyhow::bail!("--plugin-breaker-window-secs must be 1 to {MAX_BREAKER_SECS}");
        }
        let breaker = BreakerMode::parse(&self.breaker).ok_or_else(|| {
            anyhow::anyhow!(
                "--plugin-breaker is `fail-open-only`, `all` or `off`, not `{}`",
                self.breaker
            )
        })?;
        let breaker_cooldown = Cooldown::parse(&self.breaker_cooldown_secs)
            .map_err(|e| anyhow::anyhow!("--plugin-breaker-cooldown-secs: {e}"))?;
        Ok(crate::plugins::limits::ResolvedLimits {
            max_fuel: self.max_fuel,
            max_memory_mb: self.max_memory_mb,
            timeout_ms: self.timeout_ms,
            max_table_elements: self.max_table_elements,
            max_instances: self.max_instances,
            max_local_storage_bytes: self.max_local_storage_bytes,
            max_local_storage_keys: self.max_local_storage_keys,
            max_log_bytes_per_event: self.max_log_bytes_per_event,
            max_log_messages_per_event: self.max_log_messages_per_event,
            max_response_body_bytes: self.max_response_body_bytes,
            max_event_recovery_buffer_bytes: self.max_event_recovery_buffer_bytes,
            // An unrecognised value is refused: read as fail-closed it hid
            // a typo of `fail-open` the operator meant.
            recovery: match self.recovery.as_str() {
                "fail-open" => crate::plugins::limits::RecoveryPolicy::FailOpen,
                "fail-closed" => crate::plugins::limits::RecoveryPolicy::FailClosed,
                other => anyhow::bail!(
                    "--plugin-recovery is `fail-closed` or `fail-open`, not `{other}`"
                ),
            },
            breaker,
            breaker_failures: self.breaker_failures,
            breaker_window_secs: self.breaker_window_secs,
            breaker_cooldown,
        })
    }
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct WebConfig {
    /// The address the web frontend will bind to (default: 127.0.0.1:0)
    #[arg(long = "web-bind-addr", env = "WEB_BIND_ADDR")]
    pub web_bind_addr: Option<String>,

    /// Path to a TLS certificate file (PEM) for the web server.
    /// When set (along with web_tls_key_path), the web server uses this
    /// certificate instead of auto-generating one from the proxy CA.
    /// Useful with `tailscale cert` which produces `<hostname>.crt` / `.key` files.
    #[arg(long = "web-tls-cert-path", env = "WEB_TLS_CERT_PATH")]
    pub web_tls_cert_path: Option<PathBuf>,

    /// Path to a TLS private key file (PEM) for the web server.
    /// Must be set together with web_tls_cert_path.
    #[arg(long = "web-tls-key-path", env = "WEB_TLS_KEY_PATH")]
    pub web_tls_key_path: Option<PathBuf>,
}

#[derive(Conf, Clone, Deserialize, Serialize, Debug)]
#[conf(serde)]
pub struct UpdateConfig {
    /// Enable automatic updates in daemon mode (default: true)
    #[arg(
        parameter,
        long = "auto-update",
        env = "UPDATE_AUTO_UPDATE",
        default_value = "true"
    )]
    pub auto_update: bool,

    /// Seconds between auto-update checks in daemon mode (default: 21600 = 6 hours)
    #[arg(
        long = "check-interval-seconds",
        env = "UPDATE_CHECK_INTERVAL_SECONDS",
        default_value = "21600"
    )]
    pub check_interval_seconds: u64,

    /// Show update warnings in interactive CLI mode (default: true)
    #[arg(
        parameter,
        long = "cli-update-warning",
        env = "UPDATE_CLI_UPDATE_WARNING",
        default_value = "true"
    )]
    pub cli_update_warning: bool,

    /// Prefer prebuilt GitHub release binaries over cargo install (default: true)
    #[arg(
        parameter,
        long = "prefer-prebuilt",
        env = "UPDATE_PREFER_PREBUILT",
        default_value = "true"
    )]
    pub prefer_prebuilt: bool,
}

#[derive(Conf, Clone, Deserialize, Serialize, Debug)]
#[conf(serde)]
pub struct LogConfig {
    /// Log level filter (default: info). Use "debug" or "trace" for more output.
    #[arg(long = "log-level", env = "LOG_LEVEL", default_value = "info")]
    pub log_level: String,

    /// Directory where log files are written in daemon mode.
    /// Defaults to the instance's root (/var/lib/witmproxy on Linux,
    /// ~/.witmproxy otherwise; `instances/<name>` under that for a named instance).
    #[arg(long = "log-dir", env = "LOG_DIR")]
    pub log_dir: Option<PathBuf>,

    /// Log rotation policy: "daily", "hourly", or "never" (default: daily)
    #[arg(long = "rotation", env = "LOG_ROTATION", default_value = "daily")]
    pub rotation: String,

    /// Maximum number of rotated log files to retain (default: 7).
    /// Older files are deleted automatically. Only applies when rotation is not "never".
    #[arg(long = "max-files", env = "LOG_MAX_FILES", default_value = "7")]
    pub max_files: usize,
}

#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct TelemetryConfig {
    /// Enable OpenTelemetry export (default: false). Only effective when compiled with the `otel` feature.
    #[arg(
        parameter,
        long = "otel-enabled",
        env = "OTEL_ENABLED",
        default_value = "false"
    )]
    pub enabled: bool,

    /// OTLP endpoint for traces, metrics, and logs (default: http://localhost:4317)
    #[arg(
        long = "otel-endpoint",
        env = "OTEL_EXPORTER_OTLP_ENDPOINT",
        default_value = "http://localhost:4317"
    )]
    pub endpoint: String,

    /// Enable trace export (default: true when telemetry is enabled)
    #[arg(
        parameter,
        long = "otel-traces",
        env = "OTEL_TRACES_ENABLED",
        default_value = "true"
    )]
    pub traces_enabled: bool,

    /// Enable metrics export (default: true when telemetry is enabled)
    #[arg(
        parameter,
        long = "otel-metrics",
        env = "OTEL_METRICS_ENABLED",
        default_value = "true"
    )]
    pub metrics_enabled: bool,

    /// Enable log export (default: true when telemetry is enabled)
    #[arg(
        parameter,
        long = "otel-logs",
        env = "OTEL_LOGS_ENABLED",
        default_value = "true"
    )]
    pub logs_enabled: bool,

    /// Enable system resource metrics (CPU, memory, disk, network) (default: true)
    #[arg(
        parameter,
        long = "otel-resource-metrics",
        env = "OTEL_RESOURCE_METRICS_ENABLED",
        default_value = "true"
    )]
    pub resource_metrics_enabled: bool,

    /// System resource metrics collection interval in seconds (default: 15)
    #[arg(
        long = "otel-resource-metrics-interval",
        env = "OTEL_RESOURCE_METRICS_INTERVAL_SECS",
        default_value = "15"
    )]
    pub resource_metrics_interval_secs: u64,
}

// Manual `Default`s matching the parse-time `default_value`s above, so
// commands whose config scope omits these sections (and code building a
// partial `AppConfig`) see the same defaults as a `conf` parse.
impl Default for UpdateConfig {
    fn default() -> Self {
        Self {
            auto_update: true,
            check_interval_seconds: 21600,
            cli_update_warning: true,
            prefer_prebuilt: true,
        }
    }
}

impl Default for LogConfig {
    fn default() -> Self {
        Self {
            log_level: "info".to_string(),
            log_dir: None,
            rotation: "daily".to_string(),
            max_files: 7,
        }
    }
}

impl TlsConfig {
    /// Fill an unset (empty) `cert_dir` with the instance's and expand `$HOME`.
    pub fn resolve_paths(&mut self, instance: &Instance) -> Result<()> {
        if self.cert_dir.as_os_str().is_empty() {
            self.cert_dir = instance.cert_dir();
        }
        self.cert_dir = expand_home_in_path(&self.cert_dir)?;
        Ok(())
    }
}

impl DbConfig {
    /// Fill an unset (empty) `db_path` with the instance's and expand `$HOME`.
    pub fn resolve_paths(&mut self, instance: &Instance) -> Result<()> {
        if self.db_path.as_os_str().is_empty() {
            self.db_path = instance.db_file();
        }
        self.db_path = expand_home_in_path(&self.db_path)?;
        Ok(())
    }
}

impl LogConfig {
    pub fn resolve_paths(&mut self) -> Result<()> {
        if let Some(ref p) = self.log_dir {
            self.log_dir = Some(expand_home_in_path(p)?);
        }
        Ok(())
    }
}

impl WebConfig {
    pub fn resolve_paths(&mut self) -> Result<()> {
        if let Some(ref p) = self.web_tls_cert_path {
            self.web_tls_cert_path = Some(expand_home_in_path(p)?);
        }
        if let Some(ref p) = self.web_tls_key_path {
            self.web_tls_key_path = Some(expand_home_in_path(p)?);
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Full application config (used by the proxy-running / install commands)
// ---------------------------------------------------------------------------

/// The complete application configuration. Flattens every section, so it
/// contains [`DbConfig`] and therefore requires `DB_PASSWORD`. Used by the
/// commands that actually run the proxy (`run`, `serve`, `start`) and by
/// `service install` (which persists it to `config.toml`).
#[derive(Conf, Clone, Deserialize, Serialize, Default, Debug)]
#[conf(serde)]
pub struct AppConfig {
    #[arg(flatten)]
    #[serde(default)]
    pub proxy: ProxyConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub db: DbConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub tls: TlsConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub plugins: PluginConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub web: WebConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub auth: AuthConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub transparent: TransparentProxyConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub update: UpdateConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub log: LogConfig,

    #[arg(flatten)]
    #[serde(default)]
    pub telemetry: TelemetryConfig,
}

/// The on-disk shape of `config.toml`: everything nested under a single
/// `[config]` table. This matches what the `conf` parse reads — every
/// config-bearing subcommand variant is `#[conf(serde(rename = "config"))]`,
/// so they all read the same `[config]` section (full or scoped).
#[derive(Deserialize)]
struct ConfigFile {
    #[serde(default)]
    config: AppConfig,
}

/// `over`'s keys written into `base`, tables merged key by key.
fn merge_toml(base: &mut toml::Table, over: toml::Table) {
    for (key, value) in over {
        match (base.get_mut(&key), value) {
            (Some(toml::Value::Table(base)), toml::Value::Table(over)) => merge_toml(base, over),
            (_, value) => {
                base.insert(key, value);
            }
        }
    }
}

#[derive(Serialize)]
struct ConfigFileRef<'a> {
    config: &'a AppConfig,
}

/// Write `secret` as `config.auth.jwt_secret` into the file at `path`, which
/// need not exist, and leave its other settings as they are.
///
/// TODO: comments in the file are lost, as with [`AppConfig::save`].
pub fn save_jwt_secret(path: &Path, secret: &Secret) -> Result<()> {
    let mut file: toml::Table = match std::fs::read_to_string(path) {
        Ok(text) => toml::from_str(&text).context("parse the configuration file")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => toml::Table::new(),
        Err(e) => return Err(e).context("read the configuration file"),
    };
    let table = |entries: [(&str, toml::Value); 1]| {
        entries
            .into_iter()
            .map(|(key, value)| (key.to_string(), value))
            .collect::<toml::Table>()
    };
    let auth = table([("jwt_secret", secret.expose().into())]);
    let config = table([("auth", auth.into())]);
    merge_toml(&mut file, table([("config", config.into())]));
    let text = toml::to_string_pretty(&file).context("write the configuration as TOML")?;
    crate::util::fs_secure::write_secret(path, text)
}

impl AppConfig {
    /// Load configuration directly from a TOML file (no CLI/env layering).
    /// Best-effort helper for early startup reads; prefer the layered
    /// [`conf`] parse in [`crate::cli`] for the authoritative config.
    pub fn load<P: AsRef<Path>>(path: P) -> Result<Self> {
        let content = std::fs::read_to_string(path)?;
        let file: ConfigFile = toml::from_str(&content)?;
        Ok(file.config)
    }

    /// The values a run refuses, found before anything is written (final
    /// pass, 1): `--plugins-icanhaz` and the plugins' limits and recovery
    /// policy. Each failure carries its key in the config file.
    fn refused_value(&self) -> std::result::Result<(), (String, anyhow::Error)> {
        crate::plugins::icanhaz_daemon::Mode::parse(self.plugins.icanhaz.as_deref())
            .map_err(|e| ("icanhaz".to_string(), e))?;
        self.plugins.resolved_limits().map_err(|e| {
            // Each of these errors names its flag first (`--plugin-<key>`,
            // `--plugins-<key>`), whose key in `[config.plugins]` is the
            // rest in snake case.
            let text = format!("{e}");
            let key = text
                .split_whitespace()
                .find_map(|word| {
                    word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                        .strip_prefix("--plugin-")
                        .or_else(|| word.strip_prefix("--plugins-"))
                        .map(|flag| flag.trim_end_matches(':').replace('-', "_"))
                })
                .unwrap_or_else(|| "the limits and recovery keys".to_string());
            (key, e)
        })?;
        Ok(())
    }

    /// Refuse a configuration `witm run` (or `start`, `serve`, `service
    /// install`) would refuse later, before any command saves it to
    /// `config_file`: a refused run writes nothing. When the value comes
    /// from `config_file` itself (a file saved by an older `witm run`, which
    /// saved before checking), the error names the key to remove there.
    pub fn validate(&self, config_file: &Path) -> Result<()> {
        let Err((_, err)) = self.refused_value() else {
            return Ok(());
        };
        // The file alone, over the defaults (a file names only some keys).
        let in_file = std::fs::read_to_string(config_file)
            .ok()
            .and_then(|text| text.parse::<toml::Table>().ok())
            .and_then(|file| {
                let mut merged = toml::Table::try_from(ConfigFileRef {
                    config: &AppConfig::default(),
                })
                .ok()?;
                merge_toml(&mut merged, file);
                toml::Value::Table(merged).try_into::<ConfigFile>().ok()
            })
            .and_then(|file| file.config.refused_value().err());
        // One message: `main` prints the outermost context alone.
        match in_file {
            Some((key, _)) => Err(anyhow::anyhow!(
                "{err:#}\n  {} holds this value (saved there by an older `witm run`): remove \
                 `{key}` from its `[config.plugins]`, or override it with the flag",
                config_file.display()
            )),
            None => Err(err),
        }
    }

    /// Serialize the effective configuration to a TOML file (under `[config]`,
    /// see `ConfigFile`).
    ///
    /// The file may contain secrets (`db_password`, `jwt_secret`,
    /// `admin_password`); callers are responsible for restricting its
    /// permissions (see `crate::util::fs_secure`).
    pub fn save<P: AsRef<Path>>(&self, path: P) -> Result<()> {
        let content = toml::to_string_pretty(&ConfigFileRef { config: self })?;
        crate::util::fs_secure::write_secret(path, content)?;
        Ok(())
    }

    /// Fill the paths left unset with the instance's and expand every `$HOME`
    /// placeholder. Called once during initialization, so the rest of the
    /// program sees concrete paths.
    pub fn with_resolved_paths(mut self, instance: &Instance) -> Result<Self> {
        self.db.resolve_paths(instance)?;
        self.tls.resolve_paths(instance)?;
        self.log.resolve_paths()?;
        self.web.resolve_paths()?;
        self.proxy.resolve_paths(instance)?;
        Ok(self)
    }

    /// Resolve any "prompt me" secret sentinels (a bare `--db-password`,
    /// `--auth-jwt-secret`, or `--auth-admin-password`) by prompting, in that
    /// fixed order. The full-config commands call this once, up front, so
    /// prompted values flow into everything downstream — including
    /// `service install`, which persists them to the config file.
    pub fn resolve_secret_prompts(mut self) -> Result<Self> {
        use crate::util::secret::prompt;
        if self.db.db_password.as_ref().is_some_and(Secret::is_empty) {
            self.db.db_password = Some(prompt("Database password")?);
        }
        if self.auth.jwt_secret.as_ref().is_some_and(Secret::is_empty) {
            self.auth.jwt_secret = Some(prompt("JWT signing secret")?);
        }
        if self
            .auth
            .admin_password
            .as_ref()
            .is_some_and(Secret::is_empty)
        {
            self.auth.admin_password = Some(prompt("Admin password")?);
        }
        Ok(self)
    }
}

// ---------------------------------------------------------------------------
// Scoped config subsets (per-subcommand)
// ---------------------------------------------------------------------------
//
// Commands that don't run the proxy flatten one of these instead of the full
// `AppConfig`, so their `--help` documents only the options they actually use.
// They read the same `[config]` file section as the full config; the
// `allow_unknown_fields` attribute lets them ignore the `[config.*]` tables
// they don't declare.

/// Config subset for commands that only need the certificate directory
/// (`ca`, `proxy`, `openapi`); the instance's root comes from `--instance`.
#[derive(Conf, Clone, Debug, Default)]
#[conf(serde(allow_unknown_fields))]
pub struct TlsScopedConfig {
    #[arg(flatten)]
    pub tls: TlsConfig,
}

impl TlsScopedConfig {
    pub fn with_resolved_paths(mut self, instance: &Instance) -> Result<Self> {
        self.tls.resolve_paths(instance)?;
        Ok(self)
    }
}

/// Config subset for service-control commands that never open the database
/// (`stop`, `status`, `logs`): the app dir (via tls) and the log dir.
#[derive(Conf, Clone, Debug, Default)]
#[conf(serde(allow_unknown_fields))]
pub struct ServiceScopedConfig {
    #[arg(flatten)]
    pub tls: TlsConfig,

    #[arg(flatten)]
    pub log: LogConfig,
}

impl ServiceScopedConfig {
    pub fn with_resolved_paths(mut self, instance: &Instance) -> Result<Self> {
        self.tls.resolve_paths(instance)?;
        self.log.resolve_paths()?;
        Ok(self)
    }
}

/// Config subset for `plugin` commands: the plugin database plus the app/cert
/// directory.
#[derive(Conf, Clone, Debug, Default)]
#[conf(serde(allow_unknown_fields))]
pub struct PluginScopedConfig {
    #[arg(flatten)]
    pub db: DbConfig,

    #[arg(flatten)]
    pub tls: TlsConfig,

    /// How witmproxy reaches icanhaz, which decides at install time which of
    /// the capabilities a plugin wants it gets (the human sees each one at
    /// the tray, may narrow its scope, and witmproxy enforces the result)
    /// and holds plugin settings. `auto` (or unset): the user's daemon (the
    /// tray, `icanhazd`) at `<icanhaz home>/icanhazd.sock` if it is there and
    /// trusted, or if this data directory bound to it before (then whether
    /// or not it runs now); else a child, if one ran here before or an
    /// `icanhazd` is found; else none, said once. Chosen at start, logged
    /// with the reason. `off`: no daemon, every wanted capability granted as
    /// proposed. `child`: an `icanhazd` this process starts and stops. `unix:<path>` or `ws://host:port`: a
    /// daemon someone else runs (the tray app, `icanhazd`), by its socket
    /// or on loopback; witmproxy registers there once (consent at the
    /// tray) and pins the identity the daemon answers. `iroh:<node id>`:
    /// a daemon on another machine (needs the `remote` build feature); the
    /// node id is the pin. To ask the daemon an instance uses anything:
    /// `witm icanhaz grants list` (any `icanhaz` command).
    #[arg(long = "plugins-icanhaz", env = "PLUGINS_ICANHAZ")]
    pub icanhaz: Option<String>,

    /// auto, child: the child's data directory (its store, components
    /// and jail). Unset: `<instance root>/icanhaz`. ws://, unix:: where the
    /// daemon keeps its data, for its identity file.
    #[arg(long = "plugins-icanhaz-dir", env = "PLUGINS_ICANHAZ_DIR")]
    pub icanhaz_dir: Option<PathBuf>,

    /// auto, child: the daemon binary. Unset: `icanhazd` beside `witm`, else on
    /// `PATH`.
    #[arg(long = "plugins-icanhaz-bin", env = "PLUGINS_ICANHAZ_BIN")]
    pub icanhaz_bin: Option<PathBuf>,

    /// auto, child: a TCP port where other clients (the `icanhaz`
    /// command line) reach the daemon; loopback only. Unset: none (a child
    /// is reached over the Unix socket `<dir>/icanhazd.sock`, which the
    /// command line takes as `--daemon unix:<path>`).
    #[arg(long = "plugins-icanhaz-bind", env = "PLUGINS_ICANHAZ_BIND")]
    pub icanhaz_bind: Option<String>,

    /// auto, child: how a child decides. `auto` (unset): approve what
    /// witmproxy's installed plugins ask for, `inference` and the annotator
    /// included (the install is the consent), and the operator's
    /// configuration on a child's own socket; refuse every other request.
    /// `surface`: ask a human on a loopback approval page. `deny`: refuse.
    #[arg(long = "plugins-icanhaz-consent", env = "PLUGINS_ICANHAZ_CONSENT")]
    pub icanhaz_consent: Option<String>,

    /// auto, ws://, unix:: trust the daemon at that address as this identity (its
    /// base64url public key, which `icanhaz identity` prints where it runs),
    /// replacing any identity recorded for it. Without it, witmproxy trusts
    /// the identity it recorded once a daemon proved it, else the identity
    /// file of a local daemon (`identity.pub` in `--plugins-icanhaz-dir`, the
    /// `unix:` socket's directory, or `~/.icanhaz`), else refuses to start.
    #[arg(long = "plugins-icanhaz-pin", env = "PLUGINS_ICANHAZ_PIN")]
    pub icanhaz_pin: Option<String>,

    /// iroh:: the address witmproxy's iroh endpoint binds (`<ip>:<port>`:
    /// an interface, or a fixed port for a firewall rule). Unset: any.
    #[arg(long = "plugins-icanhaz-iroh-bind", env = "PLUGINS_ICANHAZ_IROH_BIND")]
    pub icanhaz_iroh_bind: Option<String>,

    /// auto, child, ws://, unix:: how many seconds witmproxy's copy of
    /// its plugins' grants is trusted after icanhaz last answered. The
    /// default, 0, trusts it for as long as the daemon is away, so a filter
    /// keeps working through an outage; a positive lease fails closed
    /// instead: past it, plugins' daemon-held capabilities admit nothing and
    /// their event capabilities do not match until icanhaz answers again.
    #[arg(long = "plugins-icanhaz-lease", env = "PLUGINS_ICANHAZ_LEASE")]
    pub icanhaz_lease: Option<u64>,

    /// auto, child, ws://, unix:: the most milliseconds one call a plugin
    /// makes on a capability icanhaz serves (`inference`, `annotator`) may
    /// take, a whole streamed completion included (default: 60000). Past it
    /// the call is `unreachable`; the plugin's own event timeout usually
    /// ends it first.
    #[arg(
        long = "plugins-inference-timeout-ms",
        env = "PLUGINS_INFERENCE_TIMEOUT_MS"
    )]
    pub inference_timeout_ms: Option<u64>,
}

impl PluginScopedConfig {
    pub fn with_resolved_paths(mut self, instance: &Instance) -> Result<Self> {
        self.db.resolve_paths(instance)?;
        self.tls.resolve_paths(instance)?;
        Ok(self)
    }

    /// The icanhaz settings, as `plugins::icanhaz` reads them.
    pub fn icanhaz(&self) -> IcanhazOptions {
        IcanhazOptions {
            mode: icanhaz_mode(self.icanhaz.as_deref()),
            dir: self.icanhaz_dir.clone(),
            bin: self.icanhaz_bin.clone(),
            bind: self.icanhaz_bind.clone(),
            consent: self.icanhaz_consent.clone(),
            pin: self.icanhaz_pin.clone(),
            iroh_bind: self.icanhaz_iroh_bind.clone(),
            lease: self.icanhaz_lease,
            inference_timeout_ms: self.inference_timeout_ms,
        }
    }
}

/// `--plugins-icanhaz` as configured. Unset is `auto` for `witm`, but `off`
/// in witmproxy's own tests: whatever config a test builds, no test starts
/// looking at the developer's own icanhaz home or starts a child it did not
/// ask for. Tests of `auto` name it, and a temporary home.
fn icanhaz_mode(configured: Option<&str>) -> Option<String> {
    match configured {
        Some(mode) => Some(mode.to_string()),
        None if cfg!(test) => Some("off".to_string()),
        None => None,
    }
}

/// How witmproxy reaches icanhaz, as configured (`--plugins-icanhaz*`), the
/// same whether a command took them from [`PluginConfig`] or
/// [`PluginScopedConfig`]. Interpreted by `plugins::icanhaz`.
#[derive(Clone, Debug, Default)]
pub struct IcanhazOptions {
    /// `--plugins-icanhaz`: `auto`, `off`, `child`, a `ws://` URL, a `unix:` socket
    /// or an `iroh:` locator.
    pub mode: Option<String>,
    /// `--plugins-icanhaz-dir`: an owned daemon's data directory.
    pub dir: Option<PathBuf>,
    /// `--plugins-icanhaz-bin`: the `icanhazd` a child runs.
    pub bin: Option<PathBuf>,
    /// `--plugins-icanhaz-bind`: an owned daemon's loopback listener.
    pub bind: Option<String>,
    /// `--plugins-icanhaz-consent`: how an owned daemon decides.
    pub consent: Option<String>,
    /// `--plugins-icanhaz-pin`: the identity to trust for a daemon somebody
    /// else runs.
    pub pin: Option<String>,
    /// `--plugins-icanhaz-iroh-bind`: where witmproxy's iroh endpoint binds.
    pub iroh_bind: Option<String>,
    /// `--plugins-icanhaz-lease`: seconds the mirror is trusted after the
    /// daemon last answered; unset or `0` for as long as it is away.
    pub lease: Option<u64>,
    /// `--plugins-inference-timeout-ms`: the bound on one call a plugin
    /// makes on a capability icanhaz serves; unset for 60 000.
    pub inference_timeout_ms: Option<u64>,
}

impl PluginConfig {
    /// The icanhaz settings, as `plugins::icanhaz` reads them.
    pub fn icanhaz(&self) -> IcanhazOptions {
        IcanhazOptions {
            mode: icanhaz_mode(self.icanhaz.as_deref()),
            dir: self.icanhaz_dir.clone(),
            bin: self.icanhaz_bin.clone(),
            bind: self.icanhaz_bind.clone(),
            consent: self.icanhaz_consent.clone(),
            pin: self.icanhaz_pin.clone(),
            iroh_bind: self.icanhaz_iroh_bind.clone(),
            lease: self.icanhaz_lease,
            inference_timeout_ms: self.inference_timeout_ms,
        }
    }
}

/// Config subset for the `update` command.
#[derive(Conf, Clone, Debug, Default)]
#[conf(serde(allow_unknown_fields))]
pub struct UpdateScopedConfig {
    #[arg(flatten)]
    pub update: UpdateConfig,
}

// Handlers receive the individual section structs above (e.g. `TlsConfig`,
// `DbConfig`, `UpdateConfig`) or one of the scoped subsets — the
// "appropriately scoped object" for each command — rather than the whole
// `AppConfig`. See `crate::cli`.

#[cfg(test)]
#[path = "db_key_tests.rs"]
pub(crate) mod db_key_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// `--plugin-recovery` takes its two words and refuses the rest (a typo
    /// of `fail-open` used to mean fail-closed, silently); the breaker's
    /// numbers are bounded.
    #[test]
    fn the_recovery_flags_are_validated() {
        let good = PluginConfig {
            recovery: "fail-open".into(),
            breaker: "fail-open-only".into(),
            breaker_failures: 5,
            breaker_window_secs: 120,
            breaker_cooldown_secs: "600".into(),
            ..Default::default()
        };
        assert!(good.resolved_limits().is_ok());
        for bad in [
            PluginConfig {
                recovery: "fail-opne".into(),
                ..good.clone()
            },
            PluginConfig {
                breaker_failures: 1_001,
                ..good.clone()
            },
            PluginConfig {
                breaker_window_secs: 0,
                ..good.clone()
            },
            PluginConfig {
                breaker_cooldown_secs: "86401".into(),
                ..good.clone()
            },
        ] {
            assert!(bad.resolved_limits().is_err(), "{bad:?}");
        }
    }

    fn db_in(dir: &std::path::Path) -> DbConfig {
        DbConfig {
            db_path: dir.join("witmproxy.db"),
            db_password: None,
            db_key_source: None,
        }
    }

    /// A fresh directory with no keychain reachable (this machine has no
    /// session bus): the key file and a marker naming it.
    #[test]
    fn a_fresh_database_gets_its_key_in_the_key_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let instance = Instance::named("key-plan-test").expect("a name");
        let key = db_in(dir.path())
            .resolve_password(&instance)
            .expect("a key is made");
        let app = instance.keychain_app();
        let file =
            std::fs::read_to_string(dir.path().join(format!("{app}.key"))).expect("the file");
        assert_eq!(file.trim(), key.expose());
        assert_eq!(
            std::fs::read_to_string(dir.path().join(format!("{app}.key-source")))
                .expect("the marker"),
            "file\n"
        );
    }

    /// A database that exists with nothing recording its key: the old
    /// error, and no key made that would be pinned to it wrongly (3).
    #[test]
    fn an_existing_database_with_no_known_key_gets_no_new_one() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("witmproxy.db"), b"SQLite format 3\0").expect("a db");
        let instance = Instance::named("key-plan-test").expect("a name");
        let err = db_in(dir.path())
            .resolve_password(&instance)
            .expect_err("refused");
        assert!(
            format!("{err:#}").contains("exists but no password was provided"),
            "{err:#}"
        );
        let app = instance.keychain_app();
        assert!(
            !dir.path().join(format!("{app}.key")).exists(),
            "no key file"
        );
        assert!(
            !dir.path().join(format!("{app}.key-source")).exists(),
            "no marker"
        );
    }

    /// The empty "prompt me" sentinel (a bare secret flag) must count as
    /// missing, so it's regenerated/prompted rather than used as a real
    /// secret. Guards the daemon path where prompting isn't possible.
    #[test]
    fn empty_secret_sentinel_counts_as_missing() {
        let mut auth = AuthConfig {
            enabled: true,
            ..Default::default()
        };
        assert!(auth.jwt_secret_missing(), "absent → missing");
        assert!(auth.admin_password_missing(), "absent → missing");

        auth.jwt_secret = Some(Secret::from(""));
        auth.admin_password = Some(Secret::from(""));
        assert!(auth.jwt_secret_missing(), "empty sentinel → missing");
        assert!(auth.admin_password_missing(), "empty sentinel → missing");

        auth.jwt_secret = Some(Secret::from("real"));
        auth.admin_password = Some(Secret::from("real"));
        assert!(!auth.jwt_secret_missing(), "real value → present");
        assert!(!auth.admin_password_missing(), "real value → present");
    }

    /// `resolve_secret_prompts` leaves absent and real values untouched (only
    /// the empty sentinel prompts, which needs a TTY and isn't exercised here).
    #[test]
    fn resolve_secret_prompts_passes_through_non_sentinels() {
        let config = AppConfig {
            db: DbConfig {
                db_password: Some(Secret::from("real-db")),
                ..Default::default()
            },
            auth: AuthConfig {
                jwt_secret: None,
                admin_password: Some(Secret::from("real-admin")),
                ..Default::default()
            },
            ..Default::default()
        };
        let resolved = config.resolve_secret_prompts().unwrap();
        assert_eq!(
            resolved.db.db_password.as_ref().map(Secret::expose),
            Some("real-db")
        );
        assert!(resolved.auth.jwt_secret.is_none());
        assert_eq!(
            resolved.auth.admin_password.as_ref().map(Secret::expose),
            Some("real-admin")
        );
    }

    /// `save` writes the config nested under `[config]` — the same section
    /// every config-bearing subcommand reads via `conf` — and `load` unwraps
    /// it back.
    #[test]
    fn config_file_round_trips_under_config_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");

        let mut config = AppConfig::default();
        config.db.db_password = Some(Secret::from("round-trip"));
        config.tls.cert_dir = PathBuf::from("/tmp/rt/certs");
        config.save(&path).unwrap();

        let content = std::fs::read_to_string(&path).unwrap();
        assert!(
            content.contains("[config.db]"),
            "expected [config.*] tables, got:\n{content}"
        );

        let loaded = AppConfig::load(&path).unwrap();
        assert_eq!(
            loaded.db.db_password.as_ref().map(Secret::expose),
            Some("round-trip")
        );
        assert_eq!(loaded.tls.cert_dir, PathBuf::from("/tmp/rt/certs"));
    }

    // ----- instances -----

    #[test]
    fn instance_names_that_match_the_rule_are_accepted() {
        for name in [
            "a",
            "0",
            "agent-1",
            "agent_1",
            "agent.1",
            "a-b.c_d",
            "x".repeat(63).as_str(),
        ] {
            let instance = Instance::named(name).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(instance.name(), Some(name));
            assert!(!instance.is_default());
            assert_eq!(instance.to_string(), name);
            assert_eq!(name.parse::<Instance>().unwrap(), instance);
        }
    }

    #[test]
    fn instance_names_that_break_the_rule_are_refused_with_the_rule() {
        for name in [
            "",
            "Agent",
            "-agent",
            ".agent",
            "_agent",
            "agent 1",
            "agent/1",
            "agent@1",
            "ägent",
            "x".repeat(64).as_str(),
        ] {
            let err = Instance::named(name).expect_err(name);
            let msg = err.to_string();
            assert!(msg.contains(&format!("{name:?}")), "{msg}");
            assert!(msg.contains(Instance::NAME_RULE), "{msg}");
            assert!(name.parse::<Instance>().is_err());
        }
    }

    /// `default` is how the default instance is spelled, not a name a
    /// second instance can take.
    #[test]
    fn default_is_the_default_instance_not_a_name() {
        let instance = Instance::named("default").unwrap();
        assert!(instance.is_default());
        assert_eq!(instance, Instance::default());
        assert_eq!(instance.to_string(), "default");
        assert_eq!(Instance::default().name(), None);
    }

    /// The default instance's layout is byte-for-byte what every install had
    /// before instances existed, so nothing moves under an existing daemon.
    #[cfg(target_os = "linux")]
    #[test]
    fn default_instance_layout_is_the_historical_one_on_linux() {
        let d = Instance::default();
        assert_eq!(d.root(), PathBuf::from("/var/lib/witmproxy"));
        assert_eq!(
            d.config_file(),
            PathBuf::from("/var/lib/witmproxy/config.toml")
        );
        assert_eq!(
            d.db_file(),
            PathBuf::from("/var/lib/witmproxy/witmproxy.db")
        );
        assert_eq!(d.cert_dir(), PathBuf::from("/var/lib/witmproxy/certs"));
        assert_eq!(
            d.services_file(),
            PathBuf::from("/var/lib/witmproxy/services.json")
        );
        assert_eq!(d.log_dir(), PathBuf::from("/var/lib/witmproxy"));
        assert_eq!(
            d.log_file(),
            PathBuf::from("/var/lib/witmproxy/witmproxy.log")
        );
        assert_eq!(d.keychain_app(), "witmproxy");
        assert_eq!(d.unit_name(), "ez-witmproxy");
        assert_eq!(d.service_file_name(), "ez-witmproxy.service");
        assert_eq!(d.service_label(), "co.ez.witmproxy");
        assert_eq!(d.launchd_label(), "co.ez.witmproxy");
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        assert_eq!(d.auth_file(), home.join(".witmproxy/auth.json"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn named_instance_layout_on_linux() {
        let i = Instance::named("agent-1").unwrap();
        let root = PathBuf::from("/var/lib/witmproxy/instances/agent-1");
        assert_eq!(
            Instance::instances_dir_for(Scope::System),
            PathBuf::from("/var/lib/witmproxy/instances")
        );
        assert_eq!(i.root(), root);
        assert_eq!(i.config_file(), root.join("config.toml"));
        assert_eq!(i.db_file(), root.join("witmproxy.db"));
        assert_eq!(i.cert_dir(), root.join("certs"));
        assert_eq!(i.services_file(), root.join("services.json"));
        assert_eq!(i.log_dir(), root);
        assert_eq!(i.log_file(), root.join("witmproxy.log"));
        assert_eq!(i.keychain_app(), "witmproxy@agent-1");
        assert_eq!(i.unit_name(), "ez-witmproxy@agent-1");
        assert_eq!(i.service_file_name(), "ez-witmproxy@agent-1.service");
        assert_eq!(i.service_label(), "co.ez.witmproxy@agent-1");
        assert_eq!(i.launchd_label(), "co.ez.witmproxy.agent-1");
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        assert_eq!(
            i.auth_file(),
            home.join(".witmproxy/instances/agent-1/auth.json")
        );
    }

    /// A user's witmproxy on Linux lives in that user's state directory, its
    /// login beside it, and nothing it names coincides with the host's.
    #[cfg(target_os = "linux")]
    #[test]
    fn user_scope_layout_on_linux() {
        let state = std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".local/state")
            })
            .join("witmproxy");
        let d = Instance::user();
        assert!(d.is_default() && d.is_user());
        assert_eq!(d.root(), state);
        assert_eq!(d.config_file(), state.join("config.toml"));
        assert_eq!(d.auth_file(), state.join("auth.json"));
        assert_eq!(d.unit_name(), "ez-witmproxy");
        assert_eq!(d.scope_flag(), " --user");
        assert_eq!(Instance::default().scope_flag(), "");

        let i = Instance::named("agent-1").unwrap().with_scope(Scope::User);
        let root = state.join("instances/agent-1");
        assert_eq!(
            Instance::instances_dir_for(Scope::User),
            state.join("instances")
        );
        assert_eq!(i.root(), root);
        assert_eq!(i.auth_file(), root.join("auth.json"));
        assert_eq!(i.unit_name(), "ez-witmproxy@agent-1");
        assert_ne!(i, Instance::named("agent-1").unwrap());
        assert_ne!(i.root(), Instance::named("agent-1").unwrap().root());
        assert_ne!(
            i.auth_file(),
            Instance::named("agent-1").unwrap().auth_file()
        );
    }

    #[test]
    fn a_scope_is_part_of_the_name_an_invocation_means() {
        assert_eq!(
            Instance::named("default").unwrap().scope(),
            Scope::default()
        );
        assert!(Instance::user().is_user());
        assert!(
            Instance::named("a")
                .unwrap()
                .with_scope(Scope::User)
                .is_user()
        );
        assert_eq!(
            Instance::user().with_scope(Scope::default()),
            Instance::default()
        );
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn instance_layout_off_linux_lives_under_the_home_directory() {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let base = home.join(".witmproxy");
        let d = Instance::default();
        assert_eq!(d.root(), base);
        assert_eq!(d.config_file(), base.join("config.toml"));
        assert_eq!(d.db_file(), base.join("db.sqlite"));
        assert_eq!(d.cert_dir(), base.join("certs"));
        assert_eq!(d.auth_file(), base.join("auth.json"));
        assert_eq!(d.launchd_label(), "co.ez.witmproxy");
        assert_eq!(d.service_label(), "co.ez.witmproxy");

        let i = Instance::named("agent-1").unwrap();
        let root = base.join("instances").join("agent-1");
        assert_eq!(i.root(), root);
        assert_eq!(i.db_file(), root.join("db.sqlite"));
        assert_eq!(i.cert_dir(), root.join("certs"));
        assert_eq!(i.auth_file(), root.join("auth.json"));
        assert_eq!(i.launchd_label(), "co.ez.witmproxy.agent-1");
        assert_eq!(i.service_label(), "co.ez.witmproxy.agent-1");
        #[cfg(target_os = "macos")]
        assert_eq!(i.service_file_name(), "co.ez.witmproxy.agent-1.plist");
    }

    /// A dotted name stays one unit: the service-manager label still derives
    /// this platform's service name for it.
    #[test]
    fn dotted_instance_names_keep_their_unit_and_label() {
        let i = Instance::named("agent.1").unwrap();
        assert_eq!(i.unit_name(), "ez-witmproxy@agent.1");
        assert_eq!(i.launchd_label(), "co.ez.witmproxy.agent.1");
        assert_eq!(i.root().file_name().unwrap(), "agent.1");
    }

    /// Unset paths resolve to the instance's; set ones are left alone (with
    /// `$HOME` expanded). This is what keeps `--instance` and an explicit
    /// `--db-path`/`--cert-dir` composable.
    #[test]
    fn unset_paths_resolve_to_the_instances() {
        let i = Instance::named("agent-1").unwrap();
        let resolved = AppConfig::default().with_resolved_paths(&i).unwrap();
        assert_eq!(resolved.db.db_path, i.db_file());
        assert_eq!(resolved.tls.cert_dir, i.cert_dir());
        assert_eq!(resolved.log.log_dir, None, "log_dir stays unset until used");

        let mut explicit = AppConfig::default();
        explicit.db.db_path = PathBuf::from("/elsewhere/db");
        explicit.tls.cert_dir = PathBuf::from("$HOME/certs");
        let resolved = explicit.with_resolved_paths(&i).unwrap();
        assert_eq!(resolved.db.db_path, PathBuf::from("/elsewhere/db"));
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        assert_eq!(resolved.tls.cert_dir, home.join("certs"));

        let scoped = TlsScopedConfig::default().with_resolved_paths(&i).unwrap();
        assert_eq!(scoped.tls.cert_dir, i.cert_dir());
        let scoped = PluginScopedConfig::default()
            .with_resolved_paths(&i)
            .unwrap();
        assert_eq!(scoped.db.db_path, i.db_file());
        let scoped = ServiceScopedConfig::default()
            .with_resolved_paths(&i)
            .unwrap();
        assert_eq!(scoped.tls.cert_dir, i.cert_dir());
    }

    /// Parsed without `--db-path`/`--cert-dir`, the config carries the unset
    /// sentinel, so whichever instance the command names decides the paths —
    /// and the default instance decides today's.
    #[test]
    fn parsed_defaults_follow_the_instance() {
        let parsed = AppConfig::try_parse_from::<&str, &str, &str>(vec!["witm"], vec![]).unwrap();
        assert!(parsed.db.db_path.as_os_str().is_empty());
        assert!(parsed.tls.cert_dir.as_os_str().is_empty());

        let as_default = parsed
            .clone()
            .with_resolved_paths(&Instance::default())
            .unwrap();
        assert_eq!(as_default.db.db_path, Instance::default().db_file());
        assert_eq!(as_default.tls.cert_dir, Instance::default().cert_dir());
        #[cfg(target_os = "linux")]
        {
            assert_eq!(
                as_default.db.db_path,
                PathBuf::from("/var/lib/witmproxy/witmproxy.db")
            );
            assert_eq!(
                as_default.tls.cert_dir,
                PathBuf::from("/var/lib/witmproxy/certs")
            );
        }

        let named = Instance::named("agent-1").unwrap();
        let as_named = parsed.with_resolved_paths(&named).unwrap();
        assert_eq!(as_named.db.db_path, named.db_file());
        assert_eq!(as_named.tls.cert_dir, named.cert_dir());

        let explicit = AppConfig::try_parse_from::<&str, &str, &str>(
            vec!["witm", "--db-path", "/x/db", "--cert-dir", "/x/certs"],
            vec![],
        )
        .unwrap()
        .with_resolved_paths(&named)
        .unwrap();
        assert_eq!(explicit.db.db_path, PathBuf::from("/x/db"));
        assert_eq!(explicit.tls.cert_dir, PathBuf::from("/x/certs"));
    }

    /// `list` is the default instance plus the directories under
    /// `instances/`; a stray file or an invalid name there is not an instance.
    /// Exercised through `named` and `root` since the real directory is the
    /// host's.
    #[test]
    fn listing_starts_with_the_default_instance() {
        for scope in [Scope::System, Scope::User] {
            let listed = Instance::list(scope);
            assert_eq!(listed.first(), Some(&Instance::default().with_scope(scope)));
            assert!(listed.iter().skip(1).all(|i| !i.is_default()));
            assert!(listed.iter().all(|i| i.scope() == scope));
            assert!(
                listed
                    .iter()
                    .skip(1)
                    .all(|i| i.root().starts_with(Instance::instances_dir_for(scope)))
            );
        }
    }
}
