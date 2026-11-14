// SPDX-License-Identifier: AGPL-3.0-only
//! The inference stream, read into a reply. Frames are
//! `[kind: u8][len: u32 BE][payload]` (see `wit/inference.wit`): kind 0 a
//! UTF-8 text delta, 1 the usage record as JSON, 2 an error that ends the
//! stream, 3 a tool call (none is offered, so one is counted and ignored).
//! A frame cut short by the end of the stream is dropped.

/// What a completion stream said.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reply {
    pub text: String,
    /// `(input_tokens, output_tokens)` from the usage frame.
    pub usage: Option<(u64, u64)>,
    pub error: Option<String>,
    pub tool_calls: u32,
}

/// Read every whole frame in `bytes`.
pub fn read_frames(bytes: &[u8]) -> Reply {
    let mut reply = Reply::default();
    let mut rest = bytes;
    while let Some((&kind, after)) = rest.split_first() {
        let Some((len, after)) = after.split_first_chunk::<4>() else {
            break;
        };
        let Ok(len) = usize::try_from(u32::from_be_bytes(*len)) else {
            break;
        };
        let Some((payload, after)) = after.split_at_checked(len) else {
            break;
        };
        rest = after;
        match kind {
            0 => reply.text.push_str(&String::from_utf8_lossy(payload)),
            1 => {
                let usage: Option<serde_json::Value> = serde_json::from_slice(payload).ok();
                let n = |k: &str| {
                    usage
                        .as_ref()
                        .and_then(|u| u.get(k))
                        .and_then(serde_json::Value::as_u64)
                        .unwrap_or(0)
                };
                reply.usage = Some((n("input_tokens"), n("output_tokens")));
            }
            2 => {
                reply.error = Some(String::from_utf8_lossy(payload).into_owned());
                break;
            }
            3 => reply.tool_calls = reply.tool_calls.saturating_add(1),
            _ => {}
        }
    }
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(kind: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![kind];
        out.extend_from_slice(&u32::try_from(payload.len()).unwrap().to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn text_and_usage_are_read_and_a_torn_frame_dropped() {
        let mut bytes = frame(0, b"{\"i\":0,");
        bytes.extend(frame(0, b"\"labels\":{}}"));
        bytes.extend(frame(
            3,
            b"{\"id\":\"c\",\"name\":\"t\",\"arguments\":\"{}\"}",
        ));
        bytes.extend(frame(1, br#"{"input_tokens": 12, "output_tokens": 5}"#));
        bytes.extend(&[0, 0, 0, 0, 9, b'x']);
        let reply = read_frames(&bytes);
        assert_eq!(reply.text, "{\"i\":0,\"labels\":{}}");
        assert_eq!(reply.usage, Some((12, 5)));
        assert_eq!(reply.tool_calls, 1);
        assert_eq!(reply.error, None);
    }

    #[test]
    fn an_error_frame_ends_the_reply() {
        let mut bytes = frame(0, b"partial");
        bytes.extend(frame(2, b"provider: 529 overloaded"));
        bytes.extend(frame(0, b"ignored"));
        let reply = read_frames(&bytes);
        assert_eq!(reply.text, "partial");
        assert_eq!(reply.error.as_deref(), Some("provider: 529 overloaded"));
        assert_eq!(read_frames(&[]), Reply::default());
    }
}
