// SPDX-License-Identifier: AGPL-3.0-only
//! What ytfilter would ask the annotator about one YouTube response.
//!
//!     cargo run --package witmproxy-plugin-ytfilter --example asks -- \
//!         <request path> <content type> <body file>
//!
//! Prints one JSON object per feed item: the `annotation-item` the plugin
//! builds (`filter::ask_for` over `feed::Feed::parse`), so the evaluation
//! corpus (`src/apps/icanhaz/capabilities/annotate/eval`) holds exactly what
//! the shipped plugin sends, by the shipped code, and not a second reader's
//! idea of a feed. Metadata and context are lists of pairs: their order is
//! part of what the model reads.
//!
//! A body the plugin would pass through untouched (not a feed, or one it
//! cannot read) prints nothing and says why on stderr.
//!
//!     … --example asks -- --items <items.jsonl>
//!
//! takes feed items already read (one JSON object a line: `id`, `title`,
//! and optionally `channel`, `duration`, `snippet`, `kind`, `views`, `age`,
//! `badges`, `surface`) and prints the same lines for them. The hostile
//! set is made this way: what a hostile uploader types passes through
//! `text::clean` and the plugin's cuts before a model sees it, so the set
//! must too.

// A command-line program: its output is its standard output and its
// complaints go to standard error. The crate's lints forbid both in the
// plugin's own code, where they would be mistakes.
#![allow(clippy::print_stdout, clippy::print_stderr)]

use std::process::ExitCode;

use serde_json::{Value, json};
use witmproxy_plugin_ytfilter::feed::{Feed, Item, ItemKind};
use witmproxy_plugin_ytfilter::filter::{ask_for, distinct_items, surface_of};

fn pairs(fields: &[(&'static str, String)]) -> Value {
    Value::Array(fields.iter().map(|(n, v)| json!([n, v])).collect())
}

/// A feed item from one line of `--items`.
fn item_of(v: &Value) -> Item {
    let text = |name: &str| v.get(name).and_then(Value::as_str).map(str::to_string);
    Item {
        id: text("id").unwrap_or_default(),
        title: text("title").unwrap_or_default(),
        channel: text("channel"),
        duration_seconds: v
            .get("duration")
            .and_then(Value::as_u64)
            .and_then(|d| u32::try_from(d).ok()),
        snippet: text("snippet"),
        kind: match v.get("kind").and_then(Value::as_str) {
            Some("short") => ItemKind::Short,
            Some("live") => ItemKind::Live,
            _ => ItemKind::Video,
        },
        views: text("views"),
        age: text("age"),
        badges: v
            .get("badges")
            .and_then(Value::as_array)
            .map(|b| {
                b.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        renderer: "videoRenderer",
    }
}

fn print_ask(item: &Item, surface: &str) {
    let ask = ask_for(item, surface);
    println!(
        "{}",
        json!({
            "subject": ask.subject,
            "medium": ask.medium,
            "metadata": pairs(&ask.metadata),
            "context": pairs(&ask.context),
            "renderer": item.renderer,
        })
    );
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [flag, file] = args.as_slice()
        && flag == "--items"
    {
        let text = match std::fs::read_to_string(file) {
            Ok(text) => text,
            Err(e) => {
                eprintln!("{file}: {e}");
                return ExitCode::from(2);
            }
        };
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            match serde_json::from_str::<Value>(line) {
                Ok(v) => {
                    let surface = v.get("surface").and_then(Value::as_str).unwrap_or("search");
                    print_ask(&item_of(&v), surface);
                }
                Err(e) => {
                    eprintln!("{file}: not JSON: {e}");
                    return ExitCode::from(2);
                }
            }
        }
        return ExitCode::SUCCESS;
    }
    let [path, content_type, file] = args.as_slice() else {
        eprintln!("usage: asks <request path> <content type> <body file>");
        return ExitCode::from(2);
    };
    let body = match std::fs::read(file) {
        Ok(body) => body,
        Err(e) => {
            eprintln!("{file}: {e}");
            return ExitCode::from(2);
        }
    };
    let feed = match Feed::parse(content_type, &body) {
        Ok(Some(feed)) => feed,
        Ok(None) => {
            eprintln!("{file}: not a feed the plugin reads");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("{file}: {e:?}");
            return ExitCode::SUCCESS;
        }
    };
    let surface = surface_of(path);
    // `distinct_items` is the plugin's own choice of what to ask about (one
    // per video id, at most one call's worth).
    for item in distinct_items(feed.items()) {
        print_ask(item, surface);
    }
    ExitCode::SUCCESS
}
