import {
    DEFAULT_MIDI_SETTINGS,
    MidiStreamFilter,
    clampMidiByte,
    clampMidiChannel1Based,
    encodeCc,
    encodeNoteOff,
    encodeNoteOn,
    encodePitchBend,
    formatMidiNoteName,
    mapContinuousPitch,
    mapNormToCcValue,
    mapSpeedToVelocity,
    sanitizeCcNumber,
    snapMidiToScale,
    validateMidiSettings,
    type MidiSettings,
} from './midiMapping';

export type MidiStatus =
    | 'unsupported'
    | 'disabled'
    | 'requesting'
    | 'denied'
    | 'no-devices'
    | 'ready';

export interface MidiPortInfo {
    id: string;
    name: string;
    manufacturer: string;
}

export interface MidiTelemetry {
    status: MidiStatus;
    statusMessage: string;
    ports: MidiPortInfo[];
    lastMessage: string;
    messagesPerSec: number;
    activitySeq: number;
}

export interface MidiControllerCallbacks {
    onTelemetry?: (telemetry: MidiTelemetry) => void;
    onSettingsChange?: (settings: MidiSettings) => void;
}

const MIDI_STORAGE_KEY = 'chladni_midi_settings_v1';

interface TrackedNote {
    channel1Based: number;
    note: number;
}

export function isWebMidiSupported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
}

export class MidiController {
    public settings: MidiSettings;
    public status: MidiStatus = 'disabled';
    public statusMessage = 'Click Enable Web MIDI to connect external hardware synths or DAWs.';
    public ports: MidiPortInfo[] = [];
    public lastMessage = '—';
    public messagesPerSec = 0;
    public activitySeq = 0;

    private midiAccess: MIDIAccess | null = null;
    private activeOutput: MIDIOutput | null = null;
    private callbacks: MidiControllerCallbacks;
    private streamFilter = new MidiStreamFilter();

    // Fixed-key tracking of currently sounding MIDI notes to guarantee matching Note-Offs
    private activeHoldNotes = new Map<string, TrackedNote>();
    private currentAnchorNote: number | null = null;
    private currentHoldVelocity = 96;

    // Pending auto-note-off timers for Modal engine strikes
    private modalStrikeTimers = new Map<string, ReturnType<typeof setTimeout>>();

    private msgBucket = 0;
    private metricsTimer: ReturnType<typeof setInterval> | null = null;
    private unloadBound: (() => void) | null = null;

    constructor(callbacks: MidiControllerCallbacks = {}) {
        this.callbacks = callbacks;
        this.settings = this.loadSettings();
        if (!isWebMidiSupported()) {
            this.status = 'unsupported';
            this.statusMessage = 'MIDI is not supported in this browser.';
        }
    }

    public setCallbacks(callbacks: MidiControllerCallbacks): void {
        this.callbacks = callbacks;
        this.emitTelemetry();
    }

    private loadSettings(): MidiSettings {
        try {
            const storage = typeof localStorage !== 'undefined' ? localStorage : null;
            if (!storage) return { ...DEFAULT_MIDI_SETTINGS };
            const raw = storage.getItem(MIDI_STORAGE_KEY);
            if (!raw) return { ...DEFAULT_MIDI_SETTINGS };
            return validateMidiSettings(JSON.parse(raw));
        } catch {
            return { ...DEFAULT_MIDI_SETTINGS };
        }
    }

    private saveSettings(): void {
        try {
            const storage = typeof localStorage !== 'undefined' ? localStorage : null;
            if (!storage) return;
            const persistable = { ...this.settings, enabled: false };
            storage.setItem(MIDI_STORAGE_KEY, JSON.stringify(persistable));
        } catch {
            // Gracefully ignore storage unavailability or quota failures
        }
    }

    /**
     * Requests Web MIDI API output access strictly on explicit user action (never sysex).
     */
    public async enable(): Promise<boolean> {
        if (!isWebMidiSupported()) {
            this.status = 'unsupported';
            this.statusMessage = 'MIDI is not supported in this browser.';
            this.settings = { ...this.settings, enabled: false };
            this.emitTelemetry();
            return false;
        }

        this.status = 'requesting';
        this.statusMessage = 'Requesting Web MIDI output permission...';
        this.emitTelemetry();

        try {
            const access = await navigator.requestMIDIAccess({ sysex: false });
            this.midiAccess = access;
            this.settings = { ...this.settings, enabled: true };

            access.onstatechange = () => {
                this.refreshOutputs();
            };

            this.startMetricsLoop();
            this.attachUnloadGuard();
            this.refreshOutputs();
            this.callbacks.onSettingsChange?.(this.settings);
            return true;
        } catch (err: any) {
            this.settings = { ...this.settings, enabled: false };
            this.status = 'denied';
            this.statusMessage =
                err?.name === 'SecurityError' || err?.name === 'NotAllowedError'
                    ? 'Web MIDI permission denied. Allow MIDI access in browser settings and retry.'
                    : 'Unable to initialize Web MIDI access.';
            this.emitTelemetry();
            return false;
        }
    }

