// SPDX-License-Identifier: AGPL-3.0-only
//! Declared configuration: what a capability asks the user to fill in, typed by
//! an `ezco:ezcap/forms` schema (the analogue of an application plugin's
//! configuration), and the generic operations the consent app uses to list,
//! add, edit and remove configured instances.
//!
//! Values live in the store's generic `configuration` table under
//! `<capability>/<instance>` owners, as `forms.actual-input` JSON, so no
//! capability owns a table. A capability that wants configuration registers a
//! [`Declared`] schema in [`crate::capabilities`]; everything else here is
//! shared: validation against the schema, secret masking on the way out, and
//! "keep the stored secret when the form left it blank" on the way in.

use anyhow::{bail, Context as _, Result};
use serde::{Deserialize, Serialize};

use crate::store::Store;

/// The state owner under which declarations and revisions live.
const OWNER: &str = "configuration";

/// The host form of `forms.input-type`. Serialises externally tagged, so a
/// unit variant is its name (`"str"`) and `select` carries its options
/// (`{"select": ["a", "b"]}`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InputType {
    Str,
    Boolean,
    Number,
    Select(Vec<String>),
    Datetime,
    Daterange,
    File,
    Binary,
    Secret,
}

/// A file the user supplied (`forms.file-input`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileInput {
    pub name: String,
    pub content_type: Option<String>,
    pub data: Vec<u8>,
}

/// The host form of `forms.actual-input`, externally tagged: `{"str": "x"}`,
/// `{"secret": "k"}`, `{"select": "openai"}`, `{"boolean": true}`. This is
/// exactly what the store holds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Value {
    Str(String),
    Boolean(bool),
    Number(f64),
    Select(String),
    Datetime(String),
    Daterange((String, String)),
    File(FileInput),
    Binary(Vec<u8>),
    Secret(String),
}

impl Value {
    /// The textual payload of a text-like value (`str`, `select`, `secret`,
    /// `datetime`), else `None`.
    pub fn text(&self) -> Option<&str> {
        match self {
            Value::Str(s) | Value::Select(s) | Value::Secret(s) | Value::Datetime(s) => Some(s),
            _ => None,
        }
    }

    /// Whether this value is of the shape `ty` declares.
    pub fn fits(&self, ty: &InputType) -> bool {
        match (self, ty) {
            (Value::Str(_), InputType::Str)
            | (Value::Boolean(_), InputType::Boolean)
            | (Value::Number(_), InputType::Number)
            | (Value::Datetime(_), InputType::Datetime)
            | (Value::Daterange(_), InputType::Daterange)
            | (Value::File(_), InputType::File)
            | (Value::Binary(_), InputType::Binary)
            | (Value::Secret(_), InputType::Secret) => true,
            (Value::Select(v), InputType::Select(options)) => options.iter().any(|o| o == v),
            _ => false,
        }
    }

    fn is_empty_text(&self) -> bool {
        self.text().is_some_and(|s| s.trim().is_empty())
    }
}

/// One declared input (`forms.input-schema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Field {
    pub name: String,
    pub input_type: InputType,
    pub optional: bool,
    pub default: Option<Value>,
    pub description: Option<String>,
    /// The user's own, daemon-side: the value is returned only in-process,
    /// to the tray (the user's own channel, where it is ordinary text) and
    /// to the owning component through `settings.get`. Every wire reply
    /// leaves it out, as it leaves out a secret, and no log line or error
    /// carries it. Not part of the shared `forms` WIT: a declaration made
    /// over the wire never has one.
    #[serde(default)]
    pub private: bool,
    /// Where the instance's secrets are sent (an inference backend's
    /// `base_url` and `kind`), daemon-side like `private`: a write that
    /// changes one clears every secret of the instance it does not supply
    /// anew (see `Declared::resolve`). Never set by a wire declaration.
    #[serde(default)]
    pub destination: bool,
    /// Text of several lines (a list one per line, a program): the tray
    /// renders a text area, and a value may be up to [`MAX_MULTILINE`]
    /// bytes. Still a `str` input and a `str` value: daemon-side like
    /// `private`, not a case of the shared `forms` WIT, whose
    /// `input-type` variant is part of every declaration digest an
    /// application's grants name (adding a case would move them all, W2),
    /// so values stored before read as they did. A wire declaration never
    /// has it; its fields are single-line.
    #[serde(default)]
    pub multiline: bool,
}

