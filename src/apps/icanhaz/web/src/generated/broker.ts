// GENERATED from wit/ by tools/wit-gen.mjs — do not edit.
// Codecs + client stubs for `icanhaz:nocap/broker@0.1.0`, riding the runtime in ../wrpc.
import { type Transport as WrpcTransport, leb128, readLeb128, readLeb128Big, encodeString, readString, readBool, readList, invoke, resultValue } from "../wrpc";

const INSTANCE = "icanhaz:nocap/broker@0.1.0";

export type CapabilityKind = { tag: "filesystem"; val: FsRequest } | { tag: "sockets"; val: SocketRequest } | { tag: "process"; val: ProcessRequest } | { tag: "terminal"; val: TerminalRequest } | { tag: "inference"; val: InferenceRequest } | { tag: "component"; val: ComponentRequest } | { tag: "provided"; val: ProvidedRequest } | { tag: "configuration"; val: ConfigurationRequest };
export type FsRequest = { roots: PathGrant[] };
export type PathGrant = { path: string; rights: FsRights };
export type FsRights = { read?: boolean; write?: boolean; create?: boolean; delete?: boolean; watch?: boolean };
export type SocketRequest = { allow: Endpoint[]; mayListen: boolean };
export type Endpoint = { host: string; loPort: number; hiPort: number; proto: Transport };
export type Transport = "tcp" | "udp";
export type ProcessRequest = { image: string; args: string[]; guestChoosesArgv: boolean };
export type TerminalRequest = { shell: string | undefined; jailed: boolean };
export type InferenceRequest = { models: string[] };
export type ComponentRequest = { provides: string; provider: string | undefined; delegated: string[]; source: string | undefined };
export type ProvidedRequest = { kind: string; app: string; pinned: string | undefined; declaration: string | undefined };
export type ConfigurationRequest = { capability: string; write: boolean };
export type Scope = { when: string; allow: string };
export type Audience = { tag: "any" } | { tag: "origin"; val: string } | { tag: "peer"; val: string };
export type Capability = { kind: string; scope: Scope };
export type Grant = { token: string; pairing: string | undefined };
export type Denied = { tag: "user-rejected" } | { tag: "not-authorized" } | { tag: "no-provider" } | { tag: "unsupported"; val: string } | { tag: "quota" } | { tag: "revoked" } | { tag: "invalid-scope"; val: string } | { tag: "out-of-scope"; val: string };
export type Approval = { scope: Scope; ttlSecs: bigint; remember: boolean };
export type GrantDetail = { kind: CapabilityKind; scope: Scope; expiresInSecs: bigint; summary: string };
export type GrantInfo = { id: string; holder: Principal; summary: string };
export type Principal = { kind: PrincipalKind; id: string; displayName: string | undefined };
export type PrincipalKind = "web-origin" | "installed-app" | "peer";

