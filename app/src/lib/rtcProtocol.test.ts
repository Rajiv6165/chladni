import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    PROTOCOL_VERSION,
    MAX_MESSAGE_BYTES,
    validateIncomingMessage,
    MessageRateLimiter,
    DeltaVoiceEncoder,
    VoiceStateInterpolator,
    encodeSignalPayload,
    decodeSignalPayload,
    parseStunServers,
    signalToUrlHash,
    urlHashToSignalCode,
    isSeqNewer,
} from './rtcProtocol';
import { PeerLink } from './PeerLink';
import { FACTORY_PLATES } from './preset';

describe('WebRTC Control Protocol Validation & Security', () => {
    it('accepts a valid hello handshake message and strips unknown fields', () => {
        const raw = JSON.stringify({
            t: 'hello',
            v: PROTOCOL_VERSION,
            name: '<b>Alice</b>',
            plateName: 'Bell',
            engine: 'modal',
            maliciousTriggerRecording: true,
        });
        const res = validateIncomingMessage(raw, false);
        expect(res.ok).toBe(true);
        if (res.ok && res.msg.t === 'hello') {
            expect(res.msg.name).toBe('Alice');
            expect(res.msg.engine).toBe('modal');
            expect((res.msg as any).maliciousTriggerRecording).toBeUndefined();
        }
    });

    it('rejects gameplay messages received before hello handshake', () => {
        const strikeRaw = JSON.stringify({ t: 'k', x: 0.5, y: 0.5, vel: 0.9, f: 440 });
        const voiceRaw = JSON.stringify({ t: 'v', s: 1, p: 440, g: 1 });
        const plateRaw = JSON.stringify({ t: 'p', preset: FACTORY_PLATES[0] });

        for (const msg of [strikeRaw, voiceRaw, plateRaw]) {
            const res = validateIncomingMessage(msg, false);
            expect(res.ok).toBe(false);
            if (!res.ok) {
                expect(res.reason).toBe('before_hello');
            }
        }
    });

    it('detects incompatible peer protocol versions clearly', () => {
        const futureHello = JSON.stringify({
            t: 'hello',
            v: 99,
            name: 'FuturePeer',
            plateName: 'Bell',
            engine: 'subtractive',
        });
        const res = validateIncomingMessage(futureHello, false);
        expect(res.ok).toBe(false);
        if (!res.ok) {
            expect(res.reason).toBe('incompatible_version');
            expect(res.peerVersion).toBe(99);
        }
    });

    it('rejects oversize and malformed JSON payloads safely', () => {
        const huge = 'x'.repeat(MAX_MESSAGE_BYTES + 10);
        const resOversize = validateIncomingMessage(huge, true);
        expect(resOversize.ok).toBe(false);
        if (!resOversize.ok) expect(resOversize.reason).toBe('oversize');

        const resMalformed = validateIncomingMessage('{broken json', true);
        expect(resMalformed.ok).toBe(false);
        if (!resMalformed.ok) expect(resMalformed.reason).toBe('malformed_json');

        const resArray = validateIncomingMessage('[1,2,3]', true);
        expect(resArray.ok).toBe(false);
        if (!resArray.ok) expect(resArray.reason).toBe('invalid_shape');
    });

    it('clamps extreme numeric values in voice-state and strike messages', () => {
        const extremeVoice = JSON.stringify({
            t: 'v',
            s: 42,
            p: 99999,    // clamps to 4000
            c: -500,     // clamps to 100
            r: 5.0,      // clamps to 1
            g: 1,
        });
        const vRes = validateIncomingMessage(extremeVoice, true);
        expect(vRes.ok).toBe(true);
        if (vRes.ok && vRes.msg.t === 'v') {
            expect(vRes.msg.p).toBe(4000);
            expect(vRes.msg.c).toBe(100);
            expect(vRes.msg.r).toBe(1);
            expect(vRes.msg.g).toBe(1);
        }

        const extremeStrike = JSON.stringify({
            t: 'k',
            x: -2.0,     // clamps to 0.01
            y: 3.0,      // clamps to 0.99
            vel: 99.0,   // clamps to 1.0
            f: 5.0,      // clamps to 20
        });
        const kRes = validateIncomingMessage(extremeStrike, true);
        expect(kRes.ok).toBe(true);
        if (kRes.ok && kRes.msg.t === 'k') {
            expect(kRes.msg.x).toBe(0.01);
            expect(kRes.msg.y).toBe(0.99);
            expect(kRes.msg.vel).toBe(1.0);
            expect(kRes.msg.f).toBe(20);
        }
    });

    it('validates plate-change via preset schema and forces category=user', () => {
        const validPlate = JSON.stringify({ t: 'p', preset: FACTORY_PLATES[6] });
        const res = validateIncomingMessage(validPlate, true);
        expect(res.ok).toBe(true);
        if (res.ok && res.msg.t === 'p') {
            expect(res.msg.preset.category).toBe('user');
            expect(res.msg.preset.engine).toBe('modal');
        }

        const badPlate = JSON.stringify({ t: 'p', preset: { version: 999 } });
        const badRes = validateIncomingMessage(badPlate, true);
        expect(badRes.ok).toBe(false);
        if (!badRes.ok) expect(badRes.reason).toBe('invalid_preset');
    });

    it('rejects TURN servers in configurable STUN parser', () => {
        const parsed = parseStunServers(
            'turn:bad-relay.example.com:3478, stun:stun.cloudflare.com:3478, http://evil.site'
        );
        expect(parsed).toEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
    });
});

