// SPDX-License-Identifier: AGPL-3.0-only
//! `icanhaz call <application> <interface> <function> [<argument>…]`:
//! calling what any registered application serves through the daemon, with
//! no stubs compiled in (`docs/call.md`, the design).
//!
//! ```text
//! operator.declared-wit ─▶ the declaration's WIT ─▶ sig_of (the gate's own reader)
//!        WAVE arguments ─▶ Value ─▶ encode ─┐
//! broker.request-scoped ─▶ grant ───────────┼─▶ invoke through the daemon ─▶ decode ─▶ WAVE
//!                      revoke ◀── always ───┘
//! ```
//!
//! The types come from the daemon (the application's current declaration
//! that serves the interface), so the command and the gate cannot disagree
//! about one. Arguments and results are WAVE, the component model's own
//! value notation, through the `wasm-wave` crate over the daemon's [`Ty`]
//! and [`Value`]: [`Ty`] implements its `WasmType`; its `WasmValue` is
//! implemented on [`Typed`], a value with its type beside it, because
//! WAVE's printer asks a value for its field, case and flag names, which
//! [`Value`] keeps as indices into its type.

use std::borrow::Cow;
use std::time::Duration;

use anyhow::Context as _;
use bytes::Bytes;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use wasm_wave::wasm::{WasmType, WasmTypeKind, WasmValue, WasmValueError};
use wrpc_transport::Invoke as _;

use crate::wit_value::{self, FuncSig, Ty, Value};

// ==============================================================================
// WAVE over the daemon's types and values
// ==============================================================================

impl WasmType for Ty {
    fn kind(&self) -> WasmTypeKind {
        match self {
            Ty::Bool => WasmTypeKind::Bool,
            Ty::U8 => WasmTypeKind::U8,
            Ty::U16 => WasmTypeKind::U16,
            Ty::U32 => WasmTypeKind::U32,
            Ty::U64 => WasmTypeKind::U64,
            Ty::S8 => WasmTypeKind::S8,
            Ty::S16 => WasmTypeKind::S16,
            Ty::S32 => WasmTypeKind::S32,
            Ty::S64 => WasmTypeKind::S64,
            Ty::F32 => WasmTypeKind::F32,
            Ty::F64 => WasmTypeKind::F64,
            Ty::Char => WasmTypeKind::Char,
            Ty::String => WasmTypeKind::String,
            Ty::List(_) => WasmTypeKind::List,
            Ty::Record(_) => WasmTypeKind::Record,
            Ty::Tuple(_) => WasmTypeKind::Tuple,
            Ty::Variant(_) => WasmTypeKind::Variant,
            Ty::Enum(_) => WasmTypeKind::Enum,
            Ty::Option(_) => WasmTypeKind::Option,
            Ty::Result { .. } => WasmTypeKind::Result,
            Ty::Flags(_) => WasmTypeKind::Flags,
        }
    }

    fn list_element_type(&self) -> Option<Self> {
        match self {
            Ty::List(t) => Some((**t).clone()),
            _ => None,
        }
    }

    fn record_fields(&self) -> Box<dyn Iterator<Item = (Cow<'_, str>, Self)> + '_> {
        match self {
            Ty::Record(fields) => Box::new(
                fields
                    .iter()
                    .map(|(n, t)| (Cow::from(n.as_str()), t.clone())),
            ),
            _ => Box::new(std::iter::empty()),
        }
    }

    fn tuple_element_types(&self) -> Box<dyn Iterator<Item = Self> + '_> {
        match self {
            Ty::Tuple(tys) => Box::new(tys.iter().cloned()),
            _ => Box::new(std::iter::empty()),
        }
    }