/// A value read whole from a file (`icanhaz capability configure
/// name=@file:PATH`): a file of one line loses its last newline (`\n` or
/// `\r\n`, which `echo … > file` adds), so a key given that way is the
/// key; a file of several lines (a multi-line field's value) keeps every
/// byte. The command line cannot tell the field (multi-line is not on the
/// wire), so the rule is the file's shape, and the daemon refuses a line
/// break where one does not belong.
pub fn value_from_file(text: &str) -> &str {
    let one = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text);
    if one.contains('\n') {
        text
    } else {
        one
    }
}

/// The most bytes a multi-line text value may hold: a long label list or a
/// policy fits in a few KiB; 64 KiB keeps one setting from being a store.
pub const MAX_MULTILINE: usize = 64 * 1024;

impl Field {
    pub fn new(name: &str, input_type: InputType, description: &str) -> Self {
        Self {
            name: name.to_string(),
            input_type,
            optional: false,
            default: None,
            description: Some(description.to_string()),
            private: false,
            destination: false,
            multiline: false,
        }
    }

    /// See [`Field::multiline`].
    pub fn multiline(mut self) -> Self {
        self.multiline = true;
        self
    }

    /// See [`Field::destination`].
    pub fn destination(mut self) -> Self {
        self.destination = true;
        self
    }

    /// See [`Field::private`].
    pub fn private(mut self) -> Self {
        self.private = true;
        self
    }

    /// Whether a wire reply leaves this field's value out: a secret, or a
    /// private value.
    pub fn masked(&self) -> bool {
        self.private || matches!(self.input_type, InputType::Secret)
    }

    pub fn optional(mut self) -> Self {
        self.optional = true;
        self
    }

    pub fn default(mut self, value: Value) -> Self {
        self.default = Some(value);
        self
    }
}

/// One value the user supplied (`forms.user-input`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UserInput {
    pub name: String,
    pub value: Value,
}

/// A capability's declared configuration: the schema one instance is filled
/// in against, and where instances live in the store.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Declared {
    /// The capability's registry id (`inference`), or another host's name
    /// for its part (`proxy:@ezco/noshorts`).
    pub capability: String,
    /// What an instance is, for the form's heading (`backend`).
    pub instance_noun: String,
    /// The store owner prefix instances are keyed under (`inference/`).
    pub owner_prefix: String,
    /// Exactly one instance (a plugin's settings) rather than a named set.
    #[serde(default)]
    pub single: bool,
    pub fields: Vec<Field>,
    /// Shown with the form.
    #[serde(default)]
    pub description: Option<String>,
    /// The application that declared it over the wire (`None` for the
    /// daemon's own declarations). Only that application's session may read
    /// or change it; recorded by the daemon, never taken from the caller.
    #[serde(default)]
    pub application: Option<String>,
    /// A daemon-side check of a whole instance, run on the rows a write
    /// would store before any is written ([`Declared::check`]): annotate's
    /// rubric parser (U4). Never serialised, so a declaration made over
    /// the wire has none.
    #[serde(skip)]
    pub check: Option<RowCheck>,
}

/// See [`Declared::check`]: the rows a write would store, refused with one
/// line (the checker's own) or let through. Behaviour, not data: every two
/// checks compare equal, so a declaration's equality stays its schema's.
#[derive(Clone, Copy)]
pub struct RowCheck(pub fn(&[(String, Value)]) -> Result<(), String>);

impl std::fmt::Debug for RowCheck {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RowCheck")
    }
}

impl PartialEq for RowCheck {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

/// The instance name a `single` declaration's one instance has.
pub const SINGLE: &str = "default";

impl Declared {
    pub fn new(capability: &str, instance_noun: &str, fields: Vec<Field>) -> Self {
        Self {
            capability: capability.to_string(),
            instance_noun: instance_noun.to_string(),
            owner_prefix: format!("{capability}/"),
            single: false,
            fields,
            description: None,
            application: None,
            check: None,
        }
    }

    /// Refuse a write whose rows `check` refuses, with its line, before
    /// anything is stored. The one place every write goes through (the
    /// tray, the command line, a `configuration` grant): [`Declared::set`].
    pub fn check(mut self, check: fn(&[(String, Value)]) -> Result<(), String>) -> Self {
        self.check = Some(RowCheck(check));
        self
    }

    pub fn single(mut self) -> Self {
        self.single = true;
        self
    }

