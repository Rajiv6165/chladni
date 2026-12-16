<script lang="ts">
  import { createEventDispatcher, onDestroy } from 'svelte';
  import {
    NOTE_NAMES,
    type MidiQuantizeMode,
    type MidiScaleName,
    type MidiSettings,
  } from './midiMapping';
  import type { MidiTelemetry } from './MidiController';

  export let settings: MidiSettings;
  export let telemetry: MidiTelemetry;
  export let isOpen: boolean = false;

  const dispatch = createEventDispatcher<{
    enable: void;
    disable: void;
    selectPort: string;
    updateSettings: Partial<MidiSettings>;
    panic: void;
    close: void;
  }>();

  let lampFlash = false;
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSeenSeq = -1;

  $: if (telemetry.activitySeq !== lastSeenSeq && telemetry.activitySeq > 0) {
    lastSeenSeq = telemetry.activitySeq;
    triggerActivityFlash();
  }

  function triggerActivityFlash() {
    lampFlash = true;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      lampFlash = false;
    }, 140);
  }

  onDestroy(() => {
    if (flashTimer) clearTimeout(flashTimer);
  });

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      isOpen = false;
      dispatch('close');
    }
  }

  function handlePortChange(e: Event) {
    const val = (e.target as HTMLSelectElement).value;
    dispatch('selectPort', val);
  }

  function handleChannelChange(e: Event) {
    const ch = Number((e.target as HTMLSelectElement).value);
    dispatch('updateSettings', { channel: ch });
  }

  function handleQuantizeChange(mode: MidiQuantizeMode) {
    dispatch('updateSettings', { quantizeMode: mode });
  }

  function handleScaleChange(e: Event) {
    dispatch('updateSettings', { scale: (e.target as HTMLSelectElement).value as MidiScaleName });
  }

  function handleRootChange(e: Event) {
    dispatch('updateSettings', { rootNote: Number((e.target as HTMLSelectElement).value) });
  }

  function handleNumericInput(field: keyof MidiSettings, e: Event) {
    const raw = Number((e.target as HTMLInputElement).value);
    if (!Number.isFinite(raw)) return;
    dispatch('updateSettings', { [field]: raw } as Partial<MidiSettings>);
  }

  function handleMuteToggle(e: Event) {
    const checked = (e.target as HTMLInputElement).checked;
    dispatch('updateSettings', { muteLocalAudio: checked });
  }
</script>

<svelte:window on:keydown={handleKeydown} />