    fn variant_cases(&self) -> Box<dyn Iterator<Item = (Cow<'_, str>, Option<Self>)> + '_> {
        match self {
            Ty::Variant(cases) => Box::new(
                cases
                    .iter()
                    .map(|(n, t)| (Cow::from(n.as_str()), t.clone())),
            ),
            _ => Box::new(std::iter::empty()),
        }
    }

    fn enum_cases(&self) -> Box<dyn Iterator<Item = Cow<'_, str>> + '_> {
        match self {
            Ty::Enum(cases) => Box::new(cases.iter().map(|n| Cow::from(n.as_str()))),
            _ => Box::new(std::iter::empty()),
        }
    }

    fn option_some_type(&self) -> Option<Self> {
        match self {
            Ty::Option(t) => Some((**t).clone()),
            _ => None,
        }
    }

    fn result_types(&self) -> Option<(Option<Self>, Option<Self>)> {
        match self {
            Ty::Result { ok, err } => Some((ok.as_deref().cloned(), err.as_deref().cloned())),
            _ => None,
        }
    }

    fn flags_names(&self) -> Box<dyn Iterator<Item = Cow<'_, str>> + '_> {
        match self {
            Ty::Flags(names) => Box::new(names.iter().map(|n| Cow::from(n.as_str()))),
            _ => Box::new(std::iter::empty()),
        }
    }
}

/// A daemon [`Value`] with its [`Ty`]: what WAVE reads and writes.
#[derive(Debug, Clone, PartialEq)]
pub struct Typed {
    pub ty: Ty,
    pub value: Value,
}

impl Typed {
    fn of(ty: Ty, value: Value) -> Self {
        Self { ty, value }
    }

    fn child<'a>(ty: &Ty, value: &Value) -> Cow<'a, Self> {
        Cow::Owned(Self::of(ty.clone(), value.clone()))
    }
}

fn wrong(ty: &Ty, what: &str) -> WasmValueError {
    WasmValueError::Other(format!("{what} does not fit {ty:?}"))
}

fn index_of(names: impl Iterator<Item = String>, name: &str) -> Option<u32> {
    names
        .enumerate()
        .find(|(_, n)| n == name)
        .and_then(|(i, _)| u32::try_from(i).ok())
}

impl WasmValue for Typed {
    type Type = Ty;

    fn kind(&self) -> WasmTypeKind {
        self.ty.kind()
    }

    fn make_bool(v: bool) -> Self {
        Self::of(Ty::Bool, Value::Bool(v))
    }
    fn make_s8(v: i8) -> Self {
        Self::of(Ty::S8, Value::S8(v))
    }
    fn make_s16(v: i16) -> Self {
        Self::of(Ty::S16, Value::S16(v))
    }
    fn make_s32(v: i32) -> Self {
        Self::of(Ty::S32, Value::S32(v))
    }
    fn make_s64(v: i64) -> Self {
        Self::of(Ty::S64, Value::S64(v))
    }
    fn make_u8(v: u8) -> Self {
        Self::of(Ty::U8, Value::U8(v))
    }
    fn make_u16(v: u16) -> Self {
        Self::of(Ty::U16, Value::U16(v))
    }
    fn make_u32(v: u32) -> Self {
        Self::of(Ty::U32, Value::U32(v))
    }
    fn make_u64(v: u64) -> Self {
        Self::of(Ty::U64, Value::U64(v))
    }
    fn make_f32(v: f32) -> Self {
        Self::of(Ty::F32, Value::F32(v))
    }
    fn make_f64(v: f64) -> Self {
        Self::of(Ty::F64, Value::F64(v))
    }
    fn make_char(v: char) -> Self {
        Self::of(Ty::Char, Value::Char(v))
    }
    fn make_string(v: Cow<str>) -> Self {
        Self::of(Ty::String, Value::String(v.into_owned()))
    }

    fn make_list(ty: &Ty, vals: impl IntoIterator<Item = Self>) -> Result<Self, WasmValueError> {
        let Ty::List(elem) = ty else {
            return Err(wrong(ty, "a list"));
        };
        let vals: Vec<Value> = vals.into_iter().map(|v| v.value).collect();
        // `list<u8>` is one allocation in the daemon's model.
        let value = if **elem == Ty::U8 {
            Value::Bytes(
                vals.into_iter()
                    .map(|v| match v {
                        Value::U8(b) => Ok(b),
                        _ => Err(wrong(ty, "an element")),
                    })
                    .collect::<Result<_, _>>()?,
            )
        } else {
            Value::List(vals)
        };
        Ok(Self::of(ty.clone(), value))
    }

