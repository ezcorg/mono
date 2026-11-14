// SPDX-License-Identifier: AGPL-3.0-only
//! A WIT-driven decoder for wRPC value encodings, synchronous and store-free.
//!
//! # Why this exists
//!
//! The daemon forwards calls to the interfaces applications register
//! (`provided`). For each call it buffers the parameter bytes, admits the call
//! through the grant's CEL membrane, and only then re-invokes the provider. To
//! admit, it needs the arguments as CEL values, which means decoding the bytes
//! by the function's WIT signature **before** anything else trusts them.
//!
//! The decoder wRPC already has (`wrpc_wasmtime::read_value`, then
//! `component_serve::flatten_val`) is the wrong tool for that gate:
//!
//! - it needs a wasmtime store and an async `Incoming`, although a value-only
//!   signature has nothing a store could hold;
//! - it reads a `list<u8>` one future per byte;
//! - it reserves `Vec::with_capacity(n)` (and `String::reserve(n)`) from the
//!   length prefix the caller sent, before a single element arrived;
//! - it accepts a string truncated by the end of the stream as a shorter
//!   string (`take(n).read_to_string` stops at EOF without an error).
//!
//! So this module decodes from a capped `&[u8]`, synchronously, checks every
//! length against the bytes actually present before it allocates, and binds
//! the result straight into [`ezcap::Val`]s by the same walk
//! [`ezcap::shape::flatten_params`] declares variables with, so that what a
//! clause names (`call.args.ctx.host`) is exactly what is bound.
//!
//! # The oracle
//!
//! The encoding is wRPC's, byte for byte. The tests prove it differentially:
//! they generate random WIT signatures, build a dummy component from the WIT
//! (`wit-component`), take the wasmtime component types of its export, and
//! check that this decoder and `wrpc_wasmtime`'s encoder/decoder agree on
//! random values and on mutated bytes. Where this decoder deliberately refuses
//! more than the oracle (unknown flag bits, a truncated string), the tests
//! name the difference.
//!
//! # The encoding, as wRPC writes it
//!
//! | type | bytes |
//! |---|---|
//! | `bool` | one byte, `0` or `1`; anything else is refused |
//! | `u8`, `s8` | one raw byte (not LEB128) |
//! | `u16`..`u64` | unsigned LEB128, at most `ceil(bits/7)` bytes, the last byte range-checked; non-minimal padding (`0x80 0x00`) within that length is accepted, as `leb128-tokio` does |
//! | `s16`..`s64` | signed LEB128, same length rule; the unused bits of the last byte must all equal the sign |
//! | `f32`, `f64` | IEEE 754, little-endian |
//! | `char` | its UTF-8 encoding, decoded as `utf8-tokio` does (continuation bytes checked, scalar value checked; overlong forms are accepted, as the oracle and the provider's `wit-bindgen-wrpc` stubs both accept them) |
//! | `string` | `u32` LEB128 byte length, then UTF-8 |
//! | `list<T>` | `u32` LEB128 element count, then the elements |
//! | record, tuple | the fields in order, no framing |
//! | variant, enum | `u32` LEB128 case index, then the payload if the case has one |
//! | `option<T>` | `0` (none) or `1` then the value |
//! | `result<T, E>` | `0` then the ok payload, or `1` then the err payload |
//! | flags | `ceil(n/8)` bytes little-endian (one byte when `n` is zero) |
//!
//! Streams, futures, resources, handles and error contexts are not values and
//! are refused by [`ty_of`]: a value-only signature carries no sub-streams,
//! which is what makes buffering the parameters and forwarding the bytes as
//! consumed sound. `map` and fixed-length lists are refused because
//! `wrpc_wasmtime` does not carry them either.

use core::fmt;

use ezcap::shape::{cel_ident, Shape};
use ezcap::Val;
use wit_parser::{Function, Handle, Resolve, Type, TypeDefKind};

// ==============================================================================
// Limits
// ==============================================================================

/// How deep a value type may nest. Every recursion here (type conversion,
/// decoding, encoding, binding) walks the type, so this bounds the stack.
pub const MAX_DEPTH: usize = 32;

/// The most type nodes one signature (all its parameters and its result)
/// may expand to. Depth alone does not bound a type: a record of two fields
/// of the record before it doubles at every level, and a named type is
/// expanded at every use (host review of provided, item 1). A served
/// function's arguments are what a person reads at consent; 4,096 nodes is
/// far past anything meant to be read.
pub const MAX_TYPE_NODES: usize = 4096;

/// A decode may visit at most this many type nodes per input byte (plus
/// [`MAX_TYPE_NODES`]): nodes that consume no input (an empty record) would
/// otherwise let a short input cost unbounded work.
pub const WORK_PER_BYTE: usize = 64;

/// How many elements of zero-sized types one decode may produce in total.
///
/// Every other element costs at least one input byte, so the input length
/// bounds the element count. An element type that encodes to nothing
/// (`tuple<>`, a record of those) would let a five-byte length prefix produce
/// four billion values; WIT cannot spell such types today (empty records and
/// tuples are refused by `wit-parser`), but a hand-built [`Ty`] can.
pub const MAX_ZERO_SIZED_ELEMENTS: usize = 1 << 16;

// ==============================================================================
// Types and values
// ==============================================================================

/// A value type a served function may carry: values only.
///
/// Aliases are resolved away; names are WIT's kebab-case names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ty {
    Bool,
    U8,
    U16,
    U32,
    U64,
    S8,
    S16,
    S32,
    S64,
    F32,
    F64,
    Char,
    String,
    List(Box<Ty>),
    /// Field names and types, in declaration order.
    Record(Vec<(String, Ty)>),
    Tuple(Vec<Ty>),
    /// Case names and their payload types, in declaration order.
    Variant(Vec<(String, Option<Ty>)>),
    /// Case names.
    Enum(Vec<String>),
    Option(Box<Ty>),
    Result {
        ok: Option<Box<Ty>>,
        err: Option<Box<Ty>>,
    },
    /// Flag names, bit 0 first.
    Flags(Vec<String>),
}

/// A function's signature as value types.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FuncSig {
    pub name: String,
    pub params: Vec<(String, Ty)>,
    pub result: Option<Ty>,
}

/// A decoded value. Mirrors [`Ty`]; cases are indices into the type's names.
///
/// `list<u8>` decodes to [`Value::Bytes`] (one allocation, not one `Value`
/// per byte); [`encode_value`] accepts either `Bytes` or a `List` of `U8`
/// for it.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Bool(bool),
    U8(u8),
    U16(u16),
    U32(u32),
    U64(u64),
    S8(i8),
    S16(i16),
    S32(i32),
    S64(i64),
    F32(f32),
    F64(f64),
    Char(char),
    String(String),
    /// A `list<u8>`.
    Bytes(Vec<u8>),
    List(Vec<Value>),
    /// Field values in declaration order.
    Record(Vec<Value>),
    Tuple(Vec<Value>),
    /// Case index and payload.
    Variant(u32, Option<Box<Value>>),
    /// Case index.
    Enum(u32),
    Option(Option<Box<Value>>),
    Result(Result<Option<Box<Value>>, Option<Box<Value>>>),
    /// One entry per flag of the type, bit 0 first.
    Flags(Vec<bool>),
}

/// Why bytes did not decode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    /// More bytes are needed.
    Incomplete,
    /// The bytes can never decode as this type.
    Invalid(String),
}

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DecodeError::Incomplete => f.write_str("incomplete value"),
            DecodeError::Invalid(why) => write!(f, "invalid value: {why}"),
        }
    }
}

impl std::error::Error for DecodeError {}

fn invalid(why: impl Into<String>) -> DecodeError {
    DecodeError::Invalid(why.into())
}

// ==============================================================================
// From WIT to value types
// ==============================================================================

/// The value type of a WIT type.
///
/// Refuses (with a reason) stream, future, resource, `own`/`borrow` handles,
/// error-context, map, fixed-length lists, unknown and dangling type ids, and
/// nesting deeper than [`MAX_DEPTH`] (aliases count as a level).
pub fn ty_of(resolve: &Resolve, ty: &Type) -> Result<Ty, String> {
    let mut budget = MAX_TYPE_NODES;
    ty_at(resolve, ty, 0, &mut budget)
}

/// `ty`, spending one of `budget` per node (see [`MAX_TYPE_NODES`]).
fn ty_at(resolve: &Resolve, ty: &Type, depth: usize, budget: &mut usize) -> Result<Ty, String> {
    if depth > MAX_DEPTH {
        return Err(format!("type nesting is deeper than {MAX_DEPTH}"));
    }
    *budget = budget
        .checked_sub(1)
        .ok_or_else(|| format!("the signature expands to more than {MAX_TYPE_NODES} type nodes"))?;
    let id = match ty {
        Type::Bool => return Ok(Ty::Bool),
        Type::U8 => return Ok(Ty::U8),
        Type::U16 => return Ok(Ty::U16),
        Type::U32 => return Ok(Ty::U32),
        Type::U64 => return Ok(Ty::U64),
        Type::S8 => return Ok(Ty::S8),
        Type::S16 => return Ok(Ty::S16),
        Type::S32 => return Ok(Ty::S32),
        Type::S64 => return Ok(Ty::S64),
        Type::F32 => return Ok(Ty::F32),
        Type::F64 => return Ok(Ty::F64),
        Type::Char => return Ok(Ty::Char),
        Type::String => return Ok(Ty::String),
        Type::ErrorContext => return Err("error-context is not a value type".to_string()),
        Type::Id(id) => *id,
    };
    let def = resolve
        .types
        .get(id)
        .ok_or_else(|| "dangling type id".to_string())?;
    let next = depth + 1;
    let budget = std::cell::RefCell::new(budget);
    let child = |ty: &Type| ty_at(resolve, ty, next, &mut budget.borrow_mut());
    Ok(match &def.kind {
        TypeDefKind::Type(inner) => child(inner)?,
        TypeDefKind::Record(record) => Ty::Record(
            record
                .fields
                .iter()
                .map(|f| Ok((f.name.clone(), child(&f.ty)?)))
                .collect::<Result<_, String>>()?,
        ),
        TypeDefKind::Tuple(tuple) => {
            Ty::Tuple(tuple.types.iter().map(child).collect::<Result<_, _>>()?)
        }
        TypeDefKind::Variant(variant) => Ty::Variant(
            variant
                .cases
                .iter()
                .map(|c| Ok((c.name.clone(), c.ty.as_ref().map(child).transpose()?)))
                .collect::<Result<_, String>>()?,
        ),
        TypeDefKind::Enum(e) => Ty::Enum(e.cases.iter().map(|c| c.name.clone()).collect()),
        TypeDefKind::Flags(flags) => {
            Ty::Flags(flags.flags.iter().map(|f| f.name.clone()).collect())
        }
        TypeDefKind::Option(inner) => Ty::Option(Box::new(child(inner)?)),
        TypeDefKind::Result(r) => Ty::Result {
            ok: r.ok.as_ref().map(child).transpose()?.map(Box::new),
            err: r.err.as_ref().map(child).transpose()?.map(Box::new),
        },
        TypeDefKind::List(inner) => Ty::List(Box::new(child(inner)?)),
        TypeDefKind::FixedLengthList(..) => {
            return Err("fixed-length list is not carried by wRPC's value codec".to_string())
        }
        TypeDefKind::Map(..) => return Err("map is not carried by wRPC's value codec".to_string()),
        TypeDefKind::Resource => return Err("resource is not a value type".to_string()),
        TypeDefKind::Handle(Handle::Own(_)) => {
            return Err("own handle is not a value type".to_string())
        }
        TypeDefKind::Handle(Handle::Borrow(_)) => {
            return Err("borrow handle is not a value type".to_string())
        }
        TypeDefKind::Future(_) => return Err("future is not a value type".to_string()),
        TypeDefKind::Stream(_) => return Err("stream is not a value type".to_string()),
        TypeDefKind::Unknown => return Err("unknown type".to_string()),
    })
}