describe('Rate Limiter & Delta Compression', () => {
    it('enforces per-message-type rate limits cleanly', () => {
        const rl = new MessageRateLimiter();
        const t0 = 10000;
        let allowedStrikes = 0;
        for (let i = 0; i < 45; i++) {
            if (rl.allow('k', t0 + i)) allowedStrikes++;
        }
        expect(allowedStrikes).toBe(30);

        // Next second resets window
        expect(rl.allow('k', t0 + 1005)).toBe(true);
    });

    it('delta-encodes changed voice fields and refreshes periodically', () => {
        const enc = new DeltaVoiceEncoder(4);
        const first = enc.encode(440.123, 2000.4, 0.3512, true);
        expect(first).toEqual({ t: 'v', s: 0, p: 440.1, c: 2000, r: 0.351, g: 1 });

        // Identical values -> null (zero bytes sent)
        expect(enc.encode(440.12, 2000.2, 0.3511, true)).toBeNull();

        // Only pitch changed -> compact delta
        const delta = enc.encode(493.88, 2000.2, 0.3511, true);
        expect(delta).toEqual({ t: 'v', s: 1, p: 493.9 });

        // Periodic refresh interval emits full packet even without change
        expect(enc.encode(493.88, 2000.2, 0.3511, true)).toBeNull();
        const refresh = enc.encode(493.88, 2000.2, 0.3511, true);
        expect(refresh).toEqual({ t: 'v', s: 2, p: 493.9, c: 2000, r: 0.351, g: 1 });
    });
});

describe('Jitter-Tolerant Voice-State Interpolator', () => {
    it('smooths updates, drops stale out-of-order packets, and auto-releases after 2s timeout', () => {
        expect(isSeqNewer(10, 9)).toBe(true);
        expect(isSeqNewer(8, 10)).toBe(false);
        expect(isSeqNewer(2, 65534)).toBe(true); // Wrap-around

        const interp = new VoiceStateInterpolator(35, 2000);
        expect(interp.pushPacket({ t: 'v', s: 1, p: 220, c: 1500, r: 0.2, g: 1 }, 1000)).toBe(true);
        expect(interp.pushPacket({ t: 'v', s: 5, p: 440, g: 1 }, 1030)).toBe(true);
        // Stale out-of-order packet s=3 must be rejected
        expect(interp.pushPacket({ t: 'v', s: 3, p: 110, g: 0 }, 1040)).toBe(false);

        const s1 = interp.step(1046, 16);
        expect(s1.gate).toBe(true);
        expect(s1.timedOut).toBe(false);
        expect(s1.pitch).toBeGreaterThan(220);
        expect(s1.pitch).toBeLessThan(440);

        // Simulate 2.1 seconds silence -> watchdog releases stuck note
        const sTimeout = interp.step(3200, 16);
        expect(sTimeout.timedOut).toBe(true);
        expect(sTimeout.gate).toBe(false);
    });
});

describe('Signaling Code Encode/Decode Round Trip', () => {
    it('encodes and decodes SDP offer and answer cleanly via base64url + hash', async () => {
        const fakeOfferSdp =
            'v=0\r\no=- 123456 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 UDP 2122260223 192.168.1.10 54321 typ host\r\n';
        const code = await encodeSignalPayload({ type: 'offer', sdp: fakeOfferSdp });
        expect(code.startsWith('CH1.') || code.startsWith('CH0.')).toBe(true);

        const hash = signalToUrlHash(code);
        expect(hash.startsWith('#link=')).toBe(true);
        const extracted = urlHashToSignalCode(hash);
        expect(extracted).toBe(code);

        const decoded = await decodeSignalPayload(extracted!);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
            expect(decoded.signal.type).toBe('offer');
            expect(decoded.signal.sdp).toBe(fakeOfferSdp);
        }
    });

    it('rejects corrupt or unsafe signal codes', async () => {
        const res = await decodeSignalPayload('CH1.not_valid_compressed_data!!!');
        expect(res.ok).toBe(false);
        const emptyRes = await decodeSignalPayload('');
        expect(emptyRes.ok).toBe(false);
    });
});

