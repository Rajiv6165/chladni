import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    clampMidiByte,
    clampMidiChannel1Based,
    clampPitchBend14Bit,
    sanitizeCcNumber,
    snapMidiToScale,
    mapContinuousPitch,
    mapSpeedToVelocity,
    mapNormToCcValue,
    encodeNoteOn,
    encodeNoteOff,
    encodeCc,
    encodePitchBend,
    validateMidiSettings,
    MidiStreamFilter,
} from './midiMapping';
import { MidiController } from './MidiController';

class MockMIDIOutput {
    id: string;
    name: string;
    manufacturer = 'Test Synth Co';
    sent: number[][] = [];
    shouldThrow = false;

    constructor(id: string, name: string) {
        this.id = id;
        this.name = name;
    }

    send(data: number[]) {
        if (this.shouldThrow) {
            throw new Error('Device disconnected during send');
        }
        this.sent.push(Array.from(data));
    }
}

class MemoryStorage implements Storage {
    private store = new Map<string, string>();
    get length() { return this.store.size; }
    clear() { this.store.clear(); }
    getItem(k: string) { return this.store.get(k) ?? null; }
    key(i: number) { return Array.from(this.store.keys())[i] ?? null; }
    removeItem(k: string) { this.store.delete(k); }
    setItem(k: string, v: string) { this.store.set(k, String(v)); }
}

describe('MIDI Mapping Math & Byte Validation', () => {
    it('clamps MIDI bytes, channels, CCs, and 14-bit pitch bend safely', () => {
        expect(clampMidiByte(999, 0, 127)).toBe(127);
        expect(clampMidiByte(-10, 0, 127)).toBe(0);
        expect(clampMidiByte(NaN, 0, 127, 60)).toBe(60);

        expect(clampMidiChannel1Based(0)).toBe(1);
        expect(clampMidiChannel1Based(99)).toBe(16);

        // Reserved Channel Mode Messages 120..127 must be excluded for user CCs
        expect(sanitizeCcNumber(123, 74)).toBe(119);
        expect(sanitizeCcNumber(-5, 74)).toBe(0);

        expect(clampPitchBend14Bit(-100)).toBe(0);
        expect(clampPitchBend14Bit(99999)).toBe(16383);

        // Note-on velocity is strictly 1..127 (never 0)
        expect(mapSpeedToVelocity(0)).toBe(1);
        expect(mapSpeedToVelocity(-5)).toBe(1);
        expect(mapSpeedToVelocity(1.5)).toBe(127);
        expect(encodeNoteOn(2, 60, 0)).toEqual([0x91, 60, 1]);
        expect(encodeNoteOff(2, 60)).toEqual([0x81, 60, 0]);
        expect(encodeCc(1, 74, 200)).toEqual([0xb0, 74, 127]);

        // Pitch bend center 8192 encodes as [0xE0 | ch, 0x00, 0x40]
        expect(encodePitchBend(1, 8192)).toEqual([0xe0, 0, 64]);
        expect(mapNormToCcValue(0.5)).toBe(64);
    });

    it('snaps pitches cleanly across major, minor, pentatonic, and chromatic scales', () => {
        // C major: 61 (C#) snaps to 60 (C) or 62 (D)
        const cMaj = snapMidiToScale(61.2, 'major', 0);
        expect([60, 62]).toContain(cMaj);
        expect(snapMidiToScale(61.9, 'major', 0)).toBe(62);

        // C minor: 64 (E natural) snaps to 63 (Eb)
        expect(snapMidiToScale(63.6, 'minor', 0)).toBe(63);

        // D pentatonic (root 2): allowed pitch classes mod 12 are 2,4,6,9,11 -> 65 (F) snaps to 66 (F#) or 64 (E)
        const dPent = snapMidiToScale(65.7, 'pentatonic', 2);
        expect(dPent).toBe(66);

        // Chromatic preserves exact nearest semitone
        expect(snapMidiToScale(61.1, 'chromatic', 0)).toBe(61);
    });

    it('maps continuous float pitch to anchor note + 14-bit pitch bend and re-anchors outside bend range', () => {
        const atCenter = mapContinuousPitch(60.0, 60, 2);
        expect(atCenter).toEqual({ note: 60, bend14Bit: 8192 });

        // +1 semitone out of +/-2 range -> +0.5 -> ~12288
        const halfUp = mapContinuousPitch(61.0, 60, 2);
        expect(halfUp.note).toBe(60);
        expect(halfUp.bend14Bit).toBeGreaterThan(12200);
        expect(halfUp.bend14Bit).toBeLessThan(12350);

        // Moving +3 semitones exceeds ±2 st bend range -> cleanly re-anchors to 63
        const beyondRange = mapContinuousPitch(63.2, 60, 2);
        expect(beyondRange.note).toBe(63);
        expect(beyondRange.bend14Bit).toBeGreaterThan(8192);
    });

    it('throttles CC stream via rate limit and deadband without blocking boundary extremes', () => {
        const filter = new MidiStreamFilter();
        expect(filter.shouldSend('cutoff', 50, 1000, 40, 2)).toBe(true);
        // Deadband (< 2) rejected even after sufficient interval
        expect(filter.shouldSend('cutoff', 51, 1100, 40, 2)).toBe(false);
        // Rate-limit (within 25ms @ 40Hz) rejected even with large jump
        expect(filter.shouldSend('cutoff', 90, 1010, 40, 2)).toBe(false);
        // Valid jump after interval allowed
        expect(filter.shouldSend('cutoff', 90, 1040, 40, 2)).toBe(true);
        // Extreme value 0 allowed cleanly despite delta = 1 from 1
        expect(filter.shouldSend('rev', 1, 2000, 40, 2)).toBe(true);
        expect(filter.shouldSend('rev', 0, 2050, 40, 2, 0, 127)).toBe(true);
    });

    it('validates persisted MIDI settings and never auto-enables on startup', () => {
        const validated = validateMidiSettings({
            enabled: true,
            channel: 20,
            cutoffCc: 125,
            scale: 'bogus',
            bendRangeSemitones: 99,
            muteLocalAudio: true,
        });
        expect(validated.enabled).toBe(false);
        expect(validated.channel).toBe(16);
        expect(validated.cutoffCc).toBe(119);
        expect(validated.scale).toBe('pentatonic');
        expect(validated.bendRangeSemitones).toBe(24);
        expect(validated.muteLocalAudio).toBe(true);
    });
});

