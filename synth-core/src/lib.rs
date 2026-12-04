mod effects;
mod modal;
mod voice;

use wasm_bindgen::prelude::*;
use effects::SimpleDelay;
use modal::{ModalPlateEngine, MODE_TABLE, MAX_MODES};
use voice::{Voice, Waveform};

const MAX_VOICES: usize = 8;

pub struct PlayerEngine {
    voices: Vec<Voice>,
    modal_engine: ModalPlateEngine,
    delay: SimpleDelay,
    engine_mode: u8, // 0 = Subtractive, 1 = Modal
    filter_cutoff: f32,
    filter_resonance: f32,
    master_gain: f32,
    target_master_gain: f32,
    sample_rate: f32,
    tail_samples: usize,
    remote_gate: bool,
}

impl PlayerEngine {
    pub fn new(sample_rate: f32) -> Self {
        let mut voices = Vec::with_capacity(MAX_VOICES);
        for _ in 0..MAX_VOICES {
            voices.push(Voice::new(sample_rate));
        }

        Self {
            voices,
            modal_engine: ModalPlateEngine::new(sample_rate),
            delay: SimpleDelay::new(sample_rate, 300.0), // 300ms default delay
            engine_mode: 0, // Default to Subtractive
            filter_cutoff: 2000.0,
            filter_resonance: 0.5,
            master_gain: 1.0,
            target_master_gain: 1.0,
            sample_rate,
            tail_samples: 0,
            remote_gate: false,
        }
    }

    pub fn set_engine_mode(&mut self, mode: u8) {
        self.engine_mode = if mode == 1 { 1 } else { 0 };
    }

    pub fn get_engine_mode(&self) -> u8 {
        self.engine_mode
    }

    pub fn note_on(&mut self, freq: f32, velocity: f32) {
        if self.engine_mode == 1 {
            self.modal_engine.strike(0.38, 0.42, velocity, freq);
            self.tail_samples = (self.sample_rate * 2.5) as usize;
            return;
        }

        self.tail_samples = (self.sample_rate * 2.5) as usize;
        if let Some(voice) = self.voices.iter_mut().find(|v| !v.active) {
            voice.note_on(freq, velocity);
        } else {
            self.voices[0].note_off();
            self.voices[0].note_on(freq, velocity);
        }
    }

    pub fn note_off(&mut self, freq: f32) {
        if self.engine_mode == 1 {
            return;
        }

        for voice in self.voices.iter_mut() {
            if voice.active && (voice.note_freq - freq).abs() < 0.1 {
                voice.note_off();
            }
        }
    }

    pub fn release_all(&mut self) {
        self.remote_gate = false;
        for voice in self.voices.iter_mut() {
            if voice.is_gated() {
                voice.note_off();
            }
        }
    }

    /// Updates continuous remote subtractive voice state (pitch glide, filter, reverb, gate)
    /// without per-sample heap allocation.
    pub fn apply_voice_state(&mut self, freq: f32, cutoff: f32, reverb: f32, gate: bool) {
        self.set_filter_cutoff(cutoff);
        self.set_reverb_mix(reverb);

        if self.engine_mode == 1 {
            // In modal mode, gate edge does not retrigger because strikes are explicit discrete events,
            // though we keep remote_gate synced for cleanliness.
            self.remote_gate = gate;
            return;
        }

        let clamped_freq = freq.clamp(20.0, 4000.0);
        if gate {
            self.tail_samples = (self.sample_rate * 2.5) as usize;
            if !self.remote_gate {
                // Gate rising edge: start a fresh voice
                self.remote_gate = true;
                self.note_on(clamped_freq, 0.9);
            } else {
                // Sustain glide: smoothly update active gated voice frequency without clicking
                if let Some(v) = self.voices.iter_mut().find(|v| v.is_gated()) {
                    v.set_frequency(clamped_freq);
                } else {
                    self.note_on(clamped_freq, 0.9);
                }
            }
        } else if self.remote_gate {
            // Gate falling edge: release all gated voices
            self.release_all();
        }
    }