/// The value signature of a WIT function. In wit-parser 0.254 a function has
/// at most one result (`func.result`); `None` is a function with no result.
///
/// Refuses any parameter or result [`ty_of`] refuses, naming it. (A method's
/// `self` is a `borrow` handle, so methods are refused too.)
pub fn sig_of(resolve: &Resolve, func: &Function) -> Result<FuncSig, String> {
    // One budget for the whole signature.
    let mut budget = MAX_TYPE_NODES;
    let params = func
        .params
        .iter()
        .map(|p| {
            ty_at(resolve, &p.ty, 0, &mut budget)
                .map(|ty| (p.name.clone(), ty))
                .map_err(|why| format!("parameter `{}` of `{}`: {why}", p.name, func.name))
        })
        .collect::<Result<_, _>>()?;
    let result = func
        .result
        .as_ref()
        .map(|ty| ty_at(resolve, ty, 0, &mut budget))
        .transpose()
        .map_err(|why| format!("result of `{}`: {why}", func.name))?;
    Ok(FuncSig {
        name: func.name.clone(),
        params,
        result,
    })
}

// ==============================================================================
// Decoding
// ==============================================================================

/// Decode one value from the front of `input`; returns it and the bytes
/// consumed. Bytes after the value are not looked at.
pub fn decode_value(ty: &Ty, input: &[u8]) -> Result<(Value, usize), DecodeError> {
    let mut r = Reader::new(input);
    let value = r.value(ty, 0)?;
    Ok((value, r.pos))
}

/// Check that `input` begins with values of `tys`, as [`decode_values`]
/// would decode them, without building them: the bytes consumed. A reply
/// the daemon only relays is checked so, at no more memory than its bytes.
pub fn check_values(tys: &[&Ty], input: &[u8]) -> Result<usize, DecodeError> {
    let mut r = Reader::new(input);
    r.check_only = true;
    for ty in tys {
        r.value(ty, 0)?;
    }
    Ok(r.pos)
}

/// Decode a parameter list in order; returns the values and the bytes
/// consumed. The caller refuses trailing bytes (consumed `<` input length).
pub fn decode_values(tys: &[&Ty], input: &[u8]) -> Result<(Vec<Value>, usize), DecodeError> {
    let mut r = Reader::new(input);
    let mut values = Vec::with_capacity(tys.len());
    for ty in tys {
        values.push(r.value(ty, 0)?);
    }
    Ok((values, r.pos))
}

struct Reader<'a> {
    input: &'a [u8],
    pos: usize,
    /// Check only: every value is read and checked as in a decode, and none
    /// is kept (what [`check_values`] does).
    check_only: bool,
    /// What is left of [`MAX_ZERO_SIZED_ELEMENTS`] for this decode.
    zero_sized_budget: usize,
    /// What is left of the visits this decode may make (see
    /// [`WORK_PER_BYTE`]).
    work: usize,
    /// [`min_size`] of each list element type met, by address: computed once
    /// per type, not once per list.
    min_sizes: std::collections::HashMap<*const Ty, usize>,
}

impl<'a> Reader<'a> {
    fn new(input: &'a [u8]) -> Self {
        Reader {
            input,
            pos: 0,
            check_only: false,
            zero_sized_budget: MAX_ZERO_SIZED_ELEMENTS,
            work: input
                .len()
                .saturating_mul(WORK_PER_BYTE)
                .saturating_add(MAX_TYPE_NODES),
            min_sizes: std::collections::HashMap::new(),
        }
    }

    /// One visit of the decode's budget.
    fn visit(&mut self) -> Result<(), DecodeError> {
        self.work = self.work.checked_sub(1).ok_or_else(|| {
            invalid(format!(
                "decoding would take more work than {WORK_PER_BYTE} visits a byte"
            ))
        })?;
        Ok(())
    }

    fn remaining(&self) -> usize {
        self.input.len() - self.pos
    }

    fn byte(&mut self) -> Result<u8, DecodeError> {
        let b = *self.input.get(self.pos).ok_or(DecodeError::Incomplete)?;
        self.pos += 1;
        Ok(b)
    }

    /// The next `n` bytes, or `Incomplete` if fewer are present. The only
    /// place a length from the input becomes a slice: checked, not reserved.
    fn take(&mut self, n: usize) -> Result<&'a [u8], DecodeError> {
        if self.remaining() < n {
            return Err(DecodeError::Incomplete);
        }
        let s = &self.input[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], DecodeError> {
        Ok(self
            .take(N)?
            .try_into()
            .expect("take(N) returns exactly N bytes"))
    }

    /// Unsigned LEB128 into a `bits`-wide integer, by `leb128-tokio`'s rules:
    /// at most `ceil(bits/7)` bytes, and the last one may only carry the
    /// bits that remain (so it also cannot have its continuation bit set).
    fn uleb(&mut self, bits: u32) -> Result<u64, DecodeError> {
        let max = bits.div_ceil(7);
        let mut x = 0u64;
        for i in 0..max {
            let b = self.byte()?;
            let shift = 7 * i;
            if i == max - 1 && u32::from(b) >= 1 << (bits - shift) {
                return Err(invalid(format!("LEB128 overflows a {bits}-bit integer")));
            }
            x |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Ok(x);
            }
        }
        // The range check on the last byte refuses a continuation bit there,
        // so the loop always returns; this keeps the function total anyway.
        Err(invalid(format!("LEB128 overflows a {bits}-bit integer")))
    }

    /// Signed LEB128 into a `bits`-wide integer (returned sign-extended in an
    /// `i64`; the caller truncates). The last byte's bits above the sign bit
    /// must all equal it, as `leb128-tokio` checks.
    fn sleb(&mut self, bits: u32) -> Result<i64, DecodeError> {
        let max = bits.div_ceil(7);
        let mut x = 0i64;
        for i in 0..max {
            let b = self.byte()?;
            let shift = 7 * i;
            if i == max - 1 {
                let sign_at = bits - 1 - shift;
                let high = (b & 0x7f) >> sign_at;
                if high != 0 && high != 0x7f >> sign_at {
                    return Err(invalid(format!("LEB128 overflows a {bits}-bit integer")));
                }
            }
            x |= i64::from(b & 0x7f).wrapping_shl(shift);
            let shift = shift + 7;
            if b & 0x80 == 0 {
                if shift < 64 && b & 0x40 != 0 {
                    x |= !0i64 << shift;
                }
                return Ok(x);
            }
        }
        // Only reached when the last byte has its continuation bit set.
        Err(invalid(format!("LEB128 overflows a {bits}-bit integer")))
    }

    fn len(&mut self) -> Result<usize, DecodeError> {
        let n = self.uleb(32)?;
        usize::try_from(n).map_err(|_| invalid("length does not fit in usize"))
    }

    fn index(&mut self, count: usize, what: &str) -> Result<usize, DecodeError> {
        let d = self.uleb(32)?;
        usize::try_from(d)
            .ok()
            .filter(|d| *d < count)
            .ok_or_else(|| {
                invalid(format!(
                    "{what} discriminant {d} out of range ({count} cases)"
                ))
            })
    }

    /// One `char`, decoded the way `utf8-tokio` does (the oracle and the
    /// provider's stubs). TODO: refuse overlong forms (`0xC0 0x80` is
    /// U+0000 here) once wRPC does; refusing alone would make the daemon
    /// refuse calls the provider accepts, not close a hole.
    fn char(&mut self) -> Result<char, DecodeError> {
        let cont = |b: u8| {
            if b & 0xC0 == 0x80 {
                Ok(u32::from(b & 0x3f))
            } else {
                Err(invalid("invalid UTF-8 in char"))
            }
        };
        let b = self.byte()?;
        let cp = if b & 0x80 == 0 {
            u32::from(b)
        } else if b & 0xE0 == 0xC0 {
            let [b2] = self.array()?;
            u32::from(b & 0x1f) << 6 | cont(b2)?
        } else if b & 0xF0 == 0xE0 {
            let [b2, b3] = self.array()?;
            u32::from(b & 0x0f) << 12 | cont(b2)? << 6 | cont(b3)?
        } else if b & 0xF8 == 0xF0 {
            let [b2, b3, b4] = self.array()?;
            u32::from(b & 0x07) << 18 | cont(b2)? << 12 | cont(b3)? << 6 | cont(b4)?
        } else {
            return Err(invalid("invalid UTF-8 in char"));
        };
        char::from_u32(cp).ok_or_else(|| invalid(format!("{cp:#x} is not a Unicode scalar value")))
    }

    fn value(&mut self, ty: &Ty, depth: usize) -> Result<Value, DecodeError> {
        if depth > MAX_DEPTH {
            return Err(invalid(format!("type nesting is deeper than {MAX_DEPTH}")));
        }
        self.visit()?;
        let next = depth + 1;
        Ok(match ty {
            Ty::Bool => match self.byte()? {
                0 => Value::Bool(false),
                1 => Value::Bool(true),
                n => return Err(invalid(format!("invalid bool byte {n}"))),
            },
            Ty::U8 => Value::U8(self.byte()?),
            Ty::S8 => Value::S8(i8::from_le_bytes([self.byte()?])),
            // The `as` casts below cannot lose bits: `uleb(n)` checked the
            // value fits in `n` bits, and `sleb(n)` returns a sign-extended
            // `n`-bit value.
            Ty::U16 => Value::U16(self.uleb(16)? as u16),
            Ty::U32 => Value::U32(self.uleb(32)? as u32),
            Ty::U64 => Value::U64(self.uleb(64)?),
            Ty::S16 => Value::S16(self.sleb(16)? as i16),
            Ty::S32 => Value::S32(self.sleb(32)? as i32),
            Ty::S64 => Value::S64(self.sleb(64)?),
            Ty::F32 => Value::F32(f32::from_le_bytes(self.array()?)),
            Ty::F64 => Value::F64(f64::from_le_bytes(self.array()?)),
            Ty::Char => Value::Char(self.char()?),
            Ty::String => {
                let n = self.len()?;
                let bytes = self.take(n)?;
                let s = core::str::from_utf8(bytes)
                    .map_err(|e| invalid(format!("invalid UTF-8 in string: {e}")))?;
                if self.check_only {
                    Value::Bool(false)
                } else {
                    Value::String(s.to_owned())
                }
            }
            Ty::List(elem) => self.list(elem, next)?,
            Ty::Record(fields) if self.check_only => {
                for (_, ty) in fields {
                    self.value(ty, next)?;
                }
                Value::Bool(false)
            }
            Ty::Tuple(tys) if self.check_only => {
                for ty in tys {
                    self.value(ty, next)?;
                }
                Value::Bool(false)
            }
            Ty::Record(fields) => Value::Record(
                fields
                    .iter()
                    .map(|(_, ty)| self.value(ty, next))
                    .collect::<Result<_, _>>()?,
            ),
            Ty::Tuple(tys) => Value::Tuple(
                tys.iter()
                    .map(|ty| self.value(ty, next))
                    .collect::<Result<_, _>>()?,
            ),
            Ty::Variant(cases) => {
                let d = self.index(cases.len(), "variant")?;
                let payload = match &cases[d].1 {
                    Some(ty) => Some(Box::new(self.value(ty, next)?)),
                    None => None,
                };
                Value::Variant(case_index(d), payload)
            }
            Ty::Enum(names) => Value::Enum(case_index(self.index(names.len(), "enum")?)),
            Ty::Option(inner) => match self.byte()? {
                0 => Value::Option(None),
                1 => Value::Option(Some(Box::new(self.value(inner, next)?))),
                n => return Err(invalid(format!("invalid option status byte {n}"))),
            },
            Ty::Result { ok, err } => {
                let status = self.byte()?;
                let (payload_ty, is_ok) = match status {
                    0 => (ok, true),
                    1 => (err, false),
                    n => return Err(invalid(format!("invalid result status byte {n}"))),
                };
                let payload = match payload_ty {
                    Some(ty) => Some(Box::new(self.value(ty, next)?)),
                    None => None,
                };
                Value::Result(if is_ok { Ok(payload) } else { Err(payload) })
            }
            Ty::Flags(names) => {
                let bytes = self.take(flag_bytes(names.len()))?;
                // Bits beyond the last flag are refused. The wasmtime oracle
                // ignores them, but the provider's `wit-bindgen-wrpc` stubs
                // refuse them (`bitflags::from_bits`), so accepting them here
                // would admit a call the provider then fails to decode.
                let unknown = bytes.iter().enumerate().any(|(i, b)| {
                    (0..8).any(|bit| b & (1 << bit) != 0 && i * 8 + bit >= names.len())
                });
                if unknown {
                    return Err(invalid("flag bits set beyond the declared flags"));
                }
                Value::Flags(
                    (0..names.len())
                        .map(|i| bytes[i / 8] & (1 << (i % 8)) != 0)
                        .collect(),
                )
            }
        })
    }

    /// A list: the count is checked against the bytes present before any
    /// allocation, using the least number of bytes one element can encode to.
    fn list(&mut self, elem: &Ty, depth: usize) -> Result<Value, DecodeError> {
        let n = self.len()?;
        if *elem == Ty::U8 {
            let bytes = self.take(n)?;
            return Ok(if self.check_only {
                Value::Bool(false)
            } else {
                Value::Bytes(bytes.to_vec())
            });
        }
        let min = match self.min_sizes.get(&(elem as *const Ty)) {
            Some(min) => *min,
            None => {
                // Bounded by the type's nodes (at most `MAX_TYPE_NODES`),
                // once per distinct element type of the signature.
                let min = min_size(elem);
                self.min_sizes.insert(elem as *const Ty, min);
                min
            }
        };
        match min {
            0 => {
                // Zero-sized elements cost no input; a shared budget bounds
                // them across the whole decode (nested lists included).
                if n > self.zero_sized_budget {
                    return Err(invalid(format!(
                        "more than {MAX_ZERO_SIZED_ELEMENTS} zero-sized list elements"
                    )));
                }
                self.zero_sized_budget -= n;
            }
            min => {
                if n.checked_mul(min)
                    .is_none_or(|need| need > self.remaining())
                {
                    return Err(DecodeError::Incomplete);
                }
            }
        }
        if self.check_only {
            for _ in 0..n {
                self.value(elem, depth)?;
            }
            return Ok(Value::Bool(false));
        }
        let mut items = Vec::with_capacity(n);
        for _ in 0..n {
            items.push(self.value(elem, depth)?);
        }
        Ok(Value::List(items))
    }
}