function encCapabilityKind(v: CapabilityKind): number[] {
    if (v.tag === "filesystem") return [...leb128(0), ...encFsRequest(v.val)];
    if (v.tag === "sockets") return [...leb128(1), ...encSocketRequest(v.val)];
    if (v.tag === "process") return [...leb128(2), ...encProcessRequest(v.val)];
    if (v.tag === "terminal") return [...leb128(3), ...encTerminalRequest(v.val)];
    if (v.tag === "inference") return [...leb128(4), ...encInferenceRequest(v.val)];
    if (v.tag === "component") return [...leb128(5), ...encComponentRequest(v.val)];
    if (v.tag === "provided") return [...leb128(6), ...encProvidedRequest(v.val)];
    if (v.tag === "configuration") return [...leb128(7), ...encConfigurationRequest(v.val)];
    throw new Error("bad variant: " + (v as { tag: string }).tag);
}
function encFsRequest(v: FsRequest): number[] {
    return [...enc_166(v.roots)];
}
function enc_166(v: PathGrant[]): number[] {
    return [...leb128(v.length), ...v.flatMap((x) => encPathGrant(x))];
}
function encPathGrant(v: PathGrant): number[] {
    return [...encodeString(v.path), ...encFsRights(v.rights)];
}
function encFsRights(v: FsRights): number[] {
    const bytes = new Array(1).fill(0);
    if (v.read) bytes[0] |= 1;
    if (v.write) bytes[0] |= 2;
    if (v.create) bytes[0] |= 4;
    if (v.delete) bytes[0] |= 8;
    if (v.watch) bytes[0] |= 16;
    return bytes;
}
function encSocketRequest(v: SocketRequest): number[] {
    return [...enc_170(v.allow), ...[v.mayListen ? 1 : 0]];
}
function enc_170(v: Endpoint[]): number[] {
    return [...leb128(v.length), ...v.flatMap((x) => encEndpoint(x))];
}
function encEndpoint(v: Endpoint): number[] {
    return [...encodeString(v.host), ...leb128(v.loPort), ...leb128(v.hiPort), ...encTransport(v.proto)];
}
function encTransport(v: Transport): number[] {
    return leb128(["tcp", "udp"].indexOf(v));
}
function encProcessRequest(v: ProcessRequest): number[] {
    return [...encodeString(v.image), ...enc_86(v.args), ...[v.guestChoosesArgv ? 1 : 0]];
}
function enc_86(v: string[]): number[] {
    return [...leb128(v.length), ...v.flatMap((x) => encodeString(x))];
}
function encTerminalRequest(v: TerminalRequest): number[] {
    return [...enc_84(v.shell), ...[v.jailed ? 1 : 0]];
}
function enc_84(v: string | undefined): number[] {
    return v === undefined ? [0] : [1, ...encodeString(v)];
}
function encInferenceRequest(v: InferenceRequest): number[] {
    return [...enc_86(v.models)];
}
function encComponentRequest(v: ComponentRequest): number[] {
    return [...encodeString(v.provides), ...enc_84(v.provider), ...enc_86(v.delegated), ...enc_84(v.source)];
}
function encProvidedRequest(v: ProvidedRequest): number[] {
    return [...encodeString(v.kind), ...encodeString(v.app), ...enc_84(v.pinned), ...enc_84(v.declaration)];
}
function encConfigurationRequest(v: ConfigurationRequest): number[] {
    return [...encodeString(v.capability), ...[v.write ? 1 : 0]];
}
function encScope(v: Scope): number[] {
    return [...encodeString(v.when), ...encodeString(v.allow)];
}
function encAudience(v: Audience): number[] {
    if (v.tag === "any") return leb128(0);
    if (v.tag === "origin") return [...leb128(1), ...encodeString(v.val)];
    if (v.tag === "peer") return [...leb128(2), ...encodeString(v.val)];
    throw new Error("bad variant: " + (v as { tag: string }).tag);
}
function encCapability(v: Capability): number[] {
    return [...encodeString(v.kind), ...encScope(v.scope)];
}

