// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz`: the command line for authoring capabilities.
//!
//!   icanhaz capability inspect <wasm>            validate + print the world
//!   icanhaz capability add <wasm>                store it in the daemon by hash
//!   icanhaz capability list | get <hash> -o f    the store
//!   icanhaz capability compose a.wasm b.wasm -o  wac: later components' imports
//!                                                from earlier ones' exports
//!   icanhaz capability new <name> --export I     a novel capability scaffold
//!   icanhaz capability wrap <interface>          a wrapping scaffold
//!   icanhaz annotate --url U --title T [--field k=v]… [--text …]
//!   icanhaz annotate --items items.jsonl [--stored] | --rubric
//!                                                label content under the rubric
//!   icanhaz identity [--dir <data dir>]          the daemon's public key, to pin
//!   icanhaz grants list [--holder N] [--subject S] [--json]
//!   icanhaz grants show|revoke <grant>           the daemon's live grants, by
//!   icanhaz grants narrow <grant> '<clause>' [--check]   handle (never the token)
//!   icanhaz applications list [--json]           registered applications
//!   icanhaz applications remote <name> on|off    the iroh opt-in
//!
//! Every command that talks to a daemon takes `--daemon` (`$ICANHAZ_WS`):
//! `ws://host:port` for its WebSocket port, or `unix:/path` for the Unix
//! domain socket of a daemon another program started for itself (an application's
//! `child` mode: `unix:<its data directory>/icanhazd.sock`).

use std::path::PathBuf;

use anyhow::{bail, Context as _};
use clap::{Parser, Subcommand};

use icanhaz_host::components::{self, client as components_client};
use icanhaz_host::configuration_serve::bindings::icanhaz::nocap::configuration_editor as editor_client;
use icanhaz_host::scaffold::{self, WorldSpec};

