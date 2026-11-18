// SPDX-License-Identifier: AGPL-3.0-only
//! The shipped prompt and the shipped parser, as a filter over JSON lines,
//! for the evaluation harness (`../eval/run.py`).
//!
//!     cargo run --package annotate-core --example evalkit -- prompt < calls.jsonl
//!     cargo run --package annotate-core --example evalkit -- parse  < replies.jsonl
//!
//! The harness measures what the annotator does with a real model. It must
//! therefore send what the annotator sends and read a reply as the
//! annotator reads it; a second implementation of either in the harness's
//! language would measure itself. So the harness does the HTTP and the
//! statistics, and asks this program for the two things that are the
//! product: the request (`prompt::system_prompt`, `draft`, `draft_line` or
//! `alone_line`, `max_tokens`) and the reading of a reply
//! (`reply::parse_reply`, `Rubric::verdict`, `confirm::acts`).
//!
//! `prompt`, one call a line:
//!   {"id": …, "rubric": {<setting>: <text|number|bool>}, "mode": "batch"|"alone",
//!    "items": [{"subject", "medium", "metadata": [[name, value]…], "context": [[name, value]…]}]}
//! answers
//!   {"id", "system", "user", "max_tokens", "version", "asked": [<index of each item sent>],
//!    "by_rules": [<index of each item the rules decided>]}
//! `mode: "alone"` takes one item and writes the confirmation's line (no
//! `context`, number 0).
//!
//! `parse`, one reply a line:
//!   {"id": …, "rubric": {…}, "n": <lines asked>, "reply": "<the model's text>"}
//! answers
//!   {"id", "answers": [null | {"labels": {name: score}, "reason", "verdict", "acts"}]}

// A command-line filter: its output is its standard output, its complaints
// go to standard error, and it indexes the JSON it was handed (`Value`'s
// index gives `Null` for what is missing, it does not panic). The crate's
// lints forbid all three in library code, where they would be mistakes.
#![allow(clippy::print_stdout, clippy::print_stderr, clippy::indexing_slicing)]

use std::io::{BufRead as _, Write as _};

use annotate_core::confirm::acts;
use annotate_core::prompt::{
    alone_line, decided_by_rules, draft, draft_line, max_tokens, system_prompt,
};
use annotate_core::reply::parse_reply;
use annotate_core::rubric::{Rubric, Setting, Verdict};
use annotate_core::{Field, Item, prepare};
use serde_json::{Map, Value, json};

fn rubric_of(v: &Value) -> Result<Rubric, String> {
    let mut settings: Vec<(String, Setting)> = Vec::new();
    for (name, value) in v.as_object().ok_or("rubric: an object of settings")? {
        let setting = match value {
            Value::String(s) => Setting::Text(s.clone()),
            Value::Bool(b) => Setting::Flag(*b),
            Value::Number(n) => Setting::Number(n.as_f64().unwrap_or(0.0)),
            _ => return Err(format!("rubric: `{name}` is not text, a number or a flag")),
        };
        settings.push((name.clone(), setting));
    }
    // `from_settings` treats no settings at all as "no rubric"; the harness
    // means the defaults, which a `model` setting alone gives.
    if settings.is_empty() {
        settings.push(("model".to_string(), Setting::Text(String::new())));
    }
    Rubric::from_settings(&settings)
}

fn fields(v: Option<&Value>) -> Vec<Field> {
    v.and_then(Value::as_array)
        .map(|pairs| {
            pairs
                .iter()
                .filter_map(|p| Some(Field::new(p.get(0)?.as_str()?, p.get(1)?.as_str()?)))
                .collect()
        })
        .unwrap_or_default()
}

fn item_of(v: &Value) -> Item {
    Item {
        subject: v["subject"].as_str().unwrap_or_default().to_string(),
        medium: v["medium"].as_str().unwrap_or_default().to_string(),
        metadata: fields(v.get("metadata")),
        context: fields(v.get("context")),
        parts: Vec::new(),
    }
}

fn prompt(call: &Value) -> Result<Value, String> {
    let rubric = rubric_of(&call["rubric"])?;
    let items: Vec<Item> = call["items"]
        .as_array()
        .ok_or("items: a list")?
        .iter()
        .map(item_of)
        .collect();
    annotate_core::check_limits(&items)?;
    let alone = call["mode"].as_str() == Some("alone");
    if alone && items.len() != 1 {
        return Err("mode alone: exactly one item".to_string());
    }
    let mut lines = Vec::new();
    let mut asked = Vec::new();
    let mut by_rules = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let prepared = prepare(item);
        let (labels, reason) = draft(&rubric, &prepared);
        // As the component does: an item whose every label a rule decided
        // is never sent.
        if decided_by_rules(&rubric, &labels) {
            by_rules.push(i);
            continue;
        }
        lines.push(if alone {
            alone_line(&labels, &reason, &prepared)
        } else {
            draft_line(asked.len(), &labels, &reason, &prepared)
        });
        asked.push(i);
    }
    Ok(json!({
        "id": call["id"],
        "system": system_prompt(&rubric),
        "user": lines.join("\n"),
        "max_tokens": max_tokens(lines.len()),
        "version": rubric.version(),
        "asked": asked,
        "by_rules": by_rules,
    }))
}

fn parse(call: &Value) -> Result<Value, String> {
    let rubric = rubric_of(&call["rubric"])?;
    let n = call["n"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .ok_or("n: the number of lines asked")?;
    let reply = call["reply"].as_str().ok_or("reply: the model's text")?;
    let answers: Vec<Value> = parse_reply(reply, n, &rubric.label_names())
        .into_iter()
        .map(|answer| match answer {
            None => Value::Null,
            Some(a) => {
                let mut labels = Map::new();
                for l in &a.labels {
                    labels.insert(l.name.clone(), Value::from(l.score));
                }
                json!({
                    "labels": labels,
                    "reason": a.reason,
                    "verdict": match rubric.verdict(&a.labels) {
                        Verdict::WorthIt => "worth-it",
                        Verdict::NotWorthIt => "not-worth-it",
                        Verdict::Undecided => "undecided",
                    },
                    "acts": acts(&rubric, &a.labels),
                })
            }
        })
        .collect();
    Ok(json!({"id": call["id"], "answers": answers}))
}

fn main() -> std::process::ExitCode {
    let op = std::env::args().nth(1).unwrap_or_default();
    let run: fn(&Value) -> Result<Value, String> = match op.as_str() {
        "prompt" => prompt,
        "parse" => parse,
        _ => {
            eprintln!("usage: evalkit prompt|parse < lines.jsonl");
            return std::process::ExitCode::from(2);
        }
    };
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let answer = match serde_json::from_str::<Value>(&line) {
            Ok(call) => run(&call).unwrap_or_else(|e| json!({"id": call["id"], "error": e})),
            Err(e) => json!({"error": format!("not JSON: {e}")}),
        };
        if writeln!(out, "{answer}").is_err() {
            break;
        }
    }
    std::process::ExitCode::SUCCESS
}
