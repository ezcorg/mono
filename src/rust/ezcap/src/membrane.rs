// SPDX-License-Identifier: AGPL-3.0-only
//! The membrane runtime: minted instances, narrowing, admission, counters.
//!
//! One [`Membrane`] serves one capability kind: it holds the compiled CEL
//! environment for that kind and a table of instances. Minting compiles a
//! scope; narrowing mints a child whose scope is the parent's conjoined with
//! the extra clause; rescoping conjoins in place. Admission binds a [`Call`]
//! and evaluates `allow`. A `false`, an evaluation error, or an unbound
//! variable all deny, so scopes fail closed.
//!
//! Budgets belong to a lineage. Each instance keeps its own counters, and
//! admitting a call on an instance evaluates its own `allow` against its own
//! counters *and* every ancestor's `allow` against that ancestor's counters;
//! an admitted call (and a [`Membrane::charge`]) advances the instance and
//! every ancestor. So a child's narrower budget counts its own use, the
//! parent's counts everyone's, and narrowing (even with nothing) never hands
//! back a fresh budget.

use crate::bind::{BindError, Val, bind};
use crate::env::{
    CALL_BYTES, CALL_METHOD, CALLER_KEY, CALLER_ORIGIN, CALLER_PEER, CALLER_PLUGIN, CallEnv,
    EnvError, STATE_BYTES, STATE_CALLS,
};
use crate::profile::render_line;
use crate::shape::{Decl, Shape};
use crate::types::{Capability, CapabilityError, Kind, Narrowing, Scope, ScopeError};
use cel_cxx::{Activation, Env, Program, Value};
use std::collections::HashMap;

/// The most ancestors an instance may have (host review m49/5). Admission
/// evaluates every ancestor's clause, walking the chain under whatever lock
/// the host holds, so the chain's length is the cost of every call on its
/// last instance. A host's own rule may be tighter (icanhaz allows eight
/// narrowings of a grant); this is the bound nothing gets past: eight
/// narrowings and an approval's budget above the root.
pub const MAX_ANCESTORS: usize = 9;

/// Opaque per-membrane instance id. Sturdy references (M2) wrap these.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct InstanceId(pub String);

/// Who is making the call. Every field is optional; a clause that names an
/// absent one denies.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Caller {
    pub plugin: Option<String>,
    pub key: Option<String>,
    pub peer: Option<String>,
    pub origin: Option<String>,
}

/// One invocation to admit.
#[derive(Debug, Clone, Default)]
pub struct Call {
    /// Bare method name (`set`, `open-at`).
    pub method: String,
    /// Flattened arguments by declared name (`call.args.key`).
    pub args: Vec<(String, Val)>,
    pub caller: Caller,
    /// Payload size the host attributes to this call, for `call.bytes` and `state.bytes`.
    pub bytes: i64,
}

impl Call {
    pub fn new(method: impl Into<String>) -> Self {
        Call {
            method: method.into(),
            ..Default::default()
        }
    }
    pub fn arg(mut self, name: &str, val: impl Into<Val>) -> Self {
        self.args.push((format!("call.args.{name}"), val.into()));
        self
    }
    pub fn caller(mut self, caller: Caller) -> Self {
        self.caller = caller;
        self
    }
    pub fn bytes(mut self, n: i64) -> Self {
        self.bytes = n;
        self
    }
}

/// A minted capability instance.
pub struct Instance {
    pub id: InstanceId,
    pub kind: Kind,
    pub scope: Scope,
    pub parent: Option<InstanceId>,
    pub counters: HashMap<String, i64>,
    pub revoked: bool,
    allow: Program<'static>,
    when: Program<'static>,
}

