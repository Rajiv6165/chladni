import {
    DEFAULT_STUN_URLS,
    DeltaVoiceEncoder,
    MAX_MESSAGE_BYTES,
    MessageRateLimiter,
    PROTOCOL_VERSION,
    VoiceStateInterpolator,
    decodeSignalPayload,
    encodeSignalPayload,
    parseStunServers,
    sanitizePeerName,
    signalToUrlHash,
    validateIncomingMessage,
    type HelloMessage,
    type PeerControlMessage,
} from './rtcProtocol';
import type { EngineType, PlatePreset } from './preset';

export type LinkState =
    | 'idle'
    | 'gathering'
    | 'waiting-for-answer'
    | 'connecting'
    | 'connected'
    | 'failed'
    | 'disconnected'
    | 'incompatible';

export interface PeerMetrics {
    rttMs: number | null;
    txBytesPerSec: number;
    rxBytesPerSec: number;
    txMsgsPerSec: number;
    rxMsgsPerSec: number;
}

export interface PeerSessionInfo {
    name: string;
    plateName: string;
    engine: EngineType;
    remotePlate: PlatePreset | null;
}

export interface PeerLinkCallbacks {
    onStateChange?: (state: LinkState, detail?: string) => void;
    onPeerInfo?: (info: PeerSessionInfo) => void;
    onRemoteVoiceState?: (freq: number, cutoff: number, reverb: number, gate: boolean) => void;
    onRemoteStrike?: (x: number, y: number, velocity: number, freq: number) => void;
    onRemotePlateChange?: (preset: PlatePreset) => void;
    onRemoteRelease?: () => void;
    onMetrics?: (metrics: PeerMetrics) => void;
}

export class PeerLink {
    public state: LinkState = 'idle';
    public stateDetail = '';
    public inviteCode = '';
    public inviteLink = '';
    public answerCode = '';
    public localName = 'Player';
    public stunInput = DEFAULT_STUN_URLS.join(', ');
    public peerInfo: PeerSessionInfo | null = null;
    public metrics: PeerMetrics = {
        rttMs: null,
        txBytesPerSec: 0,
        rxBytesPerSec: 0,
        txMsgsPerSec: 0,
        rxMsgsPerSec: 0,
    };

    private pc: RTCPeerConnection | null = null;
    private reliableChannel: RTCDataChannel | null = null;
    private unreliableChannel: RTCDataChannel | null = null;

    private callbacks: PeerLinkCallbacks;
    private rateLimiter = new MessageRateLimiter();
    private voiceEncoder = new DeltaVoiceEncoder(15);
    private voiceInterpolator = new VoiceStateInterpolator();

    private hasReceivedHello = false;
    private isHost = false;
    private localActivePlate: PlatePreset | null = null;

    // Live local voice snapshot to send at ~30 Hz
    private localVoiceSnapshot = {
        freq: 220,
        cutoff: 2000,
        reverb: 0.3,
        gate: false,
    };

    // Timers and cleanup handles
    private voiceSendTimer: ReturnType<typeof setInterval> | null = null;
    private interpTimer: ReturnType<typeof setInterval> | null = null;
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private metricsTimer: ReturnType<typeof setInterval> | null = null;
    private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

    private pingSeq = 0;
    private lastInterpTime = 0;
    private txBytesBucket = 0;
    private rxBytesBucket = 0;
    private txMsgsBucket = 0;
    private rxMsgsBucket = 0;

    constructor(callbacks: PeerLinkCallbacks = {}) {
        this.callbacks = callbacks;
    }

    public setCallbacks(callbacks: PeerLinkCallbacks): void {
        this.callbacks = callbacks;
    }

    public setLocalPlate(plate: PlatePreset): void {
        this.localActivePlate = plate;
        if (this.state === 'connected') {
            this.sendPlateChange(plate);
        }
    }

    public setLocalName(name: string): void {
        this.localName = sanitizePeerName(name, 24, 'Player');
    }

    public updateLocalVoice(freq: number, cutoff: number, reverb: number, gate: boolean): void {
        this.localVoiceSnapshot.freq = freq;
        this.localVoiceSnapshot.cutoff = cutoff;
        this.localVoiceSnapshot.reverb = reverb;
        this.localVoiceSnapshot.gate = gate;
    }