{#if settings.enabled && telemetry.status === 'ready'}
  <div class="midi-hud" aria-label="Web MIDI Output Telemetry">
    <span
      class="activity-lamp"
      class:ready={telemetry.status === 'ready'}
      class:flash={lampFlash}
      aria-hidden="true"
    ></span>
    <span class="hud-port" title={settings.portName}>{settings.portName}</span>
    <span class="hud-divider" aria-hidden="true">|</span>
    <span class="hud-ch">CH {settings.channel}</span>
    <span class="hud-divider" aria-hidden="true">|</span>
    <span class="hud-last" aria-label="Last MIDI Message">{telemetry.lastMessage}</span>
    <button
      class="hud-btn panic"
      on:click={() => dispatch('panic')}
      title="Send All Notes Off (CC 123) and All Sound Off (CC 120)"
      aria-label="MIDI Panic All Notes Off"
    >
      PANIC
    </button>
    <button
      class="hud-btn"
      on:click={() => { isOpen = !isOpen; }}
      aria-label="Open MIDI Panel"
    >
      MIDI
    </button>
  </div>
{/if}

{#if isOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="midi-backdrop" on:click={() => { isOpen = false; dispatch('close'); }} role="presentation">
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="midi-drawer"
      on:click|stopPropagation
      role="dialog"
      aria-modal="true"
      aria-label="Web MIDI Output Control"
      tabindex="-1"
    >
      <div class="drawer-header">
        <div class="header-left">
          <span
            class="activity-lamp large"
            class:ready={settings.enabled && telemetry.status === 'ready'}
            class:flash={lampFlash}
            class:warn={telemetry.status === 'denied' || telemetry.status === 'no-devices' || telemetry.status === 'unsupported'}
            aria-hidden="true"
          ></span>
          <div>
            <h2 class="drawer-title">MIDI OUTPUT</h2>
            <div class="drawer-status" role="status" aria-live="polite">
              {telemetry.statusMessage}
            </div>
          </div>
        </div>
        <button
          class="close-btn"
          on:click={() => { isOpen = false; dispatch('close'); }}
          aria-label="Close MIDI Panel"
        >
          CLOSE
        </button>
      </div>

      {#if telemetry.status === 'unsupported'}
        <div class="notice-banner warn" role="alert">
          MIDI is not supported in this browser. The rest of Chladni remains fully functional.
        </div>
      {:else}
        <div class="privacy-note">
          <strong>OUTPUT ONLY:</strong> Chladni sends note &amp; control data strictly to the MIDI output port you choose (no sysex, no MIDI input, and remote WebRTC peers never trigger MIDI).
        </div>

        <div class="top-controls">
          {#if !settings.enabled}
            <button class="brass-btn accent" on:click={() => dispatch('enable')}>
              ENABLE WEB MIDI
            </button>
          {:else}
            <button class="brass-btn" on:click={() => dispatch('disable')}>
              DISABLE MIDI
            </button>
          {/if}

          <button
            class="brass-btn panic"
            on:click={() => dispatch('panic')}
            disabled={!settings.enabled || telemetry.status !== 'ready'}
            title="Send Note-Off for tracked notes + CC 123 (All Notes Off) + CC 120 (All Sound Off)"
          >
            PANIC · ALL NOTES OFF
          </button>
        </div>

        {#if settings.enabled}
          {#if telemetry.status === 'denied'}
            <div class="notice-banner warn" role="alert">
              {telemetry.statusMessage}
            </div>
          {:else if telemetry.status === 'no-devices'}
            <div class="notice-banner" role="status">
              {telemetry.statusMessage}
            </div>
          {/if}

          <div class="config-grid">
            <label class="field">
              <span>OUTPUT PORT ({telemetry.ports.length} DETECTED)</span>
              <select
                value={settings.portId}
                on:change={handlePortChange}
                disabled={telemetry.ports.length === 0}
                aria-label="MIDI Output Port"
              >
                {#if telemetry.ports.length === 0}
                  <option value="">No MIDI devices found</option>
                {:else}
                  {#each telemetry.ports as port}
                    <option value={port.id}>{port.name}</option>
                  {/each}
                {/if}
              </select>
            </label>

            <label class="field">
              <span>MIDI CHANNEL</span>
              <select
                value={settings.channel}
                on:change={handleChannelChange}
                aria-label="MIDI Channel"
              >
                {#each Array.from({ length: 16 }, (_, i) => i + 1) as ch}
                  <option value={ch}>Channel {ch}</option>
                {/each}
              </select>
            </label>
          </div>

          <div class="section-box">
            <span class="section-label">PITCH QUANTIZATION (SUBTRACTIVE &amp; MODAL)</span>
            <div class="mode-toggle" role="radiogroup" aria-label="Pitch Quantize Mode">
              <button
                type="button"
                role="radio"
                aria-checked={settings.quantizeMode === 'continuous'}
                class="seg-btn"
                class:active={settings.quantizeMode === 'continuous'}
                on:click={() => handleQuantizeChange('continuous')}
              >
                CONTINUOUS (±{settings.bendRangeSemitones} ST BEND)
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={settings.quantizeMode === 'scale'}
                class="seg-btn"
                class:active={settings.quantizeMode === 'scale'}
                on:click={() => handleQuantizeChange('scale')}
              >
                SCALE SNAP
              </button>
            </div>

            {#if settings.quantizeMode === 'continuous'}
              <div class="config-grid">
                <label class="field">
                  <span>PITCH BEND RANGE (SEMITONES)</span>
                  <input
                    type="number"
                    min="1"
                    max="24"
                    value={settings.bendRangeSemitones}
                    on:change={(e) => handleNumericInput('bendRangeSemitones', e)}
                    aria-label="Pitch Bend Range Semitones"
                  />
                </label>
                <div class="field-hint">
                  Uses 14-bit Pitch Bend [0..16383]. Set your DAW / synth bend range to ±{settings.bendRangeSemitones} semitones.
                </div>
              </div>
            {:else}
              <div class="config-grid">
                <label class="field">
                  <span>ROOT NOTE</span>
                  <select value={settings.rootNote} on:change={handleRootChange} aria-label="Scale Root Note">
                    {#each NOTE_NAMES as name, idx}
                      <option value={idx}>{name}</option>
                    {/each}
                  </select>
                </label>
                <label class="field">
                  <span>SCALE</span>
                  <select value={settings.scale} on:change={handleScaleChange} aria-label="Quantize Scale">
                    <option value="pentatonic">Pentatonic</option>
                    <option value="major">Major</option>
                    <option value="minor">Minor</option>
                    <option value="chromatic">Chromatic</option>
                  </select>
                </label>
              </div>
            {/if}
          </div>

          <div class="section-box">
            <span class="section-label">CONTINUOUS CONTROLLERS &amp; MODAL STRIKES (CC 0–119)</span>
            <div class="cc-grid">
              <label class="field">
                <span>CUTOFF CC</span>
                <input
                  type="number"
                  min="0"
                  max="119"
                  value={settings.cutoffCc}
                  on:change={(e) => handleNumericInput('cutoffCc', e)}
                  aria-label="Filter Cutoff MIDI CC Number"
                />
              </label>
              <label class="field">
                <span>REVERB CC</span>
                <input
                  type="number"
                  min="0"
                  max="119"
                  value={settings.reverbCc}
                  on:change={(e) => handleNumericInput('reverbCc', e)}
                  aria-label="Reverb Depth MIDI CC Number"
                />
              </label>
              <label class="field">
                <span>STRIKE X CC</span>
                <input
                  type="number"
                  min="0"
                  max="119"
                  value={settings.strikeXCc}
                  on:change={(e) => handleNumericInput('strikeXCc', e)}
                  aria-label="Modal Strike X MIDI CC Number"
                />
              </label>
              <label class="field">
                <span>MODAL LEN (MS)</span>
                <input
                  type="number"
                  min="40"
                  max="2000"
                  step="10"
                  value={settings.modalNoteDurationMs}
                  on:change={(e) => handleNumericInput('modalNoteDurationMs', e)}
                  aria-label="Modal Strike Note Duration Milliseconds"
                />
              </label>
            </div>
          </div>

          <label class="mute-row">
            <input
              type="checkbox"
              checked={settings.muteLocalAudio}
              on:change={handleMuteToggle}
            />
            <span>Mute internal synth audio while sending MIDI (play external synth alone)</span>
          </label>

          <div class="telemetry-bar">
            <div class="telem-item">
              <span class="telem-label">LAST MIDI MESSAGE</span>
              <span class="telem-val numeral">{telemetry.lastMessage}</span>
            </div>
            <div class="telem-item">
              <span class="telem-label">OUTPUT RATE</span>
              <span class="telem-val numeral">{telemetry.messagesPerSec} msg/s</span>
            </div>
          </div>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .midi-hud {
    position: absolute;
    top: 16px;
    right: 20px;
    z-index: 16;
    display: flex;
    align-items: center;
    gap: 0.55rem;
    padding: 0.32rem 0.8rem;
    background: rgba(26, 22, 18, 0.92);
    border: 1px solid var(--color-brass-highlight);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.7), inset 0 0 0 1px rgba(212, 184, 150, 0.12);
    border-radius: 3px;
    font-family: var(--font-ui);
    font-size: 0.72rem;
    color: var(--color-ivory);
    white-space: nowrap;
  }

  .hud-port {
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 700;
    color: var(--color-brass-pale);
  }

  .hud-ch {
    color: var(--color-brass-pale);
    letter-spacing: 0.8px;
  }

  .hud-divider {
    opacity: 0.35;
  }

  .hud-last {
    font-family: var(--font-readout);
    font-size: 1rem;
    font-weight: 700;
    min-width: 96px;
    color: var(--color-ivory);
  }

  .hud-btn {
    background: var(--color-brass-panel);
    border: 1px solid var(--color-brass-highlight);
    color: var(--color-ivory);
    font-family: var(--font-ui);
    font-size: 0.65rem;
    letter-spacing: 1px;
    padding: 0.24rem 0.55rem;
    cursor: pointer;
    border-radius: 2px;
  }

  .hud-btn:hover {
    background: var(--color-brass-highlight);
    border-color: var(--color-brass-pale);
  }

  .hud-btn.panic:hover {
    border-color: #e6a23c;
  }

  .activity-lamp {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #332a20;
    border: 1px solid var(--color-brass-highlight);
    flex-shrink: 0;
    transition: background-color 0.08s ease, box-shadow 0.08s ease;
  }

  .activity-lamp.large {
    width: 11px;
    height: 11px;
  }

  .activity-lamp.ready {
    background: var(--color-plate-accent);
    border-color: var(--color-brass-pale);
  }

  .activity-lamp.flash {
    background: var(--color-ivory);
    box-shadow: 0 0 10px var(--color-ivory), 0 0 4px var(--color-plate-accent);
  }

  .activity-lamp.warn {
    background: #c77c43;
    box-shadow: 0 0 6px #c77c43;
  }

  .midi-backdrop {
    position: absolute;
    inset: 0;
    background: rgba(18, 16, 13, 0.78);
    backdrop-filter: blur(4px);
    z-index: 32;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
  }

  .midi-drawer {
    width: 100%;
    max-width: 600px;
    max-height: 90vh;
    overflow-y: auto;
    background: #1a1612;
    border: 2px solid var(--color-brass-pale);
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.9), inset 0 0 0 1px var(--color-brass-highlight);
    border-radius: 4px;
    padding: 1.25rem 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.85rem;
    color: var(--color-ivory);
    font-family: var(--font-ui);
  }

  .drawer-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--color-brass-panel);
    padding-bottom: 0.7rem;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .drawer-title {
    margin: 0;
    font-family: var(--font-readout);
    font-size: 1.55rem;
    letter-spacing: 2px;
    color: var(--color-ivory);
  }

  .drawer-status {
    font-size: 0.72rem;
    color: var(--color-brass-pale);
    letter-spacing: 0.5px;
  }

  .close-btn {
    background: transparent;
    border: 1px solid var(--color-brass-highlight);
    color: var(--color-brass-pale);
    font-family: var(--font-ui);
    font-size: 0.68rem;
    letter-spacing: 1px;
    padding: 0.3rem 0.65rem;
    cursor: pointer;
    border-radius: 2px;
  }

  .close-btn:hover {
    background: var(--color-brass-panel);
    color: var(--color-ivory);
  }

  .privacy-note {
    background: rgba(74, 122, 107, 0.14);
    border: 1px solid var(--color-plate-accent);
    padding: 0.55rem 0.8rem;
    border-radius: 3px;
    font-size: 0.74rem;
    line-height: 1.45;
  }

  .notice-banner {
    background: rgba(58, 46, 34, 0.45);
    border: 1px solid var(--color-brass-highlight);
    padding: 0.65rem 0.85rem;
    border-radius: 3px;
    font-size: 0.78rem;
  }

  .notice-banner.warn {
    border-color: #c77c43;
    background: rgba(139, 90, 43, 0.22);
  }

  .top-controls {
    display: flex;
    gap: 0.75rem;
    flex-wrap: wrap;
  }

  .brass-btn {
    background: var(--color-brass-panel);
    border: 1px solid var(--color-brass-pale);
    color: var(--color-ivory);
    font-family: var(--font-ui);
    font-size: 0.74rem;
    letter-spacing: 1.2px;
    padding: 0.55rem 0.95rem;
    cursor: pointer;
    border-radius: 2px;
  }

  .brass-btn.accent {
    background: rgba(74, 122, 107, 0.35);
    border-color: var(--color-plate-accent);
  }

  .brass-btn.accent:hover:not(:disabled) {
    background: var(--color-plate-accent);
  }

  .brass-btn.panic {
    margin-left: auto;
    border-color: #c77c43;
    background: rgba(139, 90, 43, 0.25);
  }

  .brass-btn:hover:not(:disabled) {
    background: var(--color-brass-highlight);
  }

  .brass-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .config-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.75rem;
    align-items: center;
  }

  .cc-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.6rem;
  }

  .section-box {
    background: rgba(18, 16, 13, 0.55);
    border: 1px solid var(--color-brass-panel);
    padding: 0.75rem;
    border-radius: 3px;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .section-label {
    font-size: 0.66rem;
    letter-spacing: 1.2px;
    color: var(--color-brass-pale);
  }

  .mode-toggle {
    display: flex;
    gap: 0.5rem;
  }

  .seg-btn {
    flex: 1;
    background: #241c16;
    border: 1px solid var(--color-brass-panel);
    color: var(--color-brass-pale);
    font-family: var(--font-ui);
    font-size: 0.72rem;
    letter-spacing: 1px;
    padding: 0.48rem;
    cursor: pointer;
    border-radius: 2px;
  }

  .seg-btn.active {
    background: var(--color-brass-panel);
    border-color: var(--color-brass-pale);
    color: var(--color-ivory);
    font-weight: 700;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.64rem;
    letter-spacing: 0.9px;
    color: var(--color-brass-pale);
  }

  .field-hint {
    font-size: 0.7rem;
    color: var(--color-brass-pale);
    line-height: 1.4;
  }

  select,
  input[type='number'] {
    background: var(--color-base);
    border: 1px solid var(--color-brass-highlight);
    color: var(--color-ivory);
    font-family: var(--font-ui);
    font-size: 0.78rem;
    padding: 0.42rem 0.55rem;
    border-radius: 2px;
    width: 100%;
    box-sizing: border-box;
  }

  .mute-row {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    font-size: 0.76rem;
    color: var(--color-brass-pale);
    cursor: pointer;
  }

  .mute-row input {
    accent-color: var(--color-plate-accent);
  }

  .telemetry-bar {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.65rem;
  }

  .telem-item {
    background: var(--color-base);
    border: 1px solid var(--color-brass-panel);
    padding: 0.55rem 0.8rem;
    border-radius: 3px;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }

  .telem-label {
    font-size: 0.62rem;
    letter-spacing: 1px;
    color: var(--color-brass-pale);
  }

  .telem-val.numeral {
    font-family: var(--font-readout);
    font-size: 1.35rem;
    font-weight: 700;
    color: var(--color-ivory);
  }

  button:focus-visible,
  select:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--color-plate-accent);
    outline-offset: 2px;
  }

  @media (max-width: 600px) {
    .config-grid { grid-template-columns: 1fr; }
    .cc-grid { grid-template-columns: repeat(2, 1fr); }
  }

  @media (prefers-reduced-motion: reduce) {
    .activity-lamp,
    .brass-btn,
    .hud-btn {
      transition: none !important;
      animation: none !important;
    }
  }
</style>