/// A case index that came from a `u32` LEB128 back as `u32`.
fn case_index(d: usize) -> u32 {
    u32::try_from(d).expect("the discriminant was decoded as a u32")
}

/// The bytes `n` flags take: `ceil(n/8)`, and one byte for none (wRPC's
/// wasmtime codec reads a byte for `..=8`).
fn flag_bytes(n: usize) -> usize {
    n.div_ceil(8).max(1)
}

/// The fewest bytes any value of `ty` encodes to: a lower bound the list
/// decoder can hold an untrusted count against.
fn min_size(ty: &Ty) -> usize {
    match ty {
        Ty::F32 => 4,
        Ty::F64 => 8,
        Ty::Bool
        | Ty::U8
        | Ty::U16
        | Ty::U32
        | Ty::U64
        | Ty::S8
        | Ty::S16
        | Ty::S32
        | Ty::S64
        | Ty::Char
        | Ty::String
        | Ty::List(_)
        | Ty::Enum(_)
        | Ty::Option(_)
        | Ty::Result { .. } => 1,
        Ty::Record(fields) => fields
            .iter()
            .fold(0, |sum, (_, ty)| sum.saturating_add(min_size(ty))),
        Ty::Tuple(tys) => tys
            .iter()
            .fold(0, |sum, ty| sum.saturating_add(min_size(ty))),
        Ty::Variant(cases) => cases
            .iter()
            .map(|(_, ty)| ty.as_ref().map_or(0, min_size))
            .min()
            .unwrap_or(0)
            .saturating_add(1),
        Ty::Flags(names) => flag_bytes(names.len()),
    }
}

// ==============================================================================
// Encoding
// ==============================================================================

/// Encode `value` as wRPC does (the inverse of [`decode_value`]).
///
/// # Panics
///
/// If `value` is not a value of `ty` (see [`try_encode_value`]).
pub fn encode_value(ty: &Ty, value: &Value, out: &mut Vec<u8>) {
    if let Err(why) = try_encode_value(ty, value, out) {
        panic!("encode_value: {why}");
    }
}

/// Encode `value` as wRPC does, or say why it is not a value of `ty`. On
/// error `out` may hold a partial encoding.
pub fn try_encode_value(ty: &Ty, value: &Value, out: &mut Vec<u8>) -> Result<(), String> {
    match (ty, value) {
        (Ty::Bool, Value::Bool(b)) => out.push(u8::from(*b)),
        (Ty::U8, Value::U8(v)) => out.push(*v),
        (Ty::S8, Value::S8(v)) => out.extend_from_slice(&v.to_le_bytes()),
        (Ty::U16, Value::U16(v)) => put_uleb(out, u64::from(*v)),
        (Ty::U32, Value::U32(v)) => put_uleb(out, u64::from(*v)),
        (Ty::U64, Value::U64(v)) => put_uleb(out, *v),
        (Ty::S16, Value::S16(v)) => put_sleb(out, i64::from(*v)),
        (Ty::S32, Value::S32(v)) => put_sleb(out, i64::from(*v)),
        (Ty::S64, Value::S64(v)) => put_sleb(out, *v),
        (Ty::F32, Value::F32(v)) => out.extend_from_slice(&v.to_le_bytes()),
        (Ty::F64, Value::F64(v)) => out.extend_from_slice(&v.to_le_bytes()),
        (Ty::Char, Value::Char(c)) => {
            let mut buf = [0; 4];
            out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
        }
        (Ty::String, Value::String(s)) => {
            put_len(out, s.len())?;
            out.extend_from_slice(s.as_bytes());
        }
        (Ty::List(elem), Value::Bytes(bytes)) if **elem == Ty::U8 => {
            put_len(out, bytes.len())?;
            out.extend_from_slice(bytes);
        }
        (Ty::List(elem), Value::List(items)) => {
            put_len(out, items.len())?;
            for item in items {
                try_encode_value(elem, item, out)?;
            }
        }
        (Ty::Record(fields), Value::Record(values)) if fields.len() == values.len() => {
            for ((_, ty), v) in fields.iter().zip(values) {
                try_encode_value(ty, v, out)?;
            }
        }
        (Ty::Tuple(tys), Value::Tuple(values)) if tys.len() == values.len() => {
            for (ty, v) in tys.iter().zip(values) {
                try_encode_value(ty, v, out)?;
            }
        }
        (Ty::Variant(cases), Value::Variant(d, payload)) => {
            let (_, case_ty) = usize::try_from(*d)
                .ok()
                .and_then(|i| cases.get(i))
                .ok_or_else(|| format!("variant case {d} out of range"))?;
            put_uleb(out, u64::from(*d));
            match (case_ty, payload) {
                (Some(ty), Some(v)) => try_encode_value(ty, v, out)?,
                (None, None) => {}
                _ => return Err(format!("variant case {d} payload does not match its type")),
            }
        }
        (Ty::Enum(names), Value::Enum(d)) => {
            if usize::try_from(*d).map_or(true, |i| i >= names.len()) {
                return Err(format!("enum case {d} out of range"));
            }
            put_uleb(out, u64::from(*d));
        }
        (Ty::Option(_), Value::Option(None)) => out.push(0),
        (Ty::Option(inner), Value::Option(Some(v))) => {
            out.push(1);
            try_encode_value(inner, v, out)?;
        }
        (Ty::Result { ok, err }, Value::Result(r)) => {
            let (status, ty, payload) = match r {
                Ok(p) => (0, ok, p),
                Err(p) => (1, err, p),
            };
            out.push(status);
            match (ty, payload) {
                (Some(ty), Some(v)) => try_encode_value(ty, v, out)?,
                (None, None) => {}
                _ => return Err("result payload does not match its type".to_string()),
            }
        }
        (Ty::Flags(names), Value::Flags(bits)) if names.len() == bits.len() => {
            let mut bytes = vec![0u8; flag_bytes(names.len())];
            for (i, set) in bits.iter().enumerate() {
                if *set {
                    bytes[i / 8] |= 1 << (i % 8);
                }
            }
            out.extend_from_slice(&bytes);
        }
        (ty, value) => return Err(format!("{value:?} is not a value of {ty:?}")),
    }
    Ok(())
}

fn put_len(out: &mut Vec<u8>, n: usize) -> Result<(), String> {
    let n = u32::try_from(n).map_err(|_| "length does not fit in u32".to_string())?;
    put_uleb(out, u64::from(n));
    Ok(())
}