    public disable(): void {
        this.releaseAllNotes();
        this.clearMetricsLoop();
        this.detachUnloadGuard();

        if (this.midiAccess) {
            this.midiAccess.onstatechange = null;
            this.midiAccess = null;
        }
        this.activeOutput = null;
        this.ports = [];
        this.streamFilter.reset();
        this.settings = { ...this.settings, enabled: false };
        this.status = isWebMidiSupported() ? 'disabled' : 'unsupported';
        this.statusMessage = isWebMidiSupported()
            ? 'MIDI output disabled.'
            : 'MIDI is not supported in this browser.';
        this.messagesPerSec = 0;
        this.callbacks.onSettingsChange?.(this.settings);
        this.emitTelemetry();
    }

    private attachUnloadGuard(): void {
        if (typeof window === 'undefined' || this.unloadBound) return;
        this.unloadBound = () => {
            this.panic();
        };
        window.addEventListener('beforeunload', this.unloadBound);
        window.addEventListener('pagehide', this.unloadBound);
    }

    private detachUnloadGuard(): void {
        if (typeof window === 'undefined' || !this.unloadBound) return;
        window.removeEventListener('beforeunload', this.unloadBound);
        window.removeEventListener('pagehide', this.unloadBound);
        this.unloadBound = null;
    }

    private startMetricsLoop(): void {
        this.clearMetricsLoop();
        this.metricsTimer = setInterval(() => {
            this.messagesPerSec = this.msgBucket;
            this.msgBucket = 0;
            this.emitTelemetry();
        }, 1000);
    }

    private clearMetricsLoop(): void {
        if (this.metricsTimer) {
            clearInterval(this.metricsTimer);
            this.metricsTimer = null;
        }
    }

    public refreshOutputs(): void {
        if (!this.midiAccess) return;

        const list: MidiPortInfo[] = [];
        const outputMap = new Map<string, MIDIOutput>();

        this.midiAccess.outputs.forEach((port) => {
            list.push({
                id: port.id,
                name: port.name || `MIDI Output ${list.length + 1}`,
                manufacturer: port.manufacturer || '',
            });
            outputMap.set(port.id, port);
        });

        this.ports = list;

        if (list.length === 0) {
            // Active port disappeared -> clean up held state safely without throwing
            this.clearTrackedStateWithoutSend();
            this.activeOutput = null;
            this.status = 'no-devices';
            this.statusMessage = 'No MIDI output devices found. Connect a synth or virtual MIDI port (e.g. loopMIDI).';
            this.emitTelemetry();
            return;
        }

        // Try restoring saved port by ID first, then by saved portName, else gracefully fall back to first available port
        let selected: MIDIOutput | null = null;
        if (this.settings.portId && outputMap.has(this.settings.portId)) {
            selected = outputMap.get(this.settings.portId)!;
        } else if (this.settings.portName) {
            const byName = list.find((p) => p.name === this.settings.portName);
            if (byName) selected = outputMap.get(byName.id) ?? null;
        }

        if (!selected) {
            // Previously selected port disconnected or missing -> ensure old port released if still present
            if (this.activeOutput && !outputMap.has(this.activeOutput.id)) {
                this.clearTrackedStateWithoutSend();
            } else {
                this.releaseAllNotes();
            }
            const first = list[0];
            selected = outputMap.get(first.id)!;
        }

        this.activeOutput = selected;
        this.settings = {
            ...this.settings,
            portId: selected.id,
            portName: selected.name || 'MIDI Output',
        };
        this.saveSettings();
        this.status = 'ready';
        this.statusMessage = `Routing to ${this.settings.portName} (Ch ${this.settings.channel})`;
        this.callbacks.onSettingsChange?.(this.settings);
        this.emitTelemetry();
    }

