import { validatePlatePreset, type EngineType, type PlatePreset } from './preset';

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 8192;
export const MAX_SIGNAL_BYTES = 16384;
export const REMOTE_TIMEOUT_MS = 2000;

export const DEFAULT_STUN_URLS = [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
];

export type MessageType = 'hello' | 'v' | 'k' | 'p' | 'ping' | 'pong';

export interface HelloMessage {
    t: 'hello';
    v: number;
    name: string;
    plateName: string;
    engine: EngineType;
}

export interface VoiceStateMessage {
    t: 'v';
    s: number;
    p?: number; // pitch freq Hz [20, 4000]
    c?: number; // filter cutoff Hz [100, 10000]
    r?: number; // reverb mix [0, 1]
    g?: 0 | 1;  // gate
}

export interface StrikeMessage {
    t: 'k';
    x: number;   // [0.01, 0.99]
    y: number;   // [0.01, 0.99]
    vel: number; // [0.05, 1.0]
    f: number;   // [20, 4000]
}

export interface PlateChangeMessage {
    t: 'p';
    preset: PlatePreset;
}

export interface PingMessage {
    t: 'ping';
    id: number;
    ts: number;
}

export interface PongMessage {
    t: 'pong';
    id: number;
    ts: number;
}

export type PeerControlMessage =
    | HelloMessage
    | VoiceStateMessage
    | StrikeMessage
    | PlateChangeMessage
    | PingMessage
    | PongMessage;

export type ValidationFailureReason =
    | 'oversize'
    | 'malformed_json'
    | 'invalid_shape'
    | 'unknown_type'
    | 'incompatible_version'
    | 'before_hello'
    | 'invalid_preset'
    | 'invalid_payload';

export type ValidationResult =
    | { ok: true; msg: PeerControlMessage }
    | { ok: false; reason: ValidationFailureReason; peerVersion?: number; detail?: string };

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function clampOptionalNum(val: unknown, min: number, max: number): number | undefined {
    if (val === undefined) return undefined;
    const n = Number(val);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(min, Math.min(max, n));
}