describe('PeerLink End-to-End Lifecycle with Mocked RTCPeerConnection', () => {
    class MockDataChannel {
        label: string;
        readyState: RTCDataChannelState = 'connecting';
        onopen: (() => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onmessage: ((ev: { data: any }) => void) | null = null;
        peerChannel: MockDataChannel | null = null;

        constructor(label: string) {
            this.label = label;
        }
        send(data: string) {
            if (this.peerChannel && this.peerChannel.readyState === 'open') {
                this.peerChannel.onmessage?.({ data });
            }
        }
        close() {
            this.readyState = 'closed';
            this.onclose?.();
        }
    }

    class MockRTCPeerConnection {
        static instances: MockRTCPeerConnection[] = [];
        iceGatheringState: RTCIceGatheringState = 'complete';
        connectionState: RTCPeerConnectionState = 'new';
        iceConnectionState: RTCIceConnectionState = 'new';
        localDescription: { type: RTCSdpType; sdp: string } | null = null;
        remoteDescription: { type: RTCSdpType; sdp: string } | null = null;
        ondatachannel: ((ev: { channel: MockDataChannel }) => void) | null = null;
        onconnectionstatechange: (() => void) | null = null;
        oniceconnectionstatechange: (() => void) | null = null;
        channels = new Map<string, MockDataChannel>();
        listeners = new Map<string, Set<Function>>();

        constructor(_config?: RTCConfiguration) {
            MockRTCPeerConnection.instances.push(this);
        }
        addEventListener(type: string, fn: Function) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set());
            this.listeners.get(type)!.add(fn);
        }
        removeEventListener(type: string, fn: Function) {
            this.listeners.get(type)?.delete(fn);
        }
        createDataChannel(label: string) {
            const ch = new MockDataChannel(label);
            this.channels.set(label, ch);
            return ch as unknown as RTCDataChannel;
        }
        async createOffer() {
            return { type: 'offer' as RTCSdpType, sdp: 'v=0\r\no=host 1 1 IN IP4 127.0.0.1\r\n' };
        }
        async createAnswer() {
            return { type: 'answer' as RTCSdpType, sdp: 'v=0\r\no=guest 2 2 IN IP4 127.0.0.1\r\n' };
        }
        async setLocalDescription(desc: any) {
            this.localDescription = desc;
        }
        async setRemoteDescription(desc: any) {
            this.remoteDescription = desc;
        }
        close() {
            this.connectionState = 'closed';
        }
    }

    beforeEach(() => {
        MockRTCPeerConnection.instances = [];
        (globalThis as any).RTCPeerConnection = MockRTCPeerConnection;
    });

    it('connects host and guest, exchanges hello/plates/strikes, and cleans up across repeated cycles', async () => {
        const hostReleases = vi.fn();
        const hostRemoteStrikes = vi.fn();
        const guestRemotePlates = vi.fn();

        const host = new PeerLink({
            onRemoteRelease: hostReleases,
            onRemoteStrike: hostRemoteStrikes,
        });
        host.setLocalName('HostAlice');
        host.setLocalPlate(FACTORY_PLATES[6]); // Struck Glass

        const guest = new PeerLink({
            onRemotePlateChange: guestRemotePlates,
        });
        guest.setLocalName('GuestBob');
        guest.setLocalPlate(FACTORY_PLATES[7]); // Bronze Gong

        for (let cycle = 0; cycle < 2; cycle++) {
            const { code: inviteCode } = await host.createInvite('https://chladni.example/');
            expect(host.state).toBe('waiting-for-answer');

            const answerCode = await guest.joinWithInvite(inviteCode);
            expect(guest.state).toBe('connecting');

            await host.acceptAnswer(answerCode);

            // Wire mock channels together
            const hostPc = MockRTCPeerConnection.instances[cycle * 2];
            const guestPc = MockRTCPeerConnection.instances[cycle * 2 + 1];

            const hRel = hostPc.channels.get('control-reliable')!;
            const hUnrel = hostPc.channels.get('voice-unreliable')!;
            const gRel = new MockDataChannel('control-reliable');
            const gUnrel = new MockDataChannel('voice-unreliable');

            hRel.peerChannel = gRel;
            gRel.peerChannel = hRel;
            hUnrel.peerChannel = gUnrel;
            gUnrel.peerChannel = hUnrel;

            guestPc.ondatachannel?.({ channel: gRel });
            guestPc.ondatachannel?.({ channel: gUnrel });

            hRel.readyState = 'open';
            gRel.readyState = 'open';
            hUnrel.readyState = 'open';
            gUnrel.readyState = 'open';

            hRel.onopen?.();
            gRel.onopen?.();

            expect(host.state).toBe('connected');
            expect(guest.state).toBe('connected');
            expect(host.peerInfo?.name).toBe('GuestBob');
            expect(guest.peerInfo?.name).toBe('HostAlice');
            expect(guestRemotePlates).toHaveBeenCalled();

            // Guest sends a strike -> Host receives it
            guest.sendStrike(0.4, 0.6, 0.85, 330);
            expect(hostRemoteStrikes).toHaveBeenCalledWith(0.4, 0.6, 0.85, 330);

            // Clean disconnect resets everything with zero lingering handlers
            host.disconnect();
            guest.disconnect();
            expect(host.state).toBe('idle');
            expect(guest.state).toBe('idle');
            expect(hostReleases).toHaveBeenCalled();
            expect(hRel.onmessage).toBeNull();
            expect(gRel.onmessage).toBeNull();
        }
    });
});
