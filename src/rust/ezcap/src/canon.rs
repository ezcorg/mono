// SPDX-License-Identifier: AGPL-3.0-only
//! Scope clauses as parsed CEL, and the one canonical text printed back
//! from the parse.
//!
//! # Why a second parser
//!
//! Every decision about what a scope *means* used to be taken over its text:
//! containment looked for `) && (`, closedness counted brackets, the consent
//! sentences split on `&&`. CEL's lexer does not read text the way those
//! scans did (the host review's case: a `//` comment hides a closing
//! bracket from the parser that the scan counted, so a "closed" clause can
//! be `true || true` to CEL). Patching the scans one lexical feature at a
//! time does not end; deciding over a parse does.
//!
//! cel-cxx does not expose cel-cpp's AST (its `Ast` has only `IsChecked`
//! and the return type), and the Rust `cel-parser` crate expands macros
//! into comprehensions with no printer back, over a beta ANTLR runtime. So
//! this module is a small recursive-descent parser of CEL's expression
//! grammar into an AST of ezcap's own, and a printer of one canonical text
//! from that AST: every operator's operands parenthesised unless they are
//! primaries, one spelling per literal, single spaces, no comments, no
//! newlines, every character outside printable ASCII escaped.
//!
//! # Why a differential cannot widen anything
//!
//! The canonical text, never the caller's text, is what cel-cpp compiles,
//! what a grant stores, what a pairing remembers, what consent shows and
//! what narrowing conjoins. The canonical text uses a tiny, unambiguous
//! subset of CEL (no comments, no raw or triple-quoted literals, no
//! precedence left to the reader), so this parser and cel-cpp read it the
//! same way; and if they ever did not on some input, what cel-cpp enforces
//! is still the text that was shown. Anything this parser cannot read, or
//! has no canonical form for, is refused with the reason: comments, message
//! construction (`Type{field: v}`), the optional syntax (`.?`, `[?`), a
//! leading `.` on identifiers, escaped identifiers, reserved words.
//!
//! Containment is structural over the trees ([`contains`]): the child is the
//! parent, or `And(left, _)` with `left` contained in the parent. The
//! conjuncts the consent prompt shows are the `And` nodes, walked
//! ([`conjuncts`]).

use std::fmt::{self, Write as _};

/// A parsed CEL expression. Macros (`has`, `all`, `exists`, `map`, …) stay
/// calls, as written: cel-cpp expands them when it compiles the printed text.
#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Lit(Lit),
    Ident(String),
    /// `target.field`
    Select(Box<Expr>, String),
    /// `function(args)` or `target.function(args)`
    Call {
        target: Option<Box<Expr>>,
        function: String,
        args: Vec<Expr>,
    },
    /// `target[index]`
    Index(Box<Expr>, Box<Expr>),
    List(Vec<Expr>),
    Map(Vec<(Expr, Expr)>),
    Unary(UnaryOp, Box<Expr>),
    Binary(BinaryOp, Box<Expr>, Box<Expr>),
    /// `condition ? then : otherwise`
    Cond(Box<Expr>, Box<Expr>, Box<Expr>),
}

/// A literal, one variant per CEL type that has a literal syntax.
///
/// Equality is identity of the literal, not numeric equality: two doubles
/// are equal when their bits are (see the `PartialEq` impl). Every
/// decision this module takes on trees (containment, "already canonical")
/// goes through it.
#[derive(Debug, Clone)]
pub enum Lit {
    Null,
    Bool(bool),
    Int(i64),
    Uint(u64),
    Double(f64),
    String(String),
    Bytes(Vec<u8>),
}

/// Doubles compare by their bits. Numeric equality (`f64`'s `==`, which a
/// derive would use) says `-0.0 == 0.0`, and the host review found that
/// enough to get consent bypassed: `1.0 / -0.0 > 0.0` is always false and
/// `1.0 / 0.0 > 0.0` always true, yet the two trees compared equal, so a
/// pairing approved for one covered the other. By bits, two literals are
/// equal exactly when they print the same: the printer gives every double
/// one spelling (Rust's shortest round-trip form, `-0.0` included), no two
/// doubles share one, and the parser refuses infinities and cannot produce
/// a NaN (no literal spells one; arithmetic is not folded).
impl PartialEq for Lit {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Lit::Null, Lit::Null) => true,
            (Lit::Bool(a), Lit::Bool(b)) => a == b,
            (Lit::Int(a), Lit::Int(b)) => a == b,
            (Lit::Uint(a), Lit::Uint(b)) => a == b,
            (Lit::Double(a), Lit::Double(b)) => a.to_bits() == b.to_bits(),
            (Lit::String(a), Lit::String(b)) => a == b,
            (Lit::Bytes(a), Lit::Bytes(b)) => a == b,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnaryOp {
    Not,
    Neg,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryOp {
    Or,
    And,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    In,
    Add,
    Sub,
    Mul,
    Div,
    Rem,
}

impl BinaryOp {
    fn is_relation(self) -> bool {
        matches!(
            self,
            BinaryOp::Eq
                | BinaryOp::Ne
                | BinaryOp::Lt
                | BinaryOp::Le
                | BinaryOp::Gt
                | BinaryOp::Ge
                | BinaryOp::In
        )
    }

    fn is_arithmetic(self) -> bool {
        matches!(
            self,
            BinaryOp::Add | BinaryOp::Sub | BinaryOp::Mul | BinaryOp::Div | BinaryOp::Rem
        )
    }

    fn symbol(self) -> &'static str {
        match self {
            BinaryOp::Or => "||",
            BinaryOp::And => "&&",
            BinaryOp::Eq => "==",
            BinaryOp::Ne => "!=",
            BinaryOp::Lt => "<",
            BinaryOp::Le => "<=",
            BinaryOp::Gt => ">",
            BinaryOp::Ge => ">=",
            BinaryOp::In => "in",
            BinaryOp::Add => "+",
            BinaryOp::Sub => "-",
            BinaryOp::Mul => "*",
            BinaryOp::Div => "/",
            BinaryOp::Rem => "%",
        }
    }
}

/// Why a clause was refused: what was wrong and where (a character offset
/// into the clause as given).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{reason} (at character {at})")]
pub struct ParseError {
    pub reason: String,
    pub at: usize,
}

/// What a `//` comment is refused with, wherever one enters.
pub const COMMENT_REFUSED: &str = "a `//` comment (CEL ignores the rest of the line, so the text \
     shown would not be what is enforced); scopes may not contain comments";