    public selectPort(portId: string): void {
        if (!this.midiAccess || !this.settings.enabled) return;
        if (this.settings.portId === portId) return;

        // Release all sounding notes on previous port before switching
        this.releaseAllNotes();

        let matched: MIDIOutput | null = null;
        this.midiAccess.outputs.forEach((port) => {
            if (port.id === portId) matched = port;
        });

        if (matched) {
            const port = matched as MIDIOutput;
            this.activeOutput = port;
            this.settings = {
                ...this.settings,
                portId: port.id,
                portName: port.name || 'MIDI Output',
            };
            this.status = 'ready';
            this.statusMessage = `Routing to ${this.settings.portName} (Ch ${this.settings.channel})`;
            this.saveSettings();
            this.callbacks.onSettingsChange?.(this.settings);
            this.emitTelemetry();
        }
    }

    public updateSettings(patch: Partial<MidiSettings>): void {
        const prevChannel = this.settings.channel;
        const prevMode = this.settings.quantizeMode;

        const merged = {
            ...this.settings,
            ...patch,
            channel: patch.channel !== undefined ? clampMidiChannel1Based(patch.channel) : this.settings.channel,
            rootNote: patch.rootNote !== undefined ? clampMidiByte(patch.rootNote, 0, 11, 0) : this.settings.rootNote,
            bendRangeSemitones:
                patch.bendRangeSemitones !== undefined
                    ? clampMidiByte(patch.bendRangeSemitones, 1, 24, 2)
                    : this.settings.bendRangeSemitones,
            cutoffCc: patch.cutoffCc !== undefined ? sanitizeCcNumber(patch.cutoffCc, 74) : this.settings.cutoffCc,
            reverbCc: patch.reverbCc !== undefined ? sanitizeCcNumber(patch.reverbCc, 91) : this.settings.reverbCc,
            strikeXCc: patch.strikeXCc !== undefined ? sanitizeCcNumber(patch.strikeXCc, 10) : this.settings.strikeXCc,
            modalNoteDurationMs:
                patch.modalNoteDurationMs !== undefined
                    ? clampMidiByte(patch.modalNoteDurationMs, 40, 2000, 180)
                    : this.settings.modalNoteDurationMs,
            ccRateLimitHz:
                patch.ccRateLimitHz !== undefined
                    ? clampMidiByte(patch.ccRateLimitHz, 10, 60, 45)
                    : this.settings.ccRateLimitHz,
        };

        // If channel or quantize mode changed while notes are active, release them cleanly first
        if (prevChannel !== merged.channel || prevMode !== merged.quantizeMode) {
            this.releaseAllNotes();
        }

        this.settings = merged;
        if (this.status === 'ready') {
            this.statusMessage = `Routing to ${this.settings.portName} (Ch ${this.settings.channel})`;
        }
        this.saveSettings();
        this.callbacks.onSettingsChange?.(this.settings);
        this.emitTelemetry();
    }

    private isReadyToSend(): boolean {
        return this.settings.enabled && this.status === 'ready' && this.activeOutput !== null;
    }

    private rawSend(bytes: [number, number, number], label: string): boolean {
        if (!this.activeOutput) return false;
        try {
            // Re-verify strict MIDI byte invariants before wire transmit
            const statusByte = bytes[0] & 0xff;
            const d1 = clampMidiByte(bytes[1], 0, 127, 0);
            const d2 = clampMidiByte(bytes[2], 0, 127, 0);
            this.activeOutput.send([statusByte, d1, d2]);
            this.msgBucket++;
            this.activitySeq++;
            this.lastMessage = label;
            return true;
        } catch {
            // Never throw into render or audio loop on disconnected/errored port
            return false;
        }
    }

    private noteKey(ch1: number, note: number): string {
        return `${ch1}:${note}`;
    }

    private sendTrackedNoteOn(note: number, velocity: number): void {
        if (!this.isReadyToSend()) return;
        const ch = this.settings.channel;
        const safeNote = clampMidiByte(note, 0, 127, 60);
        const safeVel = clampMidiByte(velocity, 1, 127, 96);

        const bytes = encodeNoteOn(ch, safeNote, safeVel);
        if (this.rawSend(bytes, `CH${ch} ON ${formatMidiNoteName(safeNote)} v${safeVel}`)) {
            this.activeHoldNotes.set(this.noteKey(ch, safeNote), { channel1Based: ch, note: safeNote });
        }
    }

