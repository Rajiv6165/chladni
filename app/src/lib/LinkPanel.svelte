<script lang="ts">
  import { createEventDispatcher, onMount } from 'svelte';
  import {
    type LinkState,
    type PeerMetrics,
    type PeerSessionInfo,
  } from './PeerLink';
  import type { PlatePreset } from './preset';

  export let linkState: LinkState = 'idle';
  export let stateDetail: string = '';
  export let localName: string = 'Player';
  export let stunInput: string = '';
  export let inviteCode: string = '';
  export let inviteLink: string = '';
  export let answerCode: string = '';
  export let peerInfo: PeerSessionInfo | null = null;
  export let metrics: PeerMetrics = {
    rttMs: null,
    txBytesPerSec: 0,
    rxBytesPerSec: 0,
    txMsgsPerSec: 0,
    rxMsgsPerSec: 0,
  };
  export let isOpen: boolean = false;
  export let prefilledInvite: string = '';

  const dispatch = createEventDispatcher<{
    createInvite: void;
    joinInvite: string;
    acceptAnswer: string;
    disconnect: void;
    syncToPeerPlate: PlatePreset;
    updateName: string;
    updateStun: string;
    close: void;
  }>();

  let pasteInviteInput: string = '';
  let pasteAnswerInput: string = '';
  let activeTab: 'host' | 'guest' = 'host';
  let showExplainer: boolean = true;
  let showStunConfig: boolean = false;
  let localError: string = '';
  let copyNotice: string = '';
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  $: if (prefilledInvite) {
    pasteInviteInput = prefilledInvite;
    activeTab = 'guest';
    isOpen = true;
  }

  onMount(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        const dismissed = localStorage.getItem('chladni_link_explainer_dismissed');
        if (dismissed === '1') showExplainer = false;
      }
    } catch {}
  });

  function dismissExplainer() {
    showExplainer = false;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('chladni_link_explainer_dismissed', '1');
      }
    } catch {}
  }

  function showCopyToast(msg: string) {
    copyNotice = msg;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copyNotice = '';
    }, 2500);
  }

  async function copyText(text: string, label: string) {
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showCopyToast(`${label} COPIED`);
      } else {
        window.prompt(`Copy ${label}:`, text);
      }
    } catch {
      window.prompt(`Copy ${label}:`, text);
    }
  }

  function handleCreateInvite() {
    localError = '';
    activeTab = 'host';
    dispatch('updateName', localName);
    dispatch('updateStun', stunInput);
    dispatch('createInvite');
  }

  function handleJoinInvite() {
    localError = '';
    const trimmed = pasteInviteInput.trim();
    if (!trimmed) {
      localError = 'Paste the host invite code first.';
      return;
    }
    dispatch('updateName', localName);
    dispatch('updateStun', stunInput);
    dispatch('joinInvite', trimmed);
  }

  function handleAcceptAnswer() {
    localError = '';
    const trimmed = pasteAnswerInput.trim();
    if (!trimmed) {
      localError = 'Paste the guest answer code first.';
      return;
    }
    dispatch('acceptAnswer', trimmed);
  }

  function handleDisconnect() {
    localError = '';
    pasteInviteInput = '';
    pasteAnswerInput = '';
    dispatch('disconnect');
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      isOpen = false;
      dispatch('close');
    }
  }

  function formatKbps(bytesPerSec: number): string {
    return `${(bytesPerSec / 1024).toFixed(2)} KB/s`;
  }

  function stateLabel(st: LinkState): string {
    switch (st) {
      case 'idle': return 'SOLO / STANDBY';
      case 'gathering': return 'GATHERING ICE';
      case 'waiting-for-answer': return 'AWAITING ANSWER';
      case 'connecting': return 'HANDSHAKING';
      case 'connected': return 'LINKED';
      case 'failed': return 'LINK FAILED';
      case 'disconnected': return 'DISCONNECTED';
      case 'incompatible': return 'VERSION MISMATCH';
    }
  }
</script>

<svelte:window on:keydown={handleKeydown} />