/// Parse `src` as one CEL expression.
pub fn parse(src: &str) -> Result<Expr, ParseError> {
    // Before anything else: nothing longer is read at all (see
    // `MAX_CLAUSE_BYTES`), whoever sent it.
    if src.len() > MAX_CLAUSE_BYTES {
        return err(
            format!(
                "a clause is at most {MAX_CLAUSE_BYTES} bytes (this one is {})",
                src.len()
            ),
            0,
        );
    }
    // A clause that nests (parentheses, brackets, unary chains) is parsed
    // on a thread of its own with a stack sized for the worst the limits
    // allow: the parser recurses once per nesting level, and an unoptimised
    // build spends several KiB of stack per level, which a 2 MiB runtime
    // thread does not have to spare. A flat clause, the common case, is
    // parsed where it is. The tree that comes back is at most `MAX_DEPTH`
    // deep, which every walk over it (printing, comparing, dropping) can
    // afford on any thread.
    if nesting_estimate(src) <= SHALLOW {
        return parse_here(src);
    }
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("ezcap-parse".to_string())
            .stack_size(PARSER_STACK)
            .spawn_scoped(scope, || parse_here(src))
            .map_err(|e| ParseError {
                reason: format!("could not start the parser: {e}"),
                at: 0,
            })?
            .join()
            .unwrap_or_else(|_| err("the parser failed", 0))
    })
}

/// Nesting up to which a clause is parsed on the caller's thread.
const SHALLOW: usize = 24;

/// The parser thread's stack: room for `MAX_RECURSION` levels in an
/// unoptimised build (about 5 KiB each, measured), with a wide margin.
const PARSER_STACK: usize = 16 << 20;

/// An upper bound on how deeply `src` nests: its deepest bracket nesting
/// plus every `!` and `-` in it (each may start a unary chain). Counted
/// over raw characters, string literals included, so it never
/// underestimates; it only decides which thread parses.
fn nesting_estimate(src: &str) -> usize {
    let (mut depth, mut deepest, mut unary) = (0usize, 0usize, 0usize);
    for c in src.chars() {
        match c {
            '(' | '[' | '{' => {
                depth += 1;
                deepest = deepest.max(depth);
            }
            ')' | ']' | '}' => depth = depth.saturating_sub(1),
            '!' | '-' => unary += 1,
            _ => {}
        }
    }
    deepest + unary
}

fn parse_here(src: &str) -> Result<Expr, ParseError> {
    let toks = lex(src)?;
    let mut p = Parser {
        toks,
        pos: 0,
        recursion: 0,
        end: src.chars().count(),
    };
    let (e, _) = p.expr()?;
    match p.peek() {
        None => Ok(e),
        Some(t) => Err(ParseError {
            reason: format!("unexpected `{}` after a complete expression", t.tok),
            at: t.at,
        }),
    }
}

/// The canonical text of `src`: parse, then print.
///
/// A fixed point: for every `x` this accepts, `canonical(canonical(x))` is
/// accepted and equals `canonical(x)`. (The first version claimed that and
/// was wrong past about 63 nested parentheses: the depth limit counted the
/// parentheses the printer adds, so a 70-alternative `||` chain, or the
/// 64th narrowing of one grant, canonicalised once and was then refused.)
/// What makes it hold: the tree's depth, not its parentheses, is what is
/// limited (`MAX_DEPTH`); the parser's recursion guard allows three
/// entries per tree level, the most the printed form needs; and the
/// printed text is held to `MAX_CLAUSE_BYTES` here, since printing can
/// lengthen a clause (parentheses, escapes).
pub fn canonical(src: &str) -> Result<String, ParseError> {
    let printed = parse(src)?.to_string();
    if printed.len() > MAX_CLAUSE_BYTES {
        return err(
            format!(
                "a clause is at most {MAX_CLAUSE_BYTES} bytes, and this one's canonical form is {}",
                printed.len()
            ),
            0,
        );
    }
    Ok(printed)
}

/// Whether `child` admits no more than `parent`, structurally: the same
/// tree, or `And(left, _)` with `left` contained in `parent`. An
/// unrestricted parent (`true`) contains everything. Nothing is inferred
/// about meaning: an equivalent rewrite is not recognised, and needs a
/// fresh decision.
pub fn contains(parent: &Expr, child: &Expr) -> bool {
    if *parent == Expr::Lit(Lit::Bool(true)) || parent == child {
        return true;
    }
    match child {
        Expr::Binary(BinaryOp::And, left, _) => contains(parent, left),
        _ => false,
    }
}

/// The top-level conjuncts of `e`, left to right: what the consent prompt
/// shows as one sentence each.
pub fn conjuncts(e: &Expr) -> Vec<&Expr> {
    match e {
        Expr::Binary(BinaryOp::And, l, r) => {
            let mut out = conjuncts(l);
            out.extend(conjuncts(r));
            out
        }
        other => vec![other],
    }
}

/// `left && right`, the way narrowing conjoins: `true && x` is `x`.
pub fn and(left: Expr, right: Expr) -> Expr {
    if left == Expr::Lit(Lit::Bool(true)) {
        right
    } else {
        Expr::Binary(BinaryOp::And, Box::new(left), Box::new(right))
    }
}

// ==============================================================================
// Lexing
// ==============================================================================
//
// CEL's lexical grammar (cel-spec `CEL.g4`), with what is refused marked. The
// lexer is strict where the grammar is: whitespace is exactly
// `[ \t\n\r\f]` (other Unicode spaces are refused, not skipped), a
// single-quoted literal may not contain a newline, and only the escapes
// the grammar lists are read.

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Ident(String),
    /// A decimal or hex integer without a sign; range is checked by the
    /// parser, which knows whether a `-` precedes it.
    Int(u64),
    Uint(u64),
    Double(f64),
    Str(String),
    Bytes(Vec<u8>),
    True,
    False,
    Null,
    In,
    Punct(&'static str),
}

impl fmt::Display for Tok {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Tok::Ident(s) => f.write_str(s),
            Tok::Int(n) => write!(f, "{n}"),
            Tok::Uint(n) => write!(f, "{n}u"),
            Tok::Double(d) => write!(f, "{d:?}"),
            Tok::Str(_) => f.write_str("string literal"),
            Tok::Bytes(_) => f.write_str("bytes literal"),
            Tok::True => f.write_str("true"),
            Tok::False => f.write_str("false"),
            Tok::Null => f.write_str("null"),
            Tok::In => f.write_str("in"),
            Tok::Punct(p) => f.write_str(p),
        }
    }
}

struct Spanned {
    tok: Tok,
    at: usize,
}

/// Words CEL reserves: cel-cpp refuses them as identifiers, so this parser
/// does too rather than print text that will not compile.
const RESERVED: &[&str] = &[
    "as",
    "break",
    "const",
    "continue",
    "else",
    "for",
    "function",
    "if",
    "import",
    "let",
    "loop",
    "package",
    "namespace",
    "return",
    "var",
    "void",
    "while",
];

fn err<T>(reason: impl Into<String>, at: usize) -> Result<T, ParseError> {
    Err(ParseError {
        reason: reason.into(),
        at,
    })
}