function dec_214(b: Uint8Array, o0: number): [{ tag: "ok"; val: Grant } | { tag: "err"; val: Denied }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decGrant(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = decDenied(b, o1); return [{ tag: "err", val }, o2];
}
function decGrant(b: Uint8Array, o0: number): [Grant, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = dec_84(b, o1);
    return [{ token: _0, pairing: _1 }, o2];
}
function dec_84(b: Uint8Array, o0: number): [string | undefined, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) return [undefined, o1];
    return readString(b, o1);
}
function decDenied(b: Uint8Array, o0: number): [Denied, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) return [{ tag: "user-rejected" }, o1];
    if (d === 1) return [{ tag: "not-authorized" }, o1];
    if (d === 2) return [{ tag: "no-provider" }, o1];
    if (d === 3) { const [val, o2] = readString(b, o1); return [{ tag: "unsupported", val }, o2]; }
    if (d === 4) return [{ tag: "quota" }, o1];
    if (d === 5) return [{ tag: "revoked" }, o1];
    if (d === 6) { const [val, o2] = readString(b, o1); return [{ tag: "invalid-scope", val }, o2]; }
    if (d === 7) { const [val, o2] = readString(b, o1); return [{ tag: "out-of-scope", val }, o2]; }
    throw new Error("bad disc: " + d);
}
function dec_215(b: Uint8Array, o0: number): [{ tag: "ok"; val: string } | { tag: "err"; val: Denied }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = readString(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = decDenied(b, o1); return [{ tag: "err", val }, o2];
}
function dec_216(b: Uint8Array, o0: number): [{ tag: "ok"; val: Approval } | { tag: "err"; val: Denied }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decApproval(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = decDenied(b, o1); return [{ tag: "err", val }, o2];
}
function decApproval(b: Uint8Array, o0: number): [Approval, number] {
    const [_0, o1] = decScope(b, o0);
    const [_1, o2] = readLeb128Big(b, o1);
    const [_2, o3] = readBool(b, o2);
    return [{ scope: _0, ttlSecs: _1, remember: _2 }, o3];
}
function decScope(b: Uint8Array, o0: number): [Scope, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = readString(b, o1);
    return [{ when: _0, allow: _1 }, o2];
}
function dec_217(b: Uint8Array, o0: number): [{ tag: "ok"; val: GrantDetail } | { tag: "err"; val: Denied }, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decGrantDetail(b, o1); return [{ tag: "ok", val }, o2]; }
    const [val, o2] = decDenied(b, o1); return [{ tag: "err", val }, o2];
}
function decGrantDetail(b: Uint8Array, o0: number): [GrantDetail, number] {
    const [_0, o1] = decCapabilityKind(b, o0);
    const [_1, o2] = decScope(b, o1);
    const [_2, o3] = readLeb128Big(b, o2);
    const [_3, o4] = readString(b, o3);
    return [{ kind: _0, scope: _1, expiresInSecs: _2, summary: _3 }, o4];
}
function decCapabilityKind(b: Uint8Array, o0: number): [CapabilityKind, number] {
    const [d, o1] = readLeb128(b, o0);
    if (d === 0) { const [val, o2] = decFsRequest(b, o1); return [{ tag: "filesystem", val }, o2]; }
    if (d === 1) { const [val, o2] = decSocketRequest(b, o1); return [{ tag: "sockets", val }, o2]; }
    if (d === 2) { const [val, o2] = decProcessRequest(b, o1); return [{ tag: "process", val }, o2]; }
    if (d === 3) { const [val, o2] = decTerminalRequest(b, o1); return [{ tag: "terminal", val }, o2]; }
    if (d === 4) { const [val, o2] = decInferenceRequest(b, o1); return [{ tag: "inference", val }, o2]; }
    if (d === 5) { const [val, o2] = decComponentRequest(b, o1); return [{ tag: "component", val }, o2]; }
    if (d === 6) { const [val, o2] = decProvidedRequest(b, o1); return [{ tag: "provided", val }, o2]; }
    if (d === 7) { const [val, o2] = decConfigurationRequest(b, o1); return [{ tag: "configuration", val }, o2]; }
    throw new Error("bad disc: " + d);
}
function decFsRequest(b: Uint8Array, o0: number): [FsRequest, number] {
    const [_0, o1] = dec_166(b, o0);
    return [{ roots: _0 }, o1];
}
function dec_166(b: Uint8Array, o0: number): [PathGrant[], number] {
    return readList(b, o0, decPathGrant);
}
function decPathGrant(b: Uint8Array, o0: number): [PathGrant, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = decFsRights(b, o1);
    return [{ path: _0, rights: _1 }, o2];
}
function decFsRights(b: Uint8Array, o0: number): [FsRights, number] {
    return [{ read: !!(b[o0 + 0]! & 1), write: !!(b[o0 + 0]! & 2), create: !!(b[o0 + 0]! & 4), delete: !!(b[o0 + 0]! & 8), watch: !!(b[o0 + 0]! & 16) }, o0 + 1];
}
function decSocketRequest(b: Uint8Array, o0: number): [SocketRequest, number] {
    const [_0, o1] = dec_170(b, o0);
    const [_1, o2] = readBool(b, o1);
    return [{ allow: _0, mayListen: _1 }, o2];
}
function dec_170(b: Uint8Array, o0: number): [Endpoint[], number] {
    return readList(b, o0, decEndpoint);
}
function decEndpoint(b: Uint8Array, o0: number): [Endpoint, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = readLeb128(b, o1);
    const [_2, o3] = readLeb128(b, o2);
    const [_3, o4] = decTransport(b, o3);
    return [{ host: _0, loPort: _1, hiPort: _2, proto: _3 }, o4];
}
function decTransport(b: Uint8Array, o0: number): [Transport, number] {
    const [d, o1] = readLeb128(b, o0);
    return [(["tcp", "udp"] as const)[d]!, o1];
}
function decProcessRequest(b: Uint8Array, o0: number): [ProcessRequest, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = dec_86(b, o1);
    const [_2, o3] = readBool(b, o2);
    return [{ image: _0, args: _1, guestChoosesArgv: _2 }, o3];
}
function dec_86(b: Uint8Array, o0: number): [string[], number] {
    return readList(b, o0, readString);
}
function decTerminalRequest(b: Uint8Array, o0: number): [TerminalRequest, number] {
    const [_0, o1] = dec_84(b, o0);
    const [_1, o2] = readBool(b, o1);
    return [{ shell: _0, jailed: _1 }, o2];
}
function decInferenceRequest(b: Uint8Array, o0: number): [InferenceRequest, number] {
    const [_0, o1] = dec_86(b, o0);
    return [{ models: _0 }, o1];
}
function decComponentRequest(b: Uint8Array, o0: number): [ComponentRequest, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = dec_84(b, o1);
    const [_2, o3] = dec_86(b, o2);
    const [_3, o4] = dec_84(b, o3);
    return [{ provides: _0, provider: _1, delegated: _2, source: _3 }, o4];
}
function decProvidedRequest(b: Uint8Array, o0: number): [ProvidedRequest, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = readString(b, o1);
    const [_2, o3] = dec_84(b, o2);
    const [_3, o4] = dec_84(b, o3);
    return [{ kind: _0, app: _1, pinned: _2, declaration: _3 }, o4];
}
function decConfigurationRequest(b: Uint8Array, o0: number): [ConfigurationRequest, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = readBool(b, o1);
    return [{ capability: _0, write: _1 }, o2];
}
function dec_218(b: Uint8Array, o0: number): [GrantInfo[], number] {
    return readList(b, o0, decGrantInfo);
}
function decGrantInfo(b: Uint8Array, o0: number): [GrantInfo, number] {
    const [_0, o1] = readString(b, o0);
    const [_1, o2] = decPrincipal(b, o1);
    const [_2, o3] = readString(b, o2);
    return [{ id: _0, holder: _1, summary: _2 }, o3];
}
function decPrincipal(b: Uint8Array, o0: number): [Principal, number] {
    const [_0, o1] = decPrincipalKind(b, o0);
    const [_1, o2] = readString(b, o1);
    const [_2, o3] = dec_84(b, o2);
    return [{ kind: _0, id: _1, displayName: _2 }, o3];
}
function decPrincipalKind(b: Uint8Array, o0: number): [PrincipalKind, number] {
    const [d, o1] = readLeb128(b, o0);
    return [(["web-origin", "installed-app", "peer"] as const)[d]!, o1];
}

export async function request(t: WrpcTransport, want: CapabilityKind, reason: string, pairing: string | undefined): Promise<{ tag: "ok"; val: Grant } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "request", [...encCapabilityKind(want), ...encodeString(reason), ...enc_84(pairing)]);
    return dec_214(resultValue(resp), 0)[0];
}