#[derive(Parser)]
#[command(
    name = "icanhaz",
    about = "icanhaz: capabilities, from the command line"
)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Author, validate, store and compose capability components.
    Capability {
        #[command(subcommand)]
        cmd: Capability,
    },
    /// Label content under the rubric (the shipped annotate capability):
    /// asks the daemon for an inference grant and an annotate grant lent
    /// it, annotates, prints one JSON line per outcome, revokes both.
    Annotate(AnnotateArgs),
    /// Call a function an application serves through the daemon, with its
    /// arguments and result in WAVE: `icanhaz call notes
    /// example:notes/store@0.1.0 get '"shopping"'`. The types are the
    /// application's own declaration, read from the daemon as the operator;
    /// the call asks for a grant like any caller (consent decides) and gives
    /// it back. Exits 2 on a refusal, 3 on a deadline.
    Call(CallArgs),
    /// The daemon's live grants, as the tray's Grants tab shows them: list
    /// them with what they have spent, narrow one, revoke one. The
    /// operator's only: over the daemon's Unix socket, as this user.
    Grants {
        #[command(subcommand)]
        cmd: GrantsCmd,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (anything else is refused).
        #[arg(long, env = "ICANHAZ_WS", global = true)]
        daemon: Option<String>,
    },
    /// The applications registered at the daemon, and whether
    /// each may bind from another machine. The operator's only.
    Applications {
        #[command(subcommand)]
        cmd: ApplicationsCmd,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (anything else is refused).
        #[arg(long, env = "ICANHAZ_WS", global = true)]
        daemon: Option<String>,
    },
    /// Print the daemon's identity (its public key), read from the
    /// `identity.pub` it writes in its data directory: what an application
    /// (an application) pins to trust it. Read from the file,
    /// never asked of a socket, which anyone could be answering.
    Identity {
        /// The daemon's data directory (default: the user's, `~/.icanhaz`,
        /// or `$ICANHAZ_DATA_DIR`).
        #[arg(long)]
        dir: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum GrantsCmd {
    /// Every live grant, grouped by holder and, under an application, by
    /// subject (the plugin): its handle, kind, scope, spend, issue time and
    /// the grant it was narrowed from.
    List {
        /// Only grants this holder holds: an application's name, or the
        /// holder as listed (`a local program`, an origin).
        #[arg(long)]
        holder: Option<String>,
        /// Only grants held for this subject, as the listing shows it
        /// (`ezco/noshorts@<publisher>`, no leading `@`).
        #[arg(long)]
        subject: Option<String>,
        /// One JSON object a line, the same fields (never a token).
        #[arg(long)]
        json: bool,
    },
    /// One grant, by its handle (or a unique prefix of four digits or more).
    Show {
        grant: String,
        #[arg(long)]
        json: bool,
    },
    /// Narrow a grant in place by one CEL clause: its scope becomes the old
    /// one AND the clause (never wider), its spend carries on. The clause
    /// goes to `allow`, or to `when` for a grant its application scopes (an
    /// event grant), as the tray does it.
    Narrow {
        grant: String,
        clause: String,
        /// Print what the scope would become; change nothing.
        #[arg(long)]
        check: bool,
    },
    /// Revoke a grant and everything narrowed from it; its application
    /// hears of it on its change feed.
    Revoke { grant: String },
}

#[derive(Subcommand)]
enum ApplicationsCmd {
    /// Name, key fingerprint, when registered, connected or not, how many
    /// grants, and whether it may bind from another machine.
    List {
        #[arg(long)]
        json: bool,
    },
    /// Allow (`on`) or forbid (`off`) an application to bind over iroh,
    /// from another machine (the tray's switch).
    Remote {
        name: String,
        #[arg(value_parser = ["on", "off"])]
        setting: String,
    },
}

#[derive(clap::Args)]
struct CallArgs {
    /// The application, by its registered name.
    application: String,
    /// The interface (`ns:pkg/iface@x.y.z`; the version may be left out
    /// when the application serves one).
    interface: String,
    /// The function.
    function: String,
    /// The arguments after the grant, one WAVE value each, in order:
    /// `'"text"'`, `42`, `'{title: "a", tags: ["b"]}'`, `'some(none)'`.
    /// A negative number is taken as one (`-128`); the flags may come
    /// before or after.
    #[arg(allow_negative_numbers = true)]
    args: Vec<String>,
    /// What the grant is pinned to, for an interface that requires it.
    #[arg(long)]
    pin: Option<String>,
    /// Seconds the call may take, once granted.
    #[arg(long, default_value_t = 30)]
    timeout: u64,
    /// Seconds consent may take.
    #[arg(long, default_value_t = 120)]
    consent_timeout: u64,
    /// The daemon's address; by default its Unix socket in the data
    /// directory (the types are read as the operator, which only that
    /// socket is).
    #[arg(long, env = "ICANHAZ_WS")]
    daemon: Option<String>,
}

#[derive(clap::Args)]
struct AnnotateArgs {
    /// The item's address (one item from flags).
    #[arg(long)]
    url: Option<String>,
    #[arg(long)]
    title: Option<String>,
    /// A hint for the rubric: `video`, `article`, `post`, `comment`.
    #[arg(long, default_value = "")]
    medium: String,
    /// Metadata, `key=value` (repeatable): what identifies the content.
    #[arg(long = "field")]
    fields: Vec<String>,
    /// Context, `key=value` (repeatable): what changes between loads.
    #[arg(long = "context")]
    context: Vec<String>,
    #[arg(long)]
    text: Option<String>,
    /// Items as JSON lines: `{"url", "medium", "title", "fields", "context", "text", "transcript"}`.
    #[arg(long, conflicts_with_all = ["url", "title", "fields", "context", "text"])]
    items: Option<PathBuf>,
    /// Answer from the store only: a miss is `pending`, no model is asked.
    #[arg(long)]
    stored: bool,
    /// Print the rubric in force (its version, labels, model) instead.
    #[arg(long)]
    rubric: bool,
    /// The `allow` clause to ask for on the inference grant, e.g.
    /// `state.tokens < 20000`.
    #[arg(long, default_value = "true")]
    inference_allow: String,
    /// The daemon's address; by default its Unix socket in the data
    /// directory.
    #[arg(long, env = "ICANHAZ_WS")]
    daemon: Option<String>,
}

async fn annotate(args: AnnotateArgs) -> anyhow::Result<()> {
    use icanhaz_host::annotate::{parse_pairs, read_items, run, ItemInput, Run};
    let items = match &args.items {
        Some(path) => read_items(
            &std::fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?,
        )
        .with_context(|| format!("parse the items in {}", path.display()))?,
        None if args.url.is_some() || args.title.is_some() || args.text.is_some() => {
            vec![ItemInput {
                subject: args.url.clone().unwrap_or_default(),
                medium: args.medium.clone(),
                title: args.title.clone(),
                fields: parse_pairs(&args.fields).context("parse the --field pairs")?,
                context: parse_pairs(&args.context).context("parse the --context pairs")?,
                text: args.text.clone(),
                transcript: None,
            }]
        }
        None => Vec::new(),
    };
    let client = ws(args.daemon.as_deref())
        .await
        .context("reach the daemon")?;
    let lines = run(
        &client,
        &Run {
            items,
            stored: args.stored,
            rubric: args.rubric,
            inference_allow: args.inference_allow.clone(),
        },
    )
    .await?;
    for line in lines {
        println!("{line}");
    }
    Ok(())
}

#[derive(Subcommand)]
enum Capability {
    /// Read one of the daemon's own declarations, secrets and private
    /// values left out: `icanhaz capability settings annotate`. Asks the
    /// daemon for a read grant first.
    Settings {
        capability: String,
        /// Print only this field's value, exactly as stored (no quoting, no
        /// newline added): `--field labels`, or `--field <instance>.<field>`
        /// for a capability with named instances. Text of several lines
        /// comes out byte for byte, for a file `@file:` can give back.
        #[arg(long)]
        field: Option<String>,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// Set one configured instance: `icanhaz capability configure inference default kind=anthropic models=claude-sonnet-4-5 api_key=@env:ANTHROPIC_API_KEY`.
    /// Asks the daemon for a `configuration` grant first (consent at the
    /// daemon, "change the settings of inference").
    /// A value is `name=value`, typed as the declaration types the field (a
    /// select must be one of its values, a number a number, a boolean `true`
    /// or `false`, a secret is sent as one), or typed explicitly as
    /// `name:secret=`, `name:boolean=`, `name:number=`, `name:select=`.
    /// Any value may instead be `name=@env:VAR` (read from this command's
    /// environment), `name=-` (one line from stdin) or `name=@file:PATH`
    /// (a file of several lines byte for byte, how a multi-line value such
    /// as annotate's `labels` is given; a file of one line without its
    /// last newline): give a secret that way, since a value
    /// written on the command line stays in the shell's history and every
    /// local user can read it from the process list while the command runs.
    Configure {
        capability: String,
        instance: String,
        #[arg(required = true)]
        values: Vec<String>,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// The models an inference backend lists, one id per line, asked with
    /// its stored key (Anthropic's and OpenAI-compatible backends have a
    /// listing): `icanhaz capability models work`. Stores nothing; add
    /// what you want to the backend's `models`. The operator's only: over
    /// the daemon's Unix socket, as this user.
    Models {
        /// The backend's name (the instance of `inference`).
        backend: String,
        /// After a model's id, a tab and the lifecycle its provider gives
        /// it when that is not `active` (`deprecated`: to be retired). Plain
        /// lines stay ids alone, for scripts.
        #[arg(long, short)]
        long: bool,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (anything else is refused).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// Remove one configured instance.
    Unconfigure {
        capability: String,
        instance: String,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// Validate a component and print its world (imports, exports, hash).
    Inspect {
        wasm: PathBuf,
        #[arg(long)]
        json: bool,
    },
    /// Add a component to the daemon's store: a local `.wasm` (validated
    /// here first), an OCI reference (`oci://ghcr.io/org/name:tag`), or a
    /// component another daemon holds (`iroh:<key>?addr=…#sha256:<hex>`).
    /// The daemon fetches the latter two itself and records where from.
    Add {
        wasm: String,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
        /// Provenance: where the source lives (a repository or URL).
        #[arg(long)]
        source: Option<String>,
        /// The commit, tag or content hash within the source.
        #[arg(long)]
        revision: Option<String>,
        /// The command that produced the bytes.
        #[arg(long)]
        build: Option<String>,
        /// The toolchain or container image, by name or hash.
        #[arg(long)]
        builder: Option<String>,
        /// Who besides you may see it: `private` (only the operator, the
        /// default) or `shared` (pages, peers and applications too, as a
        /// peer fetching it from this daemon needs). Setting `shared` asks
        /// the daemon for a `components` grant.
        #[arg(long, default_value = "private")]
        visibility: String,
    },
    /// Show a component's visibility, or set it: `icanhaz capability
    /// visibility sha256:… shared`. Setting asks the daemon for a
    /// `components` grant ("change which components are shared with pages
    /// and peers").
    Visibility {
        hash: String,
        /// `private` or `shared`; leave out to show.
        set: Option<String>,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// Publish a held component in the daemon's own registry under
    /// `<name>:<tag>`, for others to pull with the registry credential.
    Publish {
        hash: String,
        reference: String,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// Forget a published tag (the component stays in the store).
    Unpublish {
        reference: String,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// The tags the daemon's registry serves.
    Published {
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// The components in the daemon's store.
    List {
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// Fetch a component from the store by hash.
    Get {
        hash: String,
        #[arg(short, long)]
        out: PathBuf,
        /// The daemon's address; by default its Unix socket in the data
        /// directory, the operator's connection (`ws://…` has a local
        /// program's rights).
        #[arg(long, env = "ICANHAZ_WS")]
        daemon: Option<String>,
    },
    /// Compose components with wac: each later component's imports are
    /// satisfied by earlier ones' exports; what remains is imported; the last
    /// component's exports are exported.
    Compose {
        #[arg(required = true)]
        components: Vec<PathBuf>,
        #[arg(short, long)]
        out: PathBuf,
    },
    /// Scaffold a novel capability crate.
    New {
        name: String,
        /// Interfaces it exports (`icanhaz:nocap/workspace@0.1.0`).
        #[arg(long = "export", required = true)]
        exports: Vec<String>,
        /// Interfaces it imports.
        #[arg(long = "import")]
        imports: Vec<String>,
        #[arg(long, default_value = "An icanhaz capability")]
        description: String,
        #[arg(long, default_value = "rust")]
        lang: String,
        #[arg(short, long)]
        out: Option<PathBuf>,
        /// The daemon's WIT directory to vendor (defaults to the repo's).
        #[arg(long)]
        wit: Option<PathBuf>,
    },
    /// Scaffold a crate that wraps an existing capability: imports and exports
    /// the same interface, forwarding what it does not refuse or rewrite.
    Wrap {
        /// The interface to wrap (`icanhaz:nocap/workspace@0.1.0`).
        interface: String,
        #[arg(long)]
        name: Option<String>,
        #[arg(long, default_value = "rust")]
        lang: String,
        #[arg(short, long)]
        out: Option<PathBuf>,
        #[arg(long)]
        wit: Option<PathBuf>,
    },
}

/// Connect to the daemon. By default its Unix socket in the data
/// directory (`$ICANHAZ_DATA_DIR`, else `~/.icanhaz`), found as
/// `identity.pub` is: the operator's connection, whose owner must be this
/// user (the client checks the socket's peer credentials before sending
/// anything). An address named with `--daemon` (or `$ICANHAZ_WS`) is used
/// as given: a `ws://` connection has a local program's rights, not the
/// operator's (access round 3), and a `unix:` path named explicitly may be
/// another account's socket.
async fn ws(daemon: Option<&str>) -> anyhow::Result<icanhaz_host::ws_client::MuxClient> {
    match daemon {
        Some(url) => icanhaz_host::ws_client::MuxClient::connect_any_owner(url).await,
        None => {
            let dir = icanhaz_client::home::home();
            let socket = icanhaz_host::daemon::unix_socket_for(&dir).with_context(|| {
                "no Unix socket on this platform: name the daemon with --daemon ws://…"
            })?;
            icanhaz_host::ws_client::MuxClient::connect(&format!("unix:{}", socket.display()))
                .await
                .with_context(|| {
                    format!(
                        "reach the daemon's socket {} (is the daemon running as this user? \
                         --daemon names another address)",
                        socket.display()
                    )
                })
        }
    }
}

/// The command line's `name=value` pairs with every value given by
/// reference read: `name=@env:VAR` is `VAR` from this process's environment
/// (refused when unset or not UTF-8), `name=-` the next line of `stdin`
/// (each `-` reads one more; its line ending dropped), `name=@file:PATH` the
/// file (`configuration::value_from_file`: one line without its newline,
/// several lines as they are). A secret given this
/// way is never in the shell's history or the process list, where a value
/// on the command line is for every local user.
///
/// TODO: an escape for a literal value of `-` or one starting `@env:`; no
/// declared field wants one today.
fn resolve_values(
    values: &[String],
    stdin: &mut dyn std::io::BufRead,
) -> anyhow::Result<Vec<String>> {
    let mut out = Vec::with_capacity(values.len());
    for v in values {
        let Some((key, value)) = v.split_once('=') else {
            // Left for `typed_inputs` to refuse with its sentence.
            out.push(v.clone());
            continue;
        };
        let value = if let Some(path) = value.strip_prefix("@file:") {
            // A file of several lines as it is (a multi-line value, given
            // back the same by `settings --field`); a file of one line
            // without its last newline (a key from `echo … > file`).
            let text = std::fs::read_to_string(path).with_context(|| {
                format!("read `{key}` from the file `{path}` (missing, or not UTF-8)")
            })?;
            icanhaz_host::configuration::value_from_file(&text).to_string()
        } else if let Some(var) = value.strip_prefix("@env:") {
            std::env::var(var).with_context(|| {
                format!("read `{key}` from the environment variable `{var}` (unset, or not UTF-8)")
            })?
        } else if value == "-" {
            let mut line = String::new();
            let read = stdin
                .read_line(&mut line)
                .with_context(|| format!("read `{key}` from stdin"))?;
            anyhow::ensure!(
                read > 0,
                "`{key}=-` reads a line from stdin, and stdin has ended"
            );
            let line = line.strip_suffix('\n').unwrap_or(&line);
            line.strip_suffix('\r').unwrap_or(line).to_string()
        } else {
            value.to_string()
        };
        out.push(format!("{key}={value}"));
    }
    Ok(out)
}

/// The command line's `name=value` pairs as typed inputs. A bare
/// `name=value` takes the declared type of the field it names: a select
/// must be one of its values, a number must parse, a boolean is `true` or
/// `false`, a secret is sent as a secret. A value the type does not admit
/// is refused here, with a sentence naming what it admits. `name:type=value`
/// is sent as written (the daemon still checks it). A name the declaration
/// does not have is sent as text, for the daemon to refuse by name.
fn typed_inputs(
    values: &[String],
    fields: &[icanhaz_host::configuration_serve::bindings::ezco::ezcap::forms::InputSchema],
) -> anyhow::Result<Vec<icanhaz_host::configuration_serve::bindings::ezco::ezcap::forms::UserInput>>
{
    use icanhaz_host::configuration_serve::bindings::ezco::ezcap::forms::{
        ActualInput, InputType, UserInput,
    };
    let mut inputs = Vec::new();
    for v in values {
        let (key, value) = v
            .split_once('=')
            .with_context(|| format!("`{v}` is not name=value"))?;
        let value_of = |what: &str| format!("`{value}` is not a value of `{key}`: {what}");
        let (name, actual) = match key.split_once(':') {
            Some((name, ty)) => (
                name,
                match ty {
                    "str" => ActualInput::Str(value.to_string()),
                    "secret" => ActualInput::Secret(value.to_string()),
                    "select" => ActualInput::Select(value.to_string()),
                    "boolean" => ActualInput::Boolean(
                        value
                            .parse()
                            .with_context(|| format!("`{value}` is not a boolean"))?,
                    ),
                    "number" => ActualInput::Number(
                        value
                            .parse()
                            .with_context(|| format!("`{value}` is not a number"))?,
                    ),
                    "datetime" => ActualInput::Datetime(value.to_string()),
                    other => bail!(
                        "`{other}` is not an input type (str, secret, select, boolean, number, datetime)"
                    ),
                },
            ),
            None => (
                key,
                match fields.iter().find(|f| f.name == key).map(|f| &f.input_type) {
                    None | Some(InputType::Str) => ActualInput::Str(value.to_string()),
                    Some(InputType::Secret) => ActualInput::Secret(value.to_string()),
                    Some(InputType::Datetime) => ActualInput::Datetime(value.to_string()),
                    Some(InputType::Select(options)) => {
                        if !options.iter().any(|o| o == value) {
                            bail!(value_of(&format!("one of {}", options.join(", "))));
                        }
                        ActualInput::Select(value.to_string())
                    }
                    Some(InputType::Boolean) => match value {
                        "true" => ActualInput::Boolean(true),
                        "false" => ActualInput::Boolean(false),
                        _ => bail!(value_of("true or false")),
                    },
                    Some(InputType::Number) => match value.parse::<f64>() {
                        Ok(n) if n.is_finite() => ActualInput::Number(n),
                        _ => bail!(value_of("a number")),
                    },
                    // TODO: a date range, a file or bytes from the command
                    // line (`--file name=path`), when a declaration has one.
                    Some(InputType::Daterange | InputType::File | InputType::Binary) => {
                        bail!("`{key}` is not set from the command line (a date range, a file or bytes)")
                    }
                },
            ),
        };
        inputs.push(UserInput {
            name: name.to_string(),
            value: actual,
        });
    }
    Ok(inputs)
}

/// Ask the daemon for a `configuration` grant on `capability` (one of its
/// own declarations): consent at the daemon decides, as for any request,
/// and the prompt reads "read" or "change the settings of <capability>".
/// Over the wire nothing else reaches the daemon's own configuration; the
/// command line is a local process like any other.
async fn configuration_grant(
    client: &icanhaz_host::ws_client::MuxClient,
    capability: &str,
    write: bool,
) -> anyhow::Result<String> {
    use icanhaz_host::broker::{client as broker_client, CapabilityKind, ConfigurationRequest};
    let want = CapabilityKind::Configuration(ConfigurationRequest {
        capability: capability.to_string(),
        write,
    });
    let reason = if write {
        "icanhaz capability configure"
    } else {
        "icanhaz capability settings"
    };
    match broker_client::request(client, &want, reason, None)
        .await
        .context("asking the daemon for a configuration grant")?
    {
        Ok(grant) => Ok(grant.token),
        Err(denied) => bail!(
            "the daemon did not grant access to {capability}'s settings: {}",
            icanhaz_host::broker::denied_text(&denied)
        ),
    }
}

fn visibility_name(v: components_client::Visibility) -> &'static str {
    match v {
        components_client::Visibility::Private => "private",
        components_client::Visibility::Shared => "shared",
    }
}

/// After an add: set `visibility` unless it is the `private` every
/// component is installed as (no grant needed for the default).
async fn set_visibility(
    client: &icanhaz_host::ws_client::MuxClient,
    hash: &str,
    visibility: components::Visibility,
) -> anyhow::Result<()> {
    if visibility == components::Visibility::Private {
        return Ok(());
    }
    set_visibility_always(client, hash, visibility).await
}

/// Ask the daemon for a `components` write grant (consent at the daemon:
/// "change which components are shared with pages and peers"), set
/// `hash`'s visibility with it, and give it back.
async fn set_visibility_always(
    client: &icanhaz_host::ws_client::MuxClient,
    hash: &str,
    visibility: components::Visibility,
) -> anyhow::Result<()> {
    let grant = configuration_grant(client, "components", true)
        .await
        .context("obtain a components grant")?;
    let wire = match visibility {
        components::Visibility::Private => components_client::Visibility::Private,
        components::Visibility::Shared => components_client::Visibility::Shared,
    };
    let res = components_client::set_visibility(client, &grant, hash, wire)
        .await
        .context("call components.set-visibility");
    release(client, &grant).await;
    match res? {
        Ok(()) => Ok(()),
        Err(e) => bail!("{e}"),
    }
}

/// Give a one-use grant back. A failure only leaves it to lapse on its own.
///
/// Bounded: a daemon that does not answer leaves the grant to lapse. A
/// command killed before it gets here leaves it too: the request path
/// takes no lifetime, so it lives for the broker's default (ten minutes)
/// or what the human chose at consent, and the tray can revoke it.
/// How long reaching the daemon may take (`icanhaz call`).
const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// How long giving a grant back may take.
const RELEASE_CALL: std::time::Duration = std::time::Duration::from_secs(10);

async fn release(client: &icanhaz_host::ws_client::MuxClient, grant: &str) {
    match tokio::time::timeout(
        RELEASE_CALL,
        icanhaz_host::broker::client::revoke(client, grant),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            tracing::warn!(error = %e, "the grant was not revoked; it lapses on its own")
        }
        Err(_) => {
            tracing::warn!("the daemon did not answer the revocation; the grant lapses on its own")
        }
    }
}

fn print_info(info: &components::ComponentInfo, json: bool) -> anyhow::Result<()> {
    if json {
        println!("{}", serde_json::to_string_pretty(info)?);
        return Ok(());
    }
    // What it provides, not its world's name (`root` for nearly all).
    let title = if info.title.is_empty() {
        let shipped = icanhaz_host::shipped::name_of_hash(&info.hash);
        components::title_of(info, shipped, shipped.is_some())
    } else {
        info.title.clone()
    };
    println!(
        "{}  {}  {} bytes  {}",
        info.hash,
        title,
        info.size,
        info.visibility.unwrap_or_default().as_str()
    );
    if let Some(p) = &info.provenance {
        println!(
            "  from {}{}{}",
            p.source,
            p.revision
                .as_ref()
                .map(|r| format!(" @ {r}"))
                .unwrap_or_default(),
            if info.reproducible {
                " (reproducible)"
            } else {
                ""
            }
        );
    }
    for i in &info.imports {
        println!("  import {i}");
    }
    for e in &info.exports {
        println!("  export {e}");
    }
    Ok(())
}

fn compose(paths: &[PathBuf], out: &PathBuf) -> anyhow::Result<()> {
    let mut parts = Vec::new();
    for path in paths {
        parts.push(std::fs::read(path).with_context(|| format!("read {}", path.display()))?);
    }
    let bytes = components::compose(&parts).context("compose the components")?;
    let info = components::validate(&bytes).context("validate the composition")?;
    std::fs::write(out, &bytes).with_context(|| format!("write {}", out.display()))?;
    print_info(&info, false).context("print the composition")?;
    Ok(())
}

// ==============================================================================
// The operator's grants and applications (`icanhaz grants`, `applications`)
// ==============================================================================
//
// What the tray does, for a daemon with no tray: a headless `icanhazd`, or
// the child an application starts. Every call is `icanhaz:nocap/operator`, which
// the daemon serves to its own uid on its Unix socket and refuses to
// everyone else (a loopback TCP caller, a page, a peer, an application
// session). A grant is named by its handle; the daemon resolves it, so no
// token is ever printed here or typed by anyone.

use icanhaz_host::operator::client as operator_client;
use operator_client::{ApplicationEntry, GrantEntry, ScopeView};

/// The calendar date of a UTC day number (days since 1970-01-01), from
/// Howard Hinnant's `civil_from_days`: a date crate for one line of output
/// is not worth its weight.
fn utc_date(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Seconds since the epoch as `YYYY-MM-DD HH:MM UTC`.
fn utc_time(unix: u64) -> String {
    let secs = i64::try_from(unix).unwrap_or(i64::MAX);
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    format!(
        "{} {:02}:{:02} UTC",
        utc_date(days),
        rest / 3600,
        (rest % 3600) / 60
    )
}

/// A grant as one JSON object: the listing's fields, and no token (the
/// daemon sends none).
fn grant_json(g: &GrantEntry) -> serde_json::Value {
    serde_json::json!({
        "handle": g.handle,
        "holder": g.holder,
        "app": g.app,
        "subject": g.subject,
        "kind": g.kind,
        "what": g.what,
        "provided_by": g.provided_by,
        "via": g.via,
        "scope": scope_json(&g.scope),
        "opaque": g.opaque,
        "spent": g.counters.iter().map(|c| (c.name.clone(), c.value.into())).collect::<serde_json::Map<_, _>>(),
        "day": g.day.map(utc_date),
        "issued": g.issued_unix.map(utc_time),
        "issued_unix": g.issued_unix,
        "parent": g.parent,
        "expires_in_secs": (!g.forever).then_some(g.expires_in_secs),
        "forever": g.forever,
    })
}

fn scope_json(s: &ScopeView) -> serde_json::Value {
    serde_json::json!({
        "when": s.scope.when,
        "allow": s.scope.allow,
        "when_text": s.when_text,
        "allow_text": s.allow_text,
    })
}

/// A scope as the tray shows it, then its canonical text, indented.
fn print_scope(s: &ScopeView, indent: &str) {
    if s.when_text.is_empty() && s.allow_text.is_empty() {
        println!("{indent}scope: unrestricted");
    }
    for line in &s.when_text {
        println!("{indent}when: {line}");
    }
    for line in &s.allow_text {
        println!("{indent}allow: {line}");
    }
    if s.scope.when != "true" {
        println!("{indent}  when  {}", s.scope.when);
    }
    if s.scope.allow != "true" {
        println!("{indent}  allow {}", s.scope.allow);
    }
}

/// One grant's lines under its group: handle and what, then scope, spend,
/// issue time, lifetime and lineage.
fn print_grant(g: &GrantEntry, indent: &str) {
    let mut what = g.what.clone();
    if let Some(app) = &g.provided_by {
        what.push_str(&format!(", provided by {app}"));
    }
    if !g.via.is_empty() {
        what.push_str(&format!(", through {}", g.via.join(" > ")));
    }
    println!("{indent}{}  {}  [{what}]", g.handle, g.kind);
    let inner = format!("{indent}    ");
    print_scope(&g.scope, &inner);
    if !g.counters.is_empty() {
        let spent: Vec<String> = g
            .counters
            .iter()
            .map(|c| match (c.name.as_str(), g.day) {
                ("day_tokens", Some(day)) => {
                    format!("{} {} (on {})", c.name, c.value, utc_date(day))
                }
                _ => format!("{} {}", c.name, c.value),
            })
            .collect();
        println!("{inner}spent: {}", spent.join(", "));
    }
    let issued = g.issued_unix.map_or_else(
        || "issued: unknown".to_string(),
        |t| format!("issued {}", utc_time(t)),
    );
    let lapses = if g.forever {
        "until revoked".to_string()
    } else {
        format!("lapses in {}s", g.expires_in_secs)
    };
    let lineage = g
        .parent
        .as_ref()
        .map(|p| format!("; narrowed from {p}"))
        .unwrap_or_default();
    println!("{inner}{issued}; {lapses}{lineage}");
}

/// One operator call's answer: the daemon's refusal as an error.
fn answered<T>(
    what: &str,
    reply: Result<Result<T, String>, wrpc_core::InvokeError>,
) -> anyhow::Result<T> {
    reply
        .with_context(|| format!("call operator.{what} (is this the daemon's socket?)"))?
        .map_err(|why| anyhow::anyhow!("{why}"))
}

/// A stored setting as text: what a script reads.
fn input_text(
    value: &icanhaz_host::configuration_serve::bindings::ezco::ezcap::forms::ActualInput,
) -> anyhow::Result<String> {
    use icanhaz_host::configuration_serve::bindings::ezco::ezcap::forms::ActualInput;
    Ok(match value {
        ActualInput::Str(t) | ActualInput::Select(t) | ActualInput::Datetime(t) => t.clone(),
        ActualInput::Number(n) => n.to_string(),
        ActualInput::Boolean(b) => b.to_string(),
        other => bail!("it is not text ({other:?})"),
    })
}

async fn grants(cmd: GrantsCmd, daemon: Option<&str>) -> anyhow::Result<()> {
    let client = ws(daemon).await.context("reach the daemon")?;
    match cmd {
        GrantsCmd::List {
            holder,
            subject,
            json,
        } => {
            let all = answered("grants", operator_client::grants(&client).await)
                .context("list the live grants")?;
            let shown: Vec<&GrantEntry> = all
                .iter()
                .filter(|g| {
                    holder
                        .as_deref()
                        .is_none_or(|h| g.app.as_deref() == Some(h) || g.holder == h)
                })
                .filter(|g| {
                    subject
                        .as_deref()
                        .is_none_or(|s| g.subject.as_deref() == Some(s))
                })
                .collect();
            // A filter that matches nothing is said, not an empty success
            // the operator reads as "no grants" (a mistyped subject, say).
            if shown.is_empty() && (holder.is_some() || subject.is_some()) {
                let mut named = Vec::new();
                if let Some(h) = &holder {
                    named.push(format!("--holder {h}"));
                }
                if let Some(s) = &subject {
                    named.push(format!("--subject {s}"));
                }
                eprintln!(
                    "no live grant matches {} (of {} live grants; subjects are listed as \
                     `<namespace>/<name>@<publisher>`)",
                    named.join(" "),
                    all.len()
                );
            }
            if json {
                for g in shown {
                    println!("{}", grant_json(g));
                }
                return Ok(());
            }
            if all.is_empty() && holder.is_none() && subject.is_none() {
                eprintln!("no live grants");
            }
            // Grouped as the tray groups them: by holder (an application
            // by name), then under an application by subject. The daemon
            // sorts by application, subject, holder, so a group is a run.
            let mut group: Option<String> = None;
            let mut under: Option<Option<String>> = None;
            for g in shown {
                let name = match &g.app {
                    Some(app) => format!("{app} (application)"),
                    None => g.holder.clone(),
                };
                if group.as_ref() != Some(&name) {
                    println!("{name}");
                    group = Some(name);
                    under = None;
                }
                let mut indent = "  ";
                if g.app.is_some() {
                    if under.as_ref() != Some(&g.subject) {
                        println!("  {}", g.subject.as_deref().unwrap_or("(for itself)"));
                        under = Some(g.subject.clone());
                    }
                    indent = "    ";
                }
                print_grant(g, indent);
            }
        }
        GrantsCmd::Show { grant, json } => {
            let all = answered("grants", operator_client::grants(&client).await)
                .context("list the live grants to find the one named")?;
            let wanted = grant.trim().to_ascii_lowercase();
            let found: Vec<&GrantEntry> = all
                .iter()
                .filter(|g| !wanted.is_empty() && g.handle.starts_with(&wanted))
                .collect();
            let g = match found.as_slice() {
                [one] => *one,
                [] => bail!("no live grant has the handle `{grant}`"),
                _ => bail!("`{grant}` names more than one grant: give more of its handle"),
            };
            if json {
                println!("{}", grant_json(g));
            } else {
                println!(
                    "{}",
                    match &g.app {
                        Some(app) => format!(
                            "{app} (application){}",
                            g.subject
                                .as_deref()
                                .map(|s| format!(", for {s}"))
                                .unwrap_or_default()
                        ),
                        None => g.holder.clone(),
                    }
                );
                print_grant(g, "  ");
            }
        }
        GrantsCmd::Narrow {
            grant,
            clause,
            check,
        } => {
            let scope = if check {
                answered(
                    "check-narrowing",
                    operator_client::check_narrowing(&client, &grant, &clause).await,
                )
                .with_context(|| format!("check narrowing {grant} by `{clause}`"))?
            } else {
                answered(
                    "narrow",
                    operator_client::narrow(&client, &grant, &clause).await,
                )
                .with_context(|| format!("narrow {grant} by `{clause}`"))?
            };
            if check {
                println!("would become (nothing changed):");
            } else {
                println!("narrowed; now:");
            }
            print_scope(&scope, "  ");
        }
        GrantsCmd::Revoke { grant } => {
            let live = answered("revoke", operator_client::revoke(&client, &grant).await)
                .with_context(|| format!("revoke {grant}"))?;
            if live {
                println!("revoked {grant}");
            } else {
                println!("{grant} was no longer live");
            }
        }
    }
    Ok(())
}

fn application_json(a: &ApplicationEntry) -> serde_json::Value {
    serde_json::json!({
        "name": a.name,
        "fingerprint": a.fingerprint,
        "configured": a.configured,
        "registered": a.registered_unix.map(utc_time),
        "registered_unix": a.registered_unix,
        "connected": a.connected,
        "remote": a.remote,
        "grants": a.grants,
    })
}

async fn applications(cmd: ApplicationsCmd, daemon: Option<&str>) -> anyhow::Result<()> {
    let client = ws(daemon).await.context("reach the daemon")?;
    match cmd {
        ApplicationsCmd::List { json } => {
            let list = answered("applications", operator_client::applications(&client).await)
                .context("list the applications")?;
            if list.is_empty() && !json {
                eprintln!("no applications registered");
            }
            for a in &list {
                if json {
                    println!("{}", application_json(a));
                    continue;
                }
                let registered = match (a.configured, a.registered_unix) {
                    (true, _) => "configured".to_string(),
                    (false, Some(t)) => format!("registered {}", utc_time(t)),
                    (false, None) => "registered".to_string(),
                };
                println!(
                    "{}  {}  {registered}  {}  {} grant{}  {}",
                    a.name,
                    a.fingerprint,
                    if a.connected {
                        "connected"
                    } else {
                        "not connected"
                    },
                    a.grants,
                    if a.grants == 1 { "" } else { "s" },
                    if a.remote {
                        "may bind from another machine"
                    } else {
                        "this machine only"
                    }
                );
            }
        }
        ApplicationsCmd::Remote { name, setting } => {
            let remote = setting == "on";
            answered(
                "set-application-remote",
                operator_client::set_application_remote(&client, &name, remote).await,
            )
            .with_context(|| format!("set whether {name} may bind from another machine"))?;
            println!(
                "{name}: {}",
                if remote {
                    "may bind from another machine"
                } else {
                    "this machine only"
                }
            );
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let cmd = match cli.cmd {
        Cmd::Capability { cmd } => cmd,
        Cmd::Annotate(args) => return annotate(args).await,
        Cmd::Call(args) => {
            let client = tokio::time::timeout(CONNECT_TIMEOUT, ws(args.daemon.as_deref()))
                .await
                .map_err(|_elapsed| anyhow::anyhow!("no connection within {CONNECT_TIMEOUT:?}"))?
                .context("reach the daemon")?;
            let request = icanhaz_host::call::Request {
                application: args.application,
                interface: args.interface,
                function: args.function,
                args: args.args,
                pin: args.pin,
                timeout: std::time::Duration::from_secs(args.timeout),
                consent_timeout: std::time::Duration::from_secs(args.consent_timeout),
            };
            match icanhaz_host::call::call(&client, &request).await {
                Ok(lines) => {
                    for line in lines {
                        println!("{line}");
                    }
                    return Ok(());
                }
                Err(failure) => {
                    eprintln!("icanhaz call: {failure}");
                    std::process::exit(failure.code);
                }
            }
        }
        Cmd::Grants { cmd, daemon } => return grants(cmd, daemon.as_deref()).await,
        Cmd::Applications { cmd, daemon } => return applications(cmd, daemon.as_deref()).await,
        Cmd::Identity { dir } => {
            let dir = dir.unwrap_or_else(icanhaz_client::home::home);
            let identity = icanhaz_client::session::read_identity_file(&dir)
                .context("read the daemon's identity file")?;
            println!("{identity}");
            eprintln!(
                "fingerprint {}",
                icanhaz_client::session::fingerprint(&identity)
            );
            return Ok(());
        }
    };
    match cmd {
        Capability::Inspect { wasm, json } => {
            let bytes = std::fs::read(&wasm).with_context(|| format!("read {}", wasm.display()))?;
            match components::validate(&bytes) {
                Ok(info) => print_info(&info, json).context("print the component")?,
                Err(e) => {
                    let (name, imports, exports) = components::inspect(&bytes).unwrap_or_default();
                    eprintln!("not a capability component: {e:#}");
                    if let Some(n) = name {
                        eprintln!("  world {n}");
                    }
                    for i in imports {
                        eprintln!("  import {i}");
                    }
                    for x in exports {
                        eprintln!("  export {x}");
                    }
                    std::process::exit(1);
                }
            }
        }
        Capability::Add {
            wasm,
            daemon,
            source,
            revision,
            build,
            builder,
            visibility,
        } => {
            let visibility =
                components::Visibility::parse(&visibility).context("parse --visibility")?;
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            if icanhaz_host::fetch::ComponentSource::is_source(&wasm) {
                icanhaz_host::fetch::ComponentSource::parse(&wasm)
                    .with_context(|| format!("parse the source {wasm}"))?;
                match components_client::fetch(&client, &wasm)
                    .await
                    .context("call components.fetch")?
                {
                    Ok(info) => {
                        set_visibility(&client, &info.hash, visibility)
                            .await
                            .context("set the fetched component's visibility")?;
                        println!("{}", info.hash);
                    }
                    Err(e) => bail!("{e}"),
                }
                return Ok(());
            }
            let bytes = std::fs::read(&wasm).with_context(|| format!("read {wasm}"))?;
            components::validate(&bytes).with_context(|| format!("validate {wasm}"))?;
            let provenance = source.map(|source| components_client::Provenance {
                source,
                revision,
                build,
                builder,
            });
            match components_client::add(&client, &bytes.into(), provenance)
                .await
                .context("call components.add")?
            {
                Ok(info) => {
                    // Added private, as everything is; `shared` is then set
                    // through the grant, as any later change would be.
                    set_visibility(&client, &info.hash, visibility)
                        .await
                        .context("set the added component's visibility")?;
                    println!("{}", info.hash);
                }
                Err(e) => bail!("{e}"),
            }
        }
        Capability::Visibility { hash, set, daemon } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            match set {
                Some(set) => {
                    let visibility =
                        components::Visibility::parse(&set).context("parse the visibility")?;
                    // Set exactly what was asked, private included.
                    set_visibility_always(&client, &hash, visibility)
                        .await
                        .context("set the component's visibility")?;
                    println!("{hash}\t{}", visibility.as_str());
                }
                None => match components_client::get_visibility(&client, &hash)
                    .await
                    .context("call components.get-visibility")?
                {
                    Ok(v) => println!("{hash}\t{}", visibility_name(v)),
                    Err(e) => bail!("{e}"),
                },
            }
        }
        Capability::Configure {
            capability,
            instance,
            values,
            daemon,
        } => {
            // Read before the daemon is asked anything: a variable not set
            // fails here, with no consent asked for.
            let values = resolve_values(&values, &mut std::io::stdin().lock())
                .context("read the values given as @env:VAR or -")?;
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            let grant = configuration_grant(&client, &capability, true)
                .await
                .context("obtain a configuration grant")?;
            // The declared fields, to type each bare `name=value` by.
            let fields = editor_client::fields(&client, &grant)
                .await
                .context("calling configuration-editor.fields");
            let inputs = match fields {
                Ok(Ok(fields)) => typed_inputs(&values, &fields),
                Ok(Err(e)) => Err(anyhow::anyhow!("{e}")),
                Err(e) => Err(e),
            };
            let inputs = match inputs {
                Ok(inputs) => inputs,
                Err(e) => {
                    release(&client, &grant).await;
                    return Err(e).context("read the values to configure");
                }
            };
            let res = editor_client::set(&client, &grant, &instance, &inputs)
                .await
                .context("calling configuration-editor.set");
            release(&client, &grant).await;
            match res? {
                Ok(()) => println!("configured {capability} {instance}"),
                Err(e) => bail!("{e}"),
            }
        }
        Capability::Unconfigure {
            capability,
            instance,
            daemon,
        } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            let grant = configuration_grant(&client, &capability, true)
                .await
                .context("obtain a configuration grant")?;
            let res = editor_client::remove(&client, &grant, &instance)
                .await
                .context("calling configuration-editor.remove");
            release(&client, &grant).await;
            match res? {
                Ok(true) => println!("removed {capability} {instance}"),
                Ok(false) => println!("{capability} {instance} was not configured"),
                Err(e) => bail!("{e}"),
            }
        }
        Capability::Models {
            backend,
            long,
            daemon,
        } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            let models = answered(
                "discover-models",
                operator_client::discover_models(&client, &backend).await,
            )
            .with_context(|| format!("discover the models of backend `{backend}`"))?;
            for model in models {
                // The daemon checked both against the id characters
                // (`discover::valid_model_id`): nothing here a terminal reads.
                match icanhaz_host::discover::lifecycle_note(model.lifecycle.as_deref()) {
                    Some(note) if long => println!("{}\t{note}", model.id),
                    _ => println!("{}", model.id),
                }
            }
        }
        Capability::Settings {
            capability,
            field,
            daemon,
        } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            let grant = configuration_grant(&client, &capability, false)
                .await
                .context("obtain a configuration grant")?;
            let res = editor_client::get(&client, &grant)
                .await
                .context("calling configuration-editor.get");
            // The declared fields, to tell a value left out (a secret or a
            // private field) from one that is not there.
            let declared = editor_client::fields(&client, &grant).await;
            release(&client, &grant).await;
            let snapshot = match res? {
                Ok(snapshot) => snapshot,
                Err(e) => bail!("{e}"),
            };
            if let Some(field) = field {
                // `<instance>.<field>`: the last dot splits, so an instance
                // may have dots in its name (`ghcr.io.username`). A bare
                // field is the one instance's.
                let (instance, name) = match field.rsplit_once('.') {
                    Some((instance, name)) => (Some(instance.to_string()), name),
                    None => (None, field.as_str()),
                };
                let instance = match instance {
                    Some(instance) => instance,
                    None => match snapshot.instances.as_slice() {
                        [one] => one.name.clone(),
                        [] => bail!("`{capability}` has no stored instance"),
                        several => bail!(
                            "`{capability}` has several instances: name one as `<instance>.{name}` ({})",
                            several.iter().map(|i| i.name.as_str()).collect::<Vec<_>>().join(", ")
                        ),
                    },
                };
                let stored = snapshot
                    .instances
                    .iter()
                    .find(|i| i.name == instance)
                    .with_context(|| format!("`{capability}` has no instance `{instance}`"))?;
                let Some(value) = stored.values.iter().find(|v| v.name == name) else {
                    let is_declared = matches!(&declared, Ok(Ok(fields)) if fields.iter().any(|f| f.name == name));
                    if is_declared {
                        bail!(
                            "`{name}` is a secret or a private value of `{capability}`: \
                             `settings` does not read those (the tray shows a private one)"
                        );
                    }
                    bail!("`{capability}` has no stored `{name}` in `{instance}`");
                };
                let text = input_text(&value.value).with_context(|| format!("print `{field}`"))?;
                use std::io::Write as _;
                std::io::stdout()
                    .write_all(text.as_bytes())
                    .context("write the value")?;
                return Ok(());
            }
            for instance in snapshot.instances {
                for value in instance.values {
                    // One value that is not text does not end the listing.
                    let text =
                        input_text(&value.value).unwrap_or_else(|_| "(not text)".to_string());
                    println!("{}\t{}\t{text}", instance.name, value.name);
                }
            }
        }
        Capability::Publish {
            hash,
            reference,
            daemon,
        } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            match components_client::publish(&client, &hash, &reference).await? {
                Ok(p) => println!("{}\t{}", p.reference, p.digest),
                Err(e) => bail!("{e}"),
            }
        }
        Capability::Unpublish { reference, daemon } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            match components_client::unpublish(&client, &reference).await? {
                Ok(true) => println!("unpublished {reference}"),
                Ok(false) => println!("{reference} was not published"),
                Err(e) => bail!("{e}"),
            }
        }
        Capability::Published { daemon } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            for p in components_client::published(&client).await? {
                println!("{}\t{}\t{}", p.reference, p.digest, p.hash);
            }
        }
        Capability::List { daemon, json } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            let list = components_client::all(&client)
                .await
                .context("call components.all")?;
            for c in list {
                // `component-info` does not carry it (the browser's stubs are
                // not regenerated); one call each, as the operator sees them.
                let visibility = match components_client::get_visibility(&client, &c.hash)
                    .await
                    .context("call components.get-visibility")?
                {
                    Ok(components_client::Visibility::Shared) => {
                        Some(components::Visibility::Shared)
                    }
                    Ok(components_client::Visibility::Private) => {
                        Some(components::Visibility::Private)
                    }
                    Err(_) => None,
                };
                let info = components::ComponentInfo {
                    hash: c.hash,
                    name: c.name,
                    size: c.size,
                    imports: c.imports,
                    exports: c.exports,
                    added: c.added,
                    provenance: c.provenance.map(|p| components::Provenance {
                        source: p.source,
                        revision: p.revision,
                        build: p.build,
                        builder: p.builder,
                    }),
                    reproducible: c.reproducible,
                    visibility,
                    // Not on the wire (`component-info` keeps its shape for
                    // the browser's stubs): the same function, without the
                    // shipped name only the daemon knows.
                    title: String::new(),
                    provides: Vec::new(),
                    wraps: Vec::new(),
                    shipped: false,
                };
                print_info(&info, json).context("print the component")?;
            }
        }
        Capability::Get { hash, out, daemon } => {
            let client = ws(daemon.as_deref()).await.context("reach the daemon")?;
            match components_client::get(&client, &hash).await? {
                Ok(bytes) => {
                    std::fs::write(&out, &bytes)
                        .with_context(|| format!("write {}", out.display()))?;
                    println!("{} ({} bytes)", out.display(), bytes.len());
                }
                Err(e) => bail!("{e}"),
            }
        }
        Capability::Compose { components, out } => {
            compose(&components, &out).context("compose the capability")?
        }
        Capability::New {
            name,
            exports,
            imports,
            description,
            lang,
            out,
            wit,
        } => {
            if lang != "rust" {
                bail!("only `rust` scaffolds exist yet; `{lang}` is next");
            }
            let out = out.unwrap_or_else(|| PathBuf::from(&name));
            scaffold::rust_capability(
                &out,
                &name,
                &description,
                &WorldSpec { exports, imports },
                wit.as_deref(),
                false,
            )
            .context("scaffold the capability")?;
            println!("{}: a new capability. See AGENTS.md.", out.display());
        }
        Capability::Wrap {
            interface,
            name,
            lang,
            out,
            wit,
        } => {
            if lang != "rust" {
                bail!("only `rust` scaffolds exist yet; `{lang}` is next");
            }
            let short = interface
                .rsplit('/')
                .next()
                .unwrap_or(&interface)
                .split('@')
                .next()
                .unwrap_or(&interface)
                .to_string();
            let name = name.unwrap_or_else(|| format!("{short}-wrap"));
            let out = out.unwrap_or_else(|| PathBuf::from(&name));
            scaffold::rust_capability(
                &out,
                &name,
                &format!("wraps {interface}"),
                &WorldSpec {
                    exports: vec![interface.clone()],
                    imports: vec![interface],
                },
                wit.as_deref(),
                true,
            )
            .context("scaffold the wrapping capability")?;
            println!("{}: a wrapper. See AGENTS.md.", out.display());
        }
    }
    Ok(())
}