fn lex(src: &str) -> Result<Vec<Spanned>, ParseError> {
    let chars: Vec<char> = src.chars().collect();
    let at = |i: usize| chars.get(i).copied();
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(c) = at(i) {
        let start = i;
        // A string or bytes literal, with its prefix: `r`, `b`, `br` (CEL's
        // BYTES is `b` followed by a STRING, which may be raw).
        if let Some((bytes, raw, quote_at)) = quote_after_prefix(&chars, i) {
            let (body, next) = string_body(&chars, quote_at, raw, bytes, start)?;
            out.push(Spanned {
                tok: match body {
                    Body::Text(s) => Tok::Str(s),
                    Body::Bytes(b) => Tok::Bytes(b),
                },
                at: start,
            });
            i = next;
            continue;
        }
        let mut push = |tok: Tok| out.push(Spanned { tok, at: start });
        match c {
            ' ' | '\t' | '\n' | '\r' | '\u{0C}' => i += 1,
            '/' if at(i + 1) == Some('/') => return err(COMMENT_REFUSED, i),
            '0'..='9' | '.' if c != '.' || at(i + 1).is_some_and(|d| d.is_ascii_digit()) => {
                let (tok, next) = number(&chars, i)?;
                push(tok);
                i = next;
            }
            'a'..='z' | 'A'..='Z' | '_' => {
                let mut j = i;
                while at(j).is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
                    j += 1;
                }
                let word: String = chars.get(i..j).unwrap_or_default().iter().collect();
                if RESERVED.contains(&word.as_str()) {
                    return err(format!("`{word}` is a reserved word"), i);
                }
                push(match word.as_str() {
                    "true" => Tok::True,
                    "false" => Tok::False,
                    "null" => Tok::Null,
                    "in" => Tok::In,
                    _ => Tok::Ident(word),
                });
                i = j;
            }
            _ => {
                let two: String = chars.get(i..i + 2).unwrap_or_default().iter().collect();
                let punct2 = ["==", "!=", "<=", ">=", "&&", "||"]
                    .into_iter()
                    .find(|p| *p == two);
                if let Some(p) = punct2 {
                    push(Tok::Punct(p));
                    i += 2;
                    continue;
                }
                let one = [
                    "<", ">", "!", "-", "+", "*", "/", "%", "?", ":", ".", ",", "(", ")", "[", "]",
                    "{", "}",
                ]
                .into_iter()
                .find(|p| p.starts_with(c));
                match one {
                    Some(p) => {
                        push(Tok::Punct(p));
                        i += 1;
                    }
                    None if c == '`' => {
                        return err("escaped identifiers (`…`) are not supported in scopes", i);
                    }
                    None => {
                        return err(format!("unexpected character U+{:04X}", u32::from(c)), i);
                    }
                }
            }
        }
    }
    Ok(out)
}

/// If a literal starts at `i`: (is bytes, is raw, index of its quote).
fn quote_after_prefix(chars: &[char], i: usize) -> Option<(bool, bool, usize)> {
    let is_quote = |k: usize| chars.get(k).is_some_and(|c| matches!(c, '"' | '\''));
    if is_quote(i) {
        return Some((false, false, i));
    }
    match chars.get(i)? {
        'r' | 'R' if is_quote(i + 1) => Some((false, true, i + 1)),
        'b' | 'B' if is_quote(i + 1) => Some((true, false, i + 1)),
        'b' | 'B' if matches!(chars.get(i + 1), Some('r' | 'R')) && is_quote(i + 2) => {
            Some((true, true, i + 2))
        }
        _ => None,
    }
}

enum Body {
    Text(String),
    Bytes(Vec<u8>),
}

/// Read a literal's body from its opening quote at `quote_at` (`start` is
/// where its prefix began, for errors). Returns the value and the index
/// after the closing quote.
fn string_body(
    chars: &[char],
    quote_at: usize,
    raw: bool,
    bytes: bool,
    start: usize,
) -> Result<(Body, usize), ParseError> {
    let at = |k: usize| chars.get(k).copied();
    let mut i = quote_at;
    let Some(q) = at(i) else {
        return err("an unterminated string literal", start);
    };
    let triple = at(i + 1) == Some(q) && at(i + 2) == Some(q);
    i += if triple { 3 } else { 1 };
    let mut text = String::new();
    let mut out_bytes: Vec<u8> = Vec::new();
    let push_char = |c: char, text: &mut String, out_bytes: &mut Vec<u8>| {
        if bytes {
            let mut buf = [0u8; 4];
            out_bytes.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
        } else {
            text.push(c);
        }
    };
    loop {
        let Some(c) = at(i) else {
            return err("an unterminated string literal", start);
        };
        if c == q && (!triple || (at(i + 1) == Some(q) && at(i + 2) == Some(q))) {
            i += if triple { 3 } else { 1 };
            break;
        }
        if !triple && matches!(c, '\n' | '\r') {
            return err("a newline inside a single-quoted string literal", i);
        }
        if raw || c != '\\' {
            push_char(c, &mut text, &mut out_bytes);
            i += 1;
            continue;
        }
        // An escape sequence: only the ones CEL's grammar lists.
        let Some(e) = at(i + 1) else {
            return err("an unterminated escape sequence", i);
        };
        let simple = match e {
            'a' => Some('\u{07}'),
            'b' => Some('\u{08}'),
            'f' => Some('\u{0C}'),
            'n' => Some('\n'),
            'r' => Some('\r'),
            't' => Some('\t'),
            'v' => Some('\u{0B}'),
            '\\' | '?' | '"' | '\'' | '`' => Some(e),
            _ => None,
        };
        if let Some(s) = simple {
            push_char(s, &mut text, &mut out_bytes);
            i += 2;
            continue;
        }
        let (digits, radix, len) = match e {
            'x' | 'X' => (2, 16, 2),
            'u' if !bytes => (4, 16, 2),
            'U' if !bytes => (8, 16, 2),
            '0'..='3' => (3, 8, 1),
            _ => return err(format!("an unsupported escape `\\{e}`"), i),
        };
        let from = i + len;
        let hex: String = chars
            .get(from..from + digits)
            .unwrap_or_default()
            .iter()
            .collect();
        let value = (hex.chars().count() == digits && hex.chars().all(|c| c.is_digit(radix)))
            .then(|| u32::from_str_radix(&hex, radix).ok())
            .flatten();
        let Some(value) = value else {
            return err(format!("a malformed escape `\\{e}{hex}`"), i);
        };
        i = from + digits;
        if bytes && matches!(e, 'x' | 'X' | '0'..='3') {
            // In bytes, `\xHH` and octal are one byte each.
            out_bytes.push(u8::try_from(value).unwrap_or(u8::MAX));
            continue;
        }
        let Some(ch) = char::from_u32(value) else {
            return err(
                format!("an escape that is not a Unicode scalar value `\\{e}{hex}`"),
                i,
            );
        };
        push_char(ch, &mut text, &mut out_bytes);
    }
    Ok((
        if bytes {
            Body::Bytes(out_bytes)
        } else {
            Body::Text(text)
        },
        i,
    ))
}