fn put_uleb(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn put_sleb(out: &mut Vec<u8>, mut v: i64) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        let done = (v == 0 && b & 0x40 == 0) || (v == -1 && b & 0x40 != 0);
        if done {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

// ==============================================================================
// Binding into CEL
// ==============================================================================
//
// This mirrors `ezcap::shape::flatten_params` function by function:
// `flatten` is `flatten_type`/`flatten_typedef`, `value_shape` and
// `list_shape` are theirs over `Ty`, and `value_of`/`list_of` produce a value
// of exactly the shape those declare. A declaration whose shape is not
// bindable (`Shape::is_bindable`: opaque, or a container of a non-leaf) is
// not bound, just as a clause cannot name it.

/// Bind decoded parameters the way [`ezcap::shape::flatten_params`] declares
/// them, skipping the first `skip` parameters (the daemon passes 1: the
/// `grant` parameter is never bound).
///
/// Names are relative to `call.args.` (what `ezcap::AdmitCall::arg` takes:
/// `key`, `ctx.host`, `pair.0`), kebab-case converted with
/// [`ezcap::shape::cel_ident`]. `values` must come from [`decode_values`]
/// over the same types; a value that does not match its type is not bound.
pub fn bind(params: &[(String, Ty)], values: &[Value], skip: usize) -> Vec<(String, Val)> {
    let mut out = Vec::new();
    for ((name, ty), value) in params.iter().zip(values).skip(skip) {
        // `flatten_params` skips a method's receiver; `ty_of` refuses handles
        // so it never arrives here, but the walk stays the same.
        if name == "self" {
            continue;
        }
        flatten(ty, value, &cel_ident(name), &mut out);
    }
    out
}

/// The first bound map carrying a key twice, as `(name, key)`. A clause
/// sees one value for a key (`ezcap::bind` keeps the last) while the
/// provider is handed every entry and may act on another: such a call is
/// refused before admission (host review of provided, item 4). The daemon
/// checks every call that binds a map, forwarded or to a store component.
pub fn duplicate_key(bound: &[(String, Val)]) -> Option<(&str, &str)> {
    bound.iter().find_map(|(name, val)| {
        let Val::Map(entries) = val else { return None };
        let mut seen = std::collections::HashSet::with_capacity(entries.len());
        entries
            .iter()
            .find(|(k, _)| !seen.insert(k.as_str()))
            .map(|(k, _)| (name.as_str(), k.as_str()))
    })
}

fn flatten(ty: &Ty, value: &Value, name: &str, out: &mut Vec<(String, Val)>) {
    match (ty, value) {
        (Ty::Record(fields), Value::Record(values)) => {
            for ((field, ty), value) in fields.iter().zip(values) {
                flatten(ty, value, &format!("{name}.{}", cel_ident(field)), out);
            }
        }
        (Ty::Tuple(tys), Value::Tuple(values)) => {
            for (i, (ty, value)) in tys.iter().zip(values).enumerate() {
                flatten(ty, value, &format!("{name}.{i}"), out);
            }
        }
        // The case name is addressable; payloads are opaque (as in ezcap v0).
        (Ty::Variant(cases), Value::Variant(d, _)) => {
            let case = usize::try_from(*d).ok().and_then(|i| cases.get(i));
            if let Some((case, _)) = case {
                push(
                    out,
                    format!("{name}.tag"),
                    &Shape::String,
                    Some(Val::Str(case.clone())),
                );
            }
        }
        (Ty::Option(inner), Value::Option(v)) => {
            let inner_shape = value_shape(inner);
            if is_leaf(&inner_shape) {
                let val = match v {
                    None => Some(Val::Opt(None)),
                    Some(v) => value_of(inner, v).map(|v| Val::Opt(Some(Box::new(v)))),
                };
                push(
                    out,
                    name.to_string(),
                    &Shape::Optional(Box::new(inner_shape)),
                    val,
                );
            }
            // Otherwise `option<non-leaf>` is declared opaque: not bound.
        }
        (Ty::List(elem), _) => push(
            out,
            name.to_string(),
            &list_shape(elem),
            list_of(elem, value),
        ),
        // `result` is declared opaque: not bound.
        (Ty::Result { .. }, _) => {}
        // Scalars, enums and flags bind as the value shape says.
        (ty, value) => push(out, name.to_string(), &value_shape(ty), value_of(ty, value)),
    }
}

fn push(out: &mut Vec<(String, Val)>, name: String, shape: &Shape, val: Option<Val>) {
    if !shape.is_bindable() {
        return;
    }
    if let Some(val) = val {
        out.push((name, val));
    }
}

/// `ezcap`'s `value_shape`: the shape of a type inside a container.
fn value_shape(ty: &Ty) -> Shape {
    match ty {
        Ty::Bool => Shape::Bool,
        Ty::U8 | Ty::U16 | Ty::U32 | Ty::U64 | Ty::S8 | Ty::S16 | Ty::S32 | Ty::S64 => Shape::Int,
        Ty::F32 | Ty::F64 => Shape::Double,
        Ty::Char | Ty::String | Ty::Enum(_) => Shape::String,
        Ty::List(elem) => list_shape(elem),
        Ty::Flags(_) => Shape::List(Box::new(Shape::String)),
        Ty::Record(_) => Shape::Opaque("record inside a container".to_string()),
        Ty::Tuple(_) => Shape::Opaque("tuple inside a container".to_string()),
        Ty::Variant(_) => Shape::Opaque("variant inside a container".to_string()),
        Ty::Option(_) => Shape::Opaque("option inside a container".to_string()),
        Ty::Result { .. } => Shape::Opaque("result".to_string()),
    }
}

/// `ezcap`'s `list_shape`: `list<u8>` is bytes, `list<tuple<string, T>>` a
/// map (any key whose value shape is a string: `string`, `char`, an enum),
/// a list of a scalar a list, anything else opaque.
fn list_shape(elem: &Ty) -> Shape {
    if *elem == Ty::U8 {
        return Shape::Bytes;
    }
    if let Some((_, value)) = map_entry(elem) {
        let v = value_shape(value);
        return if is_leaf(&v) {
            Shape::Map(Box::new(v))
        } else {
            Shape::Opaque(format!("list<tuple<string, {v}>> is not addressable"))
        };
    }
    let e = value_shape(elem);
    if is_scalar(&e) {
        Shape::List(Box::new(e))
    } else {
        Shape::Opaque(format!("list<{e}> is not addressable"))
    }
}

/// The key and value types if `elem` is the map idiom's `tuple<K, V>`.
fn map_entry(elem: &Ty) -> Option<(&Ty, &Ty)> {
    match elem {
        Ty::Tuple(tys) => match tys.as_slice() {
            [key, value] if value_shape(key) == Shape::String => Some((key, value)),
            _ => None,
        },
        _ => None,
    }
}

// `Shape::is_leaf`/`is_scalar` are private to ezcap; these are copies.
fn is_leaf(shape: &Shape) -> bool {
    is_scalar(shape) || matches!(shape, Shape::List(inner) if is_scalar(inner))
}

fn is_scalar(shape: &Shape) -> bool {
    matches!(
        shape,
        Shape::Bool | Shape::Int | Shape::Double | Shape::String | Shape::Bytes
    )
}

/// The value of `value` with shape `value_shape(ty)`, or `None` where that
/// shape is opaque.
fn value_of(ty: &Ty, value: &Value) -> Option<Val> {
    Some(match (ty, value) {
        (Ty::Bool, Value::Bool(b)) => Val::Bool(*b),
        (Ty::U8, Value::U8(v)) => Val::Int(i64::from(*v)),
        (Ty::U16, Value::U16(v)) => Val::Int(i64::from(*v)),
        (Ty::U32, Value::U32(v)) => Val::Int(i64::from(*v)),
        (Ty::U64, Value::U64(v)) => Val::uint(*v),
        (Ty::S8, Value::S8(v)) => Val::Int(i64::from(*v)),
        (Ty::S16, Value::S16(v)) => Val::Int(i64::from(*v)),
        (Ty::S32, Value::S32(v)) => Val::Int(i64::from(*v)),
        (Ty::S64, Value::S64(v)) => Val::Int(*v),
        (Ty::F32, Value::F32(v)) => Val::Double(f64::from(*v)),
        (Ty::F64, Value::F64(v)) => Val::Double(*v),
        (Ty::Char, Value::Char(c)) => Val::Str(c.to_string()),
        (Ty::String, Value::String(s)) => Val::Str(s.clone()),
        (Ty::Enum(names), Value::Enum(d)) => {
            Val::Str(names.get(usize::try_from(*d).ok()?)?.clone())
        }
        (Ty::Flags(names), Value::Flags(bits)) => Val::List(
            names
                .iter()
                .zip(bits)
                .filter(|(_, set)| **set)
                .map(|(name, _)| Val::Str(name.clone()))
                .collect(),
        ),
        (Ty::List(elem), value) => return list_of(elem, value),
        _ => return None,
    })
}

/// The value of a list with shape `list_shape(elem)`, or `None` where that
/// shape is opaque.
fn list_of(elem: &Ty, value: &Value) -> Option<Val> {
    if !list_shape(elem).is_bindable() {
        return None;
    }
    match (elem, value) {
        (Ty::U8, Value::Bytes(bytes)) => Some(Val::Bytes(bytes.clone())),
        (Ty::U8, Value::List(items)) => items
            .iter()
            .map(|v| match v {
                Value::U8(b) => Some(*b),
                _ => None,
            })
            .collect::<Option<Vec<u8>>>()
            .map(Val::Bytes),
        (elem, Value::List(items)) => {
            if let Some((key_ty, value_ty)) = map_entry(elem) {
                // Duplicate keys are passed on in order; `ezcap::bind`
                // refuses a map with one, so such a call is never admitted
                // (host review of provided, item 4).
                let entries = items
                    .iter()
                    .map(|item| match item {
                        Value::Tuple(kv) => match kv.as_slice() {
                            [k, v] => match (value_of(key_ty, k)?, value_of(value_ty, v)?) {
                                (Val::Str(k), v) => Some((k, v)),
                                _ => None,
                            },
                            _ => None,
                        },
                        _ => None,
                    })
                    .collect::<Option<Vec<_>>>()?;
                Some(Val::Map(entries))
            } else {
                items
                    .iter()
                    .map(|v| value_of(elem, v))
                    .collect::<Option<Vec<_>>>()
                    .map(Val::List)
            }
        }
        _ => None,
    }
}

// ==============================================================================
// Tests
// ==============================================================================
//
// Property tests over generated signatures, with a seeded PRNG (no
// quickcheck dependency): set `WIT_VALUE_SEED` to replay a failure; every
// assertion message names the seed.

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::BytesMut;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};
    use tokio_util::codec::Encoder as _;
    use wasmtime::component::types::ComponentItem;
    use wasmtime::component::{Component, ResourceTable, Type as WasmType, Val as WasmVal};
    use wasmtime::{Engine, Store};
    use wrpc_wasmtime::{
        read_value, Direct, SharedResourceTable, ValEncoder, WrpcCtxView, WrpcView,
    };

    // --------------------------------------------------------------------------
    // A seeded PRNG (SplitMix64) and generators
    // --------------------------------------------------------------------------

    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        }
        fn below(&mut self, n: u64) -> u64 {
            self.next() % n
        }
        fn upto(&mut self, n: usize) -> usize {
            self.below(n as u64 + 1) as usize
        }
        fn chance(&mut self, percent: u64) -> bool {
            self.below(100) < percent
        }
    }

    fn seed() -> u64 {
        std::env::var("WIT_VALUE_SEED")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0x1CA9_4A2D)
    }

    const PRIMS: [Ty; 13] = [
        Ty::Bool,
        Ty::U8,
        Ty::U16,
        Ty::U32,
        Ty::U64,
        Ty::S8,
        Ty::S16,
        Ty::S32,
        Ty::S64,
        Ty::F32,
        Ty::F64,
        Ty::Char,
        Ty::String,
    ];

    fn prim(rng: &mut Rng) -> Ty {
        PRIMS[rng.below(PRIMS.len() as u64) as usize].clone()
    }

    /// Distinct WIT identifiers, some kebab-case (to exercise `cel_ident`).
    fn names(rng: &mut Rng, prefix: char, n: usize) -> Vec<String> {
        (0..n)
            .map(|i| {
                if rng.chance(30) {
                    format!("{prefix}{i}-x")
                } else {
                    format!("{prefix}{i}")
                }
            })
            .collect()
    }

    /// A random value type at most `depth` levels deep, weighted towards
    /// the shapes `flatten_params` treats specially (maps, bytes, options).
    fn gen_ty(rng: &mut Rng, depth: u32) -> Ty {
        if depth == 0 || rng.chance(40) {
            return prim(rng);
        }
        let d = depth - 1;
        let n = 1 + rng.upto(3);
        match rng.below(12) {
            0 | 1 => Ty::List(Box::new(gen_ty(rng, d))),
            2 => Ty::Record(
                names(rng, 'f', n)
                    .into_iter()
                    .map(|f| (f, gen_ty(rng, d)))
                    .collect(),
            ),
            3 => Ty::Tuple((0..n).map(|_| gen_ty(rng, d)).collect()),
            4 => Ty::Variant(
                names(rng, 'c', n)
                    .into_iter()
                    .map(|c| (c, rng.chance(60).then(|| gen_ty(rng, d))))
                    .collect(),
            ),
            5 => {
                let n = 1 + rng.upto(4);
                Ty::Enum(names(rng, 'e', n))
            }
            6 => Ty::Option(Box::new(gen_ty(rng, d))),
            7 => Ty::Result {
                ok: rng.chance(60).then(|| Box::new(gen_ty(rng, d))),
                err: rng.chance(60).then(|| Box::new(gen_ty(rng, d))),
            },
            8 => {
                let n = 1 + rng.upto(25);
                Ty::Flags(names(rng, 'g', n))
            }
            9 => {
                let key = match rng.below(3) {
                    0 => Ty::String,
                    1 => Ty::Char,
                    _ => Ty::Enum(names(rng, 'k', 2)),
                };
                Ty::List(Box::new(Ty::Tuple(vec![key, gen_ty(rng, d)])))
            }
            10 => Ty::List(Box::new(Ty::U8)),
            _ => Ty::Option(Box::new(prim(rng))),
        }
    }

    /// An integer of `bits` bits, often an edge (zero, all ones, the sign bit).
    fn edgy(rng: &mut Rng, bits: u32) -> u64 {
        let mask = if bits == 64 {
            u64::MAX
        } else {
            (1 << bits) - 1
        };
        match rng.below(6) {
            0 => 0,
            1 => mask,
            2 => 1 << (bits - 1),
            3 => (1 << (bits - 1)) - 1,
            4 => rng.below(300) & mask,
            _ => rng.next() & mask,
        }
    }

    fn gen_char(rng: &mut Rng) -> char {
        loop {
            let cp = match rng.below(4) {
                0 => rng.below(0x80) as u32,
                1 => 0x80 + rng.below(0x800 - 0x80) as u32,
                2 => 0x800 + rng.below(0x1_0000 - 0x800) as u32,
                _ => 0x1_0000 + rng.below(0x11_0000 - 0x1_0000) as u32,
            };
            if let Some(c) = char::from_u32(cp) {
                return c;
            }
        }
    }

    fn gen_value(rng: &mut Rng, ty: &Ty) -> Value {
        match ty {
            Ty::Bool => Value::Bool(rng.chance(50)),
            Ty::U8 => Value::U8(edgy(rng, 8) as u8),
            Ty::U16 => Value::U16(edgy(rng, 16) as u16),
            Ty::U32 => Value::U32(edgy(rng, 32) as u32),
            Ty::U64 => Value::U64(edgy(rng, 64)),
            Ty::S8 => Value::S8(edgy(rng, 8) as u8 as i8),
            Ty::S16 => Value::S16(edgy(rng, 16) as u16 as i16),
            Ty::S32 => Value::S32(edgy(rng, 32) as u32 as i32),
            Ty::S64 => Value::S64(edgy(rng, 64) as i64),
            // Random bits: NaNs with payloads, infinities and subnormals too.
            Ty::F32 => Value::F32(f32::from_bits(rng.next() as u32)),
            Ty::F64 => Value::F64(f64::from_bits(rng.next())),
            Ty::Char => Value::Char(gen_char(rng)),
            Ty::String => Value::String((0..rng.upto(6)).map(|_| gen_char(rng)).collect()),
            Ty::List(elem) if **elem == Ty::U8 => {
                Value::Bytes((0..rng.upto(40)).map(|_| rng.next() as u8).collect())
            }
            Ty::List(elem) => Value::List((0..rng.upto(3)).map(|_| gen_value(rng, elem)).collect()),
            Ty::Record(fields) => {
                Value::Record(fields.iter().map(|(_, t)| gen_value(rng, t)).collect())
            }
            Ty::Tuple(tys) => Value::Tuple(tys.iter().map(|t| gen_value(rng, t)).collect()),
            Ty::Variant(cases) => {
                let d = rng.below(cases.len() as u64) as usize;
                let payload = cases[d].1.as_ref().map(|t| Box::new(gen_value(rng, t)));
                Value::Variant(d as u32, payload)
            }
            Ty::Enum(names) => Value::Enum(rng.below(names.len() as u64) as u32),
            Ty::Option(inner) => {
                Value::Option(rng.chance(60).then(|| Box::new(gen_value(rng, inner))))
            }
            Ty::Result { ok, err } => {
                if rng.chance(50) {
                    Value::Result(Ok(ok.as_ref().map(|t| Box::new(gen_value(rng, t)))))
                } else {
                    Value::Result(Err(err.as_ref().map(|t| Box::new(gen_value(rng, t)))))
                }
            }
            Ty::Flags(names) => Value::Flags(names.iter().map(|_| rng.chance(40)).collect()),
        }
    }

    // --------------------------------------------------------------------------
    // Value types as WIT text
    // --------------------------------------------------------------------------

    /// Writes types as WIT, naming every record, variant, enum and flags (WIT
    /// has no anonymous ones) as `t<n>` in `defs`.
    #[derive(Default)]
    struct Wit {
        defs: Vec<String>,
    }

    impl Wit {
        fn ty(&mut self, ty: &Ty) -> String {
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
                Ty::List(t) => format!("list<{}>", self.ty(t)),
                Ty::Option(t) => format!("option<{}>", self.ty(t)),
                Ty::Tuple(ts) => {
                    let ts: Vec<String> = ts.iter().map(|t| self.ty(t)).collect();
                    format!("tuple<{}>", ts.join(", "))
                }
                Ty::Result { ok, err } => match (ok, err) {
                    (None, None) => "result".into(),
                    (Some(o), None) => format!("result<{}>", self.ty(o)),
                    (None, Some(e)) => format!("result<_, {}>", self.ty(e)),
                    (Some(o), Some(e)) => {
                        let o = self.ty(o);
                        let e = self.ty(e);
                        format!("result<{o}, {e}>")
                    }
                },
                Ty::Record(fields) => {
                    let body: Vec<String> = fields
                        .iter()
                        .map(|(n, t)| format!("{n}: {}", self.ty(t)))
                        .collect();
                    self.def("record", body)
                }
                Ty::Variant(cases) => {
                    let body: Vec<String> = cases
                        .iter()
                        .map(|(n, t)| match t {
                            Some(t) => format!("{n}({})", self.ty(t)),
                            None => n.clone(),
                        })
                        .collect();
                    self.def("variant", body)
                }
                Ty::Enum(names) => self.def("enum", names.clone()),
                Ty::Flags(names) => self.def("flags", names.clone()),
            }
        }

        fn def(&mut self, kind: &str, body: Vec<String>) -> String {
            let name = format!("t{}", self.defs.len());
            self.defs
                .push(format!("{kind} {name} {{ {} }}", body.join(", ")));
            name
        }
    }

    fn param_name(j: usize) -> String {
        if j % 2 == 1 {
            format!("p{j}-arg")
        } else {
            format!("p{j}")
        }
    }

    /// `op<i>: func(grant: string, p0: T0, p1-arg: T1, …) -> result<_, string>`
    /// for each signature, in interface `test:oracle/api`, exported by world
    /// `oracle`: the call shape the daemon serves.
    fn wit_text(sigs: &[Vec<Ty>]) -> String {
        let mut wit = Wit::default();
        let mut funcs = String::new();
        for (i, tys) in sigs.iter().enumerate() {
            let params: String = tys
                .iter()
                .enumerate()
                .map(|(j, t)| format!(", {}: {}", param_name(j), wit.ty(t)))
                .collect();
            funcs.push_str(&format!(
                "  op{i}: func(grant: string{params}) -> result<_, string>;\n"
            ));
        }
        let defs: String = wit.defs.iter().map(|d| format!("  {d}\n")).collect();
        format!(
            "package test:oracle;\n\ninterface api {{\n{defs}\n{funcs}}}\n\nworld oracle {{\n  export api;\n}}\n"
        )
    }

    fn parse(text: &str) -> (Resolve, wit_parser::PackageId) {
        let mut resolve = Resolve::new();
        let pkg = resolve
            .push_source("test.wit", text)
            .unwrap_or_else(|e| panic!("generated WIT does not parse: {e:?}\n{text}"));
        (resolve, pkg)
    }

    fn function<'r>(resolve: &'r Resolve, iface: &str, name: &str) -> &'r Function {
        let (_, iface) = resolve
            .interfaces
            .iter()
            .find(|(_, i)| i.name.as_deref() == Some(iface))
            .expect("the WIT has the interface");
        &iface.functions[name]
    }

    // --------------------------------------------------------------------------
    // The oracle: a dummy component and wrpc-wasmtime's codec
    // --------------------------------------------------------------------------

    type NoClient = wrpc_transport::unix::Client<PathBuf>;

    /// What `ValEncoder`/`read_value` need from a store. Value types never
    /// touch it: the client is never invoked and no resource is minted.
    struct OracleState {
        table: ResourceTable,
        rpc: OracleRpc,
    }

    struct OracleRpc {
        client: NoClient,
        shared: SharedResourceTable,
    }

    impl wrpc_wasmtime::WrpcCtx<NoClient> for OracleRpc {
        fn context(&self) {}
        fn client(&self) -> &NoClient {
            &self.client
        }
        fn shared_resources(&mut self) -> &mut SharedResourceTable {
            &mut self.shared
        }
    }

    impl WrpcView for OracleState {
        type Invoke = NoClient;
        fn wrpc(&mut self) -> WrpcCtxView<'_, NoClient> {
            WrpcCtxView {
                ctx: &mut self.rpc,
                table: &mut self.table,
            }
        }
    }

    struct Oracle {
        resolve: Resolve,
        store: Store<OracleState>,
        /// The wasmtime types of each `op<i>`'s parameters after `grant`.
        params: Vec<Vec<WasmType>>,
    }

    impl Oracle {
        /// Generate the WIT, a dummy core module for it, a component from
        /// that, and read back the component's export types.
        fn build(sigs: &[Vec<Ty>]) -> Oracle {
            let text = wit_text(sigs);
            let (resolve, pkg) = parse(&text);
            let world = resolve
                .select_world(&[pkg], Some("oracle"))
                .expect("the generated WIT has world `oracle`");
            let mut module = wit_component::dummy_module(
                &resolve,
                world,
                wit_parser::ManglingAndAbi::Standard32,
            );
            wit_component::embed_component_metadata(
                &mut module,
                &resolve,
                world,
                wit_component::StringEncoding::UTF8,
            )
            .expect("embed the WIT in the dummy module");
            let bytes = wit_component::ComponentEncoder::default()
                .module(&module)
                .expect("read the dummy module")
                .validate(true)
                .encode()
                .unwrap_or_else(|e| panic!("encode the component: {e:?}\n{text}"));
            let engine = Engine::default();
            let component = Component::new(&engine, &bytes).expect("compile the dummy component");
            let ty = component.component_type();
            let api = ty
                .get_export(&engine, "test:oracle/api")
                .expect("the component exports the interface");
            let ComponentItem::ComponentInstance(api) = api.ty else {
                panic!("the export is an instance");
            };
            let params = (0..sigs.len())
                .map(|i| {
                    let f = api
                        .get_export(&engine, &format!("op{i}"))
                        .expect("the instance exports the function");
                    let ComponentItem::ComponentFunc(f) = f.ty else {
                        panic!("the export is a function");
                    };
                    f.params().skip(1).map(|(_, t)| t).collect()
                })
                .collect();
            let store = Store::new(
                &engine,
                OracleState {
                    table: ResourceTable::new(),
                    rpc: OracleRpc {
                        client: PathBuf::from("/nonexistent").into(),
                        shared: SharedResourceTable::default(),
                    },
                },
            );
            Oracle {
                resolve,
                store,
                params,
            }
        }

        fn encode(&mut self, ty: &WasmType, val: &WasmVal) -> Vec<u8> {
            let mut access = Direct(&mut self.store);
            let mut enc = ValEncoder::new(&mut access, None, ty, &[], &[]);
            let mut buf = BytesMut::new();
            enc.encode(val, &mut buf)
                .expect("the oracle encodes a well-typed value");
            assert!(enc.deferred.is_none(), "value types defer nothing");
            buf.to_vec()
        }

        /// Decode `bytes` as the parameters `tys` the way the daemon's
        /// served components do (one root frame through `Incoming`). Also
        /// says whether the stream was exhausted afterwards.
        async fn decode(
            &mut self,
            tys: &[WasmType],
            bytes: &[u8],
        ) -> std::io::Result<(Vec<WasmVal>, bool)> {
            let mut framed = BytesMut::new();
            if !bytes.is_empty() {
                wrpc_transport::FrameEncoder.encode(
                    wrpc_transport::FrameRef {
                        path: &[],
                        data: bytes,
                    },
                    &mut framed,
                )?;
            }
            let incoming = wrpc_transport::frame::Incoming::new(
                std::io::Cursor::new(framed.to_vec()),
                Vec::<Vec<Option<usize>>>::new(),
                |_, _| async {},
            );
            let mut incoming = std::pin::pin!(incoming);
            let mut access = Direct(&mut self.store);
            let mut out = Vec::with_capacity(tys.len());
            for ty in tys {
                let mut v = WasmVal::Bool(false);
                read_value(&mut access, None, &mut incoming, &[], &[], &mut v, ty, &[]).await?;
                out.push(v);
            }
            let mut rest = [0u8; 1];
            let n = tokio::io::AsyncReadExt::read(&mut incoming, &mut rest).await?;
            Ok((out, n == 0))
        }
    }

    fn to_wasm(ty: &Ty, v: &Value) -> WasmVal {
        let boxed = |ty: &Option<Box<Ty>>, v: &Option<Box<Value>>| match (ty, v) {
            (Some(t), Some(v)) => Some(Box::new(to_wasm(t, v))),
            (None, None) => None,
            _ => panic!("payload does not match its type"),
        };
        match (ty, v) {
            (Ty::Bool, Value::Bool(b)) => WasmVal::Bool(*b),
            (Ty::U8, Value::U8(x)) => WasmVal::U8(*x),
            (Ty::U16, Value::U16(x)) => WasmVal::U16(*x),
            (Ty::U32, Value::U32(x)) => WasmVal::U32(*x),
            (Ty::U64, Value::U64(x)) => WasmVal::U64(*x),
            (Ty::S8, Value::S8(x)) => WasmVal::S8(*x),
            (Ty::S16, Value::S16(x)) => WasmVal::S16(*x),
            (Ty::S32, Value::S32(x)) => WasmVal::S32(*x),
            (Ty::S64, Value::S64(x)) => WasmVal::S64(*x),
            (Ty::F32, Value::F32(x)) => WasmVal::Float32(*x),
            (Ty::F64, Value::F64(x)) => WasmVal::Float64(*x),
            (Ty::Char, Value::Char(c)) => WasmVal::Char(*c),
            (Ty::String, Value::String(s)) => WasmVal::String(s.clone()),
            (Ty::List(_), Value::Bytes(b)) => {
                WasmVal::List(b.iter().map(|x| WasmVal::U8(*x)).collect())
            }
            (Ty::List(t), Value::List(items)) => {
                WasmVal::List(items.iter().map(|v| to_wasm(t, v)).collect())
            }
            (Ty::Record(fields), Value::Record(vs)) => WasmVal::Record(
                fields
                    .iter()
                    .zip(vs)
                    .map(|((n, t), v)| (n.clone(), to_wasm(t, v)))
                    .collect(),
            ),
            (Ty::Tuple(ts), Value::Tuple(vs)) => {
                WasmVal::Tuple(ts.iter().zip(vs).map(|(t, v)| to_wasm(t, v)).collect())
            }
            (Ty::Variant(cases), Value::Variant(d, p)) => {
                let (name, t) = &cases[*d as usize];
                WasmVal::Variant(name.clone(), boxed(&t.clone().map(Box::new), p))
            }
            (Ty::Enum(names), Value::Enum(d)) => WasmVal::Enum(names[*d as usize].clone()),
            (Ty::Option(t), Value::Option(v)) => {
                WasmVal::Option(v.as_ref().map(|v| Box::new(to_wasm(t, v))))
            }
            (Ty::Result { ok, err }, Value::Result(r)) => WasmVal::Result(match r {
                Ok(p) => Ok(boxed(ok, p)),
                Err(p) => Err(boxed(err, p)),
            }),
            (Ty::Flags(names), Value::Flags(bits)) => WasmVal::Flags(
                names
                    .iter()
                    .zip(bits)
                    .filter(|(_, set)| **set)
                    .map(|(n, _)| n.clone())
                    .collect(),
            ),
            (ty, v) => panic!("{v:?} is not a value of {ty:?}"),
        }
    }

    fn random_sigs(rng: &mut Rng, funcs: usize) -> Vec<Vec<Ty>> {
        (0..funcs)
            .map(|_| {
                let n = 1 + rng.upto(2);
                (0..n).map(|_| gen_ty(rng, 4)).collect()
            })
            .collect()
    }

    fn encode_all(tys: &[Ty], values: &[Value]) -> Vec<u8> {
        let mut out = Vec::new();
        for (t, v) in tys.iter().zip(values) {
            encode_value(t, v, &mut out);
        }
        out
    }

    // --------------------------------------------------------------------------
    // 1. The oracle
    // --------------------------------------------------------------------------

    /// For random signatures and values: `ty_of` reads back the generated
    /// types from WIT; our encoding equals wrpc-wasmtime's; we decode its
    /// bytes to the same value, consuming exactly them; and it decodes ours
    /// to the same `Val`, with nothing left over.
    #[tokio::test]
    async fn decoder_matches_the_wasmtime_oracle() {
        let seed = seed();
        let mut rng = Rng(seed);
        let started = Instant::now();
        let mut checked = 0;
        for _ in 0..30 {
            let sigs = random_sigs(&mut rng, 40);
            let mut oracle = Oracle::build(&sigs);
            for (i, tys) in sigs.iter().enumerate() {
                let func = function(&oracle.resolve, "api", &format!("op{i}"));
                let sig = sig_of(&oracle.resolve, func).expect("generated signatures are values");
                assert_eq!(sig.params[0], ("grant".to_string(), Ty::String));
                let read_back: Vec<Ty> = sig.params[1..].iter().map(|(_, t)| t.clone()).collect();
                assert_eq!(&read_back, tys, "ty_of, seed {seed}");
                assert_eq!(
                    sig.result,
                    Some(Ty::Result {
                        ok: None,
                        err: Some(Box::new(Ty::String))
                    })
                );
                let wasm_tys = oracle.params[i].clone();
                let tys_ref: Vec<&Ty> = tys.iter().collect();
                for _ in 0..8 {
                    let values: Vec<Value> = tys.iter().map(|t| gen_value(&mut rng, t)).collect();
                    let wasm_vals: Vec<WasmVal> = tys
                        .iter()
                        .zip(&values)
                        .map(|(t, v)| to_wasm(t, v))
                        .collect();
                    let theirs: Vec<u8> = wasm_tys
                        .iter()
                        .zip(&wasm_vals)
                        .flat_map(|(t, v)| oracle.encode(t, v))
                        .collect();
                    let mine = encode_all(tys, &values);
                    assert_eq!(
                        mine, theirs,
                        "(b) encode {values:?} as {tys:?}, seed {seed}"
                    );

                    let (decoded, used) = decode_values(&tys_ref, &theirs)
                        .unwrap_or_else(|e| panic!("(a) decode {tys:?}: {e}, seed {seed}"));
                    assert_eq!(used, theirs.len(), "(a) consumed, seed {seed}");
                    let decoded: Vec<WasmVal> = tys
                        .iter()
                        .zip(&decoded)
                        .map(|(t, v)| to_wasm(t, v))
                        .collect();
                    assert_eq!(decoded, wasm_vals, "(a) decode {tys:?}, seed {seed}");

                    let (oracle_vals, exhausted) = oracle
                        .decode(&wasm_tys, &mine)
                        .await
                        .unwrap_or_else(|e| panic!("(c) oracle decode {tys:?}: {e}, seed {seed}"));
                    assert!(exhausted, "(c) the oracle consumed everything, seed {seed}");
                    assert_eq!(
                        oracle_vals, wasm_vals,
                        "(c) oracle decode {tys:?}, seed {seed}"
                    );
                    checked += 1;
                }
            }
        }
        eprintln!(
            "oracle: {checked} parameter lists in {:?}",
            started.elapsed()
        );
    }

    /// Mutated encodings (a byte changed, inserted or dropped, the input cut
    /// short): whatever we accept the oracle accepts as the same value, and
    /// whatever the oracle refuses we refuse. We refuse more in exactly two
    /// named places: flag bits beyond the declared flags, and a string cut
    /// short by the end of the input (which the oracle reads as a shorter
    /// string). Where the oracle would reserve a mutated length prefix it is
    /// not asked (it would abort the test binary); those are counted.
    #[tokio::test]
    async fn decoder_refuses_what_the_oracle_refuses() {
        let seed = seed() ^ 0x5EED;
        let mut rng = Rng(seed);
        let started = Instant::now();
        let (mut both_ok, mut both_refused, mut flag_bits, mut cut_string) = (0, 0, 0, 0);
        let mut oracle_skipped = 0;
        for _ in 0..30 {
            let sigs = random_sigs(&mut rng, 40);
            let mut oracle = Oracle::build(&sigs);
            for (i, tys) in sigs.iter().enumerate() {
                let wasm_tys = oracle.params[i].clone();
                let tys_ref: Vec<&Ty> = tys.iter().collect();
                for _ in 0..16 {
                    let values: Vec<Value> = tys.iter().map(|t| gen_value(&mut rng, t)).collect();
                    let mut bytes = encode_all(tys, &values);
                    let at = rng.upto(bytes.len());
                    let mutation = rng.below(4);
                    match mutation {
                        0 if at < bytes.len() => bytes[at] = rng.next() as u8,
                        1 => bytes.truncate(at),
                        2 => bytes.insert(at, rng.next() as u8),
                        _ if at < bytes.len() => bytes[at] = [0x80, 0xff, 0x02][rng.upto(2)],
                        _ => bytes.push(0xff),
                    }
                    let ours = decode_values(&tys_ref, &bytes);
                    // The oracle reserves whatever length prefix it reads
                    // (`Vec::with_capacity(n)`; a mutated prefix aborted this
                    // test with a 103 GB allocation). Where we found a length
                    // larger than the input, the oracle is not asked: only a
                    // cut input, whose prefixes are all still true, is safe.
                    if ours == Err(DecodeError::Incomplete) && mutation != 1 {
                        oracle_skipped += 1;
                        continue;
                    }
                    // Likewise past unknown flag bits, where we stop and the
                    // oracle reads on into mutated bytes (it accepts them:
                    // `malformed_bytes_are_invalid_and_the_oracle_agrees`).
                    if matches!(&ours, Err(DecodeError::Invalid(why)) if why.contains("flag bits"))
                    {
                        flag_bits += 1;
                        continue;
                    }
                    let theirs = oracle.decode(&wasm_tys, &bytes).await;
                    match (ours, theirs) {
                        (Ok((vals, _)), Ok((theirs, _))) => {
                            let ours: Vec<WasmVal> =
                                tys.iter().zip(&vals).map(|(t, v)| to_wasm(t, v)).collect();
                            assert_eq!(ours, theirs, "{tys:?} from {bytes:x?}, seed {seed}");
                            both_ok += 1;
                        }
                        (Ok((vals, _)), Err(e)) => {
                            panic!("we accept {vals:?} as {tys:?} from {bytes:x?}; the oracle refuses: {e}, seed {seed}")
                        }
                        (Err(_), Err(_)) => both_refused += 1,
                        (Err(DecodeError::Incomplete), Ok(_)) => cut_string += 1,
                        (Err(e), Ok((theirs, _))) => {
                            panic!("we refuse {tys:?} from {bytes:x?} ({e}); the oracle reads {theirs:?}, seed {seed}")
                        }
                    }
                }
            }
        }
        eprintln!(
            "mutations: {both_ok} accepted by both, {both_refused} refused by both, \
             {flag_bits} unknown flag bits and {cut_string} cut strings refused only by us, \
             {oracle_skipped} incomplete (oracle not asked), in {:?}",
            started.elapsed()
        );
        assert!(both_refused > 100, "the mutations exercise refusals");
    }

    /// A truncated string at the end of the input: the oracle (wasm-tokio's
    /// `read_core_name`, `take(n).read_to_string`) returns the shorter
    /// string; we say more bytes are needed.
    #[tokio::test]
    async fn the_oracle_accepts_a_cut_string_and_we_do_not() {
        let mut oracle = Oracle::build(&[vec![Ty::String]]);
        let bytes = [5, b'a', b'b'];
        assert_eq!(
            decode_value(&Ty::String, &bytes),
            Err(DecodeError::Incomplete)
        );
        let (vals, _) = oracle
            .decode(&oracle.params[0].clone(), &bytes)
            .await
            .expect("the oracle reads a cut string");
        assert_eq!(vals, vec![WasmVal::String("ab".to_string())]);
    }

    // --------------------------------------------------------------------------
    // 2. Binding against flatten_params
    // --------------------------------------------------------------------------

    fn conforms(val: &Val, shape: &Shape) -> bool {
        match (shape, val) {
            (Shape::Bool, Val::Bool(_))
            | (Shape::Int, Val::Int(_))
            | (Shape::Double, Val::Double(_))
            | (Shape::String, Val::Str(_))
            | (Shape::Bytes, Val::Bytes(_)) => true,
            (Shape::List(s), Val::List(items)) => items.iter().all(|v| conforms(v, s)),
            (Shape::Optional(s), Val::Opt(v)) => v.as_deref().is_none_or(|v| conforms(v, s)),
            (Shape::Map(s), Val::Map(entries)) => entries.iter().all(|(_, v)| conforms(v, s)),
            _ => false,
        }
    }

    /// For random signatures: the names `bind` produces (skipping `grant`)
    /// are exactly, in order, the bindable declarations `flatten_params`
    /// emits, and each value has its declaration's shape.
    #[test]
    fn bind_names_what_flatten_params_declares() {
        let seed = seed() ^ 0xB1D;
        let mut rng = Rng(seed);
        let mut bound_total = 0;
        for _ in 0..25 {
            let sigs = random_sigs(&mut rng, 40);
            let (resolve, _) = parse(&wit_text(&sigs));
            for i in 0..sigs.len() {
                let func = function(&resolve, "api", &format!("op{i}"));
                let sig = sig_of(&resolve, func).expect("generated signatures are values");
                let expected: Vec<(String, Shape)> =
                    ezcap::shape::flatten_params(&resolve, func, "call.args")
                        .into_iter()
                        .filter(|d| d.name != "call.args.grant" && d.shape.is_bindable())
                        .map(|d| {
                            let name = d
                                .name
                                .strip_prefix("call.args.")
                                .expect("declared under the prefix")
                                .to_string();
                            (name, d.shape)
                        })
                        .collect();
                for _ in 0..4 {
                    let values: Vec<Value> = sig
                        .params
                        .iter()
                        .map(|(_, t)| gen_value(&mut rng, t))
                        .collect();
                    let bound = bind(&sig.params, &values, 1);
                    let names: Vec<&str> = bound.iter().map(|(n, _)| n.as_str()).collect();
                    let want: Vec<&str> = expected.iter().map(|(n, _)| n.as_str()).collect();
                    assert_eq!(names, want, "{:?}, seed {seed}", sig.params);
                    for ((name, val), (_, shape)) in bound.iter().zip(&expected) {
                        assert!(
                            conforms(val, shape),
                            "{name}: {val:?} is not {shape}, seed {seed}"
                        );
                    }
                    bound_total += bound.len();
                }
            }
        }
        assert!(bound_total > 1000, "the generator reaches bindable shapes");
    }

    /// The shapes a clause names, decoded from bytes and bound, with the
    /// values spelled out.
    #[test]
    fn bind_binds_the_shapes_clauses_name() {
        let text = "package test:bind;
            interface api {
              record ctx { host: string, max-tokens: u64 }
              enum mode { fast, slow-path }
              flags perms { read, write, exec }
              variant ev { ping, data(list<u8>) }
              f: func(grant: string, key: string, ctx: ctx, pair: tuple<u32, char>,
                      body: list<u8>, headers: list<tuple<string, string>>, tags: list<string>,
                      mode: mode, perms: perms, ev: ev, maybe: option<s32>,
                      outcome: result<u32, string>, rows: list<ctx>, ratio: f32)
                -> result<_, string>;
            }";
        let (resolve, _) = parse(text);
        let sig = sig_of(&resolve, function(&resolve, "api", "f")).expect("value-only");
        let s = |s: &str| Value::String(s.to_string());
        let values = vec![
            s("secret-token"),
            s("seen/1"),
            Value::Record(vec![s("example.org"), Value::U64(u64::MAX)]),
            Value::Tuple(vec![Value::U32(7), Value::Char('é')]),
            Value::Bytes(vec![1, 2, 3]),
            Value::List(vec![Value::Tuple(vec![s("accept"), s("*/*")])]),
            Value::List(vec![s("x")]),
            Value::Enum(1),
            Value::Flags(vec![true, false, true]),
            Value::Variant(1, Some(Box::new(Value::Bytes(vec![9])))),
            Value::Option(Some(Box::new(Value::S32(-5)))),
            Value::Result(Ok(Some(Box::new(Value::U32(1))))),
            Value::List(vec![Value::Record(vec![s("a"), Value::U64(1)])]),
            Value::F32(0.5),
        ];
        let tys: Vec<&Ty> = sig.params.iter().map(|(_, t)| t).collect();
        let mut bytes = Vec::new();
        for (t, v) in tys.iter().zip(&values) {
            encode_value(t, v, &mut bytes);
        }
        let (decoded, used) = decode_values(&tys, &bytes).expect("decodes");
        assert_eq!(used, bytes.len());
        assert_eq!(decoded, values);
        let str = |s: &str| Val::Str(s.to_string());
        assert_eq!(
            bind(&sig.params, &decoded, 1),
            vec![
                ("key".to_string(), str("seen/1")),
                ("ctx.host".to_string(), str("example.org")),
                ("ctx.max_tokens".to_string(), Val::Int(i64::MAX)),
                ("pair.0".to_string(), Val::Int(7)),
                ("pair.1".to_string(), str("é")),
                ("body".to_string(), Val::Bytes(vec![1, 2, 3])),
                (
                    "headers".to_string(),
                    Val::Map(vec![("accept".to_string(), str("*/*"))])
                ),
                ("tags".to_string(), Val::List(vec![str("x")])),
                ("mode".to_string(), str("slow-path")),
                (
                    "perms".to_string(),
                    Val::List(vec![str("read"), str("exec")])
                ),
                ("ev.tag".to_string(), str("data")),
                ("maybe".to_string(), Val::Opt(Some(Box::new(Val::Int(-5))))),
                // `outcome` (a result) and `rows` (a list of records) are
                // declared opaque, so they are not bound.
                ("ratio".to_string(), Val::Double(0.5)),
            ]
        );
        // With nothing skipped the grant would be bound: the daemon passes 1.
        assert_eq!(
            bind(&sig.params, &decoded, 0)[0],
            ("grant".to_string(), str("secret-token"))
        );
    }

    // --------------------------------------------------------------------------
    // 3. Refusals
    // --------------------------------------------------------------------------

    /// Every proper prefix of a valid encoding needs more bytes; bytes after
    /// a valid encoding are left unconsumed, which is how the caller sees
    /// (and refuses) trailing bytes.
    #[test]
    fn every_proper_prefix_is_incomplete_and_trailing_bytes_are_counted() {
        let seed = seed() ^ 0x9F1;
        let mut rng = Rng(seed);
        let mut prefixes = 0;
        for _ in 0..1500 {
            let tys: Vec<Ty> = (0..1 + rng.upto(2)).map(|_| gen_ty(&mut rng, 4)).collect();
            let tys_ref: Vec<&Ty> = tys.iter().collect();
            let values: Vec<Value> = tys.iter().map(|t| gen_value(&mut rng, t)).collect();
            let bytes = encode_all(&tys, &values);
            for k in 0..bytes.len() {
                assert_eq!(
                    decode_values(&tys_ref, &bytes[..k]),
                    Err(DecodeError::Incomplete),
                    "{tys:?} from {:x?}, seed {seed}",
                    &bytes[..k]
                );
                prefixes += 1;
            }
            let mut longer = bytes.clone();
            longer.extend((0..1 + rng.upto(3)).map(|_| rng.next() as u8));
            let (decoded, used) = decode_values(&tys_ref, &longer).expect("a valid encoding");
            assert_eq!(
                used,
                bytes.len(),
                "trailing bytes are not consumed, seed {seed}"
            );
            assert_eq!(encode_all(&tys, &decoded), bytes, "seed {seed}");
        }
        assert!(prefixes > 10_000);
    }

    fn uleb(n: u64) -> Vec<u8> {
        let mut out = Vec::new();
        put_uleb(&mut out, n);
        out
    }

    /// A length prefix larger than the input is refused before anything is
    /// reserved: four billion claimed elements with three bytes behind them
    /// return at once (a reservation would be tens of GiB). The oracle would
    /// `Vec::with_capacity` the claim, so it is not run here.
    #[test]
    fn a_huge_length_prefix_is_incomplete_without_allocating() {
        let tys = [
            Ty::List(Box::new(Ty::Bool)),
            Ty::List(Box::new(Ty::U8)),
            Ty::String,
            Ty::List(Box::new(Ty::String)),
            Ty::List(Box::new(Ty::Record(vec![
                ("a".into(), Ty::F64),
                ("b".into(), Ty::F64),
            ]))),
            Ty::List(Box::new(Ty::List(Box::new(Ty::Bool)))),
        ];
        for claim in [1u64 << 31, u64::from(u32::MAX), 4] {
            for ty in &tys {
                let mut input = uleb(claim);
                input.extend([1, 0, 1]);
                let started = Instant::now();
                assert_eq!(
                    decode_value(ty, &input),
                    Err(DecodeError::Incomplete),
                    "{ty:?}"
                );
                assert!(
                    started.elapsed() < Duration::from_millis(100),
                    "{ty:?} took long"
                );
            }
        }
        // A nested list's inner claim is held against what is left too.
        let mut input = uleb(2);
        input.extend(uleb(1 << 31));
        input.extend([1, 1]);
        let ty = Ty::List(Box::new(Ty::List(Box::new(Ty::Bool))));
        assert_eq!(decode_value(&ty, &input), Err(DecodeError::Incomplete));
        // A count that does not fit in u32 is not a length at all.
        assert!(matches!(
            decode_value(&Ty::String, &uleb(1 << 32)),
            Err(DecodeError::Invalid(_))
        ));
    }

    /// Zero-sized elements cost no input, so a shared budget bounds them.
    #[test]
    fn zero_sized_elements_are_capped_across_the_decode() {
        let unit = Ty::Tuple(vec![]);
        let list = Ty::List(Box::new(unit.clone()));
        let (v, used) = decode_value(&list, &uleb(1000)).expect("within the cap");
        assert_eq!(
            (v, used),
            (Value::List(vec![Value::Tuple(vec![]); 1000]), 2)
        );
        let started = Instant::now();
        assert!(matches!(
            decode_value(&list, &uleb(1 << 31)),
            Err(DecodeError::Invalid(why)) if why.contains("zero-sized")
        ));
        assert!(started.elapsed() < Duration::from_millis(100));
        // Three inner lists of 30000 each exceed the shared 65536.
        let nested = Ty::List(Box::new(list));
        let mut input = uleb(3);
        for _ in 0..3 {
            input.extend(uleb(30_000));
        }
        // (The work budget, proportional to the input, now refuses it even
        // sooner: either reason is a refusal for its cost.)
        assert!(matches!(
            decode_value(&nested, &input),
            Err(DecodeError::Invalid(why)) if why.contains("zero-sized") || why.contains("work")
        ));
    }

    /// Malformed bytes are `Invalid` with a reason, and the oracle refuses
    /// each of them too, except unknown flag bits (which only the provider's
    /// stubs and we refuse). The forms both accept are pinned alongside.
    #[tokio::test]
    async fn malformed_bytes_are_invalid_and_the_oracle_agrees() {
        let two = || vec!["a".to_string(), "b".to_string()];
        let refused: Vec<(Ty, Vec<u8>, &str, bool)> = vec![
            (Ty::String, vec![2, 0xff, 0xfe], "UTF-8", true),
            (Ty::String, vec![3, 0xe2, 0x82, 0x28], "UTF-8", true),
            (Ty::Char, vec![0xed, 0xa0, 0x80], "scalar", true),
            (Ty::Char, vec![0xf4, 0x90, 0x80, 0x80], "scalar", true),
            (Ty::Char, vec![0xff], "UTF-8", true),
            (Ty::Char, vec![0xc3, 0x28], "UTF-8", true),
            (Ty::Bool, vec![2], "bool", true),
            (Ty::Option(Box::new(Ty::U8)), vec![2, 0], "option", true),
            (
                Ty::Result {
                    ok: None,
                    err: None,
                },
                vec![2],
                "result",
                true,
            ),
            (Ty::Enum(two()), vec![2], "discriminant", true),
            (
                Ty::Enum(two()),
                vec![0x80, 0x80, 0x80, 0x80, 0x01],
                "discriminant",
                true,
            ),
            (
                Ty::Variant(vec![("a".into(), None), ("b".into(), Some(Ty::U8))]),
                vec![5, 0],
                "discriminant",
                true,
            ),
            (
                Ty::U32,
                vec![0x80, 0x80, 0x80, 0x80, 0x80, 0x01],
                "overflows",
                true,
            ),
            (
                Ty::U32,
                vec![0xff, 0xff, 0xff, 0xff, 0x10],
                "overflows",
                true,
            ),
            (Ty::U16, vec![0xff, 0xff, 0x04], "overflows", true),
            (
                Ty::U64,
                [vec![0xff; 9], vec![0x02]].concat(),
                "overflows",
                true,
            ),
            (Ty::S16, vec![0x80, 0x80, 0x02], "overflows", true),
            (
                Ty::S32,
                vec![0xff, 0xff, 0xff, 0xff, 0x4f],
                "overflows",
                true,
            ),
            (
                Ty::S64,
                [vec![0x80; 9], vec![0x02]].concat(),
                "overflows",
                true,
            ),
            (Ty::S64, vec![0x80; 10], "overflows", true),
            (
                Ty::List(Box::new(Ty::U8)),
                vec![0x80, 0x80, 0x80, 0x80, 0x10],
                "overflows",
                true,
            ),
            (
                Ty::Flags(vec!["a".into(), "b".into(), "c".into()]),
                vec![0x08],
                "flag bits",
                false,
            ),
            (
                Ty::Flags((0..9).map(|i| format!("f{i}")).collect()),
                vec![0, 0x02],
                "flag bits",
                false,
            ),
        ];
        let accepted: Vec<(Ty, Vec<u8>, Value)> = vec![
            // Non-minimal LEB128 within the length limit, as leb128-tokio.
            (Ty::U32, vec![0x80, 0x00], Value::U32(0)),
            (Ty::S32, vec![0xff, 0x7f], Value::S32(-1)),
            (Ty::S16, vec![0x80, 0x80, 0x7e], Value::S16(i16::MIN)),
            (
                Ty::U64,
                [vec![0xff; 9], vec![0x01]].concat(),
                Value::U64(u64::MAX),
            ),
            (
                Ty::S64,
                [vec![0xff; 9], vec![0x7f]].concat(),
                Value::S64(-1),
            ),
            (Ty::Enum(two()), vec![0x81, 0x00], Value::Enum(1)),
            // An overlong char, as utf8-tokio (see `Reader::char`).
            (Ty::Char, vec![0xc0, 0x80], Value::Char('\0')),
        ];
        let sigs: Vec<Vec<Ty>> = refused
            .iter()
            .map(|(t, ..)| vec![t.clone()])
            .chain(accepted.iter().map(|(t, ..)| vec![t.clone()]))
            .collect();
        let mut oracle = Oracle::build(&sigs);
        for (i, (ty, bytes, why, oracle_refuses)) in refused.iter().enumerate() {
            match decode_value(ty, bytes) {
                Err(DecodeError::Invalid(got)) => {
                    assert!(got.contains(why), "{ty:?} {bytes:x?}: {got}")
                }
                other => panic!("{ty:?} {bytes:x?}: {other:?}"),
            }
            let theirs = oracle.decode(&oracle.params[i].clone(), bytes).await;
            assert_eq!(
                theirs.is_err(),
                *oracle_refuses,
                "oracle on {ty:?} {bytes:x?}: {theirs:?}"
            );
        }
        for (j, (ty, bytes, want)) in accepted.iter().enumerate() {
            let (got, used) = decode_value(ty, bytes).expect("accepted");
            assert_eq!((&got, used), (want, bytes.len()), "{ty:?} {bytes:x?}");
            let (theirs, _) = oracle
                .decode(&oracle.params[refused.len() + j].clone(), bytes)
                .await
                .expect("the oracle accepts it too");
            assert_eq!(theirs, vec![to_wasm(ty, want)]);
        }
    }

    /// `ty_of` refuses everything that is not a value, with the reason.
    #[test]
    fn ty_of_refuses_non_value_types() {
        let text = "package test:refuse;
            interface api {
              resource thing { poke: func(); }
              a: func(x: stream<u8>);
              b: func(x: future<u32>);
              c: func(x: thing);
              d: func(x: borrow<thing>);
              e: func(x: list<stream<u8>>);
              g: func(x: option<future>);
              h: func(x: tuple<u32, thing>);
            }";
        let (mut resolve, _) = parse(text);
        for (name, reason) in [
            ("a", "stream"),
            ("b", "future"),
            ("c", "own handle"),
            ("d", "borrow handle"),
            ("e", "stream"),
            ("g", "future"),
            ("h", "own handle"),
            ("[method]thing.poke", "borrow handle"),
        ] {
            let func = function(&resolve, "api", name).clone();
            let ty = func.params.last().expect("one parameter").ty;
            let got = ty_of(&resolve, &ty).expect_err(name);
            assert!(got.contains(reason), "{name}: {got}");
            let got = sig_of(&resolve, &func).expect_err(name);
            assert!(
                got.contains(reason) && got.contains("parameter"),
                "{name}: {got}"
            );
        }
        assert!(ty_of(&resolve, &Type::ErrorContext)
            .expect_err("error-context")
            .contains("error-context"));

        // The resource itself, and kinds WIT text cannot reach here, built
        // directly: map, fixed-length list, unknown.
        let (thing, _) = resolve
            .types
            .iter()
            .find(|(_, d)| d.kind == TypeDefKind::Resource)
            .expect("the resource");
        assert!(ty_of(&resolve, &Type::Id(thing))
            .expect_err("resource")
            .contains("resource"));
        let template = resolve.types[thing].clone();
        for (kind, reason) in [
            (TypeDefKind::Map(Type::String, Type::U32), "map"),
            (TypeDefKind::FixedLengthList(Type::U8, 4), "fixed-length"),
            (TypeDefKind::Unknown, "unknown"),
        ] {
            let mut def = template.clone();
            def.kind = kind;
            let id = resolve.types.alloc(def);
            let got = ty_of(&resolve, &Type::Id(id)).expect_err(reason);
            assert!(got.contains(reason), "{reason}: {got}");
        }

        // A type id from another resolve dangles here.
        let empty = Resolve::new();
        assert!(ty_of(&empty, &Type::Id(thing))
            .expect_err("dangling")
            .contains("dangling"));
    }

    /// Nesting is capped at `MAX_DEPTH`: 32 nested lists are a type, 33 are
    /// refused.
    #[test]
    fn ty_of_caps_nesting() {
        for (k, ok) in [(MAX_DEPTH, true), (MAX_DEPTH + 1, false)] {
            let ty = format!("{}u8{}", "list<".repeat(k), ">".repeat(k));
            let text = format!("package test:deep;\ninterface api {{\n  f: func(x: {ty});\n}}\n");
            let (resolve, _) = parse(&text);
            let func = function(&resolve, "api", "f");
            let got = ty_of(&resolve, &func.params[0].ty);
            assert_eq!(got.is_ok(), ok, "{k} levels: {got:?}");
            if let Err(why) = got {
                assert!(why.contains("deeper"), "{why}");
            }
        }
        // A hand-built type deeper than the cap is refused by the decoder too.
        let mut ty = Ty::Bool;
        for _ in 0..=MAX_DEPTH + 1 {
            ty = Ty::Option(Box::new(ty));
        }
        let input = vec![1; MAX_DEPTH + 3];
        assert!(
            matches!(decode_value(&ty, &input), Err(DecodeError::Invalid(why)) if why.contains("deeper"))
        );
    }

    /// A 64 KiB `list<u8>` decodes to one `Bytes` (no per-byte values).
    #[test]
    fn a_large_body_decodes_to_bytes() {
        let body: Vec<u8> = (0..65_536u32).map(|i| i as u8).collect();
        let ty = Ty::List(Box::new(Ty::U8));
        let mut bytes = Vec::new();
        encode_value(&ty, &Value::Bytes(body.clone()), &mut bytes);
        let started = Instant::now();
        let (v, used) = decode_value(&ty, &bytes).expect("decodes");
        assert!(started.elapsed() < Duration::from_millis(100));
        assert_eq!((v, used), (Value::Bytes(body), bytes.len()));
    }

    // --------------------------------------------------------------------------
    // Arbitrary bytes
    // --------------------------------------------------------------------------

    /// Bytes a stranger could send: random, or a valid encoding with bytes
    /// flipped, cut or extended, or a length prefix claiming far more than
    /// follows. At most `max` bytes.
    fn hostile_bytes(rng: &mut Rng, tys: &[Ty], max: usize) -> Vec<u8> {
        let mut bytes = match rng.below(4) {
            0 => (0..rng.upto(max)).map(|_| rng.next() as u8).collect(),
            1 => {
                // A huge element count, then a little of anything.
                let mut b = Vec::new();
                encode_uleb(u64::from(u32::MAX) - rng.below(1000), &mut b);
                b.extend((0..rng.upto(64)).map(|_| rng.next() as u8));
                b
            }
            _ => {
                let values: Vec<Value> = tys.iter().map(|t| gen_value(rng, t)).collect();
                let mut b = encode_all(tys, &values);
                for _ in 0..rng.upto(4) {
                    if b.is_empty() {
                        break;
                    }
                    let at = rng.below(b.len() as u64) as usize;
                    match rng.below(3) {
                        0 => b[at] ^= 1 << rng.below(8),
                        1 => b.truncate(at),
                        _ => b.insert(at, rng.next() as u8),
                    }
                }
                b
            }
        };
        bytes.truncate(max);
        bytes
    }

    fn encode_uleb(mut x: u64, out: &mut Vec<u8>) {
        loop {
            let b = (x & 0x7f) as u8;
            x >>= 7;
            if x == 0 {
                out.push(b);
                return;
            }
            out.push(b | 0x80);
        }
    }

    /// Daemon-side review, open item: the decoder against arbitrary bytes,
    /// bounded. For random signatures and hostile inputs up to 16 KiB: no
    /// panic; [`check_values`] agrees with [`decode_values`] (the reply check
    /// and the parameter decode are one walk); a decode that succeeds
    /// decodes the same from exactly the bytes it consumed (it looked at
    /// nothing after them); and the work is linear: each decode finishes
    /// within a budget proportional to its input (generous, for a loaded
    /// machine; a quadratic walk over 16 KiB is far past it).
    #[test]
    fn arbitrary_bytes_never_panic_and_cost_linear_work() {
        let seed = seed();
        let mut rng = Rng(seed ^ 0xA5B1_7E5E);
        let iterations = 4000;
        let mut decoded = 0;
        for i in 0..iterations {
            let tys: Vec<Ty> = (0..1 + rng.upto(2)).map(|_| gen_ty(&mut rng, 4)).collect();
            let refs: Vec<&Ty> = tys.iter().collect();
            let input = hostile_bytes(&mut rng, &tys, 16 * 1024);
            let started = Instant::now();
            let outcome = std::panic::catch_unwind(|| decode_values(&refs, &input));
            let took = started.elapsed();
            let Ok(outcome) = outcome else {
                panic!("seed {seed}, case {i}: the decoder panicked on {input:02x?} as {tys:?}");
            };
            let budget = Duration::from_millis(20) + Duration::from_micros(20) * input.len() as u32;
            assert!(
                took < budget,
                "seed {seed}, case {i}: {} bytes took {took:?}",
                input.len()
            );
            let checked = check_values(&refs, &input);
            match &outcome {
                Ok((values, used)) => {
                    decoded += 1;
                    assert_eq!(checked, Ok(*used), "seed {seed}, case {i}");
                    // Compared by their encodings: a NaN is not equal to
                    // itself.
                    let (again, n) = decode_values(&refs, &input[..*used])
                        .unwrap_or_else(|e| panic!("seed {seed}, case {i}: {e}"));
                    assert_eq!(n, *used, "seed {seed}, case {i}");
                    assert_eq!(
                        encode_all(&tys, &again),
                        encode_all(&tys, values),
                        "seed {seed}, case {i}"
                    );
                }
                Err(err) => assert_eq!(checked.as_ref().err(), Some(err), "seed {seed}, case {i}"),
            }
        }
        // Enough of the mutated encodings still decode that the success
        // branch above is exercised, not only the refusals.
        assert!(
            decoded > iterations / 20,
            "seed {seed}: only {decoded} decoded"
        );
    }
}

