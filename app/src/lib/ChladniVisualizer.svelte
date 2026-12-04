<script lang="ts">
  import { createEventDispatcher, onMount, onDestroy } from 'svelte';
  import { audioEngine } from './AudioEngine';
  import type { VisualPreset, ModeMappingType } from './preset';

  const dispatch = createEventDispatcher<{
    plateStrike: { x: number; y: number; velocity: number; freq: number };
  }>();

  let canvasEl: HTMLCanvasElement;
  let gl: WebGL2RenderingContext | null = null;
  let animationFrameId: number;
  let program: WebGLProgram | null = null;

  // Uniform locations
  let u_resolution: WebGLUniformLocation | null = null;
  let u_time: WebGLUniformLocation | null = null;
  let u_amplitude: WebGLUniformLocation | null = null;
  let u_n: WebGLUniformLocation | null = null;
  let u_m: WebGLUniformLocation | null = null;
  let u_lineSharpness: WebGLUniformLocation | null = null;
  let u_grainAmount: WebGLUniformLocation | null = null;
  let u_tint: WebGLUniformLocation | null = null;

  // Phase 9 Modal Engine uniforms
  let u_engine_mode: WebGLUniformLocation | null = null;
  let u_mode_count: WebGLUniformLocation | null = null;
  let u_mode_nm: WebGLUniformLocation | null = null;
  let u_mode_amp: WebGLUniformLocation | null = null;
  let u_strike_pos: WebGLUniformLocation | null = null;
  let u_strike_time: WebGLUniformLocation | null = null;

  // Phase 10 Shared Plate (Remote Peer) uniforms
  let u_remote_active: WebGLUniformLocation | null = null;
  let u_remote_engine_mode: WebGLUniformLocation | null = null;
  let u_remote_amplitude: WebGLUniformLocation | null = null;
  let u_remote_n: WebGLUniformLocation | null = null;
  let u_remote_m: WebGLUniformLocation | null = null;
  let u_remote_lineSharpness: WebGLUniformLocation | null = null;
  let u_remote_tint: WebGLUniformLocation | null = null;
  let u_remote_mode_amp: WebGLUniformLocation | null = null;
  let u_remote_strike_pos: WebGLUniformLocation | null = null;
  let u_remote_strike_time: WebGLUniformLocation | null = null;

  // Visual parameter state with smoothing to avoid jarring graphical jumps
  let currentSharpness = 1.5;
  let targetSharpness = 1.5;
  let currentGrain = 0.5;
  let targetGrain = 0.5;
  let currentTint = { r: 0.29, g: 0.48, b: 0.42 };
  let targetTint = { r: 0.29, g: 0.48, b: 0.42 };
  let activeModeMapping: ModeMappingType = 'harmonic';

  // Remote visual state (distinguished within the brass/copper/ivory palette)
  let remoteTargetSharpness = 1.6;
  let remoteCurrentSharpness = 1.6;
  let remoteTargetTint = { r: 0.83, g: 0.72, b: 0.59 }; // Burnished Pale Brass
  let remoteCurrentTint = { r: 0.83, g: 0.72, b: 0.59 };
  let remoteModeMapping: ModeMappingType = 'harmonic';

  // Strike ripple animation state
  let lastStrikePos = { x: 0.5, y: 0.5 };
  let lastStrikeTimeMs = -999999;
  let remoteLastStrikePos = { x: 0.5, y: 0.5 };
  let remoteLastStrikeTimeMs = -999999;

  const vertexShaderSource = `#version 300 es
    in vec2 a_position;
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;

  const fragmentShaderSource = `#version 300 es
    precision highp float;

    uniform vec2 u_resolution;
    uniform float u_time;
    uniform float u_amplitude;
    uniform float u_n;
    uniform float u_m;
    uniform float u_lineSharpness;
    uniform float u_grainAmount;
    uniform vec3 u_tint;

    // Modal engine uniforms
    uniform int u_engine_mode;
    uniform int u_mode_count;
    uniform vec2 u_mode_nm[32];
    uniform float u_mode_amp[32];
    uniform vec2 u_strike_pos;
    uniform float u_strike_time;

    // Phase 10 Remote peer uniforms
    uniform int u_remote_active;
    uniform int u_remote_engine_mode;
    uniform float u_remote_amplitude;
    uniform float u_remote_n;
    uniform float u_remote_m;
    uniform float u_remote_lineSharpness;
    uniform vec3 u_remote_tint;
    uniform float u_remote_mode_amp[32];
    uniform vec2 u_remote_strike_pos;
    uniform float u_remote_strike_time;

    out vec4 fragColor;

    // Random noise function
    float random(vec2 st) {
        return fract(sin(dot(st.xy, vec2(12.9898,78.233))) * 43758.5453123);
    }

    // 2D Noise based on Morgan McGuire @morgan3d
    float noise(in vec2 st) {
        vec2 i = floor(st);
        vec2 f = fract(st);
        float a = random(i);
        float b = random(i + vec2(1.0, 0.0));
        float c = random(i + vec2(0.0, 1.0));
        float d = random(i + vec2(1.0, 1.0));
        vec2 u = f*f*(3.0-2.0*f);
        return mix(a, b, u.x) + (c - a)* u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
    }

    void main() {
        // Normalize coordinates and center origin
        vec2 uv = gl_FragCoord.xy / u_resolution.xy;
        vec2 st = uv * 2.0 - 1.0;
        
        // Correct aspect ratio so the pattern doesn't stretch
        st.x *= u_resolution.x / u_resolution.y;

        // Scale plate slightly
        vec2 pos = st * 1.5;

        float totalAmp = u_amplitude + (u_remote_active == 1 ? u_remote_amplitude : 0.0);

        // Apply jitter based on combined amplitude and time
        vec2 jitter = vec2(noise(pos * 50.0 + u_time * 5.0), noise(pos * 50.0 - u_time * 5.0)) * 2.0 - 1.0;
        vec2 evalPos = pos + jitter * (min(totalAmp, 1.0) * 0.02);

        float pi = 3.14159265359;
        float chladniLocal = 0.0;
        float chladniRemote = 0.0;

        bool localModal = (u_engine_mode == 1);
        bool remoteModal = (u_remote_active == 1 && u_remote_engine_mode == 1);

        if (localModal || remoteModal) {
            vec2 plateCoords = evalPos * 0.4 + 0.5;
            float localSum = 0.0;
            float localWeight = 0.0;
            float remoteSum = 0.0;
            float remoteWeight = 0.0;

            for (int i = 0; i < 32; i++) {
                if (i >= u_mode_count) break;
                float lAmp = localModal ? u_mode_amp[i] : 0.0;
                float rAmp = remoteModal ? u_remote_mode_amp[i] : 0.0;
                if (lAmp > 0.0001 || rAmp > 0.0001) {
                    vec2 nm = u_mode_nm[i];
                    float phi = sin(nm.x * pi * plateCoords.x) * sin(nm.y * pi * plateCoords.y)
                              - sin(nm.y * pi * plateCoords.x) * sin(nm.x * pi * plateCoords.y);
                    localSum += phi * lAmp;
                    localWeight += lAmp;
                    remoteSum += phi * rAmp;
                    remoteWeight += rAmp;
                }
            }

            if (localModal) {
                chladniLocal = (localWeight > 0.0001)
                    ? (localSum / localWeight)
                    : (sin(pi * plateCoords.x) * sin(pi * plateCoords.y));
            }
            if (remoteModal) {
                chladniRemote = (remoteWeight > 0.0001)
                    ? (remoteSum / remoteWeight)
                    : (sin(pi * plateCoords.x) * sin(pi * plateCoords.y));
            }
        }

        if (!localModal) {
            chladniLocal = sin(u_n * pi * evalPos.x) * sin(u_m * pi * evalPos.y)
                         - sin(u_m * pi * evalPos.x) * sin(u_n * pi * evalPos.y);
        }
        if (u_remote_active == 1 && !remoteModal) {
            chladniRemote = sin(u_remote_n * pi * evalPos.x) * sin(u_remote_m * pi * evalPos.y)
                          - sin(u_remote_m * pi * evalPos.x) * sin(u_remote_n * pi * evalPos.y);
        }

        float sharpness = max(0.2, u_lineSharpness);
        float thickness = (0.05 + u_amplitude * 0.1) / sharpness;
        float sandLocal = smoothstep(thickness, 0.0, abs(chladniLocal));
        sandLocal *= smoothstep(0.0, 0.1, u_amplitude) * 0.8 + 0.2;

        float grain = random(evalPos * 100.0 + u_time) * 0.5 + 0.5;
        sandLocal *= mix(1.0, grain, min(u_amplitude * 5.0, 1.0) * u_grainAmount);

        // Design-system brass / ivory / patina palette
        vec3 bgColor = vec3(0.07, 0.06, 0.05);   // #12100D
        vec3 ivoryColor = vec3(0.91, 0.86, 0.77); // #E8DCC4
        vec3 rimColor = vec3(0.54, 0.35, 0.17);  // #8B5A2B

        vec3 color = mix(bgColor, u_tint, sandLocal);

        if (u_remote_active == 1) {
            float rSharpness = max(0.2, u_remote_lineSharpness);
            float rThickness = (0.05 + u_remote_amplitude * 0.1) / rSharpness;
            float sandRemote = smoothstep(rThickness, 0.0, abs(chladniRemote));
            // Remote pattern appears distinctly whenever remote player is actively sounding
            sandRemote *= smoothstep(0.002, 0.08, u_remote_amplitude) * 0.85 + 0.15;
            sandRemote *= mix(1.0, grain, min(u_remote_amplitude * 5.0, 1.0) * u_grainAmount);

            if (localModal && remoteModal) {
                // Physical duet superposition of both modal plates
                float combThickness = 0.5 * (thickness + rThickness);
                float combinedPattern = 0.5 * (chladniLocal + chladniRemote);
                float combinedSand = smoothstep(combThickness, 0.0, abs(combinedPattern));
                combinedSand *= smoothstep(0.0, 0.1, max(u_amplitude, u_remote_amplitude)) * 0.85 + 0.15;
                combinedSand *= mix(1.0, grain, min(totalAmp * 5.0, 1.0) * u_grainAmount);

                float ampTotal = max(0.001, u_amplitude + u_remote_amplitude);
                vec3 duetTint = mix(u_tint, u_remote_tint, u_remote_amplitude / ampTotal);
                float intersectGlow = sandLocal * sandRemote;
                vec3 blendedTone = mix(duetTint, ivoryColor, clamp(intersectGlow * 0.6, 0.0, 0.6));
                color = mix(bgColor, blendedTone, max(combinedSand, max(sandLocal * 0.65, sandRemote * 0.65)));
            } else {
                // Two interleaved mode pairs (subtractive or mixed)
                float intersectGlow = sandLocal * sandRemote;
                color = mix(color, u_remote_tint, sandRemote * 0.82);
                color = mix(color, ivoryColor, intersectGlow * 0.55);
            }
        }

        // Rim lighting / Vignette (using original un-jittered st)
        float dist = length(st);
        float vignette = smoothstep(0.7, 1.8, dist);
        color = mix(color, rimColor, vignette * 0.5);

        // Local Strike Marker: Warm burnished brass ripple ring
        if (u_strike_time >= 0.0 && u_strike_time < 1.0) {
            vec2 strikeSt = (u_strike_pos - 0.5) / 0.4;
            float dStrike = length(pos - strikeSt);
            float ringRadius = 0.02 + u_strike_time * 0.22;
            float ring = smoothstep(0.015, 0.002, abs(dStrike - ringRadius)) * (1.0 - u_strike_time);
            vec3 strikeColor = vec3(0.92, 0.78, 0.50);
            color = mix(color, strikeColor, ring * 0.75);
        }

        // Remote Strike Marker: Oxidized copper / verdigris ripple ring
        if (u_remote_active == 1 && u_remote_strike_time >= 0.0 && u_remote_strike_time < 1.0) {
            vec2 rStrikeSt = (u_remote_strike_pos - 0.5) / 0.4;
            float drStrike = length(pos - rStrikeSt);
            float rRingRadius = 0.02 + u_remote_strike_time * 0.22;
            float rRing = smoothstep(0.015, 0.002, abs(drStrike - rRingRadius)) * (1.0 - u_remote_strike_time);
            vec3 rStrikeColor = vec3(0.39, 0.68, 0.60); // Oxidized copper highlight (#4A7A6B family)
            color = mix(color, rStrikeColor, rRing * 0.8);
        }

        fragColor = vec4(color, 1.0);
    }
  `;

  function createShader(gl: WebGL2RenderingContext, type: number, source: string) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error('Shader compile error:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  export function getCanvas(): HTMLCanvasElement | null {
    return canvasEl;
  }

  export function setVisualPreset(visual: VisualPreset) {
    targetSharpness = visual.lineSharpness;
    targetGrain = visual.grainAmount;
    targetTint = { ...visual.tint };
    activeModeMapping = visual.modeMapping;
  }

  export function setRemoteVisualPreset(visual: VisualPreset) {
    remoteTargetSharpness = visual.lineSharpness;
    remoteModeMapping = visual.modeMapping;
    remoteTargetTint = { ...visual.tint };
  }

  export function triggerStrike(x: number, y: number) {
    lastStrikePos = { x, y };
    lastStrikeTimeMs = performance.now();
  }

  export function triggerRemoteStrike(x: number, y: number) {
    remoteLastStrikePos = { x, y };
    remoteLastStrikeTimeMs = performance.now();
  }

  function handlePlateClick(e: MouseEvent | TouchEvent) {
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;

    // Convert click to normalized plate coordinates [0, 1]
    const u = (clientX - rect.left) / rect.width;
    const v = (clientY - rect.top) / rect.height;

    // Invert Y for acoustic plate coordinate system
    const strikeX = Math.max(0.02, Math.min(0.98, u));
    const strikeY = Math.max(0.02, Math.min(0.98, 1.0 - v));

    triggerStrike(strikeX, strikeY);

    const strikeFreq = audioEngine.currentFreq || 220;
    if (audioEngine.isReady) {
      if (audioEngine.engineMode === 'modal') {
        audioEngine.strike(strikeX, strikeY, 0.9, strikeFreq);
      } else {
        // In subtractive mode, click triggers a brief note
        audioEngine.noteOn(strikeFreq, 0.9);
        setTimeout(() => audioEngine.noteOff(strikeFreq), 200);
      }
    }
    dispatch('plateStrike', { x: strikeX, y: strikeY, velocity: 0.9, freq: strikeFreq });
  }

  function initWebGL() {
    if (!canvasEl) return;
    gl = canvasEl.getContext('webgl2', { preserveDrawingBuffer: true });
    if (!gl) {
      console.error('WebGL2 not supported');
      return;
    }

    const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
    const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);

    program = gl.createProgram();
    if (!program || !vertexShader || !fragmentShader) return;

    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('Program link error:', gl.getProgramInfoLog(program));
      return;
    }

    // Set up full-screen quad
    const positions = new Float32Array([
      -1, -1,
       1, -1,
      -1,  1,
      -1,  1,
       1, -1,
       1,  1,
    ]);

    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

    const positionAttributeLocation = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(positionAttributeLocation);
    gl.vertexAttribPointer(positionAttributeLocation, 2, gl.FLOAT, false, 0, 0);

    // Get uniform locations
    u_resolution = gl.getUniformLocation(program, 'u_resolution');
    u_time = gl.getUniformLocation(program, 'u_time');
    u_amplitude = gl.getUniformLocation(program, 'u_amplitude');
    u_n = gl.getUniformLocation(program, 'u_n');
    u_m = gl.getUniformLocation(program, 'u_m');
    u_lineSharpness = gl.getUniformLocation(program, 'u_lineSharpness');
    u_grainAmount = gl.getUniformLocation(program, 'u_grainAmount');
    u_tint = gl.getUniformLocation(program, 'u_tint');

    // Phase 9 Modal Uniforms
    u_engine_mode = gl.getUniformLocation(program, 'u_engine_mode');
    u_mode_count = gl.getUniformLocation(program, 'u_mode_count');
    u_mode_nm = gl.getUniformLocation(program, 'u_mode_nm');
    u_mode_amp = gl.getUniformLocation(program, 'u_mode_amp');
    u_strike_pos = gl.getUniformLocation(program, 'u_strike_pos');
    u_strike_time = gl.getUniformLocation(program, 'u_strike_time');

    // Phase 10 Shared Plate Uniforms
    u_remote_active = gl.getUniformLocation(program, 'u_remote_active');
    u_remote_engine_mode = gl.getUniformLocation(program, 'u_remote_engine_mode');
    u_remote_amplitude = gl.getUniformLocation(program, 'u_remote_amplitude');
    u_remote_n = gl.getUniformLocation(program, 'u_remote_n');
    u_remote_m = gl.getUniformLocation(program, 'u_remote_m');
    u_remote_lineSharpness = gl.getUniformLocation(program, 'u_remote_lineSharpness');
    u_remote_tint = gl.getUniformLocation(program, 'u_remote_tint');
    u_remote_mode_amp = gl.getUniformLocation(program, 'u_remote_mode_amp');
    u_remote_strike_pos = gl.getUniformLocation(program, 'u_remote_strike_pos');
    u_remote_strike_time = gl.getUniformLocation(program, 'u_remote_strike_time');
  }

  // Predefined modal pairs for various plate geometries
  const MODE_SERIES: Record<ModeMappingType, Array<{ n: number, m: number }>> = {
    harmonic: [
      { n: 1, m: 2 },
      { n: 2, m: 3 },
      { n: 3, m: 2 },
      { n: 3, m: 4 },
      { n: 4, m: 5 },
      { n: 5, m: 3 },
      { n: 5, m: 6 }
    ],
    crystalline: [
      { n: 2, m: 4 },
      { n: 3, m: 5 },
      { n: 4, m: 6 },
      { n: 5, m: 7 },
      { n: 6, m: 4 },
      { n: 6, m: 8 }
    ],
    dense: [
      { n: 3, m: 3 },
      { n: 4, m: 3 },
      { n: 4, m: 4 },
      { n: 5, m: 4 },
      { n: 5, m: 5 },
      { n: 6, m: 6 }
    ],
    radial: [
      { n: 1, m: 1 },
      { n: 2, m: 1 },
      { n: 2, m: 2 },
      { n: 3, m: 1 },
      { n: 3, m: 2 },
      { n: 4, m: 2 }
    ],
    concentric: [
      { n: 1, m: 3 },
      { n: 2, m: 4 },
      { n: 3, m: 5 },
      { n: 4, m: 2 },
      { n: 5, m: 3 },
      { n: 6, m: 2 }
    ]
  };

  // Map log-frequency to interpolated modal pairs based on active style
  function mapFreqToModes(freq: number, modeStyle: ModeMappingType) {
    if (freq < 10) return { n: 1, m: 1 };
    
    // Clamp freq to our musical range
    let f = Math.max(65, Math.min(1046, freq));
    let t = Math.log10(f / 65) / Math.log10(1046 / 65);
    
    const modePairs = MODE_SERIES[modeStyle] || MODE_SERIES.harmonic;
    
    let index = t * (modePairs.length - 1);
    let i0 = Math.floor(index);
    let i1 = Math.min(i0 + 1, modePairs.length - 1);
    let frac = index - i0;
    
    // Smoothstep fraction for snappy lock to integer modes
    let smoothFrac = frac * frac * (3 - 2 * frac); 
    
    let n = modePairs[i0].n * (1 - smoothFrac) + modePairs[i1].n * smoothFrac;
    let m = modePairs[i0].m * (1 - smoothFrac) + modePairs[i1].m * smoothFrac;
    
    return { n, m };
  }

  function resizeCanvas() {
    if (!canvasEl || !gl) return;
    const displayWidth = window.innerWidth;
    const displayHeight = window.innerHeight;

    if (canvasEl.width !== displayWidth || canvasEl.height !== displayHeight) {
      canvasEl.width = displayWidth;
      canvasEl.height = displayHeight;
      gl.viewport(0, 0, canvasEl.width, canvasEl.height);
    }
  }

  function render(time: number) {
    if (!gl || !program) return;

    resizeCanvas();

    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(program);

    // Smooth uniform transitions
    currentSharpness += (targetSharpness - currentSharpness) * 0.05;
    currentGrain += (targetGrain - currentGrain) * 0.05;
    currentTint.r += (targetTint.r - currentTint.r) * 0.05;
    currentTint.g += (targetTint.g - currentTint.g) * 0.05;
    currentTint.b += (targetTint.b - currentTint.b) * 0.05;

    remoteCurrentSharpness += (remoteTargetSharpness - remoteCurrentSharpness) * 0.05;
    remoteCurrentTint.r += (remoteTargetTint.r - remoteCurrentTint.r) * 0.05;
    remoteCurrentTint.g += (remoteTargetTint.g - remoteCurrentTint.g) * 0.05;
    remoteCurrentTint.b += (remoteTargetTint.b - remoteCurrentTint.b) * 0.05;

    // Ensure players stay visually distinguishable within brass / copper / ivory palette
    let rTintR = remoteCurrentTint.r;
    let rTintG = remoteCurrentTint.g;
    let rTintB = remoteCurrentTint.b;
    const colorDist = Math.hypot(
      rTintR - currentTint.r,
      rTintG - currentTint.g,
      rTintB - currentTint.b
    );
    if (colorDist < 0.22) {
      // If local is green/copper dominant, shift remote to Burnished Pale Brass (#D4B896); else Oxidized Copper (#4A7A6B)
      if (currentTint.g > currentTint.r * 1.1) {
        rTintR = 0.83; rTintG = 0.72; rTintB = 0.59;
      } else {
        rTintR = 0.29; rTintG = 0.52; rTintB = 0.46;
      }
    }

    // Get audio data
    const { rms, freq } = audioEngine.getAnalysis();
    const modes = mapFreqToModes(freq, activeModeMapping);
    const remote = audioEngine.getRemoteAnalysis();

    const isModal = audioEngine.engineMode === 'modal';
    const isRemoteModal = remote.active && remote.engine === 'modal';

    gl.uniform1i(u_engine_mode, isModal ? 1 : 0);
    gl.uniform1i(u_remote_active, remote.active ? 1 : 0);
    gl.uniform1i(u_remote_engine_mode, isRemoteModal ? 1 : 0);

    if (isModal || isRemoteModal) {
      gl.uniform1i(u_mode_count, 32);
      gl.uniform2fv(u_mode_nm, audioEngine.getModeTable());
      if (isModal) {
        gl.uniform1fv(u_mode_amp, audioEngine.getModalAmplitudes());
      }
      if (isRemoteModal) {
        gl.uniform1fv(u_remote_mode_amp, remote.amplitudes);
      }
    }

    if (remote.active) {
      const rModes = mapFreqToModes(remote.freq, remoteModeMapping);
      gl.uniform1f(u_remote_amplitude, remote.rms);
      gl.uniform1f(u_remote_n, rModes.n);
      gl.uniform1f(u_remote_m, rModes.m);
      gl.uniform1f(u_remote_lineSharpness, remoteCurrentSharpness);
      gl.uniform3f(u_remote_tint, rTintR, rTintG, rTintB);

      const rStrikeElapsedSec = remoteLastStrikeTimeMs > 0 ? (time - remoteLastStrikeTimeMs) * 0.001 : 999.0;
      gl.uniform2f(u_remote_strike_pos, remoteLastStrikePos.x, remoteLastStrikePos.y);
      gl.uniform1f(u_remote_strike_time, rStrikeElapsedSec);
    }

    const strikeElapsedSec = lastStrikeTimeMs > 0 ? (time - lastStrikeTimeMs) * 0.001 : 999.0;
    gl.uniform2f(u_strike_pos, lastStrikePos.x, lastStrikePos.y);
    gl.uniform1f(u_strike_time, strikeElapsedSec);

    gl.uniform2f(u_resolution, canvasEl.width, canvasEl.height);
    gl.uniform1f(u_time, time * 0.001); // time in seconds
    gl.uniform1f(u_amplitude, rms);
    gl.uniform1f(u_n, modes.n);
    gl.uniform1f(u_m, modes.m);
    gl.uniform1f(u_lineSharpness, currentSharpness);
    gl.uniform1f(u_grainAmount, currentGrain);
    gl.uniform3f(u_tint, currentTint.r, currentTint.g, currentTint.b);

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    animationFrameId = requestAnimationFrame(render);
  }

  onMount(() => {
    initWebGL();
    animationFrameId = requestAnimationFrame(render);
    window.addEventListener('resize', resizeCanvas);
  });

  onDestroy(() => {
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    window.removeEventListener('resize', resizeCanvas);
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<canvas 
  bind:this={canvasEl} 
  class="chladni-canvas"
  on:click={handlePlateClick}
  aria-label="Interactive Acoustic Chladni Plate"
></canvas>

<style>
  .chladni-canvas {
    width: 100vw;
    height: 100vh;
    display: block;
    position: fixed;
    top: 0;
    left: 0;
    z-index: 0;
    cursor: crosshair;
  }
</style>