    pub fn describe(mut self, description: &str) -> Self {
        self.description = Some(description.to_string());
        self
    }

    /// Every instance's values, unmasked: what the declaring host consumes.
    pub async fn values(&self, store: &Store) -> Result<Vec<(String, Vec<UserInput>)>> {
        let mut out = Vec::new();
        for owner in store.owners(&self.owner_prefix).await? {
            let name = owner
                .strip_prefix(&self.owner_prefix)
                .unwrap_or(&owner)
                .to_string();
            let values = store
                .configuration(&owner)
                .await?
                .into_iter()
                .filter_map(|(name, v)| {
                    serde_json::from_value::<Value>(v)
                        .ok()
                        .map(|value| UserInput { name, value })
                })
                .collect();
            out.push((name, values));
        }
        Ok(out)
    }

    /// Every instance's values with the masked fields ([`Field::masked`])
    /// left out: what a `configuration` grant reads.
    pub async fn masked_values(&self, store: &Store) -> Result<Vec<(String, Vec<UserInput>)>> {
        Ok(self
            .values(store)
            .await?
            .into_iter()
            .map(|(name, values)| {
                let shown = values
                    .into_iter()
                    .filter(|u| self.field(&u.name).is_some_and(|f| !f.masked()))
                    .collect();
                (name, shown)
            })
            .collect())
    }

    fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|f| f.name == name)
    }

    fn owner(&self, instance: &str) -> Result<String> {
        let instance = instance.trim();
        if instance.is_empty() {
            bail!("the {} needs a name", self.instance_noun);
        }
        // A name is what a person types: letters, digits, `-`, `_`, `.`, and
        // `:` so a registry host may carry its port (`localhost:5000`).
        if !instance
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
        {
            bail!(
                "`{instance}`: a {} name is letters, digits, `-`, `_`, `.` and `:`",
                self.instance_noun
            );
        }
        Ok(format!("{}{instance}", self.owner_prefix))
    }

    /// Validate `inputs` against the schema, filling defaults and keeping a
    /// stored secret the form left blank. Returns the full row set to write.
    fn resolve(
        &self,
        inputs: &[UserInput],
        existing: &[(String, Value)],
    ) -> Result<Vec<(String, Value)>> {
        for input in inputs {
            let Some(field) = self.field(&input.name) else {
                bail!("`{}` is not a declared input", input.name);
            };
            if !input.value.fits(&field.input_type) {
                // A masked field's value is not echoed, even the caller's own.
                let shown = if field.masked() {
                    "that value".to_string()
                } else {
                    format!("`{}`", describe(&input.value))
                };
                // A select's values are the declaration's, public: name them.
                let admitted = match &field.input_type {
                    InputType::Select(options) => format!(": one of {}", options.join(", ")),
                    _ => String::new(),
                };
                bail!(
                    "{shown} is not a valid value for `{}`{admitted}",
                    field.name
                );
            }
            // A secret or a single-line text with a line break in it is a
            // mistake (a file's last newline): every call with such a key
            // fails far from here. Said by name, never echoing the value.
            if !field.multiline && input.value.text().is_some_and(|t| t.contains(['\n', '\r'])) {
                bail!(
                    "`{}` is one line, and the value given holds a line break (a file's last newline?)",
                    field.name
                );
            }
            // Any other control character in a single-line text or secret
            // (an escape sequence, a tab, a NUL) is refused too (host B 2):
            // it would reach a terminal, a header or a log as it is.
            if !field.multiline
                && input
                    .value
                    .text()
                    .is_some_and(|t| t.chars().any(char::is_control))
            {
                bail!(
                    "`{}` is one line of text, and the value given holds a control character",
                    field.name
                );
            }
            if field.multiline && input.value.text().is_some_and(|t| t.len() > MAX_MULTILINE) {
                bail!(
                    "`{}` is longer than {} KiB",
                    field.name,
                    MAX_MULTILINE / 1024
                );
            }
        }
        let supplied_of = |field: &Field| {
            inputs
                .iter()
                .find(|i| i.name == field.name)
                .map(|i| i.value.clone())
                .filter(|v| !v.is_empty_text())
        };
        let stored_of = |field: &Field| {
            existing
                .iter()
                .find(|(n, _)| *n == field.name)
                .map(|(_, v)| v.clone())
        };
        // Whether this write moves where the instance's secrets would be
        // sent (a destination field ends up other than it was stored). If
        // so, a secret not supplied anew is cleared, not kept: otherwise a
        // write grant could point `base_url` at its own server and the next
        // call would hand it the stored key (the second host review, C1).
        // The write itself goes ahead; the secret must be re-entered.
        let moved = !existing.is_empty()
            && self
                .fields
                .iter()
                .filter(|f| f.destination)
                .any(|f| supplied_of(f).or_else(|| f.default.clone()) != stored_of(f));
        let mut rows = Vec::with_capacity(self.fields.len());
        for field in &self.fields {
            let supplied = supplied_of(field);
            let is_secret = matches!(field.input_type, InputType::Secret);
            if moved && is_secret && supplied.is_none() {
                // Cleared, even when required: the instance is then
                // incomplete until the secret is given again, which its
                // consumer treats as unconfigured.
                continue;
            }
            let kept = existing
                .iter()
                .find(|(n, _)| *n == field.name)
                .map(|(_, v)| v.clone())
                // A secret left blank keeps the stored one, as the tray's
                // form always has; a private value left *out* does too (a
                // grant holder never read it, so cannot send it back), while
                // a private value sent blank clears it (the tray, which
                // shows it, sends every field).
                .filter(|_| {
                    matches!(field.input_type, InputType::Secret)
                        || (field.private && !inputs.iter().any(|i| i.name == field.name))
                });
            match supplied.or(kept).or_else(|| field.default.clone()) {
                Some(value) => rows.push((field.name.clone(), value)),
                None if field.optional => {}
                None => bail!("`{}` is required", field.name),
            }
        }
        Ok(rows)
    }

    /// Every configured instance, secrets masked.
    pub async fn instances(&self, store: &Store) -> Result<Vec<Instance>> {
        let mut out = Vec::new();
        for owner in store.owners(&self.owner_prefix).await? {
            let name = owner
                .strip_prefix(&self.owner_prefix)
                .unwrap_or(&owner)
                .to_string();
            let rows = store.configuration(&owner).await?;
            let values = self
                .fields
                .iter()
                .map(|field| {
                    let stored = rows
                        .iter()
                        .find(|(n, _)| *n == field.name)
                        .and_then(|(_, v)| serde_json::from_value::<Value>(v.clone()).ok());
                    let set = stored.is_some();
                    let value = match (&field.input_type, stored) {
                        (InputType::Secret, _) => None,
                        (_, v) => v,
                    };
                    Configured {
                        name: field.name.clone(),
                        value,
                        set,
                    }
                })
                .collect();
            out.push(Instance {
                name,
                owner,
                values,
            });
        }
        Ok(out)
    }

    /// Create or update `instance` from the form's `inputs`. A blank secret
    /// keeps the stored one; unknown names, ill-typed values and missing
    /// required inputs are refused before anything is written.
    pub async fn set(&self, store: &Store, instance: &str, inputs: &[UserInput]) -> Result<()> {
        // The refusals (`owner`, `resolve`, the row check) are the one line
        // the tray, the command line and a grant's caller are shown
        // (`to_string`, the outermost message): they go out as they are,
        // with no context over them. The store's own failures get one.
        let owner = self.owner(instance)?;
        let existing: Vec<(String, Value)> = store
            .configuration(&owner)
            .await
            .context("while attempting to read the instance's stored values")?
            .into_iter()
            .filter_map(|(n, v)| serde_json::from_value(v).ok().map(|v| (n, v)))
            .collect();
        let rows = self.resolve(inputs, &existing)?;
        if let Some(RowCheck(check)) = self.check {
            if let Err(line) = check(&rows) {
                bail!(line);
            }
        }
        store
            .clear_configuration(&owner)
            .await
            .context("while attempting to clear the instance's stored values")?;
        for (name, value) in rows {
            let value = serde_json::to_value(&value)
                .context("while attempting to encode a value for the store")?;
            store
                .set_configuration(&owner, &name, &value)
                .await
                .context("while attempting to store a value")?;
        }
        Ok(())
    }

    /// Remove `instance` entirely. `Ok(false)` if there was none.
    pub async fn remove(&self, store: &Store, instance: &str) -> Result<bool> {
        let owner = self.owner(instance)?;
        store.clear_configuration(&owner).await
    }
}

/// One configured value as the consent app sees it: a secret is reported as
/// set or unset, never by value.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Configured {
    pub name: String,
    pub value: Option<Value>,
    pub set: bool,
}