export function sanitizePeerName(raw: unknown, maxLen = 24, fallback = 'Peer'): string {
    if (typeof raw !== 'string') return fallback;
    const cleaned = raw.replace(/<[^>]*>/g, '').replace(/["'&\x00-\x1f]/g, '').trim();
    if (!cleaned) return fallback;
    return cleaned.slice(0, maxLen);
}

/**
 * Parses a comma/newline separated list of STUN URLs.
 * Strictly rejects TURN/TURNS URLs and invalid protocols so no relay or third-party auth is used.
 */
export function parseStunServers(input: string): RTCIceServer[] {
    const urls = input
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter((s) => /^stun:[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(s))
        .slice(0, 6);

    if (urls.length === 0) {
        return DEFAULT_STUN_URLS.map((u) => ({ urls: u }));
    }
    return urls.map((u) => ({ urls: u }));
}

export function isSeqNewer(incoming: number, current: number): boolean {
    if (current < 0) return true;
    const diff = (incoming - current + 65536) % 65536;
    return diff > 0 && diff < 32768;
}

export function validateIncomingMessage(raw: unknown, hasReceivedHello: boolean): ValidationResult {
    if (typeof raw !== 'string') {
        return { ok: false, reason: 'invalid_shape', detail: 'Message must be a JSON string' };
    }

    const byteLen = new TextEncoder().encode(raw).length;
    if (byteLen > MAX_MESSAGE_BYTES) {
        return { ok: false, reason: 'oversize', detail: `Message size ${byteLen} exceeds ${MAX_MESSAGE_BYTES} bytes` };
    }

    let parsed: any;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { ok: false, reason: 'malformed_json', detail: 'Failed to parse JSON' };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, reason: 'invalid_shape', detail: 'Message root must be an object' };
    }

    const type = parsed.t;
    if (typeof type !== 'string') {
        return { ok: false, reason: 'unknown_type' };
    }

    if (type === 'hello') {
        const version = Number(parsed.v);
        if (!Number.isInteger(version) || version !== PROTOCOL_VERSION) {
            return {
                ok: false,
                reason: 'incompatible_version',
                peerVersion: Number.isFinite(version) ? version : -1,
                detail: `Expected protocol v${PROTOCOL_VERSION}, got v${parsed.v}`,
            };
        }
        const engine: EngineType = parsed.engine === 'modal' ? 'modal' : 'subtractive';
        return {
            ok: true,
            msg: {
                t: 'hello',
                v: PROTOCOL_VERSION,
                name: sanitizePeerName(parsed.name, 24, 'Guest'),
                plateName: sanitizePeerName(parsed.plateName, 36, 'Unknown Plate'),
                engine,
            },
        };
    }

    if (!hasReceivedHello) {
        return { ok: false, reason: 'before_hello', detail: `Received ${type} before hello handshake` };
    }

    switch (type) {
        case 'v': {
            const seqRaw = Number(parsed.s);
            if (!Number.isInteger(seqRaw) || seqRaw < 0 || seqRaw > 65535) {
                return { ok: false, reason: 'invalid_payload', detail: 'Invalid sequence number' };
            }
            const p = clampOptionalNum(parsed.p, 20, 4000);
            const c = clampOptionalNum(parsed.c, 100, 10000);
            const r = clampOptionalNum(parsed.r, 0, 1);
            let g: 0 | 1 | undefined = undefined;
            if (parsed.g !== undefined) {
                if (parsed.g === 1 || parsed.g === true) g = 1;
                else if (parsed.g === 0 || parsed.g === false) g = 0;
            }
            if (p === undefined && c === undefined && r === undefined && g === undefined) {
                return { ok: false, reason: 'invalid_payload', detail: 'Empty voice-state delta' };
            }
            const msg: VoiceStateMessage = { t: 'v', s: seqRaw };
            if (p !== undefined) msg.p = Math.round(p * 10) / 10;
            if (c !== undefined) msg.c = Math.round(c);
            if (r !== undefined) msg.r = Math.round(r * 1000) / 1000;
            if (g !== undefined) msg.g = g;
            return { ok: true, msg };
        }

        case 'k': {
            if (
                !Number.isFinite(Number(parsed.x)) ||
                !Number.isFinite(Number(parsed.y)) ||
                !Number.isFinite(Number(parsed.vel)) ||
                !Number.isFinite(Number(parsed.f))
            ) {
                return { ok: false, reason: 'invalid_payload', detail: 'Strike fields must be finite numbers' };
            }
            return {
                ok: true,
                msg: {
                    t: 'k',
                    x: clampNum(parsed.x, 0.01, 0.99, 0.5),
                    y: clampNum(parsed.y, 0.01, 0.99, 0.5),
                    vel: clampNum(parsed.vel, 0.05, 1.0, 0.8),
                    f: clampNum(parsed.f, 20, 4000, 220),
                },
            };
        }

        case 'p': {
            const res = validatePlatePreset(parsed.preset);
            if (!res.valid) {
                return { ok: false, reason: 'invalid_preset', detail: res.error };
            }
            // Isolate remote plate so it can never pose as local factory preset or mutate local storage
            res.preset.category = 'user';
            return {
                ok: true,
                msg: {
                    t: 'p',
                    preset: res.preset,
                },
            };
        }

        case 'ping':
        case 'pong': {
            const id = Number(parsed.id);
            const ts = Number(parsed.ts);
            if (!Number.isInteger(id) || id < 0 || id > 1_000_000_000 || !Number.isFinite(ts) || ts < 0) {
                return { ok: false, reason: 'invalid_payload', detail: 'Invalid ping/pong fields' };
            }
            return {
                ok: true,
                msg: { t: type, id, ts },
            };
        }

        default:
            return { ok: false, reason: 'unknown_type', detail: `Unsupported message type: ${type}` };
    }
}

export class MessageRateLimiter {
    private limits: Record<MessageType, number> = {
        hello: 4,
        v: 60,     // ~30Hz typical + jitter headroom
        k: 30,     // 30 strikes/sec max
        p: 6,      // 6 plate changes/sec max
        ping: 5,
        pong: 5,
    };
    private buckets: Record<MessageType, number[]> = {
        hello: [],
        v: [],
        k: [],
        p: [],
        ping: [],
        pong: [],
    };

    allow(type: MessageType, nowMs = Date.now()): boolean {
        const maxPerSec = this.limits[type];
        const timestamps = this.buckets[type];
        const cutoff = nowMs - 1000;
        while (timestamps.length > 0 && timestamps[0] <= cutoff) {
            timestamps.shift();
        }
        if (timestamps.length >= maxPerSec) {
            return false;
        }
        timestamps.push(nowMs);
        return true;
    }

    reset(): void {
        (Object.keys(this.buckets) as MessageType[]).forEach((k) => {
            this.buckets[k] = [];
        });
    }
}

/**
 * Delta-compresses and quantizes 30Hz voice-state packets.
 * Emits only changed fields, plus a periodic full refresh every `fullRefreshInterval` calls
 * so unreliable packet drops heal within 0.5 seconds.
 */
export class DeltaVoiceEncoder {
    private seq = 0;
    private ticksSinceFull = 0;
    private lastP: number | null = null;
    private lastC: number | null = null;
    private lastR: number | null = null;
    private lastG: 0 | 1 | null = null;

    constructor(private readonly fullRefreshInterval = 15) {}

    encode(freqHz: number, cutoffHz: number, reverbMix: number, gate: boolean): VoiceStateMessage | null {
        const p = Math.round(clampNum(freqHz, 20, 4000, 220) * 10) / 10;
        const c = Math.round(clampNum(cutoffHz, 100, 10000, 2000));
        const r = Math.round(clampNum(reverbMix, 0, 1, 0.3) * 1000) / 1000;
        const g: 0 | 1 = gate ? 1 : 0;

        this.ticksSinceFull++;
        const forceFull = this.lastP === null || this.ticksSinceFull >= this.fullRefreshInterval;

        const msg: VoiceStateMessage = { t: 'v', s: this.seq };
        let changed = false;

        if (forceFull || p !== this.lastP) {
            msg.p = p;
            changed = true;
        }
        if (forceFull || c !== this.lastC) {
            msg.c = c;
            changed = true;
        }
        if (forceFull || r !== this.lastR) {
            msg.r = r;
            changed = true;
        }
        if (forceFull || g !== this.lastG) {
            msg.g = g;
            changed = true;
        }

        if (!changed) {
            return null;
        }

        this.seq = (this.seq + 1) & 0xffff;
        if (forceFull) {
            this.ticksSinceFull = 0;
        }
        this.lastP = p;
        this.lastC = c;
        this.lastR = r;
        this.lastG = g;

        return msg;
    }

    reset(): void {
        this.seq = 0;
        this.ticksSinceFull = 0;
        this.lastP = null;
        this.lastC = null;
        this.lastR = null;
        this.lastG = null;
    }
}

export interface InterpolatedVoiceState {
    pitch: number;
    cutoff: number;
    reverb: number;
    gate: boolean;
    timedOut: boolean;
}

/**
 * Smooths jittery 30Hz UDP-like voice-state updates into continuous 60Hz values
 * and auto-releases if the peer goes silent for > 2 seconds.
 */
export class VoiceStateInterpolator {
    private lastSeq = -1;
    private lastPacketTimeMs = 0;
    private targetPitch = 220;
    private targetCutoff = 2000;
    private targetReverb = 0.3;
    private targetGate = false;

    public currentPitch = 220;
    public currentCutoff = 2000;
    public currentReverb = 0.3;
    public currentGate = false;

    constructor(private readonly tauMs = 35, private readonly timeoutMs = REMOTE_TIMEOUT_MS) {}

    pushPacket(pkt: VoiceStateMessage, nowMs = Date.now()): boolean {
        if (!isSeqNewer(pkt.s, this.lastSeq)) {
            return false; // Drop out-of-order / duplicate stale packet
        }
        const isFirst = this.lastSeq < 0;
        this.lastSeq = pkt.s;
        this.lastPacketTimeMs = nowMs;

        if (pkt.p !== undefined) {
            this.targetPitch = pkt.p;
            if (isFirst || !this.currentGate) {
                this.currentPitch = pkt.p;
            }
        }
        if (pkt.c !== undefined) {
            this.targetCutoff = pkt.c;
            if (isFirst) this.currentCutoff = pkt.c;
        }
        if (pkt.r !== undefined) {
            this.targetReverb = pkt.r;
            if (isFirst) this.currentReverb = pkt.r;
        }
        if (pkt.g !== undefined) {
            this.targetGate = pkt.g === 1;
            this.currentGate = this.targetGate;
        }
        return true;
    }

    step(nowMs = Date.now(), dtMs = 16.67): InterpolatedVoiceState {
        let timedOut = false;
        if (this.lastSeq >= 0 && this.currentGate && nowMs - this.lastPacketTimeMs > this.timeoutMs) {
            this.targetGate = false;
            this.currentGate = false;
            timedOut = true;
        }

        const alpha = 1 - Math.exp(-Math.max(1, dtMs) / this.tauMs);
        this.currentPitch += (this.targetPitch - this.currentPitch) * alpha;
        this.currentCutoff += (this.targetCutoff - this.currentCutoff) * alpha;
        this.currentReverb += (this.targetReverb - this.currentReverb) * alpha;

        return {
            pitch: this.currentPitch,
            cutoff: this.currentCutoff,
            reverb: this.currentReverb,
            gate: this.currentGate,
            timedOut,
        };
    }

    reset(): void {
        this.lastSeq = -1;
        this.lastPacketTimeMs = 0;
        this.targetPitch = 220;
        this.targetCutoff = 2000;
        this.targetReverb = 0.3;
        this.targetGate = false;
        this.currentPitch = 220;
        this.currentCutoff = 2000;
        this.currentReverb = 0.3;
        this.currentGate = false;
    }
}

export interface SignalDescription {
    type: 'offer' | 'answer';
    sdp: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
    let base64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) {
        base64 += '=';
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

async function compressDeflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
    if (typeof CompressionStream === 'undefined') return null;
    try {
        const cs = new CompressionStream('deflate-raw');
        const writer = cs.writable.getWriter();
        const readPromise = new Response(cs.readable).arrayBuffer();
        await writer.write(data as any);
        await writer.close();
        const buf = await readPromise;
        return new Uint8Array(buf);
    } catch {
        return null;
    }
}

async function decompressDeflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
    if (typeof DecompressionStream === 'undefined') return null;
    try {
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        const readPromise = new Response(ds.readable).arrayBuffer();
        await writer.write(data as any);
        await writer.close();
        const buf = await readPromise;
        return new Uint8Array(buf);
    } catch {
        return null;
    }
}

