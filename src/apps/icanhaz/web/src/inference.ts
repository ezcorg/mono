// SPDX-License-Identifier: AGPL-3.0-only
//! A model over the daemon's `inference` capability, as a stream of
//! events a page can show: what the capability gives, in this client's own
//! types. (Whoever has a consumer with an interface of its own adapts to it
//! on its side; nothing here is typed by a consumer.)
//!
//! The grant is asked for the first time a model is wanted (the consent card
//! appears then, not when the page opens), the session is opened once, and
//! each completion streams `[kind u8][len u32 BE][payload]` frames: text
//! deltas (0), then a usage record (1). An abort closes the call.

/** One turn of the conversation sent to the model. */
export interface ModelMessage {
    role: "user" | "assistant";
    content: string;
}

/** What a completion is asked: the capability's request, less its tools. */
export interface ModelRequest {
    messages: ModelMessage[];
    system?: string;
    /** Which model; the session's (the grant's first) when absent. */
    model?: string;
    maxTokens?: number;
}

/** What a completion streams: text as it comes, then what it cost. */
export type ModelEvent = { type: "text"; text: string } | { type: "usage"; inputTokens: number; outputTokens: number };

/** A session with a model: each `complete` streams one answer, ends when
 *  the answer does, and stops early when `signal` aborts. */
export interface Model {
    complete(request: ModelRequest, options?: { signal?: AbortSignal }): AsyncGenerator<ModelEvent>;
}

import { Failed, Refused, type Transport } from "./wrpc";
import { requestScoped } from "./generated/broker";
import { open, sessionComplete, sessionModels } from "./generated/inference";

/** Ask for an `inference` grant over any model the providers have. */
export async function requestInferenceGrant(transport: Transport, reason: string): Promise<string> {
    const res = await requestScoped(transport, { tag: "inference", val: { models: [] } }, { when: "true", allow: "true" }, reason, undefined);
    if (res.tag !== "ok") throw new Error(`no model: ${JSON.stringify(res.val)}`);
    return res.val.token;
}

export interface ModelOptions {
    /** The model to ask; the grant's first otherwise. */
    model?: string;
}

/** The capability as a [`Model`]. `grant` is called once, the first time
 *  an answer is asked for. */
export function openModel(transport: Transport, grant: () => Promise<string>, options: ModelOptions = {}): Model {
    let session: Promise<{ handle: Uint8Array; model: string }> | null = null;
    const opened = () =>
        (session ??= (async () => {
            const s = await open(transport, await grant());
            if (s.tag !== "ok") throw new Refused(`inference refused: ${s.val}`, s.val);
            let model = options.model;
            if (!model) {
                const listed = await sessionModels(transport, s.val);
                if (listed.tag !== "ok" || !listed.val.length) throw new Refused("the grant covers no model", "no model");
                model = listed.val[0]!.model;
            }
            return { handle: s.val, model };
        })().catch((error) => {
            // A refusal is not remembered: the next ask asks again.
            session = null;
            throw error;
        }));

    return {
        async *complete(request: ModelRequest, { signal } = {}): AsyncGenerator<ModelEvent> {
            const { handle, model } = await opened();
            if (signal?.aborted) return;
            const call = await sessionComplete(transport, handle, {
                model: request.model ?? model,
                messages: request.messages.map((m) => ({ role: m.role, content: m.content, toolCalls: [], toolCallId: undefined })),
                tools: [],
                maxTokens: request.maxTokens ?? 0,
                temperature: undefined,
                system: request.system,
            });
            const queue: ModelEvent[] = [];
            let pending = new Uint8Array(0);
            let done = false;
            let failure: Error | null = null;
            let wake: (() => void) | null = null;
            const push = (event: ModelEvent) => {
                queue.push(event);
                wake?.();
            };
            call.onError((error) => {
                // The gate's refusal of this completion (out of scope, the
                // grant gone), in the daemon's words.
                failure = new Refused(error, error);
                done = true;
                wake?.();
            });
            call.onData((chunk) => {
                if (chunk === null) {
                    done = true;
                    wake?.();
                    return;
                }
                // Frames may span chunks: keep what does not yet complete one.
                const bytes = new Uint8Array(pending.length + chunk.length);
                bytes.set(pending);
                bytes.set(chunk, pending.length);
                let at = 0;
                const view = new DataView(bytes.buffer);
                while (at + 5 <= bytes.length) {
                    const length = view.getUint32(at + 1);
                    if (at + 5 + length > bytes.length) break;
                    const kind = bytes[at];
                    const payload = new TextDecoder().decode(bytes.subarray(at + 5, at + 5 + length));
                    if (kind === 0) push({ type: "text", text: payload });
                    else if (kind === 2) {
                        // The stream's error frame ends it: the provider's
                        // error. An answer that failed must not read as an
                        // empty one, nor as the daemon's refusal (the gate's
                        // own comes as the call's error, above).
                        failure = new Failed(payload);
                        done = true;
                        wake?.();
                    } else if (kind === 1) {
                        const usage = JSON.parse(payload) as { input_tokens?: number; output_tokens?: number };
                        push({ type: "usage", inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 });
                    }
                    at += 5 + length;
                }
                pending = bytes.slice(at);
            });
            // The call closed before the stream said it was done: the
            // daemon ended it (the grant revoked) or went away. Without
            // this the answer would wait for ever.
            call.onClose(() => {
                if (done) return;
                failure = new Error("the host ended the answer before it was whole (revoked, or the daemon went away)");
                done = true;
                wake?.();
            });
            const onAbort = () => {
                done = true;
                call.close();
                wake?.();
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            try {
                for (;;) {
                    if (queue.length) {
                        yield queue.shift()!;
                        continue;
                    }
                    if (done) break;
                    await new Promise<void>((resolve) => (wake = resolve));
                    wake = null;
                }
                if (failure && !signal?.aborted) throw failure;
            } finally {
                signal?.removeEventListener("abort", onAbort);
                if (!done) call.close();
            }
        },
    };
}