{#if linkState === 'connected' && peerInfo}
  <div class="linked-hud" aria-label="Active Peer Link Telemetry">
    <span class="lamp lit" aria-hidden="true"></span>
    <span class="hud-peer">{peerInfo.name}</span>
    <span class="hud-divider" aria-hidden="true">|</span>
    <span class="hud-plate" title="Peer active plate">{peerInfo.plateName}</span>
    <span class="hud-divider" aria-hidden="true">|</span>
    <span class="hud-rtt" aria-label="Round-trip latency">
      {metrics.rttMs !== null ? `${metrics.rttMs} ms` : '-- ms'}
    </span>
    {#if peerInfo.remotePlate}
      <button
        class="hud-btn"
        on:click={() => peerInfo?.remotePlate && dispatch('syncToPeerPlate', peerInfo.remotePlate)}
        title="Adopt peer's plate preset locally"
      >
        SYNC PLATE
      </button>
    {/if}
    <button
      class="hud-btn"
      on:click={() => { isOpen = !isOpen; }}
      aria-label="Open Link Panel"
    >
      LINK PANEL
    </button>
    <button
      class="hud-btn danger"
      on:click={handleDisconnect}
      aria-label="Disconnect Peer"
    >
      DISCONNECT
    </button>
  </div>
{/if}

{#if isOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="link-backdrop" on:click={() => { isOpen = false; dispatch('close'); }} role="presentation">
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="link-drawer"
      on:click|stopPropagation
      role="dialog"
      aria-modal="true"
      aria-label="Shared Plate Peer-to-Peer Link"
      tabindex="-1"
    >
      <div class="drawer-header">
        <div class="header-left">
          <span
            class="lamp"
            class:lit={linkState === 'connected'}
            class:busy={linkState === 'gathering' || linkState === 'waiting-for-answer' || linkState === 'connecting'}
            class:error={linkState === 'failed' || linkState === 'incompatible'}
            aria-hidden="true"
          ></span>
          <div>
            <h2 class="drawer-title">SHARED PLATE · LINK</h2>
            <div class="drawer-status" role="status" aria-live="polite">
              {stateLabel(linkState)}
              {#if stateDetail}
                <span class="status-detail">— {stateDetail}</span>
              {/if}
            </div>
          </div>
        </div>
        <button
          class="close-btn"
          on:click={() => { isOpen = false; dispatch('close'); }}
          aria-label="Close Link Panel"
        >
          CLOSE
        </button>
      </div>

      {#if showExplainer}
        <div class="explainer-box">
          <div class="explainer-head">
            <span>HOW TO PLAY TOGETHER (NO SERVER)</span>
            <button class="dismiss-btn" on:click={dismissExplainer} aria-label="Dismiss guide">DISMISS</button>
          </div>
          <p>
            <strong>Step 1:</strong> Host clicks <em>Create Invite</em> and sends the invite code or link to a partner.
            <br />
            <strong>Step 2:</strong> Guest pastes the invite under <em>Join Session</em>, generates an answer code, and sends it back to the Host to connect.
          </p>
        </div>
      {/if}

      <div class="privacy-note">
        <strong>PRIVACY &amp; LIMITS:</strong> Only lightweight synth control events and plate presets travel peer-to-peer. Your webcam, hand landmarks, and audio never leave your device. Connections use free public STUN servers only (no TURN relay)—strict or symmetric NAT firewalls may block direct connections.
      </div>

      {#if linkState === 'connected' && peerInfo}
        <div class="connected-card">
          <div class="metric-grid">
            <div class="metric-cell">
              <span class="metric-label">PARTNER</span>
              <span class="metric-value text">{peerInfo.name}</span>
            </div>
            <div class="metric-cell">
              <span class="metric-label">PARTNER PLATE</span>
              <span class="metric-value text">{peerInfo.plateName} ({peerInfo.engine.toUpperCase()})</span>
            </div>
            <div class="metric-cell">
              <span class="metric-label">ROUND-TRIP TIME</span>
              <span class="metric-value numeral">{metrics.rttMs !== null ? `${metrics.rttMs} ms` : '— ms'}</span>
            </div>
            <div class="metric-cell">
              <span class="metric-label">TRAFFIC (TX / RX)</span>
              <span class="metric-value numeral">{formatKbps(metrics.txBytesPerSec)} / {formatKbps(metrics.rxBytesPerSec)}</span>
            </div>
          </div>

          <p class="latency-note">
            Musical tightness depends on network RTT. Sub-40 ms feels rhythmic; higher RTT suits ambient cymatic textures.
          </p>

          <div class="action-row">
            {#if peerInfo.remotePlate}
              <button
                class="brass-btn accent"
                on:click={() => peerInfo?.remotePlate && dispatch('syncToPeerPlate', peerInfo.remotePlate)}
              >
                SYNC LOCAL PLATE TO PARTNER
              </button>
            {/if}
            <button class="brass-btn danger" on:click={handleDisconnect}>
              DISCONNECT SESSION
            </button>
          </div>
        </div>
      {:else}
        <div class="identity-row">
          <label class="field-group">
            <span>DISPLAY NAME</span>
            <input
              type="text"
              maxlength="24"
              bind:value={localName}
              on:blur={() => dispatch('updateName', localName)}
              placeholder="Player"
              aria-label="Your display name"
            />
          </label>
          <button
            class="text-toggle"
            type="button"
            on:click={() => { showStunConfig = !showStunConfig; }}
          >
            {showStunConfig ? 'HIDE STUN SERVERS' : 'STUN CONFIG'}
          </button>
        </div>

        {#if showStunConfig}
          <div class="stun-box">
            <label class="field-group">
              <span>PUBLIC STUN SERVERS (COMMA-SEPARATED, NO TURN)</span>
              <input
                type="text"
                bind:value={stunInput}
                on:blur={() => dispatch('updateStun', stunInput)}
                aria-label="Public STUN server URLs"
              />
            </label>
          </div>
        {/if}

        <div class="mode-tabs" role="tablist" aria-label="Connection Role">
          <button
            role="tab"
            aria-selected={activeTab === 'host'}
            class="mode-tab"
            class:active={activeTab === 'host'}
            on:click={() => { activeTab = 'host'; }}
          >
            HOST SESSION
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'guest'}
            class="mode-tab"
            class:active={activeTab === 'guest'}
            on:click={() => { activeTab = 'guest'; }}
          >
            JOIN SESSION
          </button>
        </div>

        {#if activeTab === 'host'}
          <div class="flow-panel">
            <div class="action-row">
              <button
                class="brass-btn accent"
                on:click={handleCreateInvite}
                disabled={linkState === 'gathering'}
              >
                {linkState === 'gathering' ? 'GATHERING CANDIDATES...' : 'CREATE INVITE'}
              </button>
              {#if linkState === 'failed' || linkState === 'disconnected' || linkState === 'incompatible'}
                <button class="brass-btn" on:click={handleDisconnect}>RESET / RETRY</button>
              {/if}
            </div>

            {#if inviteCode}
              <div class="code-block">
                <span class="block-label">1. SHARE INVITE WITH PARTNER</span>
                <textarea
                  readonly
                  rows="3"
                  value={inviteCode}
                  aria-label="Generated WebRTC invite code"
                ></textarea>
                <div class="action-row">
                  <button class="brass-btn" on:click={() => copyText(inviteCode, 'INVITE CODE')}>COPY CODE</button>
                  <button class="brass-btn" on:click={() => copyText(inviteLink, 'INVITE LINK')}>COPY #LINK URL</button>
                </div>
              </div>

              <div class="code-block">
                <label class="field-group">
                  <span>2. PASTE PARTNER'S ANSWER CODE</span>
                  <textarea
                    rows="3"
                    bind:value={pasteAnswerInput}
                    placeholder="Paste CH1.... answer code from your partner"
                    aria-label="Partner answer code input"
                  ></textarea>
                </label>
                <button class="brass-btn accent" on:click={handleAcceptAnswer}>
                  COMPLETE CONNECTION
                </button>
              </div>
            {/if}
          </div>
        {:else}
          <div class="flow-panel">
            <div class="code-block">
              <label class="field-group">
                <span>1. PASTE HOST INVITE CODE</span>
                <textarea
                  rows="3"
                  bind:value={pasteInviteInput}
                  placeholder="Paste CH1.... invite code here"
                  aria-label="Host invite code input"
                ></textarea>
              </label>
              <div class="action-row">
                <button
                  class="brass-btn accent"
                  on:click={handleJoinInvite}
                  disabled={linkState === 'gathering'}
                >
                  {linkState === 'gathering' ? 'GENERATING ANSWER...' : 'ACCEPT INVITE & CREATE ANSWER'}
                </button>
                {#if linkState === 'failed' || linkState === 'disconnected' || linkState === 'incompatible'}
                  <button class="brass-btn" on:click={handleDisconnect}>RESET / RETRY</button>
                {/if}
              </div>
            </div>

            {#if answerCode}
              <div class="code-block">
                <span class="block-label">2. SEND THIS ANSWER CODE BACK TO HOST</span>
                <textarea
                  readonly
                  rows="3"
                  value={answerCode}
                  aria-label="Generated WebRTC answer code"
                ></textarea>
                <button class="brass-btn" on:click={() => copyText(answerCode, 'ANSWER CODE')}>
                  COPY ANSWER CODE
                </button>
              </div>
            {/if}
          </div>
        {/if}

        {#if localError || (linkState === 'failed' && stateDetail) || linkState === 'incompatible'}
          <div class="error-banner" role="alert">
            {localError || stateDetail}
          </div>
        {/if}
      {/if}

      {#if copyNotice}
        <div class="copy-toast" role="status">{copyNotice}</div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .linked-hud {
    position: absolute;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 16;
    display: flex;
    align-items: center;
    gap: 0.65rem;
    padding: 0.35rem 0.9rem;
    background: rgba(26, 22, 18, 0.92);
    border: 1px solid var(--color-plate-accent);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.7), inset 0 0 0 1px rgba(212, 184, 150, 0.15);
    border-radius: 3px;
    font-family: var(--font-ui);
    font-size: 0.75rem;
    color: var(--color-ivory);
    white-space: nowrap;
  }

  .hud-peer {
    font-weight: 700;
    letter-spacing: 1px;
    color: var(--color-brass-pale);
  }

  .hud-plate {
    color: var(--color-ivory);
    opacity: 0.85;
  }

  .hud-divider {
    opacity: 0.35;
  }

  .hud-rtt {
    font-family: var(--font-readout);
    font-size: 1.05rem;
    font-weight: 700;
    color: var(--color-ivory);
    min-width: 48px;
    text-align: center;
  }

  .hud-btn {
    background: var(--color-brass-panel);
    border: 1px solid var(--color-brass-highlight);
    color: var(--color-ivory);
    font-family: var(--font-ui);
    font-size: 0.65rem;
    letter-spacing: 1px;
    padding: 0.25rem 0.55rem;
    cursor: pointer;
    border-radius: 2px;
  }

  .hud-btn:hover {
    border-color: var(--color-brass-pale);
    background: var(--color-brass-highlight);
  }

  .hud-btn.danger:hover {
    background: rgba(139, 90, 43, 0.55);
    border-color: #e6a23c;
  }

  .lamp {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #332a20;
    border: 1px solid var(--color-brass-highlight);
    flex-shrink: 0;
  }

  .lamp.lit {
    background: var(--color-plate-accent);
    border-color: var(--color-ivory);
    box-shadow: 0 0 8px var(--color-plate-accent);
  }

  .lamp.busy {
    background: #d4b896;
    box-shadow: 0 0 8px #d4b896;
  }

  .lamp.error {
    background: #c77c43;
    box-shadow: 0 0 8px #c77c43;
  }

  .link-backdrop {
    position: absolute;
    inset: 0;
    background: rgba(18, 16, 13, 0.78);
    backdrop-filter: blur(4px);
    z-index: 30;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
  }

  .link-drawer {
    width: 100%;
    max-width: 580px;
    max-height: 90vh;
    overflow-y: auto;
    background: #1a1612;
    border: 2px solid var(--color-brass-pale);
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.9), inset 0 0 0 1px var(--color-brass-highlight);
    border-radius: 4px;
    padding: 1.25rem 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
    color: var(--color-ivory);
    font-family: var(--font-ui);
  }

  .drawer-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--color-brass-panel);
    padding-bottom: 0.75rem;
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
    letter-spacing: 1.2px;
    color: var(--color-brass-pale);
  }

  .status-detail {
    color: var(--color-ivory);
    opacity: 0.8;
    letter-spacing: 0.4px;
  }

  .close-btn,
  .dismiss-btn,
  .text-toggle {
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

  .close-btn:hover,
  .dismiss-btn:hover,
  .text-toggle:hover {
    background: var(--color-brass-panel);
    color: var(--color-ivory);
  }

  .explainer-box {
    background: rgba(58, 46, 34, 0.4);
    border: 1px solid var(--color-brass-highlight);
    padding: 0.75rem 0.9rem;
    border-radius: 3px;
    font-size: 0.8rem;
    line-height: 1.5;
  }

  .explainer-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.35rem;
    font-size: 0.7rem;
    letter-spacing: 1.2px;
    color: var(--color-brass-pale);
  }

  .explainer-box p {
    margin: 0;
  }

  .privacy-note {
    background: rgba(74, 122, 107, 0.14);
    border: 1px solid var(--color-plate-accent);
    padding: 0.6rem 0.85rem;
    border-radius: 3px;
    font-size: 0.74rem;
    line-height: 1.45;
    color: var(--color-ivory);
  }

  .identity-row {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 0.75rem;
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    flex: 1;
    font-size: 0.68rem;
    letter-spacing: 1px;
    color: var(--color-brass-pale);
  }

  .block-label {
    font-size: 0.68rem;
    letter-spacing: 1px;
    color: var(--color-brass-pale);
  }

  input[type='text'],
  textarea {
    width: 100%;
    box-sizing: border-box;
    background: var(--color-base);
    border: 1px solid var(--color-brass-highlight);
    color: var(--color-ivory);
    font-family: var(--font-ui);
    font-size: 0.78rem;
    padding: 0.5rem 0.65rem;
    border-radius: 2px;
    resize: vertical;
  }

  .mode-tabs {
    display: flex;
    gap: 0.5rem;
    border-bottom: 1px solid var(--color-brass-panel);
    padding-bottom: 0.5rem;
  }

  .mode-tab {
    flex: 1;
    background: #241c16;
    border: 1px solid var(--color-brass-panel);
    color: var(--color-brass-pale);
    font-family: var(--font-ui);
    font-size: 0.74rem;
    letter-spacing: 1.4px;
    padding: 0.55rem;
    cursor: pointer;
    border-radius: 2px;
  }

  .mode-tab.active {
    background: var(--color-brass-panel);
    border-color: var(--color-brass-pale);
    color: var(--color-ivory);
    font-weight: 700;
  }

  .flow-panel,
  .code-block,
  .connected-card {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
  }

  .code-block {
    background: rgba(18, 16, 13, 0.55);
    border: 1px solid var(--color-brass-panel);
    padding: 0.75rem;
    border-radius: 3px;
  }

  .action-row {
    display: flex;
    gap: 0.65rem;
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

  .brass-btn:hover:not(:disabled) {
    background: var(--color-brass-highlight);
  }

  .brass-btn:disabled {
    opacity: 0.5;
    cursor: wait;
  }

  .metric-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.6rem;
  }

  .metric-cell {
    background: var(--color-base);
    border: 1px solid var(--color-brass-panel);
    padding: 0.65rem 0.8rem;
    border-radius: 3px;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .metric-label {
    font-size: 0.64rem;
    letter-spacing: 1.2px;
    color: var(--color-brass-pale);
  }

  .metric-value.numeral {
    font-family: var(--font-readout);
    font-size: 1.45rem;
    font-weight: 700;
    color: var(--color-ivory);
  }

  .metric-value.text {
    font-size: 0.86rem;
    font-weight: 600;
    color: var(--color-ivory);
  }

  .latency-note {
    margin: 0;
    font-size: 0.74rem;
    color: var(--color-brass-pale);
  }

  .error-banner {
    background: rgba(139, 90, 43, 0.25);
    border: 1px solid #c77c43;
    color: var(--color-ivory);
    padding: 0.6rem 0.8rem;
    border-radius: 3px;
    font-size: 0.78rem;
  }

  .copy-toast {
    align-self: center;
    background: var(--color-plate-accent);
    color: var(--color-ivory);
    padding: 0.35rem 0.9rem;
    border-radius: 2px;
    font-size: 0.72rem;
    letter-spacing: 1.5px;
  }

  button:focus-visible,
  input:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--color-plate-accent);
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    .lamp,
    .brass-btn,
    .hud-btn {
      transition: none !important;
      animation: none !important;
    }
  }
</style>