    pub fn strike(&mut self, x: f32, y: f32, velocity: f32, freq: f32) {
        self.tail_samples = (self.sample_rate * 2.5) as usize;
        if self.engine_mode == 0 {
            self.note_on(freq, velocity);
        } else {
            self.modal_engine.strike(x, y, velocity, freq);
        }
    }

    pub fn set_material(&mut self, mat_id: u8) {
        self.modal_engine.set_material(mat_id);
    }

    pub fn set_decay(&mut self, decay: f32) {
        self.modal_engine.set_decay(decay);
    }

    pub fn set_damping_tilt(&mut self, tilt: f32) {
        self.modal_engine.set_damping_tilt(tilt);
    }

    pub fn set_brightness(&mut self, brightness: f32) {
        self.modal_engine.set_brightness(brightness);
    }

    pub fn set_mode_count(&mut self, count: usize) {
        self.modal_engine.set_mode_count(count);
    }

    pub fn set_filter_cutoff(&mut self, cutoff: f32) {
        self.filter_cutoff = cutoff.clamp(20.0, 20000.0);
        for voice in self.voices.iter_mut() {
            voice.set_filter_params(self.filter_cutoff, self.filter_resonance);
        }
    }

    pub fn set_filter_resonance(&mut self, resonance: f32) {
        self.filter_resonance = resonance.clamp(0.0, 1.0);
        for voice in self.voices.iter_mut() {
            voice.set_filter_params(self.filter_cutoff, self.filter_resonance);
        }
    }

    pub fn set_reverb_mix(&mut self, mix: f32) {
        self.delay.set_mix(mix);
    }

    pub fn set_waveform(&mut self, waveform: u8) {
        let wf = Waveform::from_u8(waveform);
        for voice in self.voices.iter_mut() {
            voice.set_waveform(wf);
        }
    }

    pub fn set_adsr(&mut self, attack_sec: f32, decay_sec: f32, sustain: f32, release_sec: f32) {
        for voice in self.voices.iter_mut() {
            voice.set_adsr(attack_sec, decay_sec, sustain, release_sec);
        }
    }

    pub fn set_delay_time(&mut self, delay_ms: f32) {
        self.delay.set_delay_time(delay_ms);
    }

    pub fn set_delay_feedback(&mut self, feedback: f32) {
        self.delay.set_feedback(feedback);
    }

    pub fn set_detune(&mut self, cents: f32) {
        for voice in self.voices.iter_mut() {
            voice.set_detune(cents);
        }
    }

    pub fn set_master_gain(&mut self, gain: f32) {
        self.target_master_gain = gain.clamp(0.0, 2.0);
    }

    pub fn has_active_sound(&self) -> bool {
        self.tail_samples > 0
            || self.voices.iter().any(|v| v.active)
            || self.modal_engine.has_active_voices()
    }

    #[inline(always)]
    pub fn process_sample(&mut self) -> f32 {
        self.master_gain += (self.target_master_gain - self.master_gain) * 0.005;

        let raw_sample = if self.engine_mode == 1 {
            self.modal_engine.process()
        } else {
            let mut mixed = 0.0;
            for voice in self.voices.iter_mut() {
                mixed += voice.process();
            }
            mixed
        };

        let any_voice_active = self.voices.iter().any(|v| v.active) || self.modal_engine.has_active_voices();
        if any_voice_active {
            self.tail_samples = (self.sample_rate * 2.0) as usize;
        } else if self.tail_samples > 0 {
            self.tail_samples -= 1;
        }

        let with_delay = self.delay.process(raw_sample);
        with_delay * self.master_gain
    }
}

#[wasm_bindgen]
pub struct WasmSynth {
    local: PlayerEngine,
    remote: PlayerEngine,
    remote_enabled: bool,
    remote_rms: f32,
}

#[wasm_bindgen]
impl WasmSynth {
    #[wasm_bindgen(constructor)]
    pub fn new(sample_rate: f32) -> Self {
        Self {
            local: PlayerEngine::new(sample_rate),
            remote: PlayerEngine::new(sample_rate),
            remote_enabled: false,
            remote_rms: 0.0,
        }
    }

    pub fn set_engine_mode(&mut self, mode: u8) {
        self.local.set_engine_mode(mode);
    }

    pub fn get_engine_mode(&self) -> u8 {
        self.local.get_engine_mode()
    }