    fn make_record<'a>(
        ty: &Ty,
        fields: impl IntoIterator<Item = (&'a str, Self)>,
    ) -> Result<Self, WasmValueError> {
        let Ty::Record(decl) = ty else {
            return Err(wrong(ty, "a record"));
        };
        let mut given: Vec<(&str, Value)> = fields.into_iter().map(|(n, v)| (n, v.value)).collect();
        let mut out = Vec::with_capacity(decl.len());
        for (name, _) in decl {
            let at = given
                .iter()
                .position(|(n, _)| n == name)
                .ok_or_else(|| WasmValueError::MissingField(name.clone()))?;
            out.push(given.swap_remove(at).1);
        }
        if let Some((extra, _)) = given.first() {
            return Err(WasmValueError::UnknownField((*extra).to_string()));
        }
        Ok(Self::of(ty.clone(), Value::Record(out)))
    }

    fn make_tuple(ty: &Ty, vals: impl IntoIterator<Item = Self>) -> Result<Self, WasmValueError> {
        let Ty::Tuple(tys) = ty else {
            return Err(wrong(ty, "a tuple"));
        };
        let vals: Vec<Value> = vals.into_iter().map(|v| v.value).collect();
        if vals.len() != tys.len() {
            return Err(WasmValueError::WrongNumberOfTupleValues {
                want: tys.len(),
                got: vals.len(),
            });
        }
        Ok(Self::of(ty.clone(), Value::Tuple(vals)))
    }

    fn make_variant(ty: &Ty, case: &str, val: Option<Self>) -> Result<Self, WasmValueError> {
        let Ty::Variant(cases) = ty else {
            return Err(wrong(ty, "a variant"));
        };
        let at = index_of(cases.iter().map(|(n, _)| n.clone()), case)
            .ok_or_else(|| WasmValueError::UnknownCase(case.to_string()))?;
        Ok(Self::of(
            ty.clone(),
            Value::Variant(at, val.map(|v| Box::new(v.value))),
        ))
    }

    fn make_enum(ty: &Ty, case: &str) -> Result<Self, WasmValueError> {
        let Ty::Enum(cases) = ty else {
            return Err(wrong(ty, "an enum"));
        };
        let at = index_of(cases.iter().cloned(), case)
            .ok_or_else(|| WasmValueError::UnknownCase(case.to_string()))?;
        Ok(Self::of(ty.clone(), Value::Enum(at)))
    }

    fn make_option(ty: &Ty, val: Option<Self>) -> Result<Self, WasmValueError> {
        Ok(Self::of(
            ty.clone(),
            Value::Option(val.map(|v| Box::new(v.value))),
        ))
    }

    fn make_result(
        ty: &Ty,
        val: Result<Option<Self>, Option<Self>>,
    ) -> Result<Self, WasmValueError> {
        let boxed = |v: Option<Self>| v.map(|v| Box::new(v.value));
        Ok(Self::of(
            ty.clone(),
            Value::Result(val.map(boxed).map_err(boxed)),
        ))
    }

    fn make_flags<'a>(
        ty: &Ty,
        names: impl IntoIterator<Item = &'a str>,
    ) -> Result<Self, WasmValueError> {
        let Ty::Flags(decl) = ty else {
            return Err(wrong(ty, "flags"));
        };
        let mut set = vec![false; decl.len()];
        for name in names {
            let at = decl
                .iter()
                .position(|n| n == name)
                .ok_or_else(|| WasmValueError::UnknownCase(name.to_string()))?;
            set[at] = true;
        }
        Ok(Self::of(ty.clone(), Value::Flags(set)))
    }