/// A numeric literal at `i`: `123`, `0x1F`, `7u`, `1.5`, `1e3`, `.5`, `2.5e-3`.
fn number(chars: &[char], i: usize) -> Result<(Tok, usize), ParseError> {
    let at = |k: usize| chars.get(k).copied();
    let digits_from = |mut k: usize, radix: u32| {
        while at(k).is_some_and(|c| c.is_digit(radix)) {
            k += 1;
        }
        k
    };
    let text =
        |a: usize, b: usize| -> String { chars.get(a..b).unwrap_or_default().iter().collect() };
    let uint_suffix = |k: usize| matches!(at(k), Some('u' | 'U'));
    if at(i) == Some('0') && matches!(at(i + 1), Some('x' | 'X')) {
        let end = digits_from(i + 2, 16);
        if end == i + 2 {
            return err("a hex literal with no digits", i);
        }
        let Ok(n) = u64::from_str_radix(&text(i + 2, end), 16) else {
            return err("an integer literal out of range", i);
        };
        return Ok(if uint_suffix(end) {
            (Tok::Uint(n), end + 1)
        } else {
            (Tok::Int(n), end)
        });
    }
    let int_end = digits_from(i, 10);
    let mut end = int_end;
    let mut float = false;
    // A fraction needs a digit after the dot (`1.foo()` is a call on `1`).
    if at(end) == Some('.') && at(end + 1).is_some_and(|c| c.is_ascii_digit()) {
        end = digits_from(end + 1, 10);
        float = true;
    }
    if matches!(at(end), Some('e' | 'E')) {
        let mut k = end + 1;
        if matches!(at(k), Some('+' | '-')) {
            k += 1;
        }
        let exp_end = digits_from(k, 10);
        if exp_end == k {
            return err("an exponent with no digits", end);
        }
        end = exp_end;
        float = true;
    }
    if float {
        let lexeme = text(i, end);
        return match lexeme.parse::<f64>() {
            Ok(d) if d.is_finite() => Ok((Tok::Double(d), end)),
            _ => err("a double literal out of range", i),
        };
    }
    let Ok(n) = text(i, int_end).parse::<u64>() else {
        return err("an integer literal out of range", i);
    };
    Ok(if uint_suffix(int_end) {
        (Tok::Uint(n), int_end + 1)
    } else {
        (Tok::Int(n), int_end)
    })
}

// ==============================================================================
// Parsing
// ==============================================================================
//
// CEL's precedence, loosest first: `?:`, `||`, `&&`, relations (`==` `!=`
// `<` `<=` `>` `>=` `in`), `+ -`, `* / %`, unary `!` and `-`, member
// access (`.f`, `.f(…)`, `[i]`), primaries. Binary operators associate to
// the left; the printed form parenthesises every non-primary operand, so
// the tree, not a reader's idea of precedence, is what the text says.

/// The longest clause this parser reads, in bytes, checked before anything
/// else: a scope is shown whole at consent, and 4 KiB is already far more
/// than a person reads there (a hundred-host allow-list fits). It also
/// bounds the work: lexing, parsing and printing are linear in it, and the
/// tree has at most a couple of thousand nodes.
pub const MAX_CLAUSE_BYTES: usize = 4096;

/// How deep the *tree* may be: nodes inside nodes, wherever the nesting
/// came from (parentheses, a member chain `x.a.b…`, a left-associative chain
/// `a && b && …`, unary operators). Every walk over a tree (printing,
/// dropping, comparing, splitting conjuncts) recurses once per level, so
/// this is what keeps them off the end of the stack: 128 levels of them fit
/// on a 1 MiB stack in an unoptimised build (`*_at_the_limit_fit`), and a
/// hundred-alternative `||` chain fits in 128.
pub const MAX_DEPTH: usize = 128;

/// How deep the parser itself may recurse (it runs on its own large stack
/// when a clause nests, see `parse`): each level of the tree costs at most
/// three entries (a parenthesis and a unary operator around it) when the
/// canonical text is read back, so the guard never refuses a canonical text
/// whose tree passed `MAX_DEPTH`.
const MAX_RECURSION: usize = 3 * MAX_DEPTH + 8;

/// An expression and its depth as a tree.
type Node = (Expr, usize);

struct Parser {
    toks: Vec<Spanned>,
    pos: usize,
    recursion: usize,
    end: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Spanned> {
        self.toks.get(self.pos)
    }

    fn peek_tok(&self) -> Option<&Tok> {
        self.peek().map(|s| &s.tok)
    }

    fn at(&self) -> usize {
        self.peek().map_or(self.end, |s| s.at)
    }