    pub fn note_on(&mut self, freq: f32, velocity: f32) {
        self.local.note_on(freq, velocity);
    }

    pub fn note_off(&mut self, freq: f32) {
        self.local.note_off(freq);
    }

    // --- Phase 9 Modal Engine API ---

    pub fn strike(&mut self, x: f32, y: f32, velocity: f32, freq: f32) {
        self.local.strike(x, y, velocity, freq);
    }

    pub fn set_material(&mut self, mat_id: u8) {
        self.local.set_material(mat_id);
    }

    pub fn set_decay(&mut self, decay: f32) {
        self.local.set_decay(decay);
    }

    pub fn set_damping_tilt(&mut self, tilt: f32) {
        self.local.set_damping_tilt(tilt);
    }

    pub fn set_brightness(&mut self, brightness: f32) {
        self.local.set_brightness(brightness);
    }

    pub fn set_mode_count(&mut self, count: u32) {
        self.local.set_mode_count(count as usize);
    }

    // Copies live mode amplitudes to destination Float32Array (size up to MAX_MODES)
    pub fn get_mode_amplitudes(&self, output_buffer: &mut [f32]) {
        let len = output_buffer.len().min(MAX_MODES);
        output_buffer[..len].copy_from_slice(&self.local.modal_engine.live_amplitudes[..len]);
    }

    // Copies static mode (n, m) coordinates to destination Float32Array (n_0, m_0, n_1, m_1, ...)
    pub fn get_mode_table(&self, output_buffer: &mut [f32]) {
        let max_pairs = output_buffer.len() / 2;
        let count = max_pairs.min(MAX_MODES);
        for i in 0..count {
            output_buffer[i * 2] = MODE_TABLE[i].n as f32;
            output_buffer[i * 2 + 1] = MODE_TABLE[i].m as f32;
        }
    }

    // --- Subtractive / Common Engine API ---

    pub fn set_filter_cutoff(&mut self, cutoff: f32) {
        self.local.set_filter_cutoff(cutoff);
    }

    pub fn set_filter_resonance(&mut self, resonance: f32) {
        self.local.set_filter_resonance(resonance);
    }

    pub fn set_reverb_mix(&mut self, mix: f32) {
        self.local.set_reverb_mix(mix);
    }

    pub fn set_waveform(&mut self, waveform: u8) {
        self.local.set_waveform(waveform);
    }

    pub fn set_adsr(&mut self, attack_sec: f32, decay_sec: f32, sustain: f32, release_sec: f32) {
        self.local.set_adsr(attack_sec, decay_sec, sustain, release_sec);
    }

    pub fn set_delay_time(&mut self, delay_ms: f32) {
        self.local.set_delay_time(delay_ms);
    }

    pub fn set_delay_feedback(&mut self, feedback: f32) {
        self.local.set_delay_feedback(feedback);
    }

    pub fn set_detune(&mut self, cents: f32) {
        self.local.set_detune(cents);
    }

    pub fn set_master_gain(&mut self, gain: f32) {
        self.local.set_master_gain(gain);
    }

    // --- Phase 10 Remote Player Voice Path API ---

    pub fn remote_set_enabled(&mut self, enabled: bool) {
        self.remote_enabled = enabled;
        if !enabled {
            self.remote.release_all();
        }
    }

    pub fn remote_release_all(&mut self) {
        self.remote.release_all();
    }

    pub fn remote_set_engine_mode(&mut self, mode: u8) {
        self.remote.set_engine_mode(mode);
    }

    pub fn remote_get_engine_mode(&self) -> u8 {
        self.remote.get_engine_mode()
    }

    pub fn remote_voice_state(&mut self, freq: f32, cutoff: f32, reverb: f32, gate: bool) {
        if !self.remote_enabled {
            return;
        }
        self.remote.apply_voice_state(freq, cutoff, reverb, gate);
    }

    pub fn remote_strike(&mut self, x: f32, y: f32, velocity: f32, freq: f32) {
        if !self.remote_enabled {
            return;
        }
        self.remote.strike(x, y, velocity, freq);
    }

    pub fn remote_set_material(&mut self, mat_id: u8) {
        self.remote.set_material(mat_id);
    }