    private sendTrackedNoteOff(ch1: number, note: number): void {
        const key = this.noteKey(ch1, note);
        this.activeHoldNotes.delete(key);
        if (!this.activeOutput) return;

        const bytes = encodeNoteOff(ch1, note);
        this.rawSend(bytes, `CH${ch1} OFF ${formatMidiNoteName(note)}`);
    }

    /**
     * Triggers Subtractive note-on from left-hand pinch open gesture.
     */
    public noteOn(floatMidi: number, speedNorm = 0.75): void {
        if (!this.isReadyToSend()) return;

        const vel = mapSpeedToVelocity(speedNorm);
        this.currentHoldVelocity = vel;

        if (this.settings.quantizeMode === 'scale') {
            const note = snapMidiToScale(floatMidi, this.settings.scale, this.settings.rootNote);
            // Release any prior hold notes cleanly before starting new note
            this.releaseHoldNotesOnly();
            this.currentAnchorNote = note;
            this.rawSend(encodePitchBend(this.settings.channel, 8192), `CH${this.settings.channel} BEND 0`);
            this.sendTrackedNoteOn(note, vel);
        } else {
            const { note, bend14Bit } = mapContinuousPitch(
                floatMidi,
                null,
                this.settings.bendRangeSemitones
            );
            this.releaseHoldNotesOnly();
            this.currentAnchorNote = note;
            this.rawSend(
                encodePitchBend(this.settings.channel, bend14Bit),
                `CH${this.settings.channel} BEND ${bend14Bit - 8192}`
            );
            this.sendTrackedNoteOn(note, vel);
        }
        this.emitTelemetry();
    }

    /**
     * Updates pitch while subtractive gate is held (either smooth pitch bend or scale step).
     */
    public updateHoldPitch(floatMidi: number, nowMs = performance.now()): void {
        if (!this.isReadyToSend() || this.activeHoldNotes.size === 0) return;

        if (this.settings.quantizeMode === 'scale') {
            const nextNote = snapMidiToScale(floatMidi, this.settings.scale, this.settings.rootNote);
            if (nextNote !== this.currentAnchorNote) {
                const oldAnchor = this.currentAnchorNote;
                this.currentAnchorNote = nextNote;
                this.sendTrackedNoteOn(nextNote, this.currentHoldVelocity);
                if (oldAnchor !== null && oldAnchor !== nextNote) {
                    this.sendTrackedNoteOff(this.settings.channel, oldAnchor);
                }
                this.emitTelemetry();
            }
        } else {
            const { note, bend14Bit } = mapContinuousPitch(
                floatMidi,
                this.currentAnchorNote,
                this.settings.bendRangeSemitones
            );
            if (note !== this.currentAnchorNote) {
                const oldAnchor = this.currentAnchorNote;
                this.currentAnchorNote = note;
                this.rawSend(
                    encodePitchBend(this.settings.channel, bend14Bit),
                    `CH${this.settings.channel} BEND ${bend14Bit - 8192}`
                );
                this.sendTrackedNoteOn(note, this.currentHoldVelocity);
                if (oldAnchor !== null && oldAnchor !== note) {
                    this.sendTrackedNoteOff(this.settings.channel, oldAnchor);
                }
                this.emitTelemetry();
            } else if (
                this.streamFilter.shouldSend(
                    'pitchBend',
                    bend14Bit,
                    nowMs,
                    this.settings.ccRateLimitHz,
                    64,
                    0,
                    16383
                )
            ) {
                this.rawSend(
                    encodePitchBend(this.settings.channel, bend14Bit),
                    `CH${this.settings.channel} BEND ${bend14Bit - 8192}`
                );
            }
        }
    }

    /**
     * Releases held subtractive notes cleanly on gate-off.
     */
    public noteOff(): void {
        if (this.activeHoldNotes.size === 0) return;
        this.releaseHoldNotesOnly();
        this.emitTelemetry();
    }

    private releaseHoldNotesOnly(): void {
        const snapshot = Array.from(this.activeHoldNotes.values());
        for (const item of snapshot) {
            this.sendTrackedNoteOff(item.channel1Based, item.note);
        }
        this.currentAnchorNote = null;
    }