    public sendStrike(x: number, y: number, velocity: number, freq: number): void {
        if (this.state !== 'connected' || !this.reliableChannel || this.reliableChannel.readyState !== 'open') {
            return;
        }
        const msg: PeerControlMessage = {
            t: 'k',
            x: Math.round(Math.max(0.01, Math.min(0.99, x)) * 1000) / 1000,
            y: Math.round(Math.max(0.01, Math.min(0.99, y)) * 1000) / 1000,
            vel: Math.round(Math.max(0.05, Math.min(1.0, velocity)) * 1000) / 1000,
            f: Math.round(Math.max(20, Math.min(4000, freq)) * 10) / 10,
        };
        this.sendOnChannel(this.reliableChannel, msg);
    }

    public sendPlateChange(plate: PlatePreset): void {
        if (this.state !== 'connected' || !this.reliableChannel || this.reliableChannel.readyState !== 'open') {
            return;
        }
        const msg: PeerControlMessage = {
            t: 'p',
            preset: plate,
        };
        this.sendOnChannel(this.reliableChannel, msg);
    }

    private setState(newState: LinkState, detail = ''): void {
        this.state = newState;
        this.stateDetail = detail;
        this.callbacks.onStateChange?.(newState, detail);
    }

    private createPeerConnection(): RTCPeerConnection {
        this.teardownConnectionOnly();

        const iceServers = parseStunServers(this.stunInput);
        const pc = new RTCPeerConnection({ iceServers });

        pc.onconnectionstatechange = () => {
            if (!this.pc || this.pc !== pc) return;
            const cs = pc.connectionState;
            if (cs === 'failed') {
                this.handleFailure('Direct peer connection failed (strict/symmetric NAT or firewall without TURN relay).');
            } else if (cs === 'disconnected' || cs === 'closed') {
                if (this.state === 'connected' || this.state === 'connecting') {
                    this.handleDisconnect('Peer disconnected from session.');
                }
            }
        };

        pc.oniceconnectionstatechange = () => {
            if (!this.pc || this.pc !== pc) return;
            if (pc.iceConnectionState === 'failed') {
                this.handleFailure('ICE negotiation failed (STUN-only connectivity blocked by NAT/firewall).');
            }
        };

        this.pc = pc;
        return pc;
    }

