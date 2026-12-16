# Chladni: Polyphonic Synthesizer & Plate Visualizer

![Demo Placeholder](./demo-placeholder.gif)

**Live Demo:** [Play Chladni](https://chladni.pages.dev) *(Requires Webcam and Audio permissions)*

[![CI/CD Pipeline](https://github.com/Rajiv6165/chladni/actions/workflows/ci.yml/badge.svg)](https://github.com/Rajiv6165/chladni/actions/workflows/ci.yml)

Chladni is a browser-based, touchless polyphonic synthesizer and interactive cymatics visualizer. Using MediaPipe hand tracking, you can play chords and shape the sound with gestures in thin air. The audio engine runs entirely in a low-latency WebAssembly `AudioWorklet`, while the visuals accurately simulate Chladni plate resonance patterns using WebGL2—all happening fully client-side with no backend and zero cloud dependencies.

## Features
- 🖐️ **Touchless Gesture Control:** Play notes, strike plates, and adjust acoustic parameters using webcam hand tracking.
- 🎹 **Polyphonic WASM Synth Core:** Written in Rust and compiled to WebAssembly for zero-allocation, lock-free audio processing with both subtractive polyphonic voices and a physical modal resonator bank.
- 🔔 **Physical Modeling Modal Engine (Phase 9):** Simulates genuine 2D square plate vibration across 16–32 coupled damped modes ($f(n,m) = f_0 \frac{n^2+m^2}{2}$), spatial strike excitation ($\sin(n\pi x)\sin(m\pi y)$), and frequency-dependent damping ($\text{decay} \times \text{ratio}^{-\text{tilt}}$). Striking on a nodal line silences that mode both audibly and visually!
- 🌊 **Real-time Chladni Visualization:** A custom GLSL shader that computes the physical superposition of all live resonant modes, each weighted by its instantaneous amplitude from the Rust engine. Struck plates flash into complex geometric interference patterns and settle into fundamental modes.
- 🏷️ **Preset Plates (Phase 7 & 9):** 10 hand-tuned factory plates (6 subtractive + 4 physical modal plates) bundling sound, visual character, and gesture response with instant parameter ramping.
- 🎛️ **Brass Instrument Aesthetic:** An immersive, bespoke UI featuring custom SVG rotary dials adapting dynamically to active engine mode (Decay/Brightness vs Cutoff/Resonance).
- 🎙️ **Session Recording & Export (Phase 8):** Lossless 16-bit PCM WAV capture via zero-allocation `AudioWorklet` tapped after the master limiter, alongside synchronized 60fps canvas video (`MediaRecorder` with VP9/VP8/Opus or MP4 fallback).
- 🔗 **Shared Plate Duets (Phase 10):** Serverless peer-to-peer two-player jam sessions over WebRTC (`RTCDataChannel`s only — zero audio/video leaves the device) with manual signaling, dual synth paths, and live dual-player WebGL2 superposition.
- 🎹 **Web MIDI Output (Phase 11):** Drive external hardware synths and DAWs (Ableton, Logic, Reaper via IAC/loopMIDI) with 14-bit Pitch Bend or Scale Snap quantization, configurable CCs, per-port safety release, and PANIC (All Notes Off).
- 🚀 **100% Client-Side:** No servers, no paid APIs. Runs securely in your browser.

## Tech Stack
![Rust](https://img.shields.io/badge/Rust-000000?style=for-the-badge&logo=rust&logoColor=white)
![WebAssembly](https://img.shields.io/badge/WebAssembly-654FF0?style=for-the-badge&logo=webassembly&logoColor=white)
![Svelte](https://img.shields.io/badge/Svelte-FF3E00?style=for-the-badge&logo=svelte&logoColor=white)
![WebGL2](https://img.shields.io/badge/WebGL2-990000?style=for-the-badge&logo=webgl&logoColor=white)
![MediaPipe](https://img.shields.io/badge/MediaPipe-00B2FF?style=for-the-badge&logo=google&logoColor=white)

## Architecture

```mermaid
graph TD
    subgraph UI Thread [Main Thread - Svelte]
        Cam[Webcam] --> |Frames| MP[MediaPipe Hand Tracker]
        MP --> |Landmarks| GM[Gesture Mapper]
        GM --> |EMA Smoothing & Pinch Speed| UI[Svelte UI / Dials]
        PlateRack[Plate Selector Rack] --> |Active Preset v2| UI
        PlateRack --> |Visual Uniforms & Engine Mode| Shader[GLSL Chladni Shader]
        PlateRack --> |Gesture Tuning| GM
        UI --> |Local Voice & Strike Commands| MsgPort1[Message Port]
        ClickTap[Canvas Click / Tap Fallback] --> |Strike x,y,vel| UI
        PeerLink[PeerLink WebRTC Manager] <--> |Untrusted Control JSON Only| RemotePeer((Remote Peer Browser))
        UI --> |30Hz Quantized Voice & Strikes| PeerLink
        PeerLink --> |Validated & Smoothed Remote State| MsgPort1
        PeerLink --> |Remote Visual Preset & Strikes| Shader
        RecCtrl[Record Control] --> |Start / Stop| MediaRec[MediaRecorder]
        RecCtrl --> |Transfer Pool| RecNode[Recorder Worklet Node]
    end

    subgraph Audio Thread [AudioWorklet]
        MsgPort2[Message Port] --> Host[AudioWorklet Host]
        Host --> |Local + Remote Params| Rust[Rust/WASM Dual Player Engine]
        Rust --> |Local PlayerEngine| Limiter[Master Limiter Compressor]
        Rust --> |Remote PlayerEngine| Limiter
        Rust -.-> |60Hz Local + Remote Telemetry| Host
        Host -.-> |postMessage telemetry| MsgPort2
        Limiter --> AudioOut[AudioContext Destination]
        Limiter --> |Post-Limiter Tap| RecNode
        Limiter --> |Post-Limiter Tap| MediaDest[MediaStream Destination]
    end

    subgraph GPU & Video Pipeline [WebGL2 & Canvas]
        MsgPort1 -.-> |Live Local + Remote Modal Amplitudes| Shader
        Shader --> |Duet Superposition / Interleaved Modes| Canvas[Plate Canvas]
        Canvas --> |captureStream 60fps| MediaRec
        MediaDest --> |Audio Track| MediaRec
        RecNode --> |Zero-Copy PCM Transfer| WavEnc[WAV Encoder]
    end

    MsgPort1 <--> MsgPort2
```

### Why it's built this way
- **No-allocation audio path:** Both the Rust synthesis core and the PCM recording `AudioWorklet` run with zero heap allocations in their `process()` loops. Reusable transferable `Float32Array` buffers ping-pong between the main thread and audio thread, preventing GC dropouts.
- **Click-Free Parameter Ramping:** Switching preset plates mid-note transitions parameters (filter, delay time, feedback, oscillator waveforms, unison detune, and master gain) via one-pole smoothers, eliminating pops, clicks, or zippering.
- **Post-Limiter Tap:** Recording taps strictly *after* the master limiter compressor. Exported takes match what the user actually hears and can never clip harder than live playback.
- **AudioWorklet boundary:** The main thread sends structured parameter commands across the boundary, completely decoupling UI rendering and hand tracking from audio synthesis.
- **Chladni Plate Equation:** The visualizer uses the actual Chladni resonance equation (`sin(n*pi*x) * sin(m*pi*y) - sin(m*pi*x) * sin(n*pi*y) = 0`) to find nodal lines. The synthesizer's fundamental frequency is mapped to corresponding integer `(n, m)` resonance modes.
- **EMA Smoothing:** The gesture tracking uses Exponential Moving Average (EMA) to smooth out hand jitter before converting it into musical pitches and parameter values.

## Preset Plates (Phase 7 & 9)

A **"plate"** is an acoustic preset bundling the sound synthesis engine, the visual cymatics character, and the gesture response into a cohesive instrument identity. Switching plates feels like swapping out the vibrating metal plate on an acoustic instrument.

### Factory Plates (10 Plates)

| Plate | Engine | Sound Character | Visual Look | Gesture Tuning | Description |
|---|---|---|---|---|---|
| **Bell** | Subtractive | Pure sine wave, instant attack (5ms), enduring decay (800ms), long delay (450ms, 65% fdbk) | Ultra-sharp nodal lines (sharpness 2.6), minimal grain, crystalline lattice, pale antique ivory | Base octave 4 (MIDI 60), 2 octaves range, fine glissandi smoothing | Pure sinusoidal resonance with crystalline nodal lines and enduring bell decay. |
| **Glass Harmonica** | Subtractive | Triangle wave, swelling soft attack (150ms), sustained resonance, airy reverb | Medium line sharpness (1.4), fine sand grain (0.85), harmonic modal series, oxidized copper/verdigris | Base octave 4 (MIDI 60), 2 octaves range, high smoothing (0.22) for silky glissandi | Soft-edged ethereal friction tones with fine powder dispersion. |
| **Brass Drone** | Subtractive | Sawtooth wave, heavy detuned dual-oscillator unison (15 cents spread), warm low-pass filter (1800Hz) | Thick viscous nodal ribbons (sharpness 0.85), dense modal lattice, warm burnished brass tint | Base octave 2 (MIDI 36), low register, 2 octaves range | Heavy detuned dual-saw resonance with thick, viscous nodal ribbons. |
| **Pluck** | Subtractive | Band-limited PolyBLEP square wave, percussive zero-attack (2ms), snappy decay (120ms) | Crisp geometric lines (sharpness 2.0), low grain (0.15), concentric modes, slate patina tint | Base octave 3 (MIDI 48), 2.5 octaves range, agile responsive smoothing (0.08) | Percussive square-wave transient with snappy nodal settling. |
| **Deep Plate** | Subtractive | Triangle wave, dark low-pass resonance (500Hz), long slow delay (620ms), slight unison detune | Broad diffuse lines (sharpness 0.75), heavy acoustic bronze sand (grain 0.9), radial modes, dark bronze tint | Base octave 2 (MIDI 36), 1.5 octaves range, weighted smoothing (0.25) | Subterranean acoustic resonance vibrating heavy bronze grain. |
| **Shimmer** | Subtractive | Bright sawtooth, high filter cutoff (7500Hz), cascading delay trails (520ms, 82% feedback), 75% reverb mix | Intricate sharp lines (sharpness 2.8), fine glittering grain (0.95), crystalline modes, gilded brass tint | Base octave 4 (MIDI 60), 2.5 octaves range, responsive tracking | Scintillating high register with cascading echo trails and intricate geometry. |
| **Struck Glass** | **Modal** | High-Q coupled resonator bank, 24 modes, slow high-frequency decay (3.5s), bright impulse excitation | Crystalline sharp geometry (3.0), light sand dispersion (0.35), pale icy ivory tint | Base octave 4 (MIDI 60), responsive pinch-open strike trigger | Crystalline resonance with slow high-frequency decay and pristine nodal clarity. |
| **Bronze Gong** | **Modal** | Heavy 32-mode inharmonic modal bank, long fundamental decay (5.0s), deep metallic timbre | Thick dense acoustic ribbons (1.2), heavy grain dispersion (0.75), warm burnished brass tint | Base octave 2 (MIDI 36), weighted strike tracking | Heavy inharmonic spread with enduring fundamental resonance and dense particle dispersion. |
| **Wooden Plate** | **Modal** | Fast acoustic damping (0.8s), heavy tilt roll-off (1.6), dull warm strike transient, 16 modes | Broad organic low-order nodal ribbons (1.8), medium grain (0.5), warm organic timber tint | Base octave 3 (MIDI 48), snappy touch response | Rapid high-frequency damping with a dry, woody strike transient and broad low-order modes. |
| **Cymatic Bowl** | **Modal** | Ceramic singing bowl shimmer, 24 modes, medium-long decay (4.0s), rich modal interference | Delicately settled concentric patterns (2.4), fine shimmering dust (0.85), verdigris patina tint | Base octave 3 (MIDI 48), agile strike dynamics | Metallic singing bowl shimmer with rich modal interplay and delicate verdigris ripples. |

## Physical Modeling (Phase 9)

Rather than merely filtering an artificial waveform, Phase 9 introduces a genuine physical acoustic simulation of a vibrating 2D square plate.

### The Physics Approximation
- **Simply-Supported Square Plate:** The resonant mode frequencies obey $f(n,m) = f_0 \frac{n^2 + m^2}{2}$, where $(n, m) \in \mathbb{N}^2$ index the spatial eigenmodes. While real free-edge plates follow Kirchhoff-Love plate theory with non-integer Poisson ratios, simply-supported boundary conditions provide an exact analytic closed-form eigenbasis that maps 1-to-1 to the orthogonal 2D Chladni nodal equations.
- **Sorted Eigenmode Bank:** 32 precomputed mode pairs $(n, m)$ sorted by frequency ratio $(n^2+m^2)/2$ are preallocated per voice. Each mode is simulated by a 2-pole state-space coupled quadrature resonator with exact analytical decay $r^n$, unconditional stability ($r < 1.0$), and lag-free instantaneous energy readouts ($\sqrt{u^2+v^2}$).
- **Spatial Strike Projection & Nodal Line Silence:** When a plate is struck at normalized coordinates $(x, y) \in [0, 1] \times [0, 1]$, each mode's initial amplitude is projected onto the mode's spatial eigenfunction:
  $$W_{n,m}(x, y) = |\sin(n\pi x)\sin(m\pi y) - \sin(m\pi x)\sin(n\pi y)|$$
  Striking exactly on a nodal line where $\phi_{n,m}(x, y) = 0$ excites zero energy into that mode ($W_{n,m} = 0$). That mode is completely silent in the audio engine and absent from the WebGL2 visualizer.
- **Frequency-Dependent Damping:** High-frequency modes attenuate faster than fundamental modes according to the material's damping tilt:
  $$T_{60}(k) = T_{60,\text{base}} \times \left(\frac{1}{\text{ratio}_k}\right)^{\text{tilt}}$$
- **Live Modal Superposition in WebGL2:** At ~60 Hz, the AudioWorklet transmits the live amplitude vector $A \in \mathbb{R}^{32}$ to the visualizer via lightweight port messaging (compatible with GitHub Pages, no SharedArrayBuffer or COOP/COEP isolation required). The fragment shader evaluates:
  $$\text{Chladni}(x, y) = \frac{\sum_{k=1}^K A_k \cdot \phi_{n_k, m_k}(x, y)}{\sum_{k=1}^K A_k}$$
  Struck plates flash visibly into intricate high-order interference patterns and naturally resolve toward simple low-order modes as higher modes ring out.

### Performance Benchmarks (Phase 9)
- **Quantum Execution Time (8 voices, 32 modes = 256 coupled resonators):** ~62.8 µs per 128-sample quantum (~2.1% of the 2900 µs real-time audio budget at 44.1 kHz).
- **WASM Binary Size:** 66.1 KB (+10.9 KB delta from Phase 8's 55.2 KB).
- **JavaScript Bundle Size:** 269.0 KB (85.3 KB gzipped).
- **Sustained Rendering Rate:** 60 FPS under full modal superposition on hardware WebGL2.

### User Plates & Privacy
- **Local & Private:** User-created plates are stored directly on your machine in `localStorage`. No accounts, no backend, and zero remote data storage.
- **Save Current As:** Captures live synthesizer dials, visual settings, and gesture response under a custom designation (up to 36 characters with duplicate prevention).
- **Edit & Revert:** Tweaking dials marks a plate as `• MODIFIED`. The `[REVERT]` button snaps dials and audio parameters back to the loaded plate state.
- **Rename & Decommission:** User plates can be renamed or permanently decommissioned (with confirmation). Factory plates remain read-only.
- **Seamless Recording:** Switching plates while recording does not interrupt the active take or drop video frames.

### Import, Export & Share Schema
Plates can be exported as `.json` files or shared instantly through URL hashes (`#plate=<base64url>`). All imports are validated against a strict schema with automatic sanitization and clamping:

```json
{
  "version": 2,
  "id": "plate-struck-glass",
  "name": "Struck Glass",
  "description": "Crystalline resonance with slow high-frequency decay and pristine nodal clarity.",
  "category": "user",
  "engine": "modal",
  "modal": {
    "material": "glass",
    "decay": 3.5,
    "dampingTilt": 0.4,
    "brightness": 0.9,
    "modeCount": 24
  },
  "sound": {
    "waveform": "sine",
    "attack": 0.005,
    "decay": 0.5,
    "sustain": 0.5,
    "release": 1.0,
    "filterCutoff": 8000,
    "filterResonance": 0.3,
    "reverbMix": 0.5,
    "delayTime": 360,
    "delayFeedback": 0.45,
    "detune": 0.0,
    "masterGain": 1.0
  },
  "visual": {
    "lineSharpness": 3.0,
    "grainAmount": 0.35,
    "modeMapping": "crystalline",
    "tint": { "r": 0.82, "g": 0.86, "b": 0.90 }
  },
  "gesture": {
    "pitchRangeOctaves": 2.0,
    "baseOctave": 4,
    "smoothing": 0.1,
    "pinchThreshold": 0.05
  }
}
```

## Record & Export

Chladni includes a fully client-side recording system integrated into the brass control panel:

| Format | Container / MIME | Audio Encoding | Video Encoding | Primary Browser Target |
|---|---|---|---|---|
| **Lossless Audio** | `.wav` (`audio/wav`) | 16-bit PCM, native rate (e.g. 48kHz / 44.1kHz), stereo | N/A | Universal DAW / Audio player |
| **Synchronized Video (Preferred)** | `.webm` (`video/webm;codecs=vp9,opus` or `vp8`) | 192 kbps Opus stereo | VP9 / VP8, 60 FPS, 5 Mbps | Chrome, Firefox, Edge |
| **Synchronized Video (Fallback)** | `.mp4` (`video/mp4;codecs=avc1,mp4a.40.2`) | 192 kbps AAC stereo | H.264 / AVC, 60 FPS | Safari, iOS |

### Recording Safeguards & Privacy
- **Privacy-Safe Default:** By default, video recording taps exclusively the WebGL Chladni plate canvas via `canvas.captureStream(60)`. No webcam video, face, room, or hand footage is recorded. An explicit "INCLUDE INSET" toggle allows opting into a 60fps composite capture with the instrument frame and webcam inset.
- **Memory Bounded (3-Minute Ceiling):** Recordings are capped at 3 minutes (180s) to keep browser memory bounded (~34.5 MB for WAV, ~90 MB for video). A countdown warning appears at 2:30.
- **Tab Backgrounding Safety:** When switching tabs during a recording, the session automatically stops and finalizes immediately, preventing desynced or corrupt chunks caused by background audio suspension.
- **Zero Resource Leaks:** Discarding takes revokes object URLs and dereferences memory buffers immediately.

## Gesture Control Map

| Hand / Device | Action | Parameter Controlled | Range / Details |
|---|---|---|---|
| **Left Hand** | Pinch-Open (Release) | **Modal Strike** (Modal Mode) | Strikes the plate at hand position $(x, y)$ with velocity from open speed. |
| **Left Hand** | Pinch-Hold (Index + Thumb) | **Continuous Sustain** (Subtractive) | Sustains note in subtractive mode; release to note-off. |
| **Left Hand** | Move Y Axis (Up/Down) | **Pitch / Fundamental** | Tuned by active plate (e.g. C3–C5, C2–C4, or C4–C6). |
| **Right Hand** | Move Y Axis (Up/Down) | **Cutoff / Brightness** | Filter cutoff in subtractive mode; strike brightness in modal mode. |
| **Right Hand** | Move X Axis (Left/Right) | **Reverb Mix** | Controls delay/reverb wetness (0% to 100%). |
| **Mouse / Touch** | Click / Tap on Plate | **Direct Strike Fallback** | Strikes plate directly at $(x, y)$ without requiring a webcam. |

## Local Setup

Run this project locally in under 5 minutes:

### Prerequisites
- Node.js (v20+)
- Rust (`rustup` with the `wasm32-unknown-unknown` target)
- `wasm-pack`

### 1. Build the WASM Core
```bash
cd synth-core
# Install the webassembly target if you haven't already
rustup target add wasm32-unknown-unknown
# Build the WASM module
wasm-pack build --target web --out-dir ../app/public/pkg
```

### 2. Run the Svelte App
```bash
cd ../app
npm install
npm run dev
```
Open `http://localhost:5173` in your browser.

## Play Together (Phase 10: Shared Plate)

Chladni supports zero-server two-person jam sessions over **WebRTC** (`RTCPeerConnection` + dual `RTCDataChannel`s). Each peer runs a complete local copy of the Rust/WASM synthesizer and renders both players onto the shared Chladni plate simultaneously.

### How to Connect (Serverless Manual Signaling)
1. Click **LINK** in the brass plate rack (`Create Invite`). Wait for ICE gathering to finish, then copy the compact invite code (`CH1....`) or share the `#link=...` URL.
2. Your partner opens the `#link=...` URL (or pastes the code into **JOIN SESSION**), clicks **Accept Invite & Create Answer**, and sends back their Answer code.
3. Paste the Answer code into **Complete Connection** on the host side. The `#link=` hash is automatically cleared from the address bar immediately upon load.

### Privacy Model
- **Zero Audio/Video Transmission:** Only tiny JSON control events leave your device. **Your webcam video stream, MediaPipe hand landmarks, and audio PCM never touch the network.**
- **Strict Peer Isolation:** Every incoming packet is treated as untrusted—schema-validated, type/range clamped, rate-limited per message type, capped at `8192` bytes, and ignored before `hello` handshake. A remote peer can only drive the remote voice engine and cannot trigger recording, downloads, or mutate your local preset unless you explicitly click **SYNC PLATE**.

### Control Protocol (v1)
- **Unordered Unreliable Channel (`voice-unreliable`, `maxRetransmits: 0`):** Sends delta-compressed, quantized `voice-state` frames (`t: "v"`, 16-bit sequence counter `s`, `pitch` quantized to 0.1 Hz, `cutoff` integer Hz, `reverb` 0.001 steps, `gate`) at **30 Hz** (~1.02 KB/s active, ~0.15 KB/s idle). Out-of-order stale frames are dropped and jitter is smoothed at 60 Hz (`tau = 35 ms`) with an automatic **2-second stuck-note release watchdog**.
- **Ordered Reliable Channel (`control-reliable`):** Transports `hello` (version check + display name + plate summary), modal `strike` (`x`, `y`, `vel`, `freq`), `plate-change` (validated via Phase 7/9 `validatePlatePreset`), and 1 Hz `ping`/`pong` RTT probes.

### NAT Limitations & Latency
- **STUN-Only (No TURN Relay):** Uses configurable free public STUN servers (`stun.l.google.com:19302`, `stun1.l.google.com:19302`, `stun.cloudflare.com:3478`). Connections can fail behind strict enterprise firewalls or symmetric NATs because no TURN relay server is used.
- **Latency Sensitivity:** Musical synchronization depends directly on network round-trip time (displayed live in Cormorant numerals in the LINK HUD). Sub-40 ms RTT supports tight rhythmic play; higher RTT works well for ambient and evolving cymatic textures.

### Phase 10 Measurements
- **WASM Audio CPU Cost (Solo vs Duet @ 48 kHz, 128-sample quantum budget = 2667 µs):**
  - Solo Subtractive: **12.29 µs** (`0.46%` budget) -> Duet Subtractive: **23.80 µs** (`0.89%` budget)
  - Solo Modal (8 voices × 16 modes): **14.47 µs** (`0.54%` budget) -> Duet Modal (both 8×16): **28.26 µs** (`1.06%` budget)
- **Measured Loopback Telemetry:** `2 ms` RTT; `0.15 KB/s` idle heartbeat; `1.02 KB/s` (`30 msgs/s`) active quantized control stream.
- **Binary & Bundle Size:** `synth_core_bg.wasm` = **73,697 bytes** (+7.4 KB over Phase 9); production JS bundle = **309.51 KB** (**96.60 KB** gzipped, +11.26 KB gzipped over Phase 9).

## MIDI Output (Phase 11)

Chladni can transmit real-time performance events over the **Web MIDI API** to control external hardware synthesizers or desktop DAWs—without sysex permissions, MIDI input, or any server.

### Enabling & Connecting to a DAW
1. Click **MIDI** in the brass plate rack and press **ENABLE WEB MIDI**. (Web MIDI permission is requested strictly on explicit click—never automatically on page load.)
2. Choose an output port and MIDI channel (`1–16`).
   - **Windows Routing:** Create a virtual port with [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html), select it in Chladni's **Output Port** dropdown, and enable that port as a MIDI Track input in Ableton Live / FL Studio / Reaper / Bitwig.
   - **macOS Routing:** Enable the built-in **IAC Driver** inside *Audio MIDI Setup*, then select **IAC Driver Bus 1** in Chladni and your DAW.
3. Toggle **Mute internal synth audio while sending MIDI** if you want to hear only your external synthesizer while still seeing live Chladni visualizations on screen.

### Gesture-to-MIDI Mapping Table

| Mode / Hand | Gesture Action | MIDI Output Message | Details |
|---|---|---|---|
| **Left Hand (Subtractive Gate)** | Pinch-Open -> Release | **Note-On / Note-Off** | Speed mapped to velocity (`1..127`, never `0`). |
| **Left Hand (Continuous Pitch)** | Vertical Height (Hold) | **Note + 14-bit Pitch Bend** | Anchored note + 14-bit Pitch Bend `[0..16383]` (default `±2` semitones; matches standard DAW bend range). |
| **Left Hand (Scale Snap)** | Vertical Height (Hold) | **Quantized Scale Notes** | Snaps to **Major**, **Minor**, **Pentatonic**, or **Chromatic** around chosen Root (`C–B`); emits Note-On before old Note-Off so notes never stick. |
| **Right Hand X** | Horizontal Sweep | **Cutoff CC** (default `CC 74`) | Throttled (`≤45 Hz` configurable) with deadband (`≥2`) to avoid USB/BLE flooding. |
| **Right Hand Y / Size** | Hand Proximity | **Reverb CC** (default `CC 91`) | Configurable CC (`0..119`). |
| **Modal Plate Strike** | Pinch-Open / Plate Click | **Note-On + Auto Note-Off + Strike X CC** | Sends **Strike X CC** (default `CC 10`) + velocity-mapped Note-On followed by automatic Note-Off (`40–2000 ms`, default `180 ms`). |

### Safety, Privacy & Browser Support
- **Privacy & One-Way Isolation:** MIDI output transmits **only** local note and control bytes to the output port you selected (no sysex, no MIDI input, and remote WebRTC peers never trigger MIDI output).
- **Stuck-Note Safety:** Tracked active notes automatically receive matching Note-Off on gate release, engine/plate switches, port changes or disconnects (`statechange`), tab hide, page unload, and **PANIC** (`CC 123` All Notes Off + `CC 120` All Sound Off).
- **Browser Support:** Requires **Web MIDI over HTTPS** (supported in Chrome, Edge, Opera, and Firefox desktop with site prompt; Safari/iOS and restricted environments gracefully show *"MIDI is not supported in this browser."* without affecting solo play).

## Testing & Verification
```bash
# Run Rust synth-core unit tests (15 tests: waveforms, ADSR, feedback clamp, modal physics, remote duet & stuck-note release)
cargo test --manifest-path synth-core/Cargo.toml

# Run frontend Vitest suite (45 tests: WAV encoder, preset v1/v2, WebRTC protocol, MIDI mapping math & stuck-note guards)
cd app && npm test

# Type-check and lint
npm run check

# Production build
npm run build
```

## Known Limitations
- **Safari AudioWorklet Quirks:** Safari's implementation of AudioWorklet can occasionally be aggressive with sleeping background tabs.
- **GPU Delegate Support:** MediaPipe uses the GPU delegate where available. On some unsupported devices or strict browsers, it silently falls back to the CPU delegate, which may increase latency.
- **Lighting Sensitivity:** The gesture tracking accuracy is highly dependent on ambient lighting. Poor lighting will introduce jitter.