/// One configured instance of a declared schema.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Instance {
    pub name: String,
    pub owner: String,
    pub values: Vec<Configured>,
}

/// Everything declared on this machine: a host's built-in schemas plus the
/// ones other local hosts registered through the store (`declared:*` state
/// rows), with the generic operations over both. Every write under a prefix
/// bumps that prefix's revision, so a declaring host can poll for edits.
#[derive(Clone)]
pub struct Registry {
    store: Option<Store>,
    builtin: Vec<Declared>,
}

/// What a declaring host reads back: the prefix's revision and every
/// instance's values, unmasked.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub revision: u64,
    pub instances: Vec<(String, Vec<UserInput>)>,
}

impl Registry {
    pub fn new(store: Option<Store>, builtin: Vec<Declared>) -> Self {
        Self { store, builtin }
    }

    pub fn store(&self) -> Option<&Store> {
        self.store.as_ref()
    }

    /// Built-in declarations first, then the stored ones.
    pub async fn declared(&self) -> Vec<Declared> {
        let mut out = self.builtin.clone();
        if let Some(store) = &self.store {
            match store.state_list(OWNER, "declared:").await {
                Ok(rows) => {
                    for (_, bytes) in rows {
                        match serde_json::from_slice::<Declared>(&bytes) {
                            Ok(d) if !out.iter().any(|b| b.capability == d.capability) => {
                                out.push(d)
                            }
                            Ok(_) => {}
                            Err(err) => tracing::warn!(?err, "stored declaration is malformed"),
                        }
                    }
                }
                Err(err) => tracing::warn!(?err, "could not read declarations"),
            }
        }
        out
    }

    /// Whether `capability` is one of this host's own declarations.
    pub fn is_builtin(&self, capability: &str) -> bool {
        self.builtin.iter().any(|b| b.capability == capability)
    }

    pub async fn find(&self, capability: &str) -> Option<Declared> {
        self.declared()
            .await
            .into_iter()
            .find(|d| d.capability == capability)
    }

    /// Register or refresh another host's schema.
    pub async fn declare(&self, declared: &Declared) -> Result<()> {
        if self
            .builtin
            .iter()
            .any(|b| b.capability == declared.capability)
        {
            bail!("`{}` is this host's own", declared.capability);
        }
        if declared.capability.trim().is_empty() || declared.owner_prefix.trim().is_empty() {
            bail!("a declaration needs a capability and an owner prefix");
        }
        // No declaration may sit on (or inside) a built-in one's rows.
        if self.builtin.iter().any(|b| {
            declared.owner_prefix.starts_with(&b.owner_prefix)
                || b.owner_prefix.starts_with(&declared.owner_prefix)
        }) {
            bail!(
                "`{}` overlaps this host's own configuration",
                declared.owner_prefix
            );
        }
        let store = self.writable()?;
        store
            .state_set(
                OWNER,
                &format!("declared:{}", declared.capability),
                &serde_json::to_vec(declared)?,
            )
            .await
    }

    /// Forget `declared` and every instance stored under its prefix.
    pub async fn drop_declaration(&self, declared: &Declared) -> Result<()> {
        let store = self.writable()?;
        for owner in store.owners(&declared.owner_prefix).await? {
            store.clear_configuration(&owner).await?;
        }
        store
            .state_delete(OWNER, &format!("declared:{}", declared.capability))
            .await?;
        self.bump(&declared.owner_prefix).await;
        Ok(())
    }

    pub async fn undeclare(&self, capability: &str) -> Result<bool> {
        let store = self.writable()?;
        store
            .state_delete(OWNER, &format!("declared:{capability}"))
            .await
    }

    /// Every declaration with its configured instances, secrets masked (the
    /// consent app's view).
    pub async fn configuration(&self) -> Result<Vec<(Declared, Vec<Instance>)>> {
        let mut out = Vec::new();
        for declared in self.declared().await {
            let instances = match &self.store {
                Some(store) => declared.instances(store).await?,
                None => Vec::new(),
            };
            out.push((declared, instances));
        }
        Ok(out)
    }

