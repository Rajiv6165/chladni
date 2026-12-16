<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { audioEngine } from "./lib/AudioEngine";
  import { HandTracker } from "./lib/HandTracker";
  import { GestureMapper } from "./lib/GestureMapper";
  import { DrawingUtils, HandLandmarker } from "@mediapipe/tasks-vision";
  import ChladniVisualizer from "./lib/ChladniVisualizer.svelte";
  import RotaryDial from "./lib/RotaryDial.svelte";
  import RecordControl from "./lib/RecordControl.svelte";
  import TakePanel from "./lib/TakePanel.svelte";
  import PlateSelector from "./lib/PlateSelector.svelte";
  import LinkPanel from "./lib/LinkPanel.svelte";
  import MidiPanel from "./lib/MidiPanel.svelte";
  import {
    MidiController,
    isWebMidiSupported,
    type MidiTelemetry,
  } from "./lib/MidiController";
  import type { MidiSettings } from "./lib/midiMapping";
  import {
    PeerLink,
    type LinkState,
    type PeerMetrics,
    type PeerSessionInfo,
  } from "./lib/PeerLink";
  import { urlHashToSignalCode, DEFAULT_STUN_URLS } from "./lib/rtcProtocol";
  import {
    FACTORY_PLATES,
    type PlatePreset,
    type MaterialType,
  } from "./lib/preset";
  import {
    MediaRecorderController,
    type TakeResult,
    type RecordingState,
  } from "./lib/MediaRecorderController";
  import "./app.css";

  let videoEl: HTMLVideoElement;
  let canvasEl: HTMLCanvasElement;
  let canvasCtx: CanvasRenderingContext2D;
  let drawingUtils: DrawingUtils;

  let handTracker = new HandTracker();
  let gestureMapper = new GestureMapper();

  let isInitializing = false;
  let loadingState = "";
  let initError = "";
  let fallbackMode = false;
  let isAudioReady = false;
  let hasStarted = false;
  let showHelp = false;

  let compatibilityChecks = {
    webgl2: false,
    wasm: false,
    audioWorklet: false,
    getUserMedia: false,
    checked: false,
  };
  $: isCompatible =
    compatibilityChecks.checked &&
    compatibilityChecks.webgl2 &&
    compatibilityChecks.wasm &&
    compatibilityChecks.audioWorklet;

  let activeHands = { left: false, right: false };
  let leftHandIndex: number | null = null;
  let rightHandIndex: number | null = null;

  const leftHandStyle = {
    connector: "rgba(212, 184, 150, 0.4)", // --color-brass-pale
    landmark: "rgba(74, 122, 107, 0.8)", // --color-plate-accent
  };
  const rightHandStyle = {
    connector: "rgba(139, 90, 43, 0.6)", // --color-brass-highlight
    landmark: "rgba(232, 220, 196, 0.8)", // --color-ivory
  };

  // Active Plate Preset State
  let activePlate: PlatePreset = FACTORY_PLATES[0];
  let isPlateModified = false;
  let isApplyingPlate = false;
  let plateSelectorComponent: PlateSelector;

  // Normalized dial values (0.0 to 1.0)
  let cutoffNorm = Math.log10(FACTORY_PLATES[0].sound.filterCutoff / 100) / 2;
  let resonanceNorm = FACTORY_PLATES[0].sound.filterResonance;
  let reverbNorm = FACTORY_PLATES[0].sound.reverbMix;

  // Phase 9 Modal-specific dial states
  let modalDecayNorm = 0.35; // 0.1s to 10.0s (0.1 + norm * 9.9)
  let modalBrightnessNorm = 0.7; // 0.1 to 1.0 (0.1 + norm * 0.9)
  let activeMaterial: MaterialType = "brass";

  // Dragging state to prevent gesture override
  let isDraggingCutoff = false;
  let isDraggingResonance = false;
  let isDraggingReverb = false;
  let isDraggingDecay = false;
  let isDraggingBrightness = false;

  let currentNoteFreq = 0;

  // Session recording state
  let visualizerComponent: ChladniVisualizer;
  const recorder = new MediaRecorderController();

  let recState: RecordingState = "idle";
  let recElapsed = 0;
  let recIsWarning = false;
  let recRemaining = 180;
  let recFormatLabel = MediaRecorderController.getBestSupportedMimeType().label;
  let includeInset = false;
  let currentTake: TakeResult | null = null;

  // Phase 10 Shared Plate (WebRTC Peer Link) state
  let isLinkOpen = false;
  let prefilledInvite = "";
  let linkState: LinkState = "idle";
  let linkStateDetail = "";
  let linkLocalName = "Player";
  let linkStunInput = DEFAULT_STUN_URLS.join(", ");
  let linkInviteCode = "";
  let linkInviteLink = "";
  let linkAnswerCode = "";
  let linkPeerInfo: PeerSessionInfo | null = null;
  let linkMetrics: PeerMetrics = {
    rttMs: null,
    txBytesPerSec: 0,
    rxBytesPerSec: 0,
    txMsgsPerSec: 0,
    rxMsgsPerSec: 0,
  };
  let isLocalGateActive = false;
  const peerLink = new PeerLink();

  // Phase 11 Web MIDI Output state
  let isMidiOpen = false;
  const midiController = new MidiController();
  let midiSettings: MidiSettings = midiController.settings;
  let midiTelemetry: MidiTelemetry = {
    status: isWebMidiSupported() ? "disabled" : "unsupported",
    statusMessage: midiController.statusMessage,
    ports: [],
    lastMessage: "—",
    messagesPerSec: 0,
    activitySeq: 0,
  };

  function ftom(freqHz: number): number {
    if (!Number.isFinite(freqHz) || freqHz <= 0) return 60;
    return 69 + 12 * Math.log2(freqHz / 440);
  }

  $: cutoffActual = 100 * Math.pow(10, 2 * cutoffNorm); // 100 to 10000 Hz
  $: modalDecayActual = 0.1 + modalDecayNorm * 9.9;
  $: modalBrightnessActual = 0.1 + modalBrightnessNorm * 0.9;

  $: {
    if (isAudioReady && activePlate.engine !== "modal") {
      audioEngine.setCutoff(cutoffActual);
      if (!isApplyingPlate && (isDraggingCutoff || activePlate)) {
        checkModified();
      }
    }
  }

  $: {
    if (isAudioReady && activePlate.engine !== "modal") {
      audioEngine.setResonance(resonanceNorm);
      if (!isApplyingPlate && (isDraggingResonance || activePlate)) {
        checkModified();
      }
    }
  }

  $: {
    if (isAudioReady) {
      audioEngine.setReverb(reverbNorm);
      if (!isApplyingPlate && (isDraggingReverb || activePlate)) {
        checkModified();
      }
    }
  }

  $: {
    if (isAudioReady && activePlate.engine === "modal") {
      audioEngine.setModalDecay(modalDecayActual);
      if (!isApplyingPlate && (isDraggingDecay || activePlate)) {
        checkModified();
      }
    }
  }

  $: {
    if (isAudioReady && activePlate.engine === "modal") {
      audioEngine.setBrightness(modalBrightnessActual);
      if (!isApplyingPlate && (isDraggingBrightness || activePlate)) {
        checkModified();
      }
    }
  }

  function checkModified() {
    if (!activePlate || isApplyingPlate) return;
    if (activePlate.engine === "modal") {
      const origDecay = activePlate.modal?.decay ?? 2.0;
      const origBright = activePlate.modal?.brightness ?? 0.7;
      const origRev = activePlate.sound.reverbMix;
      if (
        Math.abs(modalDecayActual - origDecay) > 0.15 ||
        Math.abs(modalBrightnessActual - origBright) > 0.05 ||
        Math.abs(reverbNorm - origRev) > 0.03 ||
        activeMaterial !== (activePlate.modal?.material ?? "brass")
      ) {
        isPlateModified = true;
      }
    } else {
      const cutoffDiff = Math.abs(
        cutoffActual - activePlate.sound.filterCutoff,
      );
      const resDiff = Math.abs(
        resonanceNorm - activePlate.sound.filterResonance,
      );
      const revDiff = Math.abs(reverbNorm - activePlate.sound.reverbMix);
      if (cutoffDiff > 25 || resDiff > 0.03 || revDiff > 0.03) {
        isPlateModified = true;
      }
    }
  }

  function applyLoadedPlate(plate: PlatePreset) {
    isApplyingPlate = true;
    if (plate.engine === "modal") {
      const decay = plate.modal?.decay ?? 2.0;
      const bright = plate.modal?.brightness ?? 0.7;
      modalDecayNorm = Math.max(0, Math.min(1, (decay - 0.1) / 9.9));
      modalBrightnessNorm = Math.max(0, Math.min(1, (bright - 0.1) / 0.9));
      activeMaterial = plate.modal?.material ?? "brass";
      reverbNorm = plate.sound.reverbMix;
    } else {
      cutoffNorm = Math.log10(plate.sound.filterCutoff / 100) / 2;
      resonanceNorm = plate.sound.filterResonance;
      reverbNorm = plate.sound.reverbMix;
    }

    if (isAudioReady) {
      audioEngine.applySoundPreset(plate.sound, plate.engine, plate.modal);
    }
    visualizerComponent?.setVisualPreset(plate.visual);
    gestureMapper.setGesturePreset(plate.gesture);
    peerLink.setLocalPlate(plate);
    midiController.releaseAllNotes();

    isPlateModified = false;
    setTimeout(() => {
      isApplyingPlate = false;
    }, 60);
  }

  function handleSelectPlate(e: CustomEvent<PlatePreset>) {
    activePlate = e.detail;
    applyLoadedPlate(activePlate);
  }

  function handleRevertPlate() {
    applyLoadedPlate(activePlate);
  }

  function handleSaveAsPlate(
    e: CustomEvent<{ name: string; description: string }>,
  ) {
    const isModal = activePlate.engine === "modal";
    const newPlate: PlatePreset = {
      version: 2,
      id: `user-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: e.detail.name,
      description: e.detail.description,
      category: "user",
      engine: isModal ? "modal" : "subtractive",
      sound: {
        ...activePlate.sound,
        filterCutoff: cutoffActual,
        filterResonance: resonanceNorm,
        reverbMix: reverbNorm,
      },
      ...(isModal
        ? {
            modal: {
              material: activeMaterial,
              decay: modalDecayActual,
              dampingTilt: activePlate.modal?.dampingTilt ?? 0.8,
              brightness: modalBrightnessActual,
              modeCount: activePlate.modal?.modeCount ?? 16,
            },
          }
        : {}),
      visual: { ...activePlate.visual },
      gesture: { ...activePlate.gesture },
    };
    plateSelectorComponent?.addSavedUserPlate(newPlate);
    activePlate = newPlate;
    isPlateModified = false;
  }

  function formatCutoff(val: number) {
    const hz = 100 * Math.pow(10, 2 * val);
    if (hz >= 1000) return (hz / 1000).toFixed(1) + "k";
    return Math.round(hz).toString();
  }

  function formatPct(val: number) {
    return Math.round(val * 100).toString();
  }

  $: {
    if (linkState === "connected") {
      peerLink.updateLocalVoice(
        currentNoteFreq || 220,
        cutoffActual,
        reverbNorm,
        isLocalGateActive,
      );
    }
  }

  onMount(() => {
    // Capability checks
    compatibilityChecks = {
      webgl2: !!document.createElement("canvas").getContext("webgl2"),
      wasm:
        typeof WebAssembly === "object" &&
        typeof WebAssembly.instantiate === "function",
      audioWorklet:
        typeof AudioContext !== "undefined" &&
        "audioWorklet" in AudioContext.prototype,
      getUserMedia: !!(
        navigator.mediaDevices && navigator.mediaDevices.getUserMedia
      ),
      checked: true,
    };

    canvasCtx = canvasEl.getContext("2d")!;
    drawingUtils = new DrawingUtils(canvasCtx);

    // Wire up session recorder
    recorder.onStateChange = (st) => {
      recState = st;
    };
    recorder.onTick = (elapsed, isWarn, remaining) => {
      recElapsed = elapsed;
      recIsWarning = isWarn;
      recRemaining = remaining;
    };
    recorder.onTakeReady = (take) => {
      currentTake = take;
    };
    recorder.onError = (err) => {
      console.error("Recording error:", err);
    };

    // Wire up Phase 10 PeerLink callbacks
    peerLink.setLocalPlate(activePlate);
    peerLink.setCallbacks({
      onStateChange: (st, detail = "") => {
        linkState = st;
        linkStateDetail = detail;
        linkInviteCode = peerLink.inviteCode;
        linkInviteLink = peerLink.inviteLink;
        linkAnswerCode = peerLink.answerCode;

        if (st === "connected") {
          audioEngine.setRemoteEnabled(true);
        } else if (
          st === "disconnected" ||
          st === "failed" ||
          st === "incompatible" ||
          st === "idle"
        ) {
          audioEngine.setRemoteEnabled(false);
          linkPeerInfo = null;
        }
      },
      onPeerInfo: (info) => {
        linkPeerInfo = info;
      },
      onMetrics: (m) => {
        linkMetrics = m;
      },
      onRemoteVoiceState: (freq, cutoff, reverb, gate) => {
        audioEngine.remoteVoiceState(freq, cutoff, reverb, gate);
      },
      onRemoteStrike: (x, y, velocity, freq) => {
        audioEngine.remoteStrike(x, y, velocity, freq);
        visualizerComponent?.triggerRemoteStrike(x, y);
      },
      onRemotePlateChange: (preset) => {
        audioEngine.applyRemoteSoundPreset(
          preset.sound,
          preset.engine,
          preset.modal,
        );
        visualizerComponent?.setRemoteVisualPreset(preset.visual);
      },
      onRemoteRelease: () => {
        audioEngine.remoteReleaseAll();
      },
    });

    // Check URL hash for #link=<code...> invite and clear it cleanly from address bar after use
    if (
      typeof window !== "undefined" &&
      window.location.hash.startsWith("#link=")
    ) {
      const code = urlHashToSignalCode(window.location.hash);
      if (code) {
        prefilledInvite = code;
        isLinkOpen = true;
      }
      window.history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search,
      );
    }

    // Wire up Phase 11 MIDI Controller callbacks
    midiController.setCallbacks({
      onTelemetry: (t) => {
        midiTelemetry = t;
      },
      onSettingsChange: (s) => {
        midiSettings = s;
        audioEngine.setLocalMuted(s.enabled && s.muteLocalAudio);
      },
    });

    document.addEventListener("visibilitychange", handleVisibilityChange);
  });

  onDestroy(() => {
    midiController.disable();
    peerLink.disconnect();
    if (recorder.state === "recording") {
      recorder.stopRecording();
    }
    if (currentTake) {
      MediaRecorderController.disposeTake(currentTake);
    }
    handTracker.stopCamera();
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    // Release audio resources
    if (audioEngine.audioCtx) {
      audioEngine.audioCtx.close();
    }
  });

  function handleVisibilityChange() {
    if (document.hidden) {
      midiController.releaseAllNotes();
      if (recorder.state === "recording") {
        recorder.stopRecording("backgrounded");
      }
      isLocalGateActive = false;
      peerLink.updateLocalVoice(
        currentNoteFreq || 220,
        cutoffActual,
        reverbNorm,
        false,
      );
      if (isAudioReady) {
        audioEngine.noteOff(currentNoteFreq);
        audioEngine.remoteReleaseAll();
        currentNoteFreq = 0;
        audioEngine.audioCtx?.suspend();
      }
      handTracker.pauseCamera();
    } else {
      if (isAudioReady) {
        audioEngine.audioCtx?.resume();
      }
      handTracker.resumeCamera();
    }
  }

  async function handleToggleRecord() {
    if (recState === "idle") {
      const plateCanvas = visualizerComponent?.getCanvas();
      if (!plateCanvas) return;
      recorder.includeInsetAndFrame = includeInset;
      await recorder.startRecording(plateCanvas, videoEl, canvasEl);
    } else if (recState === "recording") {
      await recorder.stopRecording("user_stopped");
    }
  }

  async function startApp() {
    isInitializing = true;
    initError = "";
    hasStarted = true;

    try {
      loadingState = "TUNING PLATE (AUDIO ENGINE)...";
      await audioEngine.init(() => {
        isAudioReady = true;
        applyLoadedPlate(activePlate);
      });
      audioEngine.resume();

      loadingState = "LOADING HAND MODEL...";
      await handTracker.init();

      loadingState = "REQUESTING CAMERA ACCESS...";
      await handTracker.startCamera(videoEl, (results) => {
        if (!canvasEl || !videoEl || document.hidden) return;

        canvasEl.width = videoEl.videoWidth;
        canvasEl.height = videoEl.videoHeight;
        canvasCtx.clearRect(0, 0, canvasEl.width, canvasEl.height);

        const mapped = gestureMapper.process(results);
        activeHands = mapped.activeHands || { left: false, right: false };
        leftHandIndex = mapped.leftHandIndex ?? null;
        rightHandIndex = mapped.rightHandIndex ?? null;

        if (results.landmarks) {
          for (let i = 0; i < results.landmarks.length; i++) {
            const landmarks = results.landmarks[i];
            let style = leftHandStyle; // Default to left colors
            if (i === rightHandIndex) {
              style = rightHandStyle;
            } else if (i === leftHandIndex) {
              style = leftHandStyle;
            }

            drawingUtils.drawConnectors(
              landmarks,
              HandLandmarker.HAND_CONNECTIONS,
              {
                color: style.connector,
                lineWidth: 2,
              },
            );
            drawingUtils.drawLandmarks(landmarks, {
              color: style.landmark,
              lineWidth: 1,
              radius: 3,
            });
          }
        }

        if (activePlate.engine === "modal") {
          if (mapped.strikeEvent) {
            const pitchFloat =
              mapped.pitch !== undefined
                ? mapped.pitch
                : ftom(currentNoteFreq || 220);
            const strikeFreq = audioEngine.mtof(pitchFloat);
            currentNoteFreq = strikeFreq;
            audioEngine.strike(
              mapped.strikeEvent.x,
              mapped.strikeEvent.y,
              mapped.strikeEvent.velocity,
              currentNoteFreq,
            );
            visualizerComponent?.triggerStrike(
              mapped.strikeEvent.x,
              mapped.strikeEvent.y,
            );
            peerLink.sendStrike(
              mapped.strikeEvent.x,
              mapped.strikeEvent.y,
              mapped.strikeEvent.velocity,
              currentNoteFreq,
            );
            midiController.sendModalStrike(
              pitchFloat,
              mapped.strikeEvent.x,
              mapped.strikeEvent.velocity,
            );
          } else if (mapped.pitch !== undefined) {
            currentNoteFreq = audioEngine.mtof(mapped.pitch);
            audioEngine.targetFreq = currentNoteFreq;
          }

          if (mapped.cutoff !== undefined && !isDraggingBrightness) {
            modalBrightnessNorm = Math.max(
              0,
              Math.min(1, Math.log10(mapped.cutoff / 100) / 2),
            );
          }
          if (midiSettings.enabled) {
            const cutNorm =
              mapped.cutoff !== undefined
                ? Math.max(0, Math.min(1, Math.log10(mapped.cutoff / 100) / 2))
                : undefined;
            midiController.updateControls(cutNorm, mapped.reverb);
          }
        } else {
          if (mapped.noteOnEvent && mapped.pitch !== undefined) {
            currentNoteFreq = audioEngine.mtof(mapped.pitch);
            audioEngine.noteOn(currentNoteFreq, 1.0);
            isLocalGateActive = true;
            midiController.noteOn(mapped.pitch, mapped.noteVelocity ?? 0.75);
          } else if (mapped.noteOffEvent) {
            if (currentNoteFreq !== 0) {
              audioEngine.noteOff(currentNoteFreq);
              currentNoteFreq = 0;
            }
            isLocalGateActive = false;
            midiController.noteOff();
          } else if (gestureMapper.isNoteOn && mapped.pitch !== undefined) {
            currentNoteFreq = audioEngine.mtof(mapped.pitch);
            midiController.updateHoldPitch(mapped.pitch);
          }

          // Only update from gestures if user is not actively dragging the dial
          let gestCutNorm: number | undefined = undefined;
          if (mapped.cutoff !== undefined) {
            gestCutNorm = Math.log10(mapped.cutoff / 100) / 2;
            if (!isDraggingCutoff) {
              cutoffNorm = gestCutNorm;
            }
          }
          midiController.updateControls(gestCutNorm, mapped.reverb);
        }

        if (mapped.reverb !== undefined && !isDraggingReverb) {
          reverbNorm = mapped.reverb;
        }
      });
    } catch (e: any) {
      console.error(e);
      let errorMsg = e.message || "Failed to initialize";
      if (
        e.name === "NotAllowedError" ||
        e.name === "NotFoundError" ||
        e.name === "NotReadableError"
      ) {
        errorMsg = "CAMERA ACCESS DENIED OR UNAVAILABLE.";
      }
      initError = errorMsg;
      fallbackMode = true;

      if (!isAudioReady) {
        try {
          loadingState = "RE-INITIALIZING AUDIO FOR FALLBACK...";
          await audioEngine.init(() => {
            isAudioReady = true;
            applyLoadedPlate(activePlate);
          });
          audioEngine.resume();
        } catch (err) {
          console.error("Audio init failed for fallback", err);
          initError += " AUDIO SYSTEM FAILED.";
        }
      }
    } finally {
      isInitializing = false;
      loadingState = "";
      if (!fallbackMode) {
        showHelp = true;
      }
    }
  }

  function handleLocalPlateStrike(
    e: CustomEvent<{ x: number; y: number; velocity: number; freq: number }>,
  ) {
    if (linkState === "connected") {
      peerLink.sendStrike(
        e.detail.x,
        e.detail.y,
        e.detail.velocity,
        e.detail.freq,
      );
    }
    if (midiSettings.enabled) {
      midiController.sendModalStrike(
        ftom(e.detail.freq),
        e.detail.x,
        e.detail.velocity,
      );
    }
  }
</script>

<main class="instrument-face">
  <div class="brass-frame">
    <div class="plate-area">
      <ChladniVisualizer
        bind:this={visualizerComponent}
        on:plateStrike={handleLocalPlateStrike}
      />
    </div>

    <!-- Oscilloscope-style webcam inset -->
    <div class="webcam-inset" class:hidden={fallbackMode || !isAudioReady}>
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={videoEl} style="display: none;"></video>
      <canvas bind:this={canvasEl} class="overlay-canvas"></canvas>
    </div>

    <!-- Phase 7 Preset Plate Rack -->
    <PlateSelector
      bind:this={plateSelectorComponent}
      {activePlate}
      isModified={isPlateModified}
      isLinkConnected={linkState === "connected"}
      isMidiActive={midiSettings.enabled && midiTelemetry.status === "ready"}
      on:selectPlate={handleSelectPlate}
      on:revertPlate={handleRevertPlate}
      on:saveAsPlate={handleSaveAsPlate}
      on:openLink={() => {
        isLinkOpen = true;
      }}
      on:openMidi={() => {
        isMidiOpen = true;
      }}
    />

    <!-- Phase 11 Web MIDI Output Panel -->
    <MidiPanel
      bind:isOpen={isMidiOpen}
      settings={midiSettings}
      telemetry={midiTelemetry}
      on:enable={() => {
        midiController.enable();
      }}
      on:disable={() => {
        midiController.disable();
      }}
      on:selectPort={(e) => {
        midiController.selectPort(e.detail);
      }}
      on:updateSettings={(e) => {
        midiController.updateSettings(e.detail);
      }}
      on:panic={() => {
        midiController.panic();
      }}
      on:close={() => {
        isMidiOpen = false;
      }}
    />

    <!-- Phase 10 Shared Plate Peer-to-Peer Link -->
    <LinkPanel
      bind:isOpen={isLinkOpen}
      {linkState}
      stateDetail={linkStateDetail}
      bind:localName={linkLocalName}
      bind:stunInput={linkStunInput}
      inviteCode={linkInviteCode}
      inviteLink={linkInviteLink}
      answerCode={linkAnswerCode}
      peerInfo={linkPeerInfo}
      metrics={linkMetrics}
      {prefilledInvite}
      on:createInvite={() => {
        peerLink.createInvite().catch(() => {});
      }}
      on:joinInvite={(e) => {
        prefilledInvite = "";
        peerLink.joinWithInvite(e.detail).catch(() => {});
      }}
      on:acceptAnswer={(e) => {
        peerLink.acceptAnswer(e.detail).catch(() => {});
      }}
      on:disconnect={() => {
        peerLink.disconnect();
      }}
      on:syncToPeerPlate={(e) => {
        activePlate = e.detail;
        applyLoadedPlate(activePlate);
      }}
      on:updateName={(e) => {
        peerLink.setLocalName(e.detail);
      }}
      on:updateStun={(e) => {
        peerLink.stunInput = e.detail;
      }}
      on:close={() => {
        isLinkOpen = false;
      }}
    />

    <div class="control-panel">
      {#if activePlate.engine === "modal"}
        <RotaryDial
          label="Decay"
          bind:value={modalDecayNorm}
          bind:isDragging={isDraggingDecay}
          readout={`${modalDecayActual.toFixed(1)}s`}
        />
        <RotaryDial
          label="Bright."
          bind:value={modalBrightnessNorm}
          bind:isDragging={isDraggingBrightness}
          readout={formatPct(modalBrightnessNorm)}
          gestureColor={activeHands.right
            ? "var(--color-brass-highlight)"
            : null}
        />
        <RotaryDial
          label="Reverb"
          bind:value={reverbNorm}
          bind:isDragging={isDraggingReverb}
          readout={formatPct(reverbNorm)}
          gestureColor={activeHands.right
            ? "var(--color-brass-highlight)"
            : null}
        />
      {:else}
        <RotaryDial
          label="Cutoff"
          bind:value={cutoffNorm}
          bind:isDragging={isDraggingCutoff}
          readout={formatCutoff(cutoffNorm)}
          gestureColor={activeHands.right
            ? "var(--color-brass-highlight)"
            : null}
        />
        <RotaryDial
          label="Reson."
          bind:value={resonanceNorm}
          bind:isDragging={isDraggingResonance}
          readout={formatPct(resonanceNorm)}
        />
        <RotaryDial
          label="Reverb"
          bind:value={reverbNorm}
          bind:isDragging={isDraggingReverb}
          readout={formatPct(reverbNorm)}
          gestureColor={activeHands.right
            ? "var(--color-brass-highlight)"
            : null}
        />
      {/if}
      <RecordControl
        state={recState}
        elapsedSeconds={recElapsed}
        isWarning={recIsWarning}
        remainingSeconds={recRemaining}
        formatLabel={recFormatLabel}
        bind:includeInsetAndFrame={includeInset}
        {isAudioReady}
        on:toggleRecord={handleToggleRecord}
      />
    </div>

    {#if currentTake}
      <TakePanel
        take={currentTake}
        on:discard={() => {
          currentTake = null;
        }}
      />
    {/if}

    {#if compatibilityChecks.checked && !isCompatible}
      <div class="power-overlay">
        <div class="error-panel">
          <h3>SYSTEM INCOMPATIBLE</h3>
          <p>Your browser is missing required capabilities:</p>
          <ul style="text-align: left;">
            <li>WebAssembly: {compatibilityChecks.wasm ? "OK" : "MISSING"}</li>
            <li>
              AudioWorklet: {compatibilityChecks.audioWorklet
                ? "OK"
                : "MISSING"}
            </li>
            <li>WebGL2: {compatibilityChecks.webgl2 ? "OK" : "MISSING"}</li>
          </ul>
        </div>
      </div>
    {:else}
      {#if !hasStarted}
        <div class="power-overlay">
          <button class="power-button" on:click={startApp}>
            <span class="power-text">SYSTEM INITIATE</span>
          </button>
        </div>
      {/if}

      {#if isInitializing}
        <div class="power-overlay loading">
          <div class="readout-text">{loadingState}</div>
        </div>
      {/if}

      {#if fallbackMode && isAudioReady}
        <div class="fallback-warning">
          OPTICAL SENSOR OFFLINE. MANUAL OVERRIDE ENGAGED.
          <br /><span style="font-size: 0.7em">{initError}</span>
        </div>
      {/if}

      {#if showHelp}
        <div class="power-overlay">
          <div class="help-panel">
            <h3>HOW TO PLAY</h3>
            <div class="help-grid">
              <div class="help-col">
                <h4 style="color: var(--color-plate-accent)">LEFT HAND</h4>
                <p>
                  <strong>Modal Strike:</strong> Open pinch to strike the plate at
                  hand position
                </p>
                <p>
                  <strong>Subtractive Gate:</strong> Pinch to sustain continuous
                  note
                </p>
                <p>
                  <strong>Y Axis (Up/Down):</strong> Pitch / Fundamental (C3 to C5)
                </p>
              </div>
              <div class="help-col">
                <h4 style="color: var(--color-brass-highlight)">
                  RIGHT HAND / TOUCH
                </h4>
                <p>
                  <strong>X Axis (Left/Right):</strong> Reverb / Acoustic Space
                </p>
                <p><strong>Y Axis (Up/Down):</strong> Brightness / Cutoff</p>
                <p>
                  <strong>Direct Strike:</strong> Click or tap anywhere on the plate
                  to strike
                </p>
              </div>
            </div>
            <button
              class="power-button"
              style="margin-top: 2rem;"
              on:click={() => (showHelp = false)}
            >
              <span class="power-text">ACKNOWLEDGE</span>
            </button>
          </div>
        </div>
      {/if}
    {/if}
  </div>
</main>

<style>
  .instrument-face {
    width: 100vw;
    height: 100vh;
    padding: 2rem;
    box-sizing: border-box;
    display: flex;
    justify-content: center;
    align-items: center;
    background-color: var(--color-base);
  }

  .brass-frame {
    position: relative;
    width: 100%;
    max-width: 1200px;
    height: 100%;
    max-height: 880px;
    background-color: #1a1612;
    border-radius: 4px;
    /* Hairline etched effect */
    border: 2px solid var(--color-brass-panel);
    box-shadow:
      inset 0 0 0 1px var(--color-brass-pale),
      0 20px 50px rgba(0, 0, 0, 0.8);
    display: flex;
    flex-direction: column;
    overflow: hidden;

    /* Animation initial state */
    opacity: 0;
    clip-path: inset(50% 50% 50% 50%);
  }

  /* Single orchestrated sequence */
  .brass-frame {
    animation: frameEngrave 1s cubic-bezier(0.4, 0, 0.2, 1) forwards;
  }

  .plate-area {
    flex: 1;
    position: relative;
    background: #000;
    border-bottom: 2px solid var(--color-brass-panel);
    opacity: 0;
    animation: fadeIn 0.8s ease-out 0.8s forwards;
  }

  .webcam-inset {
    position: absolute;
    top: 20px;
    left: 20px;
    width: 160px;
    height: 160px;
    border-radius: 50%;
    background: #000;
    border: 2px solid var(--color-brass-panel);
    box-shadow:
      inset 0 0 0 1px var(--color-brass-pale),
      0 4px 10px rgba(0, 0, 0, 0.8);
    overflow: hidden;
    z-index: 10;
    opacity: 0;
  }

  .webcam-inset:not(.hidden) {
    animation: fadeIn 0.8s ease-out 1.2s forwards;
  }

  .overlay-canvas {
    width: 100%;
    height: 100%;
    transform: scaleX(-1);
    object-fit: cover;
    /* CRT tint effect */
    filter: sepia(0.8) hue-rotate(110deg) saturate(1.5) contrast(1.2);
  }

  .control-panel {
    height: 160px;
    background-color: #241c16;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 2.5rem;
    padding: 0 1.5rem;
    box-shadow: inset 0 4px 10px rgba(0, 0, 0, 0.5);

    opacity: 0;
    transform: translateY(20px);
    animation: settleIn 0.6s ease-out 1.4s forwards;
  }

  .power-overlay {
    position: absolute;
    inset: 0;
    background: rgba(18, 16, 13, 0.7);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 40;
    backdrop-filter: blur(4px);
    opacity: 0;
    animation: fadeIn 0.8s ease-out 1.5s forwards;
  }

  .power-overlay.loading {
    background: rgba(18, 16, 13, 0.7);
  }

  .power-button {
    background: var(--color-brass-panel);
    border: 2px solid var(--color-brass-pale);
    color: var(--color-ivory);
    font-family: var(--font-ui);
    padding: 1.5rem 3rem;
    font-size: 1.2rem;
    letter-spacing: 4px;
    cursor: pointer;
    border-radius: 4px;
    box-shadow:
      0 4px 12px rgba(0, 0, 0, 0.5),
      inset 0 1px 0 rgba(255, 255, 255, 0.1);
    transition: all 0.2s;
  }

  .power-button:hover {
    background: var(--color-brass-highlight);
    box-shadow:
      0 6px 16px rgba(0, 0, 0, 0.6),
      inset 0 1px 0 rgba(255, 255, 255, 0.2);
  }

  .power-button:active {
    transform: scale(0.98);
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.8);
  }

  .readout-text {
    font-family: var(--font-readout);
    color: var(--color-ivory);
    font-size: 1.5rem;
    letter-spacing: 2px;
    animation: pulse 1.5s infinite alternate;
  }

  .fallback-warning {
    position: absolute;
    top: 20px;
    right: 20px;
    background: rgba(139, 90, 43, 0.2);
    border: 1px solid var(--color-brass-highlight);
    color: var(--color-brass-pale);
    padding: 0.5rem 1rem;
    font-size: 0.8rem;
    letter-spacing: 1px;
    border-radius: 2px;
    z-index: 10;
    max-width: 300px;
  }

  .error-panel {
    background: var(--color-base);
    border: 2px solid var(--color-brass-highlight);
    color: var(--color-brass-pale);
    padding: 2rem;
    font-family: var(--font-ui);
    letter-spacing: 2px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.8);
  }
  .error-panel h3 {
    margin-top: 0;
    color: var(--color-brass-highlight);
  }
  .error-panel ul {
    list-style: none;
    padding: 0;
  }
  .error-panel li {
    margin: 0.5rem 0;
  }

  .help-panel {
    background: rgba(18, 16, 13, 0.95);
    border: 2px solid var(--color-brass-pale);
    color: var(--color-ivory);
    padding: 3rem;
    font-family: var(--font-ui);
    max-width: 600px;
    box-shadow:
      0 10px 40px rgba(0, 0, 0, 0.8),
      inset 0 0 0 1px var(--color-brass-highlight);
    text-align: center;
    border-radius: 4px;
  }
  .help-panel h3 {
    margin-top: 0;
    color: var(--color-brass-highlight);
    letter-spacing: 4px;
    font-size: 1.5rem;
    margin-bottom: 2rem;
  }
  .help-grid {
    display: flex;
    gap: 2rem;
    text-align: left;
  }
  .help-col {
    flex: 1;
    background: rgba(0, 0, 0, 0.3);
    padding: 1.5rem;
    border: 1px solid var(--color-brass-panel);
  }
  .help-col h4 {
    margin-top: 0;
    letter-spacing: 2px;
    border-bottom: 1px solid var(--color-brass-panel);
    padding-bottom: 0.5rem;
    margin-bottom: 1rem;
  }
  .help-col p {
    font-size: 0.9rem;
    line-height: 1.6;
    margin: 0.5rem 0;
  }

  /* Animations */
  @keyframes frameEngrave {
    to {
      opacity: 1;
      clip-path: inset(0 0 0 0);
    }
  }

  @keyframes fadeIn {
    to {
      opacity: 1;
    }
  }

  @keyframes settleIn {
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @keyframes pulse {
    from {
      opacity: 0.5;
    }
    to {
      opacity: 1;
    }
  }

  @media (max-width: 768px) {
    .instrument-face {
      padding: 1rem;
    }
    .control-panel {
      gap: 1.5rem;
    }
    .webcam-inset {
      width: 100px;
      height: 100px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .brass-frame,
    .plate-area,
    .webcam-inset,
    .control-panel {
      animation: none !important;
      opacity: 1 !important;
      clip-path: inset(0 0 0 0) !important;
      transform: none !important;
    }
  }
</style>