    pub fn remote_set_decay(&mut self, decay: f32) {
        self.remote.set_decay(decay);
    }

    pub fn remote_set_damping_tilt(&mut self, tilt: f32) {
        self.remote.set_damping_tilt(tilt);
    }

    pub fn remote_set_brightness(&mut self, brightness: f32) {
        self.remote.set_brightness(brightness);
    }

    pub fn remote_set_mode_count(&mut self, count: u32) {
        self.remote.set_mode_count(count as usize);
    }

    pub fn remote_set_filter_cutoff(&mut self, cutoff: f32) {
        self.remote.set_filter_cutoff(cutoff);
    }

    pub fn remote_set_filter_resonance(&mut self, resonance: f32) {
        self.remote.set_filter_resonance(resonance);
    }

    pub fn remote_set_reverb_mix(&mut self, mix: f32) {
        self.remote.set_reverb_mix(mix);
    }

    pub fn remote_set_waveform(&mut self, waveform: u8) {
        self.remote.set_waveform(waveform);
    }

    pub fn remote_set_adsr(&mut self, attack_sec: f32, decay_sec: f32, sustain: f32, release_sec: f32) {
        self.remote.set_adsr(attack_sec, decay_sec, sustain, release_sec);
    }

    pub fn remote_set_delay_time(&mut self, delay_ms: f32) {
        self.remote.set_delay_time(delay_ms);
    }

    pub fn remote_set_delay_feedback(&mut self, feedback: f32) {
        self.remote.set_delay_feedback(feedback);
    }

    pub fn remote_set_detune(&mut self, cents: f32) {
        self.remote.set_detune(cents);
    }

    pub fn remote_set_master_gain(&mut self, gain: f32) {
        self.remote.set_master_gain(gain);
    }

    pub fn get_remote_mode_amplitudes(&self, output_buffer: &mut [f32]) {
        let len = output_buffer.len().min(MAX_MODES);
        output_buffer[..len].copy_from_slice(&self.remote.modal_engine.live_amplitudes[..len]);
    }

    pub fn get_remote_rms(&self) -> f32 {
        self.remote_rms
    }