    fn eat(&mut self, p: &str) -> bool {
        if matches!(self.peek_tok(), Some(Tok::Punct(q)) if *q == p) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn expect(&mut self, p: &str) -> Result<(), ParseError> {
        if self.eat(p) {
            Ok(())
        } else {
            let found = self
                .peek_tok()
                .map_or("the end".to_string(), |t| format!("`{t}`"));
            err(format!("expected `{p}`, found {found}"), self.at())
        }
    }

    fn enter(&mut self) -> Result<(), ParseError> {
        self.recursion += 1;
        if self.recursion > MAX_RECURSION {
            return err("an expression nested too deeply", self.at());
        }
        Ok(())
    }

    fn leave(&mut self) {
        self.recursion -= 1;
    }

    /// A node over children of depth up to `below`: refused past
    /// [`MAX_DEPTH`], whichever loop or recursion built it.
    fn node(&self, e: Expr, below: usize) -> Result<Node, ParseError> {
        let depth = below + 1;
        if depth > MAX_DEPTH {
            return err("an expression nested too deeply", self.at());
        }
        Ok((e, depth))
    }

    fn expr(&mut self) -> Result<Node, ParseError> {
        self.enter()?;
        let (cond, dc) = self.binary(0)?;
        let node = if self.eat("?") {
            let (then, dt) = self.binary(0)?;
            self.expect(":")?;
            let (otherwise, do_) = self.expr()?;
            self.node(
                Expr::Cond(Box::new(cond), Box::new(then), Box::new(otherwise)),
                dc.max(dt).max(do_),
            )?
        } else {
            (cond, dc)
        };
        self.leave();
        Ok(node)
    }

    /// The binary operator at the cursor, if any, and its precedence
    /// (loosest first: `||`, `&&`, relations, `+ -`, `* / %`).
    fn peek_binary(&self) -> Option<(usize, BinaryOp)> {
        let op = match self.peek_tok()? {
            Tok::In => return Some((2, BinaryOp::In)),
            Tok::Punct(p) => *p,
            _ => return None,
        };
        Some(match op {
            "||" => (0, BinaryOp::Or),
            "&&" => (1, BinaryOp::And),
            "==" => (2, BinaryOp::Eq),
            "!=" => (2, BinaryOp::Ne),
            "<" => (2, BinaryOp::Lt),
            "<=" => (2, BinaryOp::Le),
            ">" => (2, BinaryOp::Gt),
            ">=" => (2, BinaryOp::Ge),
            "+" => (3, BinaryOp::Add),
            "-" => (3, BinaryOp::Sub),
            "*" => (4, BinaryOp::Mul),
            "/" => (4, BinaryOp::Div),
            "%" => (4, BinaryOp::Rem),
            _ => return None,
        })
    }

    /// Binary operators of precedence `min` or tighter, by precedence
    /// climbing: one frame per precedence level in play (at most five), not
    /// one per level of CEL's grammar per parenthesis, which is what keeps
    /// a deeply parenthesised clause's recursion small.
    fn binary(&mut self, min: usize) -> Result<Node, ParseError> {
        let (mut left, mut dl) = self.unary()?;
        // A loop, not recursion: `a && b && c` grows the tree to the left
        // one level per operator, and each level is counted (see `node`).
        loop {
            let Some((prec, op)) = self.peek_binary().filter(|(p, _)| *p >= min) else {
                return Ok((left, dl));
            };
            self.pos += 1;
            let (right, dr) = self.binary(prec + 1)?;
            (left, dl) = self.node(
                Expr::Binary(op, Box::new(left), Box::new(right)),
                dl.max(dr),
            )?;
        }
    }

    // The recursive functions below (`expr`, `binary`, `unary`, `member`,
    // `primary`) keep their frames small: everything that does not recurse
    // is in a helper of its own that is off the stack while the recursion
    // runs. In a debug build the frames had grown to ~13 KiB per
    // parenthesis, which put a 4 KiB clause within reach of a 2 MiB stack.

    fn unary(&mut self) -> Result<Node, ParseError> {
        self.enter()?;
        let node = if self.eat("!") {
            let (e, d) = self.unary()?;
            self.node(Expr::Unary(UnaryOp::Not, Box::new(e)), d)?
        } else if self.eat("-") {
            match self.negative_literal()? {
                Some(lit) => (Expr::Lit(lit), 1),
                None => {
                    let (e, d) = self.unary()?;
                    self.node(Expr::Unary(UnaryOp::Neg, Box::new(e)), d)?
                }
            }
        } else {
            self.member()?
        };
        self.leave();
        Ok(node)
    }

    /// After a `-`: a numeric literal it negates directly (how cel-cpp
    /// reads it, and the only way to write `i64::MIN`), unless a member
    /// access follows (`-1.f()` negates the call).
    #[inline(never)]
    fn negative_literal(&mut self) -> Result<Option<Lit>, ParseError> {
        let literal = match self.peek_tok() {
            Some(Tok::Int(n)) => Some(Tok::Int(*n)),
            Some(Tok::Double(d)) => Some(Tok::Double(*d)),
            _ => None,
        };
        let suffix = matches!(
            self.toks.get(self.pos + 1).map(|s| &s.tok),
            Some(Tok::Punct("." | "["))
        );
        let Some(lit) = literal.filter(|_| !suffix) else {
            return Ok(None);
        };
        let at = self.at();
        self.pos += 1;
        Ok(Some(match lit {
            Tok::Int(n) => match 0i64.checked_sub_unsigned(n) {
                Some(v) => Lit::Int(v),
                None => return err("an integer literal out of range", at),
            },
            Tok::Double(d) => Lit::Double(-d),
            _ => return err("a numeric literal", at),
        }))
    }

    fn member(&mut self) -> Result<Node, ParseError> {
        let mut node = self.primary()?;
        // A loop, not recursion: `x.a.b[0].f()` grows the tree one level per
        // access, and each level is counted (see `node`).
        loop {
            node = if self.eat(".") {
                self.access(node)?
            } else if self.eat("[") {
                self.refuse_optional("[?")?;
                let index = self.expr()?;
                self.expect("]")?;
                self.wrap_index(node, index)?
            } else {
                self.refuse_message()?;
                return Ok(node);
            };
        }
    }

    /// `.name` or `.name(args)` after `target`.
    #[inline(never)]
    fn access(&mut self, target: Node) -> Result<Node, ParseError> {
        self.refuse_optional(".?")?;
        let name = self.ident()?;
        let (e, d) = target;
        if self.eat("(") {
            let (args, da) = self.args(")")?;
            self.node(
                Expr::Call {
                    target: Some(Box::new(e)),
                    function: name,
                    args,
                },
                d.max(da),
            )
        } else {
            self.node(Expr::Select(Box::new(e), name), d)
        }
    }

    #[inline(never)]
    fn wrap_index(&mut self, target: Node, index: Node) -> Result<Node, ParseError> {
        let ((e, d), (i, di)) = (target, index);
        self.node(Expr::Index(Box::new(e), Box::new(i)), d.max(di))
    }

    #[inline(never)]
    fn refuse_optional(&mut self, which: &str) -> Result<(), ParseError> {
        if self.eat("?") {
            return err(
                format!("the optional syntax (`{which}`) is not supported in scopes"),
                self.at(),
            );
        }
        Ok(())
    }

    #[inline(never)]
    fn refuse_message(&self) -> Result<(), ParseError> {
        if matches!(self.peek_tok(), Some(Tok::Punct("{"))) {
            return err("message construction is not supported in scopes", self.at());
        }
        Ok(())
    }

    fn ident(&mut self) -> Result<String, ParseError> {
        match self.peek_tok() {
            Some(Tok::Ident(name)) => {
                let name = name.clone();
                self.pos += 1;
                Ok(name)
            }
            _ => err("expected an identifier", self.at()),
        }
    }

    /// Comma-separated expressions up to `close`, with the deepest one's
    /// depth; a trailing comma is allowed in lists, not in calls.
    fn args(&mut self, close: &str) -> Result<(Vec<Expr>, usize), ParseError> {
        let mut out = Vec::new();
        let mut deepest = 0;
        if self.eat(close) {
            return Ok((out, deepest));
        }
        loop {
            let (e, d) = self.expr()?;
            out.push(e);
            deepest = deepest.max(d);
            if self.eat(close) {
                return Ok((out, deepest));
            }
            self.expect(",")?;
            if close == "]" && self.eat(close) {
                return Ok((out, deepest));
            }
        }
    }

    fn primary(&mut self) -> Result<Node, ParseError> {
        // Parentheses add no level to the tree: `((x))` is `x`. (Their
        // recursion is bounded by `MAX_RECURSION`.)
        if self.eat("(") {
            let node = self.expr()?;
            self.expect(")")?;
            return Ok(node);
        }
        self.atom()
    }

    /// Everything but a parenthesis: a literal, an identifier or a global
    /// call, a list, a map.
    #[inline(never)]
    fn atom(&mut self) -> Result<Node, ParseError> {
        let at = self.at();
        let Some(tok) = self.peek_tok().cloned() else {
            return err("an expression ended early", at);
        };
        self.pos += 1;
        let lit = |l: Lit| Ok((Expr::Lit(l), 1));
        match tok {
            Tok::Ident(name) => {
                if self.eat("(") {
                    let (args, da) = self.args(")")?;
                    self.node(
                        Expr::Call {
                            target: None,
                            function: name,
                            args,
                        },
                        da,
                    )
                } else {
                    Ok((Expr::Ident(name), 1))
                }
            }
            Tok::Int(n) => match i64::try_from(n) {
                Ok(v) => lit(Lit::Int(v)),
                Err(_) => err("an integer literal out of range", at),
            },
            Tok::Uint(n) => lit(Lit::Uint(n)),
            Tok::Double(d) => lit(Lit::Double(d)),
            Tok::Str(s) => lit(Lit::String(s)),
            Tok::Bytes(b) => lit(Lit::Bytes(b)),
            Tok::True => lit(Lit::Bool(true)),
            Tok::False => lit(Lit::Bool(false)),
            Tok::Null => lit(Lit::Null),
            Tok::Punct("[") => {
                let (items, d) = self.args("]")?;
                self.node(Expr::List(items), d)
            }
            Tok::Punct("{") => self.map(at),
            Tok::Punct(".") => err(
                "a leading `.` on an identifier is not supported in scopes",
                at,
            ),
            other => err(format!("unexpected `{other}`"), at),
        }
    }

    /// A map literal's entries, after its `{`.
    fn map(&mut self, at: usize) -> Result<Node, ParseError> {
        let mut entries = Vec::new();
        let mut deepest = 0;
        if !self.eat("}") {
            loop {
                if self.eat("?") {
                    return err(
                        "optional map entries (`?k: v`) are not supported in scopes",
                        at,
                    );
                }
                let (k, dk) = self.expr()?;
                self.expect(":")?;
                let (v, dv) = self.expr()?;
                entries.push((k, v));
                deepest = deepest.max(dk).max(dv);
                if self.eat("}") {
                    break;
                }
                self.expect(",")?;
                if self.eat("}") {
                    break;
                }
            }
        }
        self.node(Expr::Map(entries), deepest)
    }
}

// ==============================================================================
// Printing the canonical form
// ==============================================================================

impl Expr {
    /// A primary prints without parentheses wherever it stands.
    fn is_primary(&self) -> bool {
        !matches!(self, Expr::Unary(..) | Expr::Binary(..) | Expr::Cond(..))
    }