    private waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 4500): Promise<void> {
        if (pc.iceGatheringState === 'complete') {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            let done = false;
            let candidateCount = 0;
            let softTimer: ReturnType<typeof setTimeout> | null = null;

            const finish = () => {
                if (done) return;
                done = true;
                pc.removeEventListener('icegatheringstatechange', onGatherChange);
                pc.removeEventListener('icecandidate', onCandidate);
                if (softTimer) clearTimeout(softTimer);
                clearTimeout(hardTimer);
                resolve();
            };

            const onGatherChange = () => {
                if (pc.iceGatheringState === 'complete') {
                    finish();
                }
            };

            const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
                if (ev.candidate) {
                    candidateCount++;
                    // Once at least one candidate is gathered, give remaining candidates 1200ms max
                    if (candidateCount === 1 && !softTimer) {
                        softTimer = setTimeout(finish, 1200);
                    }
                } else {
                    finish();
                }
            };

            const hardTimer = setTimeout(finish, timeoutMs);
            pc.addEventListener('icegatheringstatechange', onGatherChange);
            pc.addEventListener('icecandidate', onCandidate);
        });
    }

    /**
     * Step 1 (Host): Creates offer, gathers ICE candidates, produces compressed invite code & #link hash.
     */
    public async createInvite(baseUrl?: string): Promise<{ code: string; link: string }> {
        this.isHost = true;
        this.inviteCode = '';
        this.inviteLink = '';
        this.answerCode = '';
        this.peerInfo = null;
        this.hasReceivedHello = false;
        this.setState('gathering', 'Gathering ICE candidates via public STUN...');

        try {
            const pc = this.createPeerConnection();

            // Two channels: reliable ordered for discrete events, unreliable unordered for 30Hz voice-state
            const reliable = pc.createDataChannel('control-reliable', { ordered: true });
            const unreliable = pc.createDataChannel('voice-unreliable', { ordered: false, maxRetransmits: 0 });
            this.attachChannel(reliable, true);
            this.attachChannel(unreliable, false);

            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            await this.waitForIceGathering(pc);

            if (!pc.localDescription?.sdp) {
                throw new Error('Failed to generate local SDP offer.');
            }

            const code = await encodeSignalPayload({
                type: 'offer',
                sdp: pc.localDescription.sdp,
            });
            this.inviteCode = code;

            const originPath =
                baseUrl ??
                (typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '');
            this.inviteLink = `${originPath}${signalToUrlHash(code)}`;
            this.setState('waiting-for-answer', 'Share the invite code or link with your partner, then paste their answer code.');
            return { code, link: this.inviteLink };
        } catch (err: any) {
            const msg = err?.message || 'Could not create WebRTC invite.';
            this.handleFailure(msg);
            throw err;
        }
    }

    /**
     * Step 2 (Guest): Parses host's invite code, creates answer, gathers ICE candidates, returns answer code.
     */
    public async joinWithInvite(rawInviteCode: string): Promise<string> {
        this.isHost = false;
        this.inviteCode = '';
        this.answerCode = '';
        this.peerInfo = null;
        this.hasReceivedHello = false;

        const decoded = await decodeSignalPayload(rawInviteCode);
        if (!decoded.ok) {
            this.setState('failed', decoded.error);
            throw new Error(decoded.error);
        }
        if (decoded.signal.type !== 'offer') {
            const err = 'Expected an invite (offer) code, but received an answer code.';
            this.setState('failed', err);
            throw new Error(err);
        }

        this.setState('gathering', 'Preparing answer and gathering ICE candidates...');
        try {
            const pc = this.createPeerConnection();
            pc.ondatachannel = (ev) => {
                if (ev.channel.label === 'voice-unreliable') {
                    this.attachChannel(ev.channel, false);
                } else {
                    this.attachChannel(ev.channel, true);
                }
            };

            await pc.setRemoteDescription({ type: 'offer', sdp: decoded.signal.sdp });
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await this.waitForIceGathering(pc);

            if (!pc.localDescription?.sdp) {
                throw new Error('Failed to generate local SDP answer.');
            }

            const code = await encodeSignalPayload({
                type: 'answer',
                sdp: pc.localDescription.sdp,
            });
            this.answerCode = code;
            this.setState('connecting', 'Send this answer code back to your host to complete the link.');
            this.startConnectTimeout();
            return code;
        } catch (err: any) {
            const msg = err?.message || 'Could not join using invite code.';
            this.handleFailure(msg);
            throw err;
        }
    }

    /**
     * Step 3 (Host): Applies guest's answer code to complete the peer connection.
     */
    public async acceptAnswer(rawAnswerCode: string): Promise<void> {
        if (!this.pc || !this.isHost) {
            const err = 'No active host invite waiting for an answer.';
            this.setState('failed', err);
            throw new Error(err);
        }

        const decoded = await decodeSignalPayload(rawAnswerCode);
        if (!decoded.ok) {
            this.setState('failed', decoded.error);
            throw new Error(decoded.error);
        }
        if (decoded.signal.type !== 'answer') {
            const err = 'Expected an answer code, but received an invite offer.';
            this.setState('failed', err);
            throw new Error(err);
        }

        this.setState('connecting', 'Completing peer-to-peer handshake...');
        this.startConnectTimeout();

        try {
            await this.pc.setRemoteDescription({ type: 'answer', sdp: decoded.signal.sdp });
        } catch (err: any) {
            this.handleFailure(err?.message || 'Failed to apply answer SDP.');
            throw err;
        }
    }

    private startConnectTimeout(): void {
        if (this.connectTimeoutTimer) clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = setTimeout(() => {
            if (this.state === 'connecting') {
                this.handleFailure('Connection timed out waiting for peer handshake (likely strict NAT blocking STUN).');
            }
        }, 25000);
    }

    private attachChannel(channel: RTCDataChannel, isReliable: boolean): void {
        if (isReliable) {
            this.reliableChannel = channel;
        } else {
            this.unreliableChannel = channel;
        }

        channel.onopen = () => {
            if (isReliable) {
                this.sendHello();
            }
        };

        channel.onclose = () => {
            if (this.state === 'connected') {
                this.handleDisconnect('Peer closed the data channel.');
            }
        };

        channel.onerror = () => {
            if (this.state === 'connected' || this.state === 'connecting') {
                this.handleFailure('Data channel encountered a transport error.');
            }
        };

        channel.onmessage = (ev) => {
            this.handleRawMessage(ev.data);
        };
    }

    private sendHello(): void {
        if (!this.reliableChannel || this.reliableChannel.readyState !== 'open') return;
        const msg: HelloMessage = {
            t: 'hello',
            v: PROTOCOL_VERSION,
            name: this.localName,
            plateName: this.localActivePlate?.name ?? 'Bell',
            engine: this.localActivePlate?.engine ?? 'subtractive',
        };
        this.sendOnChannel(this.reliableChannel, msg);
    }

    /**
     * Validates, rate-limits, and routes an incoming control message.
     * Publicly exposed so unit tests can exercise raw untrusted inputs directly.
     */
    public handleRawMessage(rawData: unknown): void {
        if (typeof rawData === 'string') {
            this.rxBytesBucket += rawData.length;
        }
        const validation = validateIncomingMessage(rawData, this.hasReceivedHello);
        if (!validation.ok) {
            if (validation.reason === 'incompatible_version') {
                this.setState(
                    'incompatible',
                    `Protocol mismatch: peer uses v${validation.peerVersion}, expected v${PROTOCOL_VERSION}.`
                );
                this.callbacks.onRemoteRelease?.();
                this.teardownConnectionOnly();
            }
            return;
        }

        const msg = validation.msg;
        if (!this.rateLimiter.allow(msg.t)) {
            return;
        }
        this.rxMsgsBucket++;

        switch (msg.t) {
            case 'hello': {
                this.hasReceivedHello = true;
                if (this.connectTimeoutTimer) {
                    clearTimeout(this.connectTimeoutTimer);
                    this.connectTimeoutTimer = null;
                }
                this.peerInfo = {
                    name: msg.name,
                    plateName: msg.plateName,
                    engine: msg.engine,
                    remotePlate: this.peerInfo?.remotePlate ?? null,
                };
                this.callbacks.onPeerInfo?.(this.peerInfo);
                this.setState('connected', `Linked with ${msg.name}`);
                this.startRuntimeLoops();
                if (this.localActivePlate) {
                    this.sendPlateChange(this.localActivePlate);
                }
                break;
            }

            case 'v': {
                this.voiceInterpolator.pushPacket(msg);
                break;
            }

            case 'k': {
                this.callbacks.onRemoteStrike?.(msg.x, msg.y, msg.vel, msg.f);
                break;
            }

            case 'p': {
                if (this.peerInfo) {
                    this.peerInfo = {
                        ...this.peerInfo,
                        plateName: msg.preset.name,
                        engine: msg.preset.engine ?? 'subtractive',
                        remotePlate: msg.preset,
                    };
                    this.callbacks.onPeerInfo?.(this.peerInfo);
                }
                this.callbacks.onRemotePlateChange?.(msg.preset);
                break;
            }

            case 'ping': {
                if (this.reliableChannel && this.reliableChannel.readyState === 'open') {
                    this.sendOnChannel(this.reliableChannel, {
                        t: 'pong',
                        id: msg.id,
                        ts: msg.ts,
                    });
                }
                break;
            }

            case 'pong': {
                const now = performance.now();
                const rtt = Math.max(0, Math.round(now - msg.ts));
                this.metrics = { ...this.metrics, rttMs: rtt };
                this.callbacks.onMetrics?.(this.metrics);
                break;
            }
        }
    }

    private sendOnChannel(channel: RTCDataChannel, msg: PeerControlMessage): void {
        if (channel.readyState !== 'open') return;
        const json = JSON.stringify(msg);
        if (json.length > MAX_MESSAGE_BYTES) return;
        try {
            channel.send(json);
            this.txBytesBucket += json.length;
            this.txMsgsBucket++;
        } catch {
            // Ignore transient send error on closing channel
        }
    }

    private startRuntimeLoops(): void {
        this.stopRuntimeLoops();
        this.voiceEncoder.reset();
        this.voiceInterpolator.reset();
        this.lastInterpTime = performance.now();

        // 30 Hz quantized voice-state sender over unreliable unordered channel
        this.voiceSendTimer = setInterval(() => {
            if (this.state !== 'connected') return;
            const channel =
                this.unreliableChannel?.readyState === 'open'
                    ? this.unreliableChannel
                    : this.reliableChannel;
            if (!channel || channel.readyState !== 'open') return;

            const pkt = this.voiceEncoder.encode(
                this.localVoiceSnapshot.freq,
                this.localVoiceSnapshot.cutoff,
                this.localVoiceSnapshot.reverb,
                this.localVoiceSnapshot.gate
            );
            if (pkt) {
                this.sendOnChannel(channel, pkt);
            }
        }, 33);

        // 60 Hz jitter-tolerant interpolation + 2-second stuck-note watchdog
        this.interpTimer = setInterval(() => {
            if (this.state !== 'connected') return;
            const now = performance.now();
            const dt = now - this.lastInterpTime;
            this.lastInterpTime = now;

            const smoothed = this.voiceInterpolator.step(Date.now(), dt);
            if (smoothed.timedOut) {
                this.callbacks.onRemoteRelease?.();
            } else {
                this.callbacks.onRemoteVoiceState?.(
                    smoothed.pitch,
                    smoothed.cutoff,
                    smoothed.reverb,
                    smoothed.gate
                );
            }
        }, 16);

        // 1 Hz RTT ping
        this.pingTimer = setInterval(() => {
            if (this.state !== 'connected' || !this.reliableChannel || this.reliableChannel.readyState !== 'open') {
                return;
            }
            this.sendOnChannel(this.reliableChannel, {
                t: 'ping',
                id: this.pingSeq++,
                ts: Math.round(performance.now() * 100) / 100,
            });
        }, 1000);

        // 1 Hz bandwidth & message rate counters
        this.metricsTimer = setInterval(() => {
            this.metrics = {
                ...this.metrics,
                txBytesPerSec: this.txBytesBucket,
                rxBytesPerSec: this.rxBytesBucket,
                txMsgsPerSec: this.txMsgsBucket,
                rxMsgsPerSec: this.rxMsgsBucket,
            };
            this.txBytesBucket = 0;
            this.rxBytesBucket = 0;
            this.txMsgsBucket = 0;
            this.rxMsgsBucket = 0;
            this.callbacks.onMetrics?.(this.metrics);
        }, 1000);
    }

    private stopRuntimeLoops(): void {
        if (this.voiceSendTimer) {
            clearInterval(this.voiceSendTimer);
            this.voiceSendTimer = null;
        }
        if (this.interpTimer) {
            clearInterval(this.interpTimer);
            this.interpTimer = null;
        }
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        if (this.metricsTimer) {
            clearInterval(this.metricsTimer);
            this.metricsTimer = null;
        }
        if (this.connectTimeoutTimer) {
            clearTimeout(this.connectTimeoutTimer);
            this.connectTimeoutTimer = null;
        }
    }

    private teardownConnectionOnly(): void {
        this.stopRuntimeLoops();

        if (this.reliableChannel) {
            this.reliableChannel.onopen = null;
            this.reliableChannel.onclose = null;
            this.reliableChannel.onerror = null;
            this.reliableChannel.onmessage = null;
            try {
                this.reliableChannel.close();
            } catch {}
            this.reliableChannel = null;
        }

        if (this.unreliableChannel) {
            this.unreliableChannel.onopen = null;
            this.unreliableChannel.onclose = null;
            this.unreliableChannel.onerror = null;
            this.unreliableChannel.onmessage = null;
            try {
                this.unreliableChannel.close();
            } catch {}
            this.unreliableChannel = null;
        }

        if (this.pc) {
            this.pc.onconnectionstatechange = null;
            this.pc.oniceconnectionstatechange = null;
            this.pc.ondatachannel = null;
            try {
                this.pc.close();
            } catch {}
            this.pc = null;
        }
    }

    private handleFailure(reason: string): void {
        this.callbacks.onRemoteRelease?.();
        this.teardownConnectionOnly();
        this.rateLimiter.reset();
        this.voiceInterpolator.reset();
        this.voiceEncoder.reset();
        this.hasReceivedHello = false;
        this.setState('failed', reason);
    }

    private handleDisconnect(reason: string): void {
        this.callbacks.onRemoteRelease?.();
        this.teardownConnectionOnly();
        this.rateLimiter.reset();
        this.voiceInterpolator.reset();
        this.voiceEncoder.reset();
        this.hasReceivedHello = false;
        this.setState('disconnected', reason);
    }

    public disconnect(): void {
        this.callbacks.onRemoteRelease?.();
        this.teardownConnectionOnly();
        this.rateLimiter.reset();
        this.voiceInterpolator.reset();
        this.voiceEncoder.reset();
        this.hasReceivedHello = false;
        this.inviteCode = '';
        this.inviteLink = '';
        this.answerCode = '';
        this.peerInfo = null;
        this.metrics = {
            rttMs: null,
            txBytesPerSec: 0,
            rxBytesPerSec: 0,
            txMsgsPerSec: 0,
            rxMsgsPerSec: 0,
        };
        this.callbacks.onMetrics?.(this.metrics);
        this.setState('idle', '');
    }
}
