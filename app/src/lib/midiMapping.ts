export type MidiQuantizeMode = 'continuous' | 'scale';
export type MidiScaleName = 'major' | 'minor' | 'pentatonic' | 'chromatic';

export const SCALES: Record<MidiScaleName, number[]> = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pentatonic: [0, 2, 4, 7, 9],
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export interface MidiSettings {
    enabled: boolean;
    portId: string;
    portName: string;
    channel: number;              // 1..16
    quantizeMode: MidiQuantizeMode;
    scale: MidiScaleName;
    rootNote: number;             // 0..11 (C..B)
    bendRangeSemitones: number;   // 1..24 (default ±2)
    cutoffCc: number;             // 0..119 (default 74)
    reverbCc: number;             // 0..119 (default 91)
    strikeXCc: number;            // 0..119 (default 10)
    modalNoteDurationMs: number;  // 40..2000 (default 180)
    ccRateLimitHz: number;        // 10..60 (default 45)
    muteLocalAudio: boolean;      // default false
}

export const DEFAULT_MIDI_SETTINGS: MidiSettings = {
    enabled: false,
    portId: '',
    portName: '',
    channel: 1,
    quantizeMode: 'continuous',
    scale: 'pentatonic',
    rootNote: 0,
    bendRangeSemitones: 2,
    cutoffCc: 74,
    reverbCc: 91,
    strikeXCc: 10,
    modalNoteDurationMs: 180,
    ccRateLimitHz: 45,
    muteLocalAudio: false,
};

export function clampMidiByte(val: unknown, min = 0, max = 127, fallback = 0): number {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.round(num)));
}

export function clampMidiChannel1Based(val: unknown): number {
    return clampMidiByte(val, 1, 16, 1);
}

export function clampPitchBend14Bit(val: unknown): number {
    const num = Number(val);
    if (!Number.isFinite(num)) return 8192;
    return Math.max(0, Math.min(16383, Math.round(num)));
}

/**
 * Sanitizes CC number to [0, 119], keeping 120..127 reserved for Channel Mode Messages
 * such as All Sound Off (120) and All Notes Off (123).
 */
export function sanitizeCcNumber(val: unknown, fallback = 74): number {
    return clampMidiByte(val, 0, 119, fallback);
}

export function formatMidiNoteName(noteNumber: number): string {
    const n = clampMidiByte(noteNumber, 0, 127, 60);
    const octave = Math.floor(n / 12) - 1;
    return `${NOTE_NAMES[n % 12]}${octave}`;
}

export function validateMidiSettings(raw: unknown): MidiSettings {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ...DEFAULT_MIDI_SETTINGS };
    }
    const obj = raw as Record<string, unknown>;
    const validModes: MidiQuantizeMode[] = ['continuous', 'scale'];
    const validScales: MidiScaleName[] = ['major', 'minor', 'pentatonic', 'chromatic'];

    return {
        enabled: false, // Never auto-request Web MIDI on page load
        portId: typeof obj.portId === 'string' ? obj.portId.slice(0, 128) : '',
        portName: typeof obj.portName === 'string' ? obj.portName.slice(0, 128) : '',
        channel: clampMidiChannel1Based(obj.channel),
        quantizeMode: validModes.includes(obj.quantizeMode as MidiQuantizeMode)
            ? (obj.quantizeMode as MidiQuantizeMode)
            : 'continuous',
        scale: validScales.includes(obj.scale as MidiScaleName)
            ? (obj.scale as MidiScaleName)
            : 'pentatonic',
        rootNote: clampMidiByte(obj.rootNote, 0, 11, 0),
        bendRangeSemitones: clampMidiByte(obj.bendRangeSemitones, 1, 24, 2),
        cutoffCc: sanitizeCcNumber(obj.cutoffCc, 74),
        reverbCc: sanitizeCcNumber(obj.reverbCc, 91),
        strikeXCc: sanitizeCcNumber(obj.strikeXCc, 10),
        modalNoteDurationMs: clampMidiByte(obj.modalNoteDurationMs, 40, 2000, 180),
        ccRateLimitHz: clampMidiByte(obj.ccRateLimitHz, 10, 60, 45),
        muteLocalAudio: Boolean(obj.muteLocalAudio),
    };
}

/**
 * Snaps a floating MIDI pitch to the nearest note in the chosen scale & root pitch class.
 */
export function snapMidiToScale(
    floatMidi: number,
    scaleName: MidiScaleName,
    rootPc: number
): number {
    if (!Number.isFinite(floatMidi)) return 60;
    const intervals = SCALES[scaleName] ?? SCALES.chromatic;
    const root = clampMidiByte(rootPc, 0, 11, 0);
    const center = clampMidiByte(Math.round(floatMidi), 0, 127, 60);

    let bestNote = center;
    let bestDist = Infinity;

    const minCand = Math.max(0, center - 12);
    const maxCand = Math.min(127, center + 12);
    for (let note = minCand; note <= maxCand; note++) {
        const pc = ((note - root) % 12 + 12) % 12;
        if (intervals.includes(pc)) {
            const dist = Math.abs(note - floatMidi);
            if (dist < bestDist) {
                bestDist = dist;
                bestNote = note;
            }
        }
    }
    return clampMidiByte(bestNote, 0, 127, 60);
}