export async function requestScoped(t: WrpcTransport, want: CapabilityKind, scope: Scope, reason: string, pairing: string | undefined): Promise<{ tag: "ok"; val: Grant } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "request-scoped", [...encCapabilityKind(want), ...encScope(scope), ...encodeString(reason), ...enc_84(pairing)]);
    return dec_214(resultValue(resp), 0)[0];
}

export async function narrow(t: WrpcTransport, token: string, extra: Scope): Promise<{ tag: "ok"; val: Grant } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "narrow", [...encodeString(token), ...encScope(extra)]);
    return dec_214(resultValue(resp), 0)[0];
}

export async function certify(t: WrpcTransport, token: string, audience: Audience, ttlSecs: bigint, extra: Scope): Promise<{ tag: "ok"; val: string } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "certify", [...encodeString(token), ...encAudience(audience), ...leb128(ttlSecs), ...encScope(extra)]);
    return dec_215(resultValue(resp), 0)[0];
}

export async function redeem(t: WrpcTransport, cert: string): Promise<{ tag: "ok"; val: Grant } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "redeem", [...encodeString(cert)]);
    return dec_214(resultValue(resp), 0)[0];
}

export async function consent(t: WrpcTransport, capability: Capability, summary: string, reason: string, requester: string): Promise<{ tag: "ok"; val: Approval } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "consent", [...encCapability(capability), ...encodeString(summary), ...encodeString(reason), ...encodeString(requester)]);
    return dec_216(resultValue(resp), 0)[0];
}

export async function inspect(t: WrpcTransport, token: string): Promise<{ tag: "ok"; val: GrantDetail } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "inspect", [...encodeString(token)]);
    return dec_217(resultValue(resp), 0)[0];
}

export async function locator(t: WrpcTransport): Promise<string> {
    const resp = await invoke(t, INSTANCE, "locator", []);
    return readString(resultValue(resp), 0)[0];
}

export async function redeemAt(t: WrpcTransport, locator: string, cert: string): Promise<{ tag: "ok"; val: Grant } | { tag: "err"; val: Denied }> {
    const resp = await invoke(t, INSTANCE, "redeem-at", [...encodeString(locator), ...encodeString(cert)]);
    return dec_214(resultValue(resp), 0)[0];
}

export async function identity(t: WrpcTransport): Promise<string> {
    const resp = await invoke(t, INSTANCE, "identity", []);
    return readString(resultValue(resp), 0)[0];
}

export async function granted(t: WrpcTransport): Promise<GrantInfo[]> {
    const resp = await invoke(t, INSTANCE, "granted", []);
    return dec_218(resultValue(resp), 0)[0];
}

export async function revoke(t: WrpcTransport, token: string): Promise<void> {
    await invoke(t, INSTANCE, "revoke", [...encodeString(token)]);
}