    fn is_numeric_literal(&self) -> bool {
        matches!(self, Expr::Lit(Lit::Int(_) | Lit::Uint(_) | Lit::Double(_)))
    }
}

/// `e`, parenthesised unless it is a primary.
fn operand(f: &mut fmt::Formatter<'_>, e: &Expr) -> fmt::Result {
    if e.is_primary() {
        write!(f, "{e}")
    } else {
        write!(f, "({e})")
    }
}

/// `e` beside a relation: bare when it is a primary or arithmetic.
fn relation_operand(f: &mut fmt::Formatter<'_>, e: &Expr) -> fmt::Result {
    match e {
        Expr::Binary(op, ..) if op.is_arithmetic() => write!(f, "{e}"),
        _ => operand(f, e),
    }
}

/// `e` as the target of a member access: a numeric literal is wrapped too,
/// so `(1).f()` and `(-1).f()` do not lex as a fraction or a negated call.
fn target(f: &mut fmt::Formatter<'_>, e: &Expr) -> fmt::Result {
    if e.is_primary() && !e.is_numeric_literal() {
        write!(f, "{e}")
    } else {
        write!(f, "({e})")
    }
}

fn list(f: &mut fmt::Formatter<'_>, items: &[Expr]) -> fmt::Result {
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            f.write_str(", ")?;
        }
        write!(f, "{item}")?;
    }
    Ok(())
}

impl fmt::Display for Expr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Expr::Lit(l) => write!(f, "{l}"),
            Expr::Ident(name) => f.write_str(name),
            Expr::Select(t, field) => {
                target(f, t)?;
                write!(f, ".{field}")
            }
            Expr::Call {
                target: t,
                function,
                args,
            } => {
                if let Some(t) = t {
                    target(f, t)?;
                    f.write_char('.')?;
                }
                write!(f, "{function}(")?;
                list(f, args)?;
                f.write_char(')')
            }
            Expr::Index(t, i) => {
                target(f, t)?;
                write!(f, "[{i}]")
            }
            Expr::List(items) => {
                f.write_char('[')?;
                list(f, items)?;
                f.write_char(']')
            }
            Expr::Map(entries) => {
                f.write_char('{')?;
                for (i, (k, v)) in entries.iter().enumerate() {
                    if i > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{k}: {v}")?;
                }
                f.write_char('}')
            }
            Expr::Unary(op, e) => {
                f.write_char(match op {
                    UnaryOp::Not => '!',
                    UnaryOp::Neg => '-',
                })?;
                // `-(5)` stays a negation of `5`, not the literal `-5`.
                if *op == UnaryOp::Neg && e.is_numeric_literal() {
                    write!(f, "({e})")
                } else {
                    operand(f, e)
                }
            }
            // The connectives always parenthesise both sides: the form
            // narrowing has always produced (`(parent) && (extra)`), and the
            // one the consent prompt splits.
            //
            // A chain of the same connective prints flat, left to right:
            // `(a) && (b) && (c)` for `And(And(a, b), c)`, which reads back
            // as the same tree (both associate to the left). Nesting the
            // chain in parentheses instead put a hundred-alternative
            // allow-list, or a grant narrowed a few dozen times, past
            // cel-cpp's recursion limit (32), which counts parentheses; a
            // flat chain it balances itself.
            Expr::Binary(op @ (BinaryOp::And | BinaryOp::Or), l, r) => {
                match &**l {
                    Expr::Binary(inner, ..) if inner == op => write!(f, "{l}")?,
                    _ => write!(f, "({l})")?,
                }
                write!(f, " {} ({r})", op.symbol())
            }
            // A relation's operands may be arithmetic without parentheses
            // (`state.tokens + call.args.max_tokens <= 50000`): arithmetic
            // binds tighter than every relation, so no reading is ambiguous,
            // and the sentence recogniser reads that shape.
            Expr::Binary(op, l, r) if op.is_relation() => {
                relation_operand(f, l)?;
                write!(f, " {} ", op.symbol())?;
                relation_operand(f, r)
            }
            Expr::Binary(op, l, r) => {
                operand(f, l)?;
                write!(f, " {} ", op.symbol())?;
                operand(f, r)
            }
            Expr::Cond(c, a, b) => {
                operand(f, c)?;
                f.write_str(" ? ")?;
                operand(f, a)?;
                f.write_str(" : ")?;
                operand(f, b)
            }
        }
    }
}