/**
 * Compresses & base64url-encodes an SDP offer or answer into a compact invite/answer code.
 * Uses native CompressionStream('deflate-raw') (`CH1.`) when available, with raw fallback (`CH0.`).
 */
export async function encodeSignalPayload(desc: SignalDescription): Promise<string> {
    const json = JSON.stringify({ t: desc.type === 'offer' ? 'o' : 'a', s: desc.sdp });
    const utf8 = new TextEncoder().encode(json);
    const compressed = await compressDeflateRaw(utf8);
    if (compressed && compressed.length < utf8.length) {
        return `CH1.${bytesToBase64Url(compressed)}`;
    }
    return `CH0.${bytesToBase64Url(utf8)}`;
}

export async function decodeSignalPayload(
    code: string
): Promise<{ ok: true; signal: SignalDescription } | { ok: false; error: string }> {
    const trimmed = (code || '').trim();
    if (!trimmed) {
        return { ok: false, error: 'Connection code is empty.' };
    }
    if (trimmed.length > MAX_SIGNAL_BYTES * 2) {
        return { ok: false, error: 'Connection code exceeds maximum allowed size.' };
    }

    try {
        let jsonStr = '';
        if (trimmed.startsWith('CH1.')) {
            const bytes = base64UrlToBytes(trimmed.slice(4));
            const decompressed = await decompressDeflateRaw(bytes);
            if (!decompressed) {
                return { ok: false, error: 'Unable to decompress invite code in this browser.' };
            }
            jsonStr = new TextDecoder().decode(decompressed);
        } else if (trimmed.startsWith('CH0.')) {
            const bytes = base64UrlToBytes(trimmed.slice(4));
            jsonStr = new TextDecoder().decode(bytes);
        } else {
            // Try plain base64url without prefix just in case
            const bytes = base64UrlToBytes(trimmed);
            jsonStr = new TextDecoder().decode(bytes);
        }

        const parsed = JSON.parse(jsonStr);
        if (!parsed || typeof parsed !== 'object' || typeof parsed.s !== 'string') {
            return { ok: false, error: 'Invalid connection description structure.' };
        }

        const type: 'offer' | 'answer' | null =
            parsed.t === 'o' || parsed.type === 'offer'
                ? 'offer'
                : parsed.t === 'a' || parsed.type === 'answer'
                  ? 'answer'
                  : null;
        if (!type) {
            return { ok: false, error: 'Unknown SDP signal type (expected offer or answer).' };
        }

        const sdp = parsed.s;
        if (sdp.length > MAX_SIGNAL_BYTES || !sdp.includes('v=0')) {
            return { ok: false, error: 'Malformed or unsafe SDP payload.' };
        }

        return { ok: true, signal: { type, sdp } };
    } catch {
        return { ok: false, error: 'Invalid or corrupted connection code.' };
    }
}

export function signalToUrlHash(code: string): string {
    return `#link=${code}`;
}

export function urlHashToSignalCode(hash: string): string | null {
    if (!hash || !hash.startsWith('#link=')) return null;
    const raw = hash.slice(6).trim();
    if (!raw || raw.length > MAX_SIGNAL_BYTES * 2) return null;
    return raw;
}