describe('MidiController Lifecycle, Permissions & Stuck-Note Prevention', () => {
    const mockStorage = new MemoryStorage();

    beforeEach(() => {
        vi.useFakeTimers();
        mockStorage.clear();
        vi.stubGlobal('localStorage', mockStorage);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    function installMockMidi(ports: MockMIDIOutput[], rejectPermission = false) {
        const outputMap = new Map<string, MockMIDIOutput>();
        ports.forEach((p) => outputMap.set(p.id, p));
        const mockAccess: any = {
            outputs: outputMap,
            inputs: new Map(),
            sysexEnabled: false,
            onstatechange: null,
        };
        const reqSpy = vi.fn(async (opts?: any) => {
            expect(opts?.sysex).toBe(false);
            if (rejectPermission) {
                const err = new Error('Permission denied');
                err.name = 'NotAllowedError';
                throw err;
            }
            return mockAccess;
        });
        vi.stubGlobal('navigator', { requestMIDIAccess: reqSpy });
        return { mockAccess, outputMap, reqSpy };
    }

    it('reports unsupported cleanly when navigator.requestMIDIAccess is missing', async () => {
        vi.stubGlobal('navigator', {});
        const ctrl = new MidiController();
        expect(ctrl.status).toBe('unsupported');
        expect(ctrl.statusMessage).toContain('MIDI is not supported');
        const ok = await ctrl.enable();
        expect(ok).toBe(false);
    });

    it('requests access only on enable(), handles denial and no-devices states', async () => {
        const { reqSpy } = installMockMidi([], true);
        const ctrl = new MidiController();
        expect(reqSpy).not.toHaveBeenCalled();

        const denied = await ctrl.enable();
        expect(denied).toBe(false);
        expect(ctrl.status).toBe('denied');
        expect(reqSpy).toHaveBeenCalledTimes(1);

        // Now grant access with 0 devices
        installMockMidi([], false);
        const grantedEmpty = await ctrl.enable();
        expect(grantedEmpty).toBe(true);
        expect(ctrl.status).toBe('no-devices');
    });

    it('prevents stuck notes across gate release, scale step, plate/engine switch, port change, disconnect, tab hide, and PANIC', async () => {
        const portA = new MockMIDIOutput('out-a', 'Hardware Synth A');
        const portB = new MockMIDIOutput('out-b', 'DAW Virtual Port');
        const { mockAccess, outputMap } = installMockMidi([portA, portB]);

        const ctrl = new MidiController();
        await ctrl.enable();
        expect(ctrl.status).toBe('ready');

        // 1. Subtractive gate noteOn & noteOff
        ctrl.noteOn(60.0, 0.7);
        ctrl.noteOff();
        expect(portA.sent).toContainEqual([0x90, 60, expect.any(Number)]);
        expect(portA.sent).toContainEqual([0x80, 60, 0]);

        // 2. Scale hold step: hold C4 then move to D4 -> must emit matching Note-Off for C4
        ctrl.updateSettings({ quantizeMode: 'scale', scale: 'major', rootNote: 0, channel: 1 });
        ctrl.noteOn(60.1, 0.8);
        ctrl.updateHoldPitch(62.2);
        expect(portA.sent).toContainEqual([0x90, 62, expect.any(Number)]);
        expect(portA.sent).toContainEqual([0x80, 60, 0]);

        // 3. Engine / plate switch & tab-hide trigger releaseAllNotes()
        ctrl.releaseAllNotes();
        expect(portA.sent).toContainEqual([0x80, 62, 0]);

        // 4. Switching output port releases held D4 on Port A BEFORE switching to Port B
        ctrl.noteOn(62.0, 0.8);
        ctrl.selectPort('out-b');
        expect(portA.sent).toContainEqual([0x80, 62, 0]);
        expect(ctrl.settings.portId).toBe('out-b');

        // 5. Modal strike schedules note-off after configured duration, cancelled cleanly on PANIC
        ctrl.sendModalStrike(64.0, 0.5, 0.9);
        expect(portB.sent).toContainEqual([0xb0, 10, 64]); // Strike X CC 10
        expect(portB.sent.some((m) => m[0] === 0x90 && m[1] === 64 && m[2] > 0)).toBe(true);

        // Test timer auto-release first
        vi.advanceTimersByTime(250);
        expect(portB.sent).toContainEqual([0x80, 64, 0]);

        // 6. Test explicit PANIC sends Note-Off + CC 123 (All Notes Off) + CC 120 (All Sound Off)
        ctrl.noteOn(67.0, 0.9);
        ctrl.panic();
        expect(portB.sent).toContainEqual([0x80, 67, 0]);
        expect(portB.sent).toContainEqual([0xb0, 123, 0]);
        expect(portB.sent).toContainEqual([0xb0, 120, 0]);

        // 7. Simulate port throwing on disconnect + runtime statechange
        portB.shouldThrow = true;
        ctrl.noteOn(69.0, 0.5); // Should not throw
        outputMap.delete('out-b');
        mockAccess.onstatechange?.();
        expect(ctrl.settings.portId).toBe('out-a'); // Falls back cleanly to remaining port A

        ctrl.disable();
    });

    it('restores persisted MIDI settings gracefully when saved port is no longer present', async () => {
        const portA = new MockMIDIOutput('out-a', 'Hardware Synth A');
        const portB = new MockMIDIOutput('out-b', 'loopMIDI Port');
        installMockMidi([portA, portB]);

        const ctrl1 = new MidiController();
        await ctrl1.enable();
        ctrl1.selectPort('out-b');
        ctrl1.updateSettings({ channel: 5, scale: 'minor', cutoffCc: 71 });
        ctrl1.disable();

        // Next session without 'loopMIDI Port' -> restores channel/scale/CC and falls back to Port A
        installMockMidi([portA]);
        const ctrl2 = new MidiController();
        await ctrl2.enable();
        expect(ctrl2.settings.channel).toBe(5);
        expect(ctrl2.settings.scale).toBe('minor');
        expect(ctrl2.settings.cutoffCc).toBe(71);
        expect(ctrl2.settings.portId).toBe('out-a');
        ctrl2.disable();
    });
});