    /// Create or update one instance; returns its declaration so the host can
    /// let the capability pick the change up.
    pub async fn configure(
        &self,
        capability: &str,
        instance: &str,
        inputs: &[UserInput],
    ) -> Result<Declared> {
        let (declared, store) = self.target(capability).await?;
        let instance = if declared.single { SINGLE } else { instance };
        declared.set(store, instance, inputs).await?;
        self.bump(&declared.owner_prefix).await;
        Ok(declared)
    }

    pub async fn unconfigure(&self, capability: &str, instance: &str) -> Result<(Declared, bool)> {
        let (declared, store) = self.target(capability).await?;
        let instance = if declared.single { SINGLE } else { instance };
        let removed = declared.remove(store, instance).await?;
        self.bump(&declared.owner_prefix).await;
        Ok((declared, removed))
    }

    /// What a declaring host reads back for its prefix.
    pub async fn configured(&self, owner_prefix: &str) -> Result<Snapshot> {
        let store = self.writable()?;
        let Some(declared) = self
            .declared()
            .await
            .into_iter()
            .find(|d| d.owner_prefix == owner_prefix)
        else {
            bail!("nothing is declared under `{owner_prefix}`");
        };
        Ok(Snapshot {
            revision: self.revision(owner_prefix).await,
            instances: declared.values(store).await?,
        })
    }

    pub async fn revision(&self, owner_prefix: &str) -> u64 {
        match &self.store {
            Some(store) => store
                .state_counter(OWNER, &format!("revision:{owner_prefix}"))
                .await
                .unwrap_or(0)
                .max(0) as u64,
            None => 0,
        }
    }

    async fn bump(&self, owner_prefix: &str) {
        if let Some(store) = &self.store {
            if let Err(err) = store
                .state_add(OWNER, &format!("revision:{owner_prefix}"), 1)
                .await
            {
                tracing::warn!(?err, owner_prefix, "could not bump the revision");
            }
        }
    }

    async fn target(&self, capability: &str) -> Result<(Declared, &Store)> {
        let Some(declared) = self.find(capability).await else {
            bail!("`{capability}` declares no configuration");
        };
        Ok((declared, self.writable()?))
    }

    fn writable(&self) -> Result<&Store> {
        self.store.as_ref().ok_or_else(|| {
            anyhow::anyhow!("the store is unavailable, so configuration cannot be saved")
        })
    }
}