/**
 * Converts continuous floating pitch and an active anchor note into { note, bend14Bit }.
 * If within +/- bendRangeSemitones of anchorNote, keeps anchorNote stable and bends smoothly.
 * Otherwise re-anchors to the nearest integer MIDI note with fractional residual bend.
 */
export function mapContinuousPitch(
    floatMidi: number,
    anchorNote: number | null,
    bendRangeSemitones = 2
): { note: number; bend14Bit: number } {
    if (!Number.isFinite(floatMidi)) {
        return { note: anchorNote ?? 60, bend14Bit: 8192 };
    }
    const clampedPitch = Math.max(0, Math.min(127, floatMidi));
    const range = Math.max(1, Math.min(24, bendRangeSemitones));

    let targetNote = anchorNote !== null ? clampMidiByte(anchorNote, 0, 127, 60) : Math.round(clampedPitch);
    let delta = clampedPitch - targetNote;

    if (Math.abs(delta) > range) {
        targetNote = clampMidiByte(Math.round(clampedPitch), 0, 127, 60);
        delta = clampedPitch - targetNote;
    }

    const normalized = Math.max(-1, Math.min(1, delta / range));
    const bend14Bit = clampPitchBend14Bit(Math.round(8192 + normalized * 8191));
    return { note: targetNote, bend14Bit };
}

/**
 * Maps normalized speed [0..1] to MIDI velocity [1..127].
 * Never returns 0 so MIDI Note-On is never misinterpreted as Note-Off.
 */
export function mapSpeedToVelocity(speedNorm: number): number {
    const num = Number(speedNorm);
    if (!Number.isFinite(num)) return 96;
    const clamped = Math.max(0, Math.min(1, num));
    return clampMidiByte(Math.round(1 + clamped * 126), 1, 127, 96);
}

export function mapNormToCcValue(normVal: number): number {
    const num = Number(normVal);
    if (!Number.isFinite(num)) return 0;
    const clamped = Math.max(0, Math.min(1, num));
    return clampMidiByte(Math.round(clamped * 127), 0, 127, 0);
}

export function encodeNoteOn(channel1Based: number, note: number, velocity: number): [number, number, number] {
    const ch0 = clampMidiChannel1Based(channel1Based) - 1;
    const n = clampMidiByte(note, 0, 127, 60);
    const v = clampMidiByte(velocity, 1, 127, 96);
    return [0x90 | ch0, n, v];
}

export function encodeNoteOff(channel1Based: number, note: number): [number, number, number] {
    const ch0 = clampMidiChannel1Based(channel1Based) - 1;
    const n = clampMidiByte(note, 0, 127, 60);
    return [0x80 | ch0, n, 0];
}

export function encodeCc(channel1Based: number, ccNumber: number, value: number): [number, number, number] {
    const ch0 = clampMidiChannel1Based(channel1Based) - 1;
    const cc = clampMidiByte(ccNumber, 0, 127, 74);
    const val = clampMidiByte(value, 0, 127, 0);
    return [0xb0 | ch0, cc, val];
}

export function encodePitchBend(channel1Based: number, bend14Bit: number): [number, number, number] {
    const ch0 = clampMidiChannel1Based(channel1Based) - 1;
    const clamped = clampPitchBend14Bit(bend14Bit);
    const lsb = clamped & 0x7f;
    const msb = (clamped >> 7) & 0x7f;
    return [0xe0 | ch0, lsb, msb];
}

/**
 * Throttles outgoing CC and Pitch Bend messages with both a minimum interval (rate limit)
 * and a deadband filter so USB / BLE MIDI links are never flooded.
 */
export class MidiStreamFilter {
    private lastValues = new Map<string, number>();
    private lastSentTimes = new Map<string, number>();

    shouldSend(
        key: string,
        value: number,
        nowMs: number,
        rateLimitHz = 45,
        deadband = 2,
        minExtreme = 0,
        maxExtreme = 127
    ): boolean {
        const prevVal = this.lastValues.get(key);
        const prevTime = this.lastSentTimes.get(key) ?? -Infinity;
        const minIntervalMs = 1000 / Math.max(10, Math.min(60, rateLimitHz));

        if (prevVal === value) return false;

        // Allow boundary extremes immediately once interval allows, otherwise require deadband
        const hitExtreme =
            (value === minExtreme || value === maxExtreme) && prevVal !== value;
        if (prevVal !== undefined && !hitExtreme && Math.abs(value - prevVal) < deadband) {
            return false;
        }

        if (nowMs - prevTime < minIntervalMs) {
            return false;
        }

        this.lastValues.set(key, value);
        this.lastSentTimes.set(key, nowMs);
        return true;
    }

    reset(): void {
        this.lastValues.clear();
        this.lastSentTimes.clear();
    }
}
