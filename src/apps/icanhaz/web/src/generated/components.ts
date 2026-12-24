// GENERATED from wit/ by tools/wit-gen.mjs — do not edit.
// Codecs + client stubs for `icanhaz:nocap/components@0.1.0`, riding the runtime in ../wrpc.
import { type Transport as WrpcTransport, leb128, readLeb128, readLeb128Big, encodeString, readString, encodeBytes, readBytes, readBool, readList, invoke, resultValue } from "../wrpc";

const INSTANCE = "icanhaz:nocap/components@0.1.0";

export type Provenance = { source: string; revision: string | undefined; build: string | undefined; builder: string | undefined };
export type Visibility = "private" | "shared";
export type ComponentInfo = { hash: string; name: string | undefined; size: bigint; imports: string[]; exports: string[]; added: bigint; provenance: Provenance | undefined; reproducible: boolean };
export type Publication = { reference: string; digest: string; hash: string };

function enc_91(v: Uint8Array): number[] {
    return encodeBytes(v);
}
function enc_87(v: Provenance | undefined): number[] {
    return v === undefined ? [0] : [1, ...encProvenance(v)];
}
function encProvenance(v: Provenance): number[] {
    return [...encodeString(v.source), ...enc_84(v.revision), ...enc_84(v.build), ...enc_84(v.builder)];
}
function enc_84(v: string | undefined): number[] {
    return v === undefined ? [0] : [1, ...encodeString(v)];
}
function encVisibility(v: Visibility): number[] {
    return leb128(["private", "shared"].indexOf(v));
}

function dec_92(b: Uint8Array, o0: number): [{ tag: "ok"; val: ComponentInfo } | { tag: "err"; val: string }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decComponentInfo(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = readString(b, o1); return [{ tag: "err", val }, o2];
}
function decComponentInfo(b: Uint8Array, o0: number): [ComponentInfo, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = dec_84(b, o1);
    const [_2, o3] = readLeb128Big(b, o2);
    const [_3, o4] = dec_86(b, o3);
    const [_4, o5] = dec_86(b, o4);
    const [_5, o6] = readLeb128Big(b, o5);
    const [_6, o7] = dec_87(b, o6);
    const [_7, o8] = readBool(b, o7);
    return [{ hash: _0, name: _1, size: _2, imports: _3, exports: _4, added: _5, provenance: _6, reproducible: _7 }, o8];
}
function dec_84(b: Uint8Array, o0: number): [string | undefined, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) return [undefined, o1];
    return readString(b, o1);
}
function dec_86(b: Uint8Array, o0: number): [string[], number] {
    return readList(b, o0, readString);
}
function dec_87(b: Uint8Array, o0: number): [Provenance | undefined, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) return [undefined, o1];
    return decProvenance(b, o1);
}
function decProvenance(b: Uint8Array, o0: number): [Provenance, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = dec_84(b, o1);
    const [_2, o3] = dec_84(b, o2);
    const [_3, o4] = dec_84(b, o3);
    return [{ source: _0, revision: _1, build: _2, builder: _3 }, o4];
}
function dec_93(b: Uint8Array, o0: number): [ComponentInfo[], number] {
    return readList(b, o0, decComponentInfo);
}
function dec_94(b: Uint8Array, o0: number): [{ tag: "ok"; val: Uint8Array } | { tag: "err"; val: string }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = dec_91(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = readString(b, o1); return [{ tag: "err", val }, o2];
}
function dec_91(b: Uint8Array, o0: number): [Uint8Array, number] {
    return readBytes(b, o0);
}
function dec_95(b: Uint8Array, o0: number): [{ tag: "ok"; val: Visibility } | { tag: "err"; val: string }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decVisibility(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = readString(b, o1); return [{ tag: "err", val }, o2];
}
function decVisibility(b: Uint8Array, o0: number): [Visibility, number] {
    const [d, o1] = readLeb128(b, o0);
    return [(["private", "shared"] as const)[d]!, o1];
}
function dec_96(b: Uint8Array, o0: number): [{ tag: "ok"; val: void } | { tag: "err"; val: string }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { return [{ tag: "ok", val: undefined }, o1]; }
    const [val, o2] = readString(b, o1); return [{ tag: "err", val }, o2];
}
function dec_97(b: Uint8Array, o0: number): [{ tag: "ok"; val: boolean } | { tag: "err"; val: string }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = readBool(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = readString(b, o1); return [{ tag: "err", val }, o2];
}
function dec_98(b: Uint8Array, o0: number): [{ tag: "ok"; val: Publication } | { tag: "err"; val: string }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decPublication(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = readString(b, o1); return [{ tag: "err", val }, o2];
}
function decPublication(b: Uint8Array, o0: number): [Publication, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = readString(b, o1);
    const [_2, o3] = readString(b, o2);
    return [{ reference: _0, digest: _1, hash: _2 }, o3];
}
function dec_99(b: Uint8Array, o0: number): [Publication[], number] {
    return readList(b, o0, decPublication);
}

export async function add(t: WrpcTransport, bytes: Uint8Array, provenance: Provenance | undefined): Promise<{ tag: "ok"; val: ComponentInfo } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "add", [...enc_91(bytes), ...enc_87(provenance)]);
    return dec_92(resultValue(resp), 0)[0];
}

export async function fetch(t: WrpcTransport, source: string): Promise<{ tag: "ok"; val: ComponentInfo } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "fetch", [...encodeString(source)]);
    return dec_92(resultValue(resp), 0)[0];
}

export async function all(t: WrpcTransport): Promise<ComponentInfo[]> {
    const resp = await invoke(t, INSTANCE, "all", []);
    return dec_93(resultValue(resp), 0)[0];
}

export async function get(t: WrpcTransport, hash: string): Promise<{ tag: "ok"; val: Uint8Array } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "get", [...encodeString(hash)]);
    return dec_94(resultValue(resp), 0)[0];
}

export async function getVisibility(t: WrpcTransport, hash: string): Promise<{ tag: "ok"; val: Visibility } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "get-visibility", [...encodeString(hash)]);
    return dec_95(resultValue(resp), 0)[0];
}

export async function setVisibility(t: WrpcTransport, grant: string, hash: string, visibility: Visibility): Promise<{ tag: "ok"; val: void } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "set-visibility", [...encodeString(grant), ...encodeString(hash), ...encVisibility(visibility)]);
    return dec_96(resultValue(resp), 0)[0];
}

export async function remove(t: WrpcTransport, hash: string): Promise<{ tag: "ok"; val: boolean } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "remove", [...encodeString(hash)]);
    return dec_97(resultValue(resp), 0)[0];
}

export async function publish(t: WrpcTransport, hash: string, reference: string): Promise<{ tag: "ok"; val: Publication } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "publish", [...encodeString(hash), ...encodeString(reference)]);
    return dec_98(resultValue(resp), 0)[0];
}

export async function unpublish(t: WrpcTransport, reference: string): Promise<{ tag: "ok"; val: boolean } | { tag: "err"; val: string }> {
    const resp = await invoke(t, INSTANCE, "unpublish", [...encodeString(reference)]);
    return dec_97(resultValue(resp), 0)[0];
}

export async function published(t: WrpcTransport): Promise<Publication[]> {
    const resp = await invoke(t, INSTANCE, "published", []);
    return dec_99(resultValue(resp), 0)[0];
}
