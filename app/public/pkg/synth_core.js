/* @ts-self-types="./synth_core.d.ts" */

export class WasmSynth {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmSynthFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmsynth_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get_engine_mode() {
        const ret = wasm.wasmsynth_get_engine_mode(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Float32Array} output_buffer
     */
    get_mode_amplitudes(output_buffer) {
        var ptr0 = passArrayF32ToWasm0(output_buffer, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        wasm.wasmsynth_get_mode_amplitudes(this.__wbg_ptr, ptr0, len0, output_buffer);
    }
    /**
     * @param {Float32Array} output_buffer
     */
    get_mode_table(output_buffer) {
        var ptr0 = passArrayF32ToWasm0(output_buffer, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        wasm.wasmsynth_get_mode_table(this.__wbg_ptr, ptr0, len0, output_buffer);
    }
    /**
     * @param {Float32Array} output_buffer
     */
    get_remote_mode_amplitudes(output_buffer) {
        var ptr0 = passArrayF32ToWasm0(output_buffer, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        wasm.wasmsynth_get_remote_mode_amplitudes(this.__wbg_ptr, ptr0, len0, output_buffer);
    }
    /**
     * @returns {number}
     */
    get_remote_rms() {
        const ret = wasm.wasmsynth_get_remote_rms(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} sample_rate
     */
    constructor(sample_rate) {
        const ret = wasm.wasmsynth_new(sample_rate);
        this.__wbg_ptr = ret;
        WasmSynthFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {number} freq
     */
    note_off(freq) {
        wasm.wasmsynth_note_off(this.__wbg_ptr, freq);
    }
    /**
     * @param {number} freq
     * @param {number} velocity
     */
    note_on(freq, velocity) {
        wasm.wasmsynth_note_on(this.__wbg_ptr, freq, velocity);
    }
    /**
     * @param {Float32Array} output_buffer
     */
    process(output_buffer) {
        var ptr0 = passArrayF32ToWasm0(output_buffer, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        wasm.wasmsynth_process(this.__wbg_ptr, ptr0, len0, output_buffer);
    }
    /**
     * @returns {number}
     */
    remote_get_engine_mode() {
        const ret = wasm.wasmsynth_remote_get_engine_mode(this.__wbg_ptr);
        return ret;
    }
    remote_release_all() {
        wasm.wasmsynth_remote_release_all(this.__wbg_ptr);
    }
    /**
     * @param {number} attack_sec
     * @param {number} decay_sec
     * @param {number} sustain
     * @param {number} release_sec
     */
    remote_set_adsr(attack_sec, decay_sec, sustain, release_sec) {
        wasm.wasmsynth_remote_set_adsr(this.__wbg_ptr, attack_sec, decay_sec, sustain, release_sec);
    }
    /**
     * @param {number} brightness
     */
    remote_set_brightness(brightness) {
        wasm.wasmsynth_remote_set_brightness(this.__wbg_ptr, brightness);
    }
    /**
     * @param {number} tilt
     */
    remote_set_damping_tilt(tilt) {
        wasm.wasmsynth_remote_set_damping_tilt(this.__wbg_ptr, tilt);
    }
    /**
     * @param {number} decay
     */
    remote_set_decay(decay) {
        wasm.wasmsynth_remote_set_decay(this.__wbg_ptr, decay);
    }
    /**
     * @param {number} feedback
     */
    remote_set_delay_feedback(feedback) {
        wasm.wasmsynth_remote_set_delay_feedback(this.__wbg_ptr, feedback);
    }
    /**
     * @param {number} delay_ms
     */
    remote_set_delay_time(delay_ms) {
        wasm.wasmsynth_remote_set_delay_time(this.__wbg_ptr, delay_ms);
    }
    /**
     * @param {number} cents
     */
    remote_set_detune(cents) {
        wasm.wasmsynth_remote_set_detune(this.__wbg_ptr, cents);
    }
    /**
     * @param {boolean} enabled
     */
    remote_set_enabled(enabled) {
        wasm.wasmsynth_remote_set_enabled(this.__wbg_ptr, enabled);
    }
    /**
     * @param {number} mode
     */
    remote_set_engine_mode(mode) {
        wasm.wasmsynth_remote_set_engine_mode(this.__wbg_ptr, mode);
    }
    /**
     * @param {number} cutoff
     */
    remote_set_filter_cutoff(cutoff) {
        wasm.wasmsynth_remote_set_filter_cutoff(this.__wbg_ptr, cutoff);
    }
    /**
     * @param {number} resonance
     */
    remote_set_filter_resonance(resonance) {
        wasm.wasmsynth_remote_set_filter_resonance(this.__wbg_ptr, resonance);
    }
    /**
     * @param {number} gain
     */
    remote_set_master_gain(gain) {
        wasm.wasmsynth_remote_set_master_gain(this.__wbg_ptr, gain);
    }
    /**
     * @param {number} mat_id
     */
    remote_set_material(mat_id) {
        wasm.wasmsynth_remote_set_material(this.__wbg_ptr, mat_id);
    }
    /**
     * @param {number} count
     */
    remote_set_mode_count(count) {
        wasm.wasmsynth_remote_set_mode_count(this.__wbg_ptr, count);
    }
    /**
     * @param {number} mix
     */
    remote_set_reverb_mix(mix) {
        wasm.wasmsynth_remote_set_reverb_mix(this.__wbg_ptr, mix);
    }
    /**
     * @param {number} waveform
     */
    remote_set_waveform(waveform) {
        wasm.wasmsynth_remote_set_waveform(this.__wbg_ptr, waveform);
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} velocity
     * @param {number} freq
     */
    remote_strike(x, y, velocity, freq) {
        wasm.wasmsynth_remote_strike(this.__wbg_ptr, x, y, velocity, freq);
    }
    /**
     * @param {number} freq
     * @param {number} cutoff
     * @param {number} reverb
     * @param {boolean} gate
     */
    remote_voice_state(freq, cutoff, reverb, gate) {
        wasm.wasmsynth_remote_voice_state(this.__wbg_ptr, freq, cutoff, reverb, gate);
    }
    /**
     * @param {number} attack_sec
     * @param {number} decay_sec
     * @param {number} sustain
     * @param {number} release_sec
     */
    set_adsr(attack_sec, decay_sec, sustain, release_sec) {
        wasm.wasmsynth_set_adsr(this.__wbg_ptr, attack_sec, decay_sec, sustain, release_sec);
    }
    /**
     * @param {number} brightness
     */
    set_brightness(brightness) {
        wasm.wasmsynth_set_brightness(this.__wbg_ptr, brightness);
    }
    /**
     * @param {number} tilt
     */
    set_damping_tilt(tilt) {
        wasm.wasmsynth_set_damping_tilt(this.__wbg_ptr, tilt);
    }
    /**
     * @param {number} decay
     */
    set_decay(decay) {
        wasm.wasmsynth_set_decay(this.__wbg_ptr, decay);
    }
    /**
     * @param {number} feedback
     */
    set_delay_feedback(feedback) {
        wasm.wasmsynth_set_delay_feedback(this.__wbg_ptr, feedback);
    }
    /**
     * @param {number} delay_ms
     */
    set_delay_time(delay_ms) {
        wasm.wasmsynth_set_delay_time(this.__wbg_ptr, delay_ms);
    }
    /**
     * @param {number} cents
     */
    set_detune(cents) {
        wasm.wasmsynth_set_detune(this.__wbg_ptr, cents);
    }
    /**
     * @param {number} mode
     */
    set_engine_mode(mode) {
        wasm.wasmsynth_set_engine_mode(this.__wbg_ptr, mode);
    }
    /**
     * @param {number} cutoff
     */
    set_filter_cutoff(cutoff) {
        wasm.wasmsynth_set_filter_cutoff(this.__wbg_ptr, cutoff);
    }
    /**
     * @param {number} resonance
     */
    set_filter_resonance(resonance) {
        wasm.wasmsynth_set_filter_resonance(this.__wbg_ptr, resonance);
    }
    /**
     * @param {number} gain
     */
    set_master_gain(gain) {
        wasm.wasmsynth_set_master_gain(this.__wbg_ptr, gain);
    }
    /**
     * @param {number} mat_id
     */
    set_material(mat_id) {
        wasm.wasmsynth_set_material(this.__wbg_ptr, mat_id);
    }
    /**
     * @param {number} count
     */
    set_mode_count(count) {
        wasm.wasmsynth_set_mode_count(this.__wbg_ptr, count);
    }
    /**
     * @param {number} mix
     */
    set_reverb_mix(mix) {
        wasm.wasmsynth_set_reverb_mix(this.__wbg_ptr, mix);
    }
    /**
     * @param {number} waveform
     */
    set_waveform(waveform) {
        wasm.wasmsynth_set_waveform(this.__wbg_ptr, waveform);
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} velocity
     * @param {number} freq
     */
    strike(x, y, velocity, freq) {
        wasm.wasmsynth_strike(this.__wbg_ptr, x, y, velocity, freq);
    }
}
if (Symbol.dispose) WasmSynth.prototype[Symbol.dispose] = WasmSynth.prototype.free;
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_copy_to_typed_array_cccd104be8cf0b8d: function(arg0, arg1, arg2) {
            new Uint8Array(arg2.buffer, arg2.byteOffset, arg2.byteLength).set(getArrayU8FromWasm0(arg0, arg1));
        },
        __wbg___wbindgen_throw_5d9e815e6fdf150f: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./synth_core_bg.js": import0,
    };
}

const WasmSynthFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmsynth_free(ptr, 1));

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedFloat32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('synth_core_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