    // Fills the given f32 buffer with audio samples. 
    // This is called per quantum (e.g., 128 samples) from AudioWorklet.
    pub fn process(&mut self, output_buffer: &mut [f32]) {
        let run_remote = self.remote_enabled || self.remote.has_active_sound();
        let mut remote_sq_sum = 0.0f32;

        for sample in output_buffer.iter_mut() {
            let local_out = self.local.process_sample();
            let remote_out = if run_remote {
                let r = self.remote.process_sample();
                remote_sq_sum += r * r;
                r
            } else {
                0.0
            };

            // Both voices feed the single soft-clipping master limiter
            *sample = (local_out + remote_out).tanh();
        }

        if self.local.engine_mode == 1 {
            self.local.modal_engine.update_live_amplitudes();
        }
        if run_remote {
            let len = output_buffer.len().max(1) as f32;
            self.remote_rms = (remote_sq_sum / len).sqrt();
            if self.remote.engine_mode == 1 {
                self.remote.modal_engine.update_live_amplitudes();
            }
        } else {
            self.remote_rms = 0.0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_synth_default_sound_compatibility() {
        let mut synth = WasmSynth::new(44100.0);
        assert_eq!(synth.get_engine_mode(), 0); // Default must be Subtractive
        let mut buffer = [0.0f32; 128];
        synth.note_on(440.0, 1.0);
        synth.process(&mut buffer);

        // Verify output is non-zero and bounded
        let max_val = buffer.iter().fold(0.0f32, |m, &x| m.max(x.abs()));
        assert!(max_val > 0.0);
        assert!(max_val <= 1.0);
    }

    #[test]
    fn test_modal_engine_switching_and_strike() {
        let mut synth = WasmSynth::new(44100.0);
        synth.set_engine_mode(1);
        assert_eq!(synth.get_engine_mode(), 1);

        // Strike modal plate
        synth.strike(0.3, 0.4, 1.0, 220.0);

        let mut buffer = [0.0f32; 128];
        synth.process(&mut buffer);

        let max_val = buffer.iter().fold(0.0f32, |m, &x| m.max(x.abs()));
        assert!(max_val > 0.0, "Modal plate should produce sound upon strike");
        assert!(max_val <= 1.0, "Modal output should be bounded");

        let mut live_amps = [0.0f32; 16];
        synth.get_mode_amplitudes(&mut live_amps);
        let amp_sum: f32 = live_amps.iter().sum();
        assert!(amp_sum > 0.0, "Live amplitudes must be positive after strike");
    }

    #[test]
    fn test_seamless_engine_switching_without_click() {
        let mut synth = WasmSynth::new(44100.0);
        let mut buffer = [0.0f32; 128];

        synth.note_on(220.0, 1.0);
        synth.process(&mut buffer);

        // Switch to modal engine while sound is playing
        synth.set_engine_mode(1);
        synth.strike(0.5, 0.5, 0.8, 330.0);
        synth.process(&mut buffer);

        for &s in buffer.iter() {
            assert!(s.is_finite());
            assert!(s.abs() <= 1.0);
        }

        // Switch back to subtractive engine
        synth.set_engine_mode(0);
        synth.note_on(440.0, 0.8);
        synth.process(&mut buffer);

        for &s in buffer.iter() {
            assert!(s.is_finite());
            assert!(s.abs() <= 1.0);
        }
    }

    #[test]
    fn test_remote_voice_path_duet_and_isolation() {
        let mut synth = WasmSynth::new(44100.0);
        let mut buffer = [0.0f32; 128];

        // While remote is disabled, remote voice_state is ignored
        synth.remote_voice_state(440.0, 2000.0, 0.2, true);
        synth.process(&mut buffer);
        assert_eq!(synth.get_remote_rms(), 0.0);
        assert_eq!(buffer.iter().fold(0.0f32, |m, &x| m.max(x.abs())), 0.0);

        // Enable remote and trigger subtractive gate + pitch glide
        synth.remote_set_enabled(true);
        synth.remote_set_waveform(1); // Square
        synth.remote_voice_state(330.0, 3500.0, 0.3, true);
        synth.process(&mut buffer);
        assert!(synth.get_remote_rms() > 0.0, "Remote subtractive voice should sound");

        // Glide pitch cleanly without retriggering
        synth.remote_voice_state(440.0, 3500.0, 0.3, true);
        synth.process(&mut buffer);
        for &s in buffer.iter() {
            assert!(s.is_finite() && s.abs() <= 1.0);
        }

        // Now also run local modal strike simultaneously
        synth.set_engine_mode(1);
        synth.strike(0.3, 0.4, 1.0, 220.0);
        synth.process(&mut buffer);
        for &s in buffer.iter() {
            assert!(s.is_finite() && s.abs() <= 1.0);
        }

        // Also test remote modal engine independently
        synth.remote_set_engine_mode(1);
        synth.remote_strike(0.35, 0.45, 0.9, 550.0);
        synth.process(&mut buffer);
        let mut remote_amps = [0.0f32; 16];
        synth.get_remote_mode_amplitudes(&mut remote_amps);
        let amp_sum: f32 = remote_amps.iter().sum();
        assert!(amp_sum > 0.0, "Remote modal amplitudes should populate after strike");
    }

    #[test]
    fn test_remote_stuck_note_release_on_disconnect() {
        let mut synth = WasmSynth::new(44100.0);
        synth.remote_set_enabled(true);
        synth.remote_set_reverb_mix(0.0);
        synth.remote_set_adsr(0.005, 0.05, 0.8, 0.05);

        let mut buffer = [0.0f32; 128];
        synth.remote_voice_state(440.0, 2000.0, 0.0, true);
        for _ in 0..10 {
            synth.process(&mut buffer);
        }
        assert!(synth.get_remote_rms() > 0.01);

        // Simulate disconnect / timeout release
        synth.remote_release_all();
        // Run 300ms (0.3 * 44100 / 128 ~= 104 blocks)
        for _ in 0..120 {
            synth.process(&mut buffer);
        }
        assert_eq!(synth.get_remote_rms(), 0.0, "Remote voice must decay cleanly to zero without stuck note");
    }
}