    /**
     * Sends rate-limited & deadbanded MIDI CC updates from right-hand Cutoff and Reverb gestures.
     */
    public updateControls(cutoffNorm: number | undefined, reverbNorm: number | undefined, nowMs = performance.now()): void {
        if (!this.isReadyToSend()) return;
        const ch = this.settings.channel;

        if (cutoffNorm !== undefined) {
            const ccVal = mapNormToCcValue(cutoffNorm);
            if (
                this.streamFilter.shouldSend(
                    'cutoff',
                    ccVal,
                    nowMs,
                    this.settings.ccRateLimitHz,
                    2,
                    0,
                    127
                )
            ) {
                this.rawSend(
                    encodeCc(ch, this.settings.cutoffCc, ccVal),
                    `CH${ch} CC${this.settings.cutoffCc} ${ccVal}`
                );
            }
        }

        if (reverbNorm !== undefined) {
            const ccVal = mapNormToCcValue(reverbNorm);
            if (
                this.streamFilter.shouldSend(
                    'reverb',
                    ccVal,
                    nowMs,
                    this.settings.ccRateLimitHz,
                    2,
                    0,
                    127
                )
            ) {
                this.rawSend(
                    encodeCc(ch, this.settings.reverbCc, ccVal),
                    `CH${ch} CC${this.settings.reverbCc} ${ccVal}`
                );
            }
        }
    }

    /**
     * Sends Modal strike note-on + strike X position CC + scheduled auto note-off.
     */
    public sendModalStrike(floatMidi: number, xNorm: number, velocityNorm: number, nowMs = performance.now()): void {
        if (!this.isReadyToSend()) return;

        const ch = this.settings.channel;
        const xVal = mapNormToCcValue(xNorm);
        if (
            this.streamFilter.shouldSend(
                'strikeX',
                xVal,
                nowMs,
                this.settings.ccRateLimitHz,
                2,
                0,
                127
            )
        ) {
            this.rawSend(
                encodeCc(ch, this.settings.strikeXCc, xVal),
                `CH${ch} CC${this.settings.strikeXCc} ${xVal}`
            );
        }

        const note =
            this.settings.quantizeMode === 'scale'
                ? snapMidiToScale(floatMidi, this.settings.scale, this.settings.rootNote)
                : clampMidiByte(Math.round(floatMidi), 0, 127, 60);
        const vel = mapSpeedToVelocity(velocityNorm);
        const key = this.noteKey(ch, note);

        // Cancel existing modal timer for same note so rapid re-strikes don't cut off early
        const existingTimer = this.modalStrikeTimers.get(key);
        if (existingTimer) {
            clearTimeout(existingTimer);
            this.modalStrikeTimers.delete(key);
            this.sendTrackedNoteOff(ch, note);
        }

        this.sendTrackedNoteOn(note, vel);

        const timer = setTimeout(() => {
            this.modalStrikeTimers.delete(key);
            this.sendTrackedNoteOff(ch, note);
            this.emitTelemetry();
        }, this.settings.modalNoteDurationMs);
        this.modalStrikeTimers.set(key, timer);
        this.emitTelemetry();
    }

    /**
     * Immediately sends Note-Off for every tracked note (subtractive + modal) and clears pending timers.
     * Safe to invoke on engine switch, plate change, port switch, tab hide, and disconnect.
     */
    public releaseAllNotes(): void {
        this.modalStrikeTimers.forEach((timer) => clearTimeout(timer));
        this.modalStrikeTimers.clear();
        this.releaseHoldNotesOnly();
        this.emitTelemetry();
    }

    /**
     * Explicit PANIC: releases all tracked notes and transmits CC 123 (All Notes Off)
     * plus CC 120 (All Sound Off) on the selected MIDI channel.
     */
    public panic(): void {
        this.releaseAllNotes();
        if (this.activeOutput && this.settings.enabled) {
            const ch = this.settings.channel;
            this.rawSend(encodeCc(ch, 123, 0), `CH${ch} ALL NOTES OFF`);
            this.rawSend(encodeCc(ch, 120, 0), `CH${ch} PANIC`);
            this.rawSend(encodePitchBend(ch, 8192), `CH${ch} PANIC`);
        }
        this.emitTelemetry();
    }

    private clearTrackedStateWithoutSend(): void {
        this.modalStrikeTimers.forEach((timer) => clearTimeout(timer));
        this.modalStrikeTimers.clear();
        this.activeHoldNotes.clear();
        this.currentAnchorNote = null;
    }

    private emitTelemetry(): void {
        this.callbacks.onTelemetry?.({
            status: this.status,
            statusMessage: this.statusMessage,
            ports: this.ports,
            lastMessage: this.lastMessage,
            messagesPerSec: this.messagesPerSec,
            activitySeq: this.activitySeq,
        });
    }
}