    // The writer calls these only for the kind `kind()` says, which is the
    // type's; a value that does not match its type is a bug of the decoder,
    // and reads as the type's zero rather than panicking a printer.
    fn unwrap_bool(&self) -> bool {
        matches!(self.value, Value::Bool(true))
    }
    fn unwrap_s8(&self) -> i8 {
        if let Value::S8(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_s16(&self) -> i16 {
        if let Value::S16(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_s32(&self) -> i32 {
        if let Value::S32(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_s64(&self) -> i64 {
        if let Value::S64(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_u8(&self) -> u8 {
        if let Value::U8(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_u16(&self) -> u16 {
        if let Value::U16(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_u32(&self) -> u32 {
        if let Value::U32(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_u64(&self) -> u64 {
        if let Value::U64(v) = self.value {
            v
        } else {
            0
        }
    }
    fn unwrap_f32(&self) -> f32 {
        if let Value::F32(v) = self.value {
            v
        } else {
            0.0
        }
    }
    fn unwrap_f64(&self) -> f64 {
        if let Value::F64(v) = self.value {
            v
        } else {
            0.0
        }
    }
    fn unwrap_char(&self) -> char {
        if let Value::Char(v) = self.value {
            v
        } else {
            '\0'
        }
    }
    fn unwrap_string(&self) -> Cow<'_, str> {
        match &self.value {
            Value::String(s) => Cow::from(s.as_str()),
            _ => Cow::from(""),
        }
    }
    fn unwrap_list(&self) -> Box<dyn Iterator<Item = Cow<'_, Self>> + '_> {
        match (&self.ty, &self.value) {
            (Ty::List(_), Value::Bytes(bytes)) => Box::new(
                bytes
                    .iter()
                    .map(|b| Cow::Owned(Self::of(Ty::U8, Value::U8(*b)))),
            ),
            (Ty::List(elem), Value::List(vals)) => {
                Box::new(vals.iter().map(move |v| Self::child(elem, v)))
            }
            _ => Box::new(std::iter::empty()),
        }
    }
    fn unwrap_record(&self) -> Box<dyn Iterator<Item = (Cow<'_, str>, Cow<'_, Self>)> + '_> {
        match (&self.ty, &self.value) {
            (Ty::Record(fields), Value::Record(vals)) => Box::new(
                fields
                    .iter()
                    .zip(vals)
                    .map(|((n, t), v)| (Cow::from(n.as_str()), Self::child(t, v))),
            ),
            _ => Box::new(std::iter::empty()),
        }
    }
    fn unwrap_tuple(&self) -> Box<dyn Iterator<Item = Cow<'_, Self>> + '_> {
        match (&self.ty, &self.value) {
            (Ty::Tuple(tys), Value::Tuple(vals)) => {
                Box::new(tys.iter().zip(vals).map(|(t, v)| Self::child(t, v)))
            }
            _ => Box::new(std::iter::empty()),
        }
    }
    fn unwrap_variant(&self) -> (Cow<'_, str>, Option<Cow<'_, Self>>) {
        match (&self.ty, &self.value) {
            (Ty::Variant(cases), Value::Variant(at, payload)) => match cases.get(*at as usize) {
                Some((name, ty)) => (
                    Cow::from(name.as_str()),
                    ty.as_ref()
                        .zip(payload.as_deref())
                        .map(|(t, v)| Self::child(t, v)),
                ),
                None => (Cow::from(""), None),
            },
            _ => (Cow::from(""), None),
        }
    }
    fn unwrap_enum(&self) -> Cow<'_, str> {
        match (&self.ty, &self.value) {
            (Ty::Enum(cases), Value::Enum(at)) => cases
                .get(*at as usize)
                .map_or(Cow::from(""), |n| Cow::from(n.as_str())),
            _ => Cow::from(""),
        }
    }
    fn unwrap_option(&self) -> Option<Cow<'_, Self>> {
        match (&self.ty, &self.value) {
            (Ty::Option(t), Value::Option(Some(v))) => Some(Self::child(t, v)),
            _ => None,
        }
    }
    fn unwrap_result(&self) -> Result<Option<Cow<'_, Self>>, Option<Cow<'_, Self>>> {
        match (&self.ty, &self.value) {
            (Ty::Result { ok, .. }, Value::Result(Ok(v))) => Ok(ok
                .as_deref()
                .zip(v.as_deref())
                .map(|(t, v)| Self::child(t, v))),
            (Ty::Result { err, .. }, Value::Result(Err(v))) => Err(err
                .as_deref()
                .zip(v.as_deref())
                .map(|(t, v)| Self::child(t, v))),
            _ => Ok(None),
        }
    }
    fn unwrap_flags(&self) -> Box<dyn Iterator<Item = Cow<'_, str>> + '_> {
        match (&self.ty, &self.value) {
            (Ty::Flags(names), Value::Flags(set)) => Box::new(
                names
                    .iter()
                    .zip(set)
                    .filter(|(_, on)| **on)
                    .map(|(n, _)| Cow::from(n.as_str())),
            ),
            _ => Box::new(std::iter::empty()),
        }
    }
}

/// `text` (WAVE) as a value of `ty`.
pub fn parse(ty: &Ty, text: &str) -> Result<Value, String> {
    wasm_wave::from_str::<Typed>(ty, text)
        .map(|t| t.value)
        .map_err(|e| e.to_string())
}

/// `value` of `ty` as WAVE: strings escaped, so nothing an application
/// sends reaches a terminal raw.
pub fn print(ty: &Ty, value: &Value) -> Result<String, String> {
    wasm_wave::to_string(&Typed::of(ty.clone(), value.clone())).map_err(|e| e.to_string())
}

/// `ty` as WIT spells it, for an error that names a parameter's type.
pub fn wit_name(ty: &Ty) -> String {
    let list = |tys: &mut dyn Iterator<Item = String>| tys.collect::<Vec<_>>().join(", ");
    match ty {
        Ty::Bool => "bool".into(),
        Ty::U8 => "u8".into(),
        Ty::U16 => "u16".into(),
        Ty::U32 => "u32".into(),
        Ty::U64 => "u64".into(),
        Ty::S8 => "s8".into(),
        Ty::S16 => "s16".into(),
        Ty::S32 => "s32".into(),
        Ty::S64 => "s64".into(),
        Ty::F32 => "f32".into(),
        Ty::F64 => "f64".into(),
        Ty::Char => "char".into(),
        Ty::String => "string".into(),
        Ty::List(t) => format!("list<{}>", wit_name(t)),
        Ty::Record(f) => format!(
            "record {{ {} }}",
            list(&mut f.iter().map(|(n, t)| format!("{n}: {}", wit_name(t))))
        ),
        Ty::Tuple(t) => format!("tuple<{}>", list(&mut t.iter().map(wit_name))),
        Ty::Variant(c) => format!(
            "variant {{ {} }}",
            list(&mut c.iter().map(|(n, t)| {
                t.as_ref()
                    .map_or(n.clone(), |t| format!("{n}({})", wit_name(t)))
            }))
        ),
        Ty::Enum(c) => format!("enum {{ {} }}", c.join(", ")),
        Ty::Option(t) => format!("option<{}>", wit_name(t)),
        Ty::Result { ok, err } => format!(
            "result<{}, {}>",
            ok.as_deref().map_or("_".into(), wit_name),
            err.as_deref().map_or("_".into(), wit_name)
        ),
        Ty::Flags(n) => format!("flags {{ {} }}", n.join(", ")),
    }
}

// ==============================================================================
// The function, from the declaration
// ==============================================================================

/// Why `icanhaz call` did not call, and how it exits: 1 for anything said
/// before or without a decision, 2 for a refusal at the daemon, 3 for a
/// deadline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub code: i32,
    pub message: String,
}

impl Failure {
    fn said(message: impl Into<String>) -> Self {
        Self {
            code: 1,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// The signature of `function` of `interface` in the binary WIT package
/// `wit`, its first parameter the grant (a served function's shape). A
/// function the daemon's value-only reader refuses (a resource, a stream,
/// a future, an error-context) is refused with which part and why.
pub fn signature(wit: &[u8], interface: &str, function: &str) -> Result<FuncSig, Failure> {
    let resolve = ezcap::env::resolve_package(wit)
        .map_err(|e| Failure::said(format!("the declaration's WIT does not read: {e}")))?;
    signature_in(&resolve, interface, function)
}

/// [`signature`] over a resolved package.
pub fn signature_in(
    resolve: &wit_parser::Resolve,
    interface: &str,
    function: &str,
) -> Result<FuncSig, Failure> {
    let iface = resolve
        .interfaces
        .iter()
        .find(|(id, _)| resolve.id_of(*id).as_deref() == Some(interface))
        .map(|(_, i)| i)
        .ok_or_else(|| Failure::said(format!("the declaration has no interface `{interface}`")))?;
    let func = iface.functions.get(function).ok_or_else(|| {
        let mut names: Vec<&str> = iface.functions.keys().map(String::as_str).collect();
        names.sort_unstable();
        Failure::said(format!(
            "`{interface}` has no function `{function}`; it has: {}",
            names.join(", ")
        ))
    })?;
    let sig = wit_value::sig_of(resolve, func).map_err(|why| {
        Failure::said(format!(
            "`{function}` cannot be called here: {why}; `icanhaz call` calls value-only functions"
        ))
    })?;
    match sig.params.first() {
        Some((_, Ty::String)) => Ok(sig),
        _ => Err(Failure::said(format!(
            "`{function}` does not take a grant first, so no application serves it through the daemon"
        ))),
    }
}

/// The arguments after the grant, parsed against their parameters: a wrong
/// count or a value that does not parse names the parameter and its type,
/// before anything is sent.
pub fn arguments(sig: &FuncSig, args: &[String]) -> Result<Vec<Value>, Failure> {
    let params = &sig.params[1..];
    if args.len() != params.len() {
        let wanted: Vec<String> = params
            .iter()
            .map(|(n, t)| format!("{n}: {}", wit_name(t)))
            .collect();
        return Err(Failure::said(format!(
            "`{}` takes {} argument{} after the grant ({}), not {}",
            sig.name,
            params.len(),
            if params.len() == 1 { "" } else { "s" },
            wanted.join(", "),
            args.len()
        )));
    }
    params
        .iter()
        .zip(args)
        .map(|((name, ty), text)| {
            parse(ty, text).map_err(|why| {
                Failure::said(format!(
                    "argument `{name}` ({}): `{}` does not parse: {why}",
                    wit_name(ty),
                    text.escape_debug()
                ))
            })
        })
        .collect()
}

// ==============================================================================
// The call
// ==============================================================================

/// What to call, and the deadlines.
#[derive(Debug, Clone)]
pub struct Request {
    pub application: String,
    pub interface: String,
    pub function: String,
    pub args: Vec<String>,
    pub pin: Option<String>,
    pub timeout: Duration,
    pub consent_timeout: Duration,
}

/// The default deadlines (`docs/call.md`, "Deadlines and bounds").
pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);
pub const CONSENT_TIMEOUT: Duration = Duration::from_secs(120);
/// Giving the grant back.
const RELEASE_TIMEOUT: Duration = Duration::from_secs(10);
/// The encoded arguments: the daemon's own cap on a forwarded call's
/// parameters, checked here so the error is this command's.
pub const MAX_ARGS: usize = crate::provided_serve::MAX_PARAMS;
/// The encoded result: the daemon's own cap on a relayed reply.
pub const MAX_RESULT: usize = crate::provided_serve::MAX_REPLY;

/// Call `request` through the daemon `client` reaches as the operator;
/// the result as WAVE lines.
pub async fn call(
    client: &icanhaz_client::MuxClient,
    request: &Request,
) -> Result<Vec<String>, Failure> {
    // The types: the application's current declaration serving the
    // interface, from the operator interface.
    let declared = crate::operator::client::declared_wit(client, (), &request.application, &request.interface)
        .await
        .map_err(|e| {
            Failure::said(format!(
                "the daemon did not answer `declared-wit` ({e:#}): `icanhaz call` reads types as the operator, over the daemon's own socket"
            ))
        })?
        .map_err(Failure::said)?;
    let sig = signature(&declared.wit, &declared.interface, &request.function)?;
    let values = arguments(&sig, &request.args)?;
    let mut args = Vec::new();
    for ((name, ty), value) in sig.params[1..].iter().zip(&values) {
        wit_value::try_encode_value(ty, value, &mut args)
            .map_err(|why| Failure::said(format!("argument `{name}` does not encode: {why}")))?;
    }
    if args.len() > MAX_ARGS {
        return Err(Failure::said(format!(
            "the arguments encode to {} bytes, past the daemon's {MAX_ARGS} for one call",
            args.len()
        )));
    }

    // The grant, as any caller's: consent decides.
    let token = grant(client, request, &declared.interface).await?;
    let outcome = invoke(client, request, &declared.interface, &sig, &token, args).await;
    release(client, &token).await;
    outcome
}

/// A `provided` grant of `<interface>.<function>`, under consent.
async fn grant(
    client: &icanhaz_client::MuxClient,
    request: &Request,
    interface: &str,
) -> Result<String, Failure> {
    use crate::broker::bindings::ezco::ezcap::types::Scope;
    use crate::broker::{client as broker_client, CapabilityKind, ProvidedRequest};
    let want = CapabilityKind::Provided(ProvidedRequest {
        kind: format!("{interface}.{}", request.function),
        app: request.application.clone(),
        pinned: request.pin.clone(),
        declaration: None,
    });
    let scope = Scope {
        when: "true".to_string(),
        allow: "true".to_string(),
    };
    let reason = format!(
        "icanhaz call {} {interface} {}",
        request.application, request.function
    );
    let asked = tokio::time::timeout(
        request.consent_timeout,
        broker_client::request_scoped(client, (), &want, &scope, &reason, None),
    )
    .await
    .map_err(|_elapsed| Failure {
        code: 3,
        message: format!(
            "no decision on the grant within {:?}",
            request.consent_timeout
        ),
    })?
    .map_err(|e| Failure::said(format!("ask the daemon for the grant: {e:#}")))?;
    asked.map(|g| g.token).map_err(|denied| Failure {
        code: 2,
        message: format!(
            "the daemon did not grant it: {}",
            crate::broker::denied_text(&denied)
        ),
    })
}

/// The one call, raw: the token and the encoded arguments out, the reply
/// in, decoded by the declaration.
async fn invoke(
    client: &icanhaz_client::MuxClient,
    request: &Request,
    interface: &str,
    sig: &FuncSig,
    token: &str,
    args: Vec<u8>,
) -> Result<Vec<String>, Failure> {
    let run = async {
        let mut params = Vec::with_capacity(token.len() + 5 + args.len());
        wit_value::encode_value(&Ty::String, &Value::String(token.to_string()), &mut params);
        params.extend_from_slice(&args);
        let paths: &[&[Option<usize>]] = &[];
        let (mut tx, mut rx) = client
            .invoke((), interface, &request.function, Bytes::from(params), paths)
            .await
            .context("invoke through the daemon")?;
        tx.shutdown().await.context("finish the arguments")?;
        let mut reply = Vec::new();
        let mut chunk = vec![0u8; 64 << 10];
        loop {
            let n = rx.read(&mut chunk).await.context("read the reply")?;
            if n == 0 {
                break;
            }
            reply.extend_from_slice(&chunk[..n]);
            anyhow::ensure!(
                reply.len() <= MAX_RESULT,
                "the result passed {MAX_RESULT} bytes; abandoned"
            );
        }
        anyhow::Ok(reply)
    };
    let reply = tokio::time::timeout(request.timeout, run)
        .await
        .map_err(|_elapsed| Failure {
            code: 3,
            message: format!("no answer within {:?}", request.timeout),
        })?
        .map_err(|e| {
            Failure::said(format!(
                "{e:#} (the daemon refused the call at its gate, or `{}` is not connected: its log says which)",
                request.application
            ))
        })?;
    let Some(ty) = &sig.result else {
        return Ok(Vec::new());
    };
    let (value, used) = wit_value::decode_value(ty, &reply).map_err(|e| {
        Failure::said(format!(
            "no result came back ({e}): the daemon refused the call at its gate, or `{}` is not connected",
            request.application
        ))
    })?;
    if used != reply.len() {
        return Err(Failure::said(format!(
            "{} bytes past the result",
            reply.len() - used
        )));
    }
    Ok(vec![print(ty, &value).map_err(Failure::said)?])
}

/// Give the grant back, whatever the call did; one that is not revoked
/// lapses on its own.
async fn release(client: &icanhaz_client::MuxClient, token: &str) {
    match tokio::time::timeout(
        RELEASE_TIMEOUT,
        crate::broker::client::revoke(client, (), token),
    )
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(e)) => tracing::warn!(error = %e, "the grant was not revoked; it lapses on its own"),
        Err(_) => {
            tracing::warn!("the daemon did not answer the revocation; the grant lapses on its own")
        }
    }
}