/// Host review of provided, item 1: a type's size is bounded by a node budget
/// per signature, a list's least element size is computed once per type,
/// and a decode does no more work than its input's length allows.
#[cfg(test)]
mod expansion_tests {
    use super::*;

    /// `r0 { a: u8, b: u8 }`, `r{i} { a: r{i-1}, b: r{i-1} }` up to `levels`,
    /// and `f(grant: string, x: <param>)`.
    fn wide(levels: usize, param: &str) -> (Resolve, wit_parser::InterfaceId) {
        let mut wit = String::from("package t:wide@0.1.0;\ninterface wide {\n");
        wit.push_str("  record r0 { a: u8, b: u8 }\n");
        for i in 1..=levels {
            wit.push_str(&format!(
                "  record r{i} {{ a: r{}, b: r{} }}\n",
                i - 1,
                i - 1
            ));
        }
        wit.push_str(&format!(
            "  f: func(grant: string, x: {param}) -> result<_, string>;\n}}\n"
        ));
        let mut resolve = Resolve::default();
        let pkg = resolve.push_str("wide.wit", &wit).expect("parses");
        let iface = resolve.packages[pkg].interfaces["wide"];
        (resolve, iface)
    }

    #[test]
    fn a_signature_that_expands_past_the_budget_is_refused() {
        let (resolve, iface) = wide(16, "r16");
        let f = &resolve.interfaces[iface].functions["f"];
        let Err(err) = sig_of(&resolve, f) else {
            panic!("2^17 nodes are refused");
        };
        assert!(err.contains("nodes"), "{err}");
        // Within the budget it is a type.
        let (resolve, iface) = wide(9, "r9");
        assert!(sig_of(&resolve, &resolve.interfaces[iface].functions["f"]).is_ok());
    }