impl fmt::Display for Lit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Lit::Null => f.write_str("null"),
            Lit::Bool(b) => write!(f, "{b}"),
            Lit::Int(n) => write!(f, "{n}"),
            Lit::Uint(n) => write!(f, "{n}u"),
            // Rust's shortest round-trip form (`1.0`, `0.1`, `1e21`,
            // `1.5e-7`) is valid CEL and reads back as the same double.
            Lit::Double(d) => write!(f, "{d:?}"),
            Lit::String(s) => {
                f.write_char('"')?;
                for c in s.chars() {
                    match c {
                        '"' => f.write_str("\\\"")?,
                        '\\' => f.write_str("\\\\")?,
                        '\n' => f.write_str("\\n")?,
                        '\r' => f.write_str("\\r")?,
                        '\t' => f.write_str("\\t")?,
                        ' '..='~' => f.write_char(c)?,
                        // Everything else is escaped: what the prompt shows
                        // cannot be reordered by a bidi control or hidden by
                        // a format character.
                        c if u32::from(c) <= 0xFFFF => write!(f, "\\u{:04x}", u32::from(c))?,
                        c => write!(f, "\\U{:08x}", u32::from(c))?,
                    }
                }
                f.write_char('"')
            }
            Lit::Bytes(bytes) => {
                f.write_str("b\"")?;
                for &b in bytes {
                    match b {
                        b'"' => f.write_str("\\\"")?,
                        b'\\' => f.write_str("\\\\")?,
                        b' '..=b'~' => f.write_char(char::from(b))?,
                        b => write!(f, "\\x{b:02x}")?,
                    }
                }
                f.write_char('"')
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canon(src: &str) -> String {
        match canonical(src) {
            Ok(c) => c,
            Err(e) => panic!("{src:?}: {e}"),
        }
    }

    #[test]
    fn prints_one_canonical_text() {
        for (src, want) in [
            ("true", "true"),
            ("a && b", "(a) && (b)"),
            ("(a) && (b)", "(a) && (b)"),
            ("a && b && c", "(a) && (b) && (c)"),
            ("((a) && (b)) && (c)", "(a) && (b) && (c)"),
            ("a && (b && c)", "(a) && ((b) && (c))"),
            ("a || b || c && d", "(a) || (b) || ((c) && (d))"),
            ("a || b && c", "(a) || ((b) && (c))"),
            ("a\n||\tb", "(a) || (b)"),
            ("1 + 2 * 3", "1 + (2 * 3)"),
            ("(1 + 2) * 3", "(1 + 2) * 3"),
            ("x > -1", "x > -1"),
            ("-(1)", "-(1)"),
            ("- 1", "-1"),
            ("-x.y", "-x.y"),
            ("!!x", "!(!x)"),
            ("-9223372036854775808", "-9223372036854775808"),
            ("0x1F", "31"),
            ("0x1Fu", "31u"),
            ("7U", "7u"),
            ("1.50", "1.5"),
            ("1e3", "1000.0"),
            (".5", "0.5"),
            ("'a'", r#""a""#),
            (r#"r'\d'"#, r#""\\d""#),
            (r#"'''a"b'''"#, r#""a\"b""#),
            (r#""\x41\101\u0041\U00000041""#, r#""AAAA""#),
            ("\"\u{202e}\"", r#""\u202e""#),
            (r#"b'\xff\101'"#, r#"b"\xffA""#),
            ("BR'a\\'", r#"b"a\\""#),
            ("c ? a : b", "c ? a : b"),
            ("c ? a || b : d", "c ? ((a) || (b)) : d"),
            ("a ? b : c ? d : e", "a ? b : (c ? d : e)"),
            ("[1, 2,]", "[1, 2]"),
            ("{'a': 1, 'b': 2,}", r#"{"a": 1, "b": 2}"#),
            ("x in ['a', 'b']", r#"x in ["a", "b"]"#),
            (
                "request.host().endsWith('.youtube.com')",
                r#"request.host().endsWith(".youtube.com")"#,
            ),
            ("has(a.b)", "has(a.b)"),
            ("xs.all(x, x > 0)", "xs.all(x, x > 0)"),
            ("m['k'][0]", r#"m["k"][0]"#),
            ("(1).f()", "(1).f()"),
            ("(-1).f()", "(-1).f()"),
            ("-1.f()", "-(1).f()"),
            ("('a' + 'b').size()", r#"("a" + "b").size()"#),
            ("size(x) < 1024", "size(x) < 1024"),
            ("null == x", "null == x"),
            ("a + b <= 5", "a + b <= 5"),
            ("a + b * c == d", "a + (b * c) == d"),
            ("(a == b) == c", "(a == b) == c"),
            ("a < b < c", "(a < b) < c"),
            ("!a == b", "(!a) == b"),
        ] {
            assert_eq!(canon(src), want, "{src:?}");
            assert_eq!(
                canon(want),
                want,
                "canonical text is a fixed point: {want:?}"
            );
        }
    }

    /// Every scope the repository ships or documents parses, and its
    /// canonical text is a fixed point: the noshorts manifest's `when`
    /// clauses (member calls, `in` over a map), the adversarial and noop
    /// plugins', the sidecar examples, the inference and annotate budgets,
    /// the design notes' examples.
    #[test]
    fn the_repositorys_scopes_round_trip() {
        let host = |var: &str| {
            format!(
                "({var}.endsWith('youtube.com') || {var}.endsWith('youtu.be') || {var}.endsWith('youtube-nocookie.com'))"
            )
        };
        let mut scopes = vec![
            host("connect.host()"),
            host("request.host()"),
            format!(
                "content.content_type().startsWith('text/html') && !request.path().startsWith('/__witm/') && {}",
                host("request.host()")
            ),
            "content.content_type() == 'text/html'".to_string(),
            "request.host() != 'donotprocess.com' && !('skipthis' in request.headers() && 'true' in request.headers()['skipthis'])".to_string(),
            "connect.host() in ['api.example.com']".to_string(),
            r#"call.args.request.model == "claude-haiku-4-5""#.to_string(),
            "state.tokens < 50000".to_string(),
            "state.day_tokens + call.args.request.max_tokens <= 100000".to_string(),
            "size(call.args.name) < 64".to_string(),
            r#"call.args.key.startsWith("seen/")"#.to_string(),
            r#"call.method == "get" || size(call.args.value) < 1024"#.to_string(),
            "time.is_between_hours(9, 17)".to_string(),
            r#"!call.args.path.contains("..")"#.to_string(),
            r#"call.args.model in ["haiku", "sonnet"]"#.to_string(),
            "caller.origin == 'https://notes.example.com'".to_string(),
            "has(call.args.request.system) && call.args.request.max_tokens <= 4096".to_string(),
        ];
        scopes.push(format!("({}) && ({})", scopes[0], scopes[1]));
        for src in &scopes {
            let once = canon(src);
            assert_eq!(canon(&once), once, "{src:?}");
            assert!(!once.contains('\n') && !once.contains("  "), "{once:?}");
        }
    }

    #[test]
    fn refuses_what_it_has_no_canonical_form_for() {
        for (src, reason) in [
            ("x // c", "comment"),
            ("x //", "comment"),
            ("(x) && (// (\ntrue) || (true\n// )\n|| true)", "comment"),
            ("true) || (true", "after a complete expression"),
            ("(true", "expected `)`"),
            ("\"a\nb\"", "newline"),
            ("\"abc", "unterminated"),
            ("x\u{00a0}== 1", "U+00A0"),
            ("x\u{2028}== 1", "U+2028"),
            ("a.?b", "optional"),
            ("a[?0]", "optional"),
            ("Msg{f: 1}", "message"),
            ("a.b{f: 1}", "message"),
            (".a", "leading"),
            ("`a`", "escaped"),
            ("if", "reserved"),
            (r#""\q""#, "unsupported escape"),
            (r#""\u12""#, "malformed"),
            (r#""\uD800""#, "scalar"),
            (r#"b"\u0041""#, "unsupported escape"),
            ("9223372036854775808", "range"),
            ("-9223372036854775809", "range"),
            ("1e400", "range"),
            ("a = b", "unexpected"),
            ("a & b", "unexpected"),
            ("", "ended early"),
            ("f(a,)", "unexpected `)`"),
        ] {
            match canonical(src) {
                Ok(c) => panic!("{src:?} should be refused, printed {c:?}"),
                Err(e) => assert!(e.reason.contains(reason), "{src:?}: {e}"),
            }
        }
        let deep = format!("{}x{}", "(".repeat(300), ")".repeat(300));
        assert!(canonical(&deep).is_err());
    }

    /// Second host review, B3: the canonical text is a fixed point, at the
    /// limits too: a long `||` chain, a deep tree, a clause whose printed
    /// form is longer than its source.
    #[test]
    fn the_canonical_text_is_a_fixed_point_at_the_limits() {
        let fixed = |src: &str| {
            let once = canonical(src).unwrap_or_else(|e| panic!("{}: {e}", src.len()));
            assert_eq!(canonical(&once).as_deref(), Ok(once.as_str()));
        };
        let chain = |n: usize| {
            (0..n)
                .map(|i| format!("h == \"s{i}.org\""))
                .collect::<Vec<_>>()
                .join(" || ")
        };
        fixed(&chain(70));
        fixed(&chain(100));
        // The deepest tree accepted, built by narrowing: each conjunction
        // is a level.
        let mut narrowed = "x".to_string();
        for i in 1..MAX_DEPTH / 2 {
            narrowed = canonical(&format!("({narrowed}) && (y{i})")).expect("narrows");
        }
        fixed(&narrowed);
        let deepest = format!("{}x", "!".repeat(MAX_DEPTH - 1));
        fixed(&deepest);
        assert!(
            canonical(&format!("!{deepest}")).is_err(),
            "one past the limit"
        );
        // A source under 4 KiB whose canonical form is over it is refused,
        // not accepted and then refused when read back.
        let escapes = format!("\"{}\"", "\u{202e}".repeat(1000));
        assert!(escapes.len() <= MAX_CLAUSE_BYTES);
        assert!(canonical(&escapes).is_err());
    }

    /// Second host review, B2: chains built by the parser's loops (member
    /// access, left-associative operators) were not counted against the
    /// depth limit, and the recursive walks over the tree (printing,
    /// dropping, comparing) overflowed the stack. Each is refused, quickly.
    #[test]
    fn long_chains_are_refused_quickly() {
        let started = std::time::Instant::now();
        let chains = [
            format!("x{}", ".a".repeat(50_000)),
            format!("a{}", "&&a".repeat(50_000)),
            format!("a{}", " || a".repeat(50_000)),
            format!("x{}", "+x".repeat(50_000)),
            format!("x{}", "[0]".repeat(50_000)),
            format!("x{}", ".f()".repeat(50_000)),
            format!("{}x", "!".repeat(50_000)),
            format!("{}x{}", "(".repeat(50_000), ")".repeat(50_000)),
            format!("x.a{}", ".a".repeat(1_000)),
            format!("a{}", "&&a".repeat(1_000)),
        ];
        for chain in &chains {
            assert!(canonical(chain).is_err(), "{} bytes accepted", chain.len());
        }
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "{:?}",
            started.elapsed()
        );
    }

    /// The deepest inputs the limits accept parse, print, compare and drop
    /// on a thread with half the stack a tokio worker has.
    fn fits_in_a_small_stack(src: String) {
        std::thread::Builder::new()
            .stack_size(1 << 20)
            .spawn(move || {
                let tree = parse(&src).expect("at the limit");
                let printed = tree.to_string();
                let again = parse(&printed).expect("its canonical text reads back");
                assert!(again == tree);
                assert!(contains(&tree, &again));
                assert!(!conjuncts(&tree).is_empty());
                let _ = crate::profile::render(&printed);
                drop((tree, again));
            })
            .expect("spawn")
            .join()
            .expect("no overflow");
    }

    #[test]
    fn redundant_parentheses_at_the_limit_fit() {
        let n = MAX_RECURSION / 2 - 1;
        fits_in_a_small_stack(format!("{}x{}", "(".repeat(n), ")".repeat(n)));
    }

    #[test]
    fn a_left_chain_at_the_limit_fits() {
        fits_in_a_small_stack(format!("a{}", " && a".repeat(MAX_DEPTH - 2)));
        fits_in_a_small_stack(format!("a{}", " + a".repeat(MAX_DEPTH - 2)));
    }

    #[test]
    fn a_unary_chain_at_the_limit_fits() {
        fits_in_a_small_stack(format!("{}x", "!".repeat(MAX_DEPTH - 1)));
    }

    #[test]
    fn a_member_chain_at_the_limit_fits() {
        fits_in_a_small_stack(format!("x{}", ".a".repeat(MAX_DEPTH - 1)));
    }

    /// Second host review, B1: doubles are compared by value bits, so
    /// `-0.0` is not `0.0` to containment, and every double prints one
    /// spelling no other value shares.
    #[test]
    fn negative_zero_is_not_zero() {
        let p = |s: &str| parse(s).expect("parses");
        let approved = p("k || 1.0 / -0.0 > 0.0");
        let wider = p("k || 1.0 / 0.0 > 0.0");
        assert!(!contains(&approved, &wider));
        assert!(!contains(&wider, &approved));
        assert!(contains(&approved, &p("k || 1.0 / -0.0 > 0.0")));
        for (a, b) in [
            ("0.0", "-0.0"),
            ("1e308", "1e307"),
            ("0.1", "0.10000000000000002"),
        ] {
            assert_ne!(canon(a), canon(b), "{a} and {b} are different doubles");
            assert_eq!(canon(&canon(a)), canon(a));
        }
        assert_eq!(canon("-0.0"), "-0.0");
        assert_eq!(canon("1e300"), "1e300");
    }

    #[test]
    fn containment_is_structural() {
        let p = |s: &str| match parse(s) {
            Ok(e) => e,
            Err(e) => panic!("{s:?}: {e}"),
        };
        let base = p(r#"call.args.path.startsWith("/a")"#);
        assert!(contains(&base, &base));
        assert!(contains(&p("true"), &base));
        assert!(!contains(&base, &p("true")));
        let child = and(base.clone(), p("call.method == 'read'"));
        assert!(contains(&base, &child));
        assert!(contains(&base, &and(child.clone(), p("x"))));
        assert!(!contains(&child, &base));
        // `(base) && (true) || (true)` is `Or(And(base, true), true)`.
        assert!(!contains(
            &base,
            &p(&format!("({base}) && (true) || (true)"))
        ));
        // The comment case never parses at all.
        assert!(
            parse(&format!(
                "({base}) && (// (\ntrue) || (true\n// )\n|| true)"
            ))
            .is_err()
        );
        assert_eq!(conjuncts(&p("a && b && (c || d)")).len(), 3);
    }
}