fn describe(value: &Value) -> String {
    match value {
        Value::Str(s) | Value::Select(s) | Value::Datetime(s) => format!("\"{s}\""),
        Value::Secret(_) => "a secret".to_string(),
        Value::Boolean(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::Daterange((a, b)) => format!("{a}..{b}"),
        Value::File(f) => format!("file {}", f.name),
        Value::Binary(b) => format!("{} bytes", b.len()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schema() -> Declared {
        Declared::new(
            "demo",
            "thing",
            vec![
                Field::new(
                    "kind",
                    InputType::Select(vec!["a".into(), "b".into()]),
                    "which",
                ),
                Field::new("url", InputType::Str, "where"),
                Field::new("key", InputType::Secret, "auth").optional(),
                Field::new("on", InputType::Boolean, "flag").default(Value::Boolean(true)),
            ],
        )
    }

    async fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let source = ezdb::KeySource::File(dir.path().join("k"));
        let store = Store::open_with(dir.path().join("icanhaz.db"), &source)
            .await
            .unwrap();
        (dir, store)
    }

    fn input(name: &str, value: Value) -> UserInput {
        UserInput {
            name: name.into(),
            value,
        }
    }

    /// B1: a multi-line text field keeps three lines byte for byte (its
    /// last newline included) through `set` and back, refuses more than
    /// `MAX_MULTILINE` bytes, and is still a `str` on the way in and out,
    /// so a value stored before it was multi-line reads the same.
    #[tokio::test]
    async fn a_multiline_value_round_trips_and_is_capped() {
        let (_dir, store) = store().await;
        let schema = Declared::new(
            "rubric",
            "rubric",
            vec![Field::new("labels", InputType::Str, "one per line").multiline()],
        )
        .single();
        let three = "clickbait: promises more\nnourishing: worth it\nrage: angers on purpose\n";
        schema
            .set(&store, SINGLE, &[input("labels", Value::Str(three.into()))])
            .await
            .expect("three lines are a value");
        let stored = schema.values(&store).await.expect("read back");
        assert_eq!(stored[0].1[0].value, Value::Str(three.into()));
        let long = "x".repeat(MAX_MULTILINE + 1);
        let err = schema
            .set(&store, SINGLE, &[input("labels", Value::Str(long))])
            .await
            .expect_err("over the cap");
        assert!(err.to_string().contains("longer than 64 KiB"), "{err}");
        // Not part of the wire's `forms` schema: a field serialises with it,
        // and one stored without it reads as single-line.
        let old: Field = serde_json::from_value(serde_json::json!({
            "name": "labels", "input_type": "str", "optional": false,
            "default": null, "description": null
        }))
        .expect("a field stored before `multiline`");
        assert!(!old.multiline);
    }

    /// Critique of B 2: a file given with `@file:` ends with a newline
    /// (`echo sk-… > key`). A value of one line loses that one newline
    /// (`\n` or `\r\n`); a value of several lines keeps every byte.
    #[test]
    fn a_file_value_of_one_line_drops_its_last_newline() {
        assert_eq!(value_from_file("sk-test\n"), "sk-test");
        assert_eq!(value_from_file("sk-test\r\n"), "sk-test");
        assert_eq!(value_from_file("sk-test"), "sk-test");
        assert_eq!(
            value_from_file("sk-test\n\n"),
            "sk-test\n\n",
            "two lines (one empty) are kept"
        );
        let three = "a: x\nb: y\nc: z\n";
        assert_eq!(value_from_file(three), three);
    }

    /// Critique of B 2: the daemon refuses a line break in a secret or a
    /// single-line text, with a sentence that does not echo a secret; a
    /// multi-line field takes one.
    #[tokio::test]
    async fn a_single_line_value_refuses_a_line_break() {
        let (_dir, store) = store().await;
        let schema = Declared::new(
            "demo",
            "thing",
            vec![
                Field::new("url", InputType::Str, "where"),
                Field::new("key", InputType::Secret, "auth").optional(),
                Field::new("notes", InputType::Str, "lines")
                    .optional()
                    .multiline(),
            ],
        );
        let err = schema
            .set(
                &store,
                "a",
                &[input("url", Value::Str("http://x\n".into()))],
            )
            .await
            .expect_err("a url of two lines");
        assert!(err.to_string().contains("`url` is one line"), "{err}");
        let err = schema
            .set(
                &store,
                "a",
                &[
                    input("url", Value::Str("http://x".into())),
                    input("key", Value::Secret("sk-secret\n".into())),
                ],
            )
            .await
            .expect_err("a key with a newline");
        assert!(
            err.to_string().contains("`key` is one line") && !err.to_string().contains("sk-secret"),
            "{err}"
        );
        // Host B 2: any control character, not only a line break.
        for bad in ["http://x\u{1b}[31m", "http://x\ty", "http://x\u{0}"] {
            let err = schema
                .set(&store, "a", &[input("url", Value::Str(bad.into()))])
                .await
                .expect_err("a control character");
            assert!(err.to_string().contains("control character"), "{err}");
        }
        schema
            .set(
                &store,
                "a",
                &[
                    input("url", Value::Str("http://x".into())),
                    input("notes", Value::Str("one\ntwo\n".into())),
                ],
            )
            .await
            .expect("a multi-line field takes line breaks");
    }

    #[test]
    fn values_round_trip_as_forms_actual_input_json() {
        let v = serde_json::to_value(Value::Secret("k".into())).unwrap();
        assert_eq!(v, serde_json::json!({"secret": "k"}));
        let t = serde_json::to_value(InputType::Select(vec!["x".into()])).unwrap();
        assert_eq!(t, serde_json::json!({"select": ["x"]}));
        assert_eq!(
            serde_json::to_value(InputType::Str).unwrap(),
            serde_json::json!("str")
        );
        let back: Value = serde_json::from_value(serde_json::json!({"boolean": true})).unwrap();
        assert_eq!(back, Value::Boolean(true));
    }

    #[test]
    fn validation_refuses_unknown_ill_typed_and_missing() {
        let s = schema();
        let err = |inputs: &[UserInput]| s.resolve(inputs, &[]).unwrap_err().to_string();
        assert!(err(&[input("nope", Value::Str("x".into()))]).contains("not a declared input"));
        assert!(err(&[input("kind", Value::Select("z".into()))]).contains("not a valid value"));
        assert!(err(&[input("kind", Value::Str("a".into()))]).contains("not a valid value"));
        assert!(err(&[input("kind", Value::Select("a".into()))]).contains("`url` is required"));
        let rows = s
            .resolve(
                &[
                    input("kind", Value::Select("a".into())),
                    input("url", Value::Str("http://x".into())),
                ],
                &[],
            )
            .unwrap();
        // Defaults fill, optional secrets are simply absent.
        assert_eq!(
            rows,
            vec![
                ("kind".to_string(), Value::Select("a".into())),
                ("url".to_string(), Value::Str("http://x".into())),
                ("on".to_string(), Value::Boolean(true)),
            ]
        );
        assert!(s.owner("").is_err());
        assert!(s.owner("a/b").is_err());
        assert_eq!(s.owner("local-1").unwrap(), "demo/local-1");
    }

    #[tokio::test]
    async fn another_host_declares_and_reads_back_with_a_revision() {
        let (_dir, store) = store().await;
        let registry = Registry::new(Some(store), vec![schema()]);
        // The host's own declaration cannot be shadowed.
        assert!(registry.declare(&schema()).await.is_err());
        let plugin = Declared {
            capability: "proxy:@ezco/noshorts".into(),
            instance_noun: "configuration".into(),
            owner_prefix: "proxy/@ezco/noshorts/".into(),
            single: true,
            fields: vec![
                Field::new("limit", InputType::Number, "how many"),
                Field::new("token", InputType::Secret, "auth").optional(),
            ],
            description: Some("Hides shorts".into()),
            application: Some("proxy".into()),
            check: None,
        };
        registry.declare(&plugin).await.unwrap();
        let listed = registry.declared().await;
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[1], plugin);
        let before = registry.configured("proxy/@ezco/noshorts/").await.unwrap();
        assert_eq!(before.revision, 0);
        assert!(before.instances.is_empty());

        // The tray writes (a single declaration ignores the instance name).
        registry
            .configure(
                "proxy:@ezco/noshorts",
                "whatever",
                &[
                    input("limit", Value::Number(3.0)),
                    input("token", Value::Secret("t".into())),
                ],
            )
            .await
            .unwrap();
        let after = registry.configured("proxy/@ezco/noshorts/").await.unwrap();
        assert_eq!(after.revision, 1);
        assert_eq!(after.instances.len(), 1);
        assert_eq!(after.instances[0].0, SINGLE);
        // Unmasked for the declaring host…
        assert!(after.instances[0]
            .1
            .contains(&input("token", Value::Secret("t".into()))));
        // …masked for the tray.
        let view = registry.configuration().await.unwrap();
        let (_, instances) = &view[1];
        assert!(instances[0]
            .values
            .iter()
            .any(|v| v.name == "token" && v.value.is_none() && v.set));

        assert!(registry.undeclare("proxy:@ezco/noshorts").await.unwrap());
        assert_eq!(registry.declared().await.len(), 1);
        assert!(registry.configured("proxy/@ezco/noshorts/").await.is_err());
    }

    #[tokio::test]
    async fn secrets_are_masked_on_read_and_kept_when_left_blank() {
        let (_dir, store) = store().await;
        let s = schema();
        s.set(
            &store,
            "one",
            &[
                input("kind", Value::Select("b".into())),
                input("url", Value::Str("http://one".into())),
                input("key", Value::Secret("hunter2".into())),
            ],
        )
        .await
        .unwrap();

        let list = s.instances(&store).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "one");
        assert_eq!(list[0].owner, "demo/one");
        let key = list[0].values.iter().find(|v| v.name == "key").unwrap();
        assert_eq!(key.value, None);
        assert!(key.set);
        let url = list[0].values.iter().find(|v| v.name == "url").unwrap();
        assert_eq!(url.value, Some(Value::Str("http://one".into())));

        // Editing with a blank secret keeps the stored one; a new one replaces it.
        s.set(
            &store,
            "one",
            &[
                input("kind", Value::Select("a".into())),
                input("url", Value::Str("http://two".into())),
                input("key", Value::Secret(String::new())),
            ],
        )
        .await
        .unwrap();
        let rows = store.configuration("demo/one").await.unwrap();
        assert!(rows.contains(&("key".to_string(), serde_json::json!({"secret": "hunter2"}))));
        assert!(rows.contains(&("url".to_string(), serde_json::json!({"str": "http://two"}))));

        assert!(s.remove(&store, "one").await.unwrap());
        assert!(!s.remove(&store, "one").await.unwrap());
        assert!(s.instances(&store).await.unwrap().is_empty());
    }
}