    /// `list<list<r9>>` (2,047 nodes, within the budget) with a million
    /// empty inner lists: the least size of `r9` was recomputed for each,
    /// two thousand visits a byte.
    #[test]
    fn many_short_lists_of_a_wide_type_decode_in_linear_time() {
        let (resolve, iface) = wide(9, "list<list<r9>>");
        let sig = sig_of(&resolve, &resolve.interfaces[iface].functions["f"]).expect("a type");
        let ty = &sig.params[1].1;
        let n = 1_000_000usize;
        let mut input = Vec::new();
        encode_uleb(n as u64, &mut input);
        input.extend(std::iter::repeat_n(0u8, n));
        let started = std::time::Instant::now();
        let (_, used) = decode_value(ty, &input).expect("decodes");
        assert_eq!(used, input.len());
        assert!(
            started.elapsed() < std::time::Duration::from_secs(3),
            "took {:?}",
            started.elapsed()
        );
    }

    /// Nodes that consume no input (empty records) still cost a visit each:
    /// a decode is refused past a budget proportional to its input.
    #[test]
    fn a_decode_costs_at_most_a_multiple_of_its_input() {
        let mut fields: Vec<(String, Ty)> = (0..4000)
            .map(|i| (format!("e{i}"), Ty::Record(vec![])))
            .collect();
        fields.push(("b".to_string(), Ty::U8));
        let ty = Ty::List(Box::new(Ty::Record(fields)));
        let n = 100_000usize;
        let mut input = Vec::new();
        encode_uleb(n as u64, &mut input);
        input.extend(std::iter::repeat_n(7u8, n));
        match decode_value(&ty, &input) {
            Err(DecodeError::Invalid(why)) => assert!(why.contains("work"), "{why}"),
            other => panic!(
                "expected a refusal for its cost, got {:?}",
                other.map(|(_, n)| n)
            ),
        }
    }

    fn encode_uleb(mut x: u64, out: &mut Vec<u8>) {
        loop {
            let b = (x & 0x7f) as u8;
            x >>= 7;
            if x == 0 {
                out.push(b);
                return;
            }
            out.push(b | 0x80);
        }
    }
}