impl Instance {
    pub fn counter(&self, name: &str) -> i64 {
        self.counters.get(name).copied().unwrap_or(0)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum MembraneError {
    #[error(transparent)]
    Env(#[from] EnvError),
    #[error("scope `{field}` does not compile: {message}")]
    Compile {
        field: &'static str,
        message: String,
    },
    #[error("kind mismatch: membrane is for `{expected}`, request is for `{got}`")]
    Kind { expected: Kind, got: Kind },
    #[error("no instance `{0}`")]
    NoInstance(String),
    #[error(transparent)]
    Bind(#[from] BindError),
    /// The scope has no canonical form (see [`crate::canon`]).
    #[error("scope refused: {0}")]
    Scope(#[from] ScopeError),
    /// A child would have more than [`MAX_ANCESTORS`] above it.
    #[error("too deep: an instance has at most {MAX_ANCESTORS} ancestors")]
    TooDeep,
}

/// The runtime for one capability kind.
pub struct Membrane {
    env_model: CallEnv,
    env: Env<'static>,
    /// Extra counters the host maintains beyond `calls` and `bytes`, declared
    /// as `state.<name>`.
    extra_counters: Vec<String>,
    instances: HashMap<InstanceId, Instance>,
    next: u64,
}

impl Membrane {
    /// Build a membrane from a generated environment. `extra_counters` are
    /// host-defined `state.*` integers (`tokens`, …) the host reports after
    /// each call via [`Membrane::charge`].
    pub fn new(env_model: CallEnv, extra_counters: &[&str]) -> Result<Membrane, MembraneError> {
        Self::with_builder(env_model, extra_counters, |b| b)
    }

    /// Like [`Membrane::new`], with a hook to register host-specific
    /// variables and functions (`time`, `request`, …) on the builder.
    pub fn with_builder(
        env_model: CallEnv,
        extra_counters: &[&str],
        customize: impl FnOnce(cel_cxx::EnvBuilder<'static>) -> cel_cxx::EnvBuilder<'static>,
    ) -> Result<Membrane, MembraneError> {
        let mut builder = env_model.apply(Env::builder())?;
        for name in extra_counters {
            builder = builder
                .declare_variable::<i64>(format!("state.{name}"))
                .map_err(|e| EnvError::Cel(e.to_string()))?;
        }
        let builder = customize(builder);
        let env = builder.build().map_err(|e| EnvError::Cel(e.to_string()))?;
        Ok(Membrane {
            env_model,
            env,
            extra_counters: extra_counters.iter().map(|s| s.to_string()).collect(),
            instances: HashMap::new(),
            next: 1,
        })
    }

    pub fn kind(&self) -> &Kind {
        &self.env_model.kind
    }

    pub fn env(&self) -> &CallEnv {
        &self.env_model
    }

    /// Compile both scope fields against this kind's environment. This is
    /// the load-time check: a clause naming an argument the interface does
    /// not have fails here.
    pub fn check(&self, scope: &Scope) -> Result<(), MembraneError> {
        self.compile(scope).map(|_| ())
    }

    /// Only canonical text is compiled: what cel-cpp evaluates is then the
    /// text the consent prompt showed and the grant stores, whatever a
    /// caller first wrote. A scope that is not already canonical is refused
    /// rather than canonicalised here, so a host path that skipped
    /// [`Scope::canonical`] (and would store or show the raw text) fails
    /// closed instead of silently diverging from what is enforced.
    fn compile(
        &self,
        scope: &Scope,
    ) -> Result<(Program<'static>, Program<'static>), MembraneError> {
        let canonical = scope.canonical()?;
        for (field, given, want) in [
            ("when", &scope.when, &canonical.when),
            ("allow", &scope.allow, &canonical.allow),
        ] {
            if given != want {
                return Err(MembraneError::Compile {
                    field,
                    message: format!(
                        "not in canonical form (pass it through `Scope::canonical`: `{want}`)"
                    ),
                });
            }
        }
        let when = self
            .env
            .compile(&scope.when)
            .map_err(|e| MembraneError::Compile {
                field: "when",
                message: e.to_string(),
            })?;
        let allow = self
            .env
            .compile(&scope.allow)
            .map_err(|e| MembraneError::Compile {
                field: "allow",
                message: e.to_string(),
            })?;
        Ok((when, allow))
    }

    /// Mint a root instance from a request.
    pub fn mint(&mut self, cap: &Capability) -> Result<InstanceId, MembraneError> {
        if cap.kind != self.env_model.kind {
            return Err(MembraneError::Kind {
                expected: self.env_model.kind.clone(),
                got: cap.kind.clone(),
            });
        }
        self.insert(cap.scope.clone(), None)
    }

    /// Mint a child of `parent` whose scope is `parent && extra`.
    ///
    /// A revoked parent has nothing left to narrow: it is refused as if it
    /// were unknown, so a child cannot outlive its parent's revocation. Each
    /// clause of `extra` must compile on its own before it is conjoined:
    /// conjunction is textual, and a clause that only parses once glued to
    /// the parent (`true) || (true`) would escape its parentheses and widen
    /// the child instead of narrowing it.
    pub fn narrow(
        &mut self,
        parent: &InstanceId,
        extra: &Narrowing,
    ) -> Result<InstanceId, MembraneError> {
        let parent_scope = self
            .instances
            .get(parent)
            .filter(|inst| !inst.revoked)
            .ok_or_else(|| MembraneError::NoInstance(parent.0.clone()))?
            .scope
            .clone();
        self.check_clause("when", extra.when.as_deref())?;
        self.check_clause("allow", extra.allow.as_deref())?;
        self.insert(parent_scope.narrowed(extra), Some(parent.clone()))
    }

    /// Tighten an instance where it stands: its scope becomes
    /// `scope && extra`, recompiled, with its id, its counters and its
    /// children kept. Descendants are bound by the new clause because
    /// admission walks ancestors; their own scope text is not rewritten here
    /// (a host that displays it conjoins it itself). The clause checks are
    /// [`Membrane::narrow`]'s, for the same reason: each clause must compile
    /// on its own before it is glued on. A revoked instance is refused as
    /// unknown. Returns the new scope.
    pub fn rescope(&mut self, id: &InstanceId, extra: &Narrowing) -> Result<Scope, MembraneError> {
        let scope = self
            .instances
            .get(id)
            .filter(|inst| !inst.revoked)
            .ok_or_else(|| MembraneError::NoInstance(id.0.clone()))?
            .scope
            .narrowed(extra);
        self.check_clause("when", extra.when.as_deref())?;
        self.check_clause("allow", extra.allow.as_deref())?;
        let (when, allow) = self.compile(&scope)?;
        let inst = self
            .instances
            .get_mut(id)
            .ok_or_else(|| MembraneError::NoInstance(id.0.clone()))?;
        inst.scope = scope.clone();
        inst.when = when;
        inst.allow = allow;
        Ok(scope)
    }

    /// Move an instance to `scope` where it stands: recompiled, with its id,
    /// its counters and its children kept. Unlike [`Membrane::rescope`] this
    /// does not conjoin, so it can widen the instance's own clause: it is for
    /// a host that keeps a *copy* of a grant held elsewhere (witmproxy's
    /// mirror of what the daemon holds), where the scope is absolute and the
    /// authority to set it is the holder's, not a caller's. A revoked or
    /// unknown instance is refused; a scope that is not canonical or does not
    /// compile changes nothing.
    pub fn set_scope(&mut self, id: &InstanceId, scope: &Scope) -> Result<(), MembraneError> {
        if !self.instances.get(id).is_some_and(|inst| !inst.revoked) {
            return Err(MembraneError::NoInstance(id.0.clone()));
        }
        let (when, allow) = self.compile(scope)?;
        let inst = self
            .instances
            .get_mut(id)
            .ok_or_else(|| MembraneError::NoInstance(id.0.clone()))?;
        inst.scope = scope.clone();
        inst.when = when;
        inst.allow = allow;
        Ok(())
    }

    /// The instance and its ancestors, nearest first. `None` when the
    /// instance or any ancestor is unknown or revoked: a lineage with a gap
    /// admits nothing. (Revocation cascades, so a revoked ancestor normally
    /// means a revoked instance too; this does not rely on it.)
    fn lineage(&self, id: &InstanceId) -> Option<Vec<&Instance>> {
        let mut chain = Vec::new();
        let mut cur = Some(id);
        while let Some(at) = cur {
            let inst = self.instances.get(at).filter(|i| !i.revoked)?;
            chain.push(inst);
            cur = inst.parent.as_ref();
        }
        Some(chain)
    }

    /// The ids of an instance and its ancestors, for advancing counters.
    fn lineage_ids(&self, id: &InstanceId) -> Vec<InstanceId> {
        let mut ids = Vec::new();
        let mut cur = Some(id.clone());
        while let Some(at) = cur {
            let Some(inst) = self.instances.get(&at) else {
                break;
            };
            cur = inst.parent.clone();
            ids.push(at);
        }
        ids
    }

    /// Mint a child of `parent` with `scope` as it stands, not conjoined:
    /// what a host restoring a persisted lineage does, holding each child's
    /// scope text but not the clauses that produced it. Nothing is widened
    /// by taking the text as given, since admitting on the child evaluates
    /// the parent's clause too (and the parent's parent's); the child's own
    /// text only ever narrows further. A revoked or unknown parent is
    /// refused, as for [`Membrane::narrow`].
    pub fn mint_child(
        &mut self,
        parent: &InstanceId,
        scope: &Scope,
    ) -> Result<InstanceId, MembraneError> {
        if !self.instances.get(parent).is_some_and(|inst| !inst.revoked) {
            return Err(MembraneError::NoInstance(parent.0.clone()));
        }
        self.insert(scope.clone(), Some(parent.clone()))
    }

    /// Compile one clause of a narrowing standalone. An empty clause adds
    /// nothing and is fine.
    fn check_clause(&self, field: &'static str, clause: Option<&str>) -> Result<(), MembraneError> {
        let Some(clause) = clause.map(str::trim).filter(|c| !c.is_empty()) else {
            return Ok(());
        };
        // A clause that parses is one expression, so conjoined in
        // parentheses it stays inside them; and it must already be the
        // canonical text, which is what the conjunction will store.
        let canonical = crate::canon::canonical(clause)
            .map_err(|error| MembraneError::Scope(ScopeError { field, error }))?;
        if canonical != clause {
            return Err(MembraneError::Compile {
                field,
                message: format!("not in canonical form (`{canonical}`)"),
            });
        }
        self.env
            .compile(clause)
            .map(|_| ())
            .map_err(|e| MembraneError::Compile {
                field,
                message: e.to_string(),
            })
    }

    fn insert(
        &mut self,
        scope: Scope,
        parent: Option<InstanceId>,
    ) -> Result<InstanceId, MembraneError> {
        // The child's ancestors are its parent's plus the parent: refused
        // before anything is compiled or counted.
        if let Some(parent) = &parent
            && self.lineage_ids(parent).len() > MAX_ANCESTORS
        {
            return Err(MembraneError::TooDeep);
        }
        let (when, allow) = self.compile(&scope)?;
        let id = InstanceId(format!("i-{}", self.next));
        self.next += 1;
        let mut counters: HashMap<String, i64> = HashMap::new();
        counters.insert("calls".to_string(), 0);
        counters.insert("bytes".to_string(), 0);
        for c in &self.extra_counters {
            counters.insert(c.clone(), 0);
        }
        self.instances.insert(
            id.clone(),
            Instance {
                id: id.clone(),
                kind: self.env_model.kind.clone(),
                scope,
                parent,
                counters,
                revoked: false,
                allow,
                when,
            },
        );
        Ok(id)
    }

    pub fn get(&self, id: &InstanceId) -> Option<&Instance> {
        self.instances.get(id)
    }

    /// Revoke an instance and everything narrowed from it.
    pub fn revoke(&mut self, id: &InstanceId) {
        let mut stack = vec![id.clone()];
        while let Some(cur) = stack.pop() {
            if let Some(inst) = self.instances.get_mut(&cur) {
                inst.revoked = true;
            }
            for (child_id, child) in &self.instances {
                if child.parent.as_ref() == Some(&cur) && !child.revoked {
                    stack.push(child_id.clone());
                }
            }
        }
    }

    /// Evaluate `when` for an event. The host binds its event variables
    /// through `bind_event`; `false`, an error, or an unbound variable all
    /// mean "do not run".
    pub fn admit_event(
        &self,
        id: &InstanceId,
        bind_event: impl FnOnce(Activation<'static>) -> Result<Activation<'static>, cel_cxx::Error>,
    ) -> bool {
        // Every `when` in the lineage must hold, so an ancestor rescoped in
        // place constrains the children narrowed from it.
        let Some(chain) = self.lineage(id) else {
            return false;
        };
        let Ok(act) = bind_event(Activation::new()) else {
            return false;
        };
        chain
            .iter()
            .all(|inst| matches!(inst.when.evaluate(&act), Ok(Value::Bool(true))))
    }

    /// Evaluate `allow` for a call on the instance and on every ancestor,
    /// each against its own counters. On admission `calls` and `bytes`
    /// advance on all of them. On denial the error carries, rendered as
    /// sentences, the scope of the nearest instance that refused.
    pub fn admit(&mut self, id: &InstanceId, call: &Call) -> Result<(), CapabilityError> {
        let Some(chain) = self.lineage(id) else {
            return Err(CapabilityError::Unavailable);
        };
        for inst in &chain {
            let admitted = match self.activation(inst, call, Counters::Spent) {
                Ok(act) => matches!(inst.allow.evaluate(&act), Ok(Value::Bool(true))),
                Err(_) => false,
            };
            if !admitted {
                return Err(CapabilityError::Denied(render_line(&inst.scope.allow)));
            }
        }
        for at in self.lineage_ids(id) {
            if let Some(inst) = self.instances.get_mut(&at) {
                *inst.counters.entry("calls".to_string()).or_insert(0) += 1;
                *inst.counters.entry("bytes".to_string()).or_insert(0) += call.bytes;
            }
        }
        Ok(())
    }

    /// Whether `call`, refused by [`Membrane::admit`], would have been
    /// admitted had nothing been spent: every `allow` of the lineage
    /// evaluated again with the instances' own counters (`state.*`) at
    /// zero, the call itself (`call.*`, `caller.*`) exactly as it is. So a
    /// refusal for what the grant has used (`state.day_tokens < 50000`) is
    /// told from one for the request alone (too large by itself, a method
    /// the scope does not allow), structurally, without reading the
    /// scope's text. On the refusal path only: one more evaluation. An
    /// unknown or revoked instance is not "spent": `false`.
    ///
    /// Every counter is zeroed, a host's charge for this very call before
    /// it asked included (inference reserves a request's tokens first): so
    /// a budget smaller than one request reads as spent too. That is the
    /// budget refusing, not the request's shape.
    pub fn admits_unspent(&self, id: &InstanceId, call: &Call) -> bool {
        let Some(chain) = self.lineage(id) else {
            return false;
        };
        chain
            .iter()
            .all(|inst| match self.activation(inst, call, Counters::Zero) {
                Ok(act) => matches!(inst.allow.evaluate(&act), Ok(Value::Bool(true))),
                Err(_) => false,
            })
    }

    /// Advance a host-defined counter after a call (e.g. tokens actually
    /// consumed), on the instance and every ancestor: what a child spends
    /// comes out of its parent's budget too.
    pub fn charge(&mut self, id: &InstanceId, counter: &str, amount: i64) {
        for at in self.lineage_ids(id) {
            if let Some(inst) = self.instances.get_mut(&at) {
                *inst.counters.entry(counter.to_string()).or_insert(0) += amount;
            }
        }
    }

    /// Put back an instance's own counters as a host persisted them, on
    /// that instance alone: each instance of a lineage was persisted with
    /// its own figures (which already include its descendants' spend), so
    /// restoring each one's must not carry them to its ancestors again.
    pub fn restore_counters(&mut self, id: &InstanceId, counters: &HashMap<String, i64>) {
        if let Some(inst) = self.instances.get_mut(id) {
            for (name, value) in counters {
                inst.counters.insert(name.clone(), *value);
            }
        }
    }

    /// Set a host-defined counter to `value` on the instance and every
    /// ancestor: for a figure the host keeps itself and every instance in
    /// the lineage must see the same (an inference provider's spend today,
    /// which is no one grant's). [`Membrane::charge`] would shift each
    /// ancestor by the child's difference, which is wrong for a figure
    /// that is not a sum of the lineage's own use.
    pub fn set_counter(&mut self, id: &InstanceId, counter: &str, value: i64) {
        for at in self.lineage_ids(id) {
            if let Some(inst) = self.instances.get_mut(&at) {
                inst.counters.insert(counter.to_string(), value);
            }
        }
    }

    fn activation(
        &self,
        inst: &Instance,
        call: &Call,
        counters: Counters,
    ) -> Result<Activation<'static>, MembraneError> {
        let counter = |name: &str| match counters {
            Counters::Spent => inst.counter(name),
            Counters::Zero => 0,
        };
        let mut act = Activation::new();
        let s = |v: &str| Val::Str(v.to_string());
        act = bind(act, CALL_METHOD, &Shape::String, &s(&call.method))?;
        act = bind(act, CALL_BYTES, &Shape::Int, &Val::Int(call.bytes))?;
        for (name, value) in [
            (CALLER_PLUGIN, &call.caller.plugin),
            (CALLER_KEY, &call.caller.key),
            (CALLER_PEER, &call.caller.peer),
            (CALLER_ORIGIN, &call.caller.origin),
        ] {
            if let Some(v) = value {
                act = bind(act, name, &Shape::String, &s(v))?;
            }
        }
        act = bind(act, STATE_CALLS, &Shape::Int, &Val::Int(counter("calls")))?;
        act = bind(act, STATE_BYTES, &Shape::Int, &Val::Int(counter("bytes")))?;
        for c in &self.extra_counters {
            act = bind(
                act,
                &format!("state.{c}"),
                &Shape::Int,
                &Val::Int(counter(c)),
            )?;
        }
        for (name, val) in &call.args {
            if let Some(decl) = self.decl(name)
                && decl.shape.is_bindable()
            {
                act = bind(act, name, &decl.shape, val)?;
            }
        }
        Ok(act)
    }

    fn decl(&self, name: &str) -> Option<&Decl> {
        self.env_model.decls.iter().find(|d| d.name == name)
    }
}

/// What `state.*` is bound to in an activation: the instance's counters as
/// spent, or every one at zero ([`Membrane::admits_unspent`]).
#[derive(Clone, Copy)]
enum Counters {
    Spent,
    Zero,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn membrane() -> Membrane {
        let mut resolve = wit_parser::Resolve::default();
        resolve
            .push_str(
                "kv.wit",
                "package example:kv@0.1.0;\ninterface store { get: func(key: string) -> option<string>; }\n",
            )
            .expect("test WIT parses");
        let env = CallEnv::for_kind(&resolve, &Kind::new("example:kv/store"))
            .expect("test interface has an environment");
        Membrane::new(env, &[]).expect("membrane builds")
    }

    /// Revocation cascades, so an instance under a revoked ancestor is
    /// normally revoked itself. Admission does not rely on that: with only
    /// the ancestor's flag set, the lineage walk still refuses.
    #[test]
    fn the_lineage_walk_refuses_under_a_revoked_ancestor_on_its_own() {
        let mut m = membrane();
        let root = m
            .mint(&Capability::new("example:kv/store", Scope::unrestricted()))
            .expect("minted");
        let child = m.mint_child(&root, &Scope::unrestricted()).expect("child");
        let call = Call::new("get").arg("key", "k");
        assert!(m.admit(&child, &call).is_ok());
        if let Some(inst) = m.instances.get_mut(&root) {
            inst.revoked = true;
        }
        assert!(m.instances.get(&child).is_some_and(|i| !i.revoked));
        assert_eq!(m.admit(&child, &call), Err(CapabilityError::Unavailable));
        assert!(!m.admit_event(&child, Ok));
    }

    #[test]
    fn a_child_minted_with_its_own_text_is_still_bound_by_its_parent() {
        let mut m = membrane();
        let root = m
            .mint(&Capability::new(
                "example:kv/store",
                Scope::allow("state.calls < 2"),
            ))
            .expect("minted");
        // The child's text alone admits anything; the parent's budget holds.
        let child = m.mint_child(&root, &Scope::unrestricted()).expect("child");
        let call = Call::new("get").arg("key", "k");
        assert!(m.admit(&child, &call).is_ok());
        assert!(m.admit(&child, &call).is_ok());
        assert!(m.admit(&child, &call).is_err());
        m.revoke(&root);
        assert!(m.mint_child(&root, &Scope::unrestricted()).is_err());
    }
}
