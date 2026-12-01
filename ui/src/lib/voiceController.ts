import type { BatonDaemonClient } from './daemonClient';
import { isTauriRuntime, tauriInvoke, tauriListen } from './tauri';

export interface VoiceCallbacks {
  onStateChange: (active: boolean, deviceLabel?: string) => void;
  onBarsChange: (bars: number[], rms: number) => void;
  onPartialTranscript: (partial: string) => void;
  onFinalTranscript: (finalChunk: string) => void;
  onError: (message: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
  length: number;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const BAR_COUNT = 16;
const ZERO_BARS = Array.from({ length: BAR_COUNT }, () => 0.08);

export class VoiceDictationController {
  private active = false;
  private locale: 'zh-CN' | 'en-US' = 'zh-CN';
  private callbacks: VoiceCallbacks;
  private daemonClient: BatonDaemonClient;
  private isDaemonOnline: () => boolean;

  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private rafId: number | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private unlistenTauriEvents: Array<() => void> = [];
  private usingBackendTranscript = false;
  private syntheticMeterPhase = 0;
  private fallbackMeterTimer: number | null = null;

  constructor(
    daemonClient: BatonDaemonClient,
    isDaemonOnline: () => boolean,
    callbacks: VoiceCallbacks
  ) {
    this.daemonClient = daemonClient;
    this.isDaemonOnline = isDaemonOnline;
    this.callbacks = callbacks;
  }

  isActive(): boolean {
    return this.active;
  }

  getLocale(): 'zh-CN' | 'en-US' {
    return this.locale;
  }

  setLocale(locale: 'zh-CN' | 'en-US'): void {
    this.locale = locale;
  }

  /**
   * Receives daemon WebSocket `voice.transcript` events when using daemon voice helper.
   */
  handleExternalVoiceEvent(payload: {
    kind?: string;
    type?: string;
    text?: string;
    rms?: number;
    device?: string;
    message?: string;
  }): void {
    if (!this.active) return;
    const kind = payload.kind || payload.type;
    if (kind === 'ready' && payload.device) {
      this.callbacks.onStateChange(true, payload.device);
    } else if (kind === 'level' && typeof payload.rms === 'number') {
      const rms = Math.max(0, Math.min(1, payload.rms));
      if (!this.mediaStream) {
        const bars = this.rmsToBars(rms);
        this.callbacks.onBarsChange(bars, rms);
      }
    } else if (kind === 'partial' && typeof payload.text === 'string') {
      this.callbacks.onPartialTranscript(payload.text);
    } else if (kind === 'final' && typeof payload.text === 'string') {
      if (payload.text.trim()) {
        this.callbacks.onFinalTranscript(payload.text.trim());
      }
      this.callbacks.onPartialTranscript('');
    } else if (kind === 'error') {
      this.callbacks.onError(payload.message || payload.text || 'Microphone stream interrupted');
    }
  }

  private rmsToBars(rms: number): number[] {
    this.syntheticMeterPhase += 0.45;
    return Array.from({ length: BAR_COUNT }, (_, idx) => {
      const centerWeight = 1 - Math.abs(idx - (BAR_COUNT - 1) / 2) / (BAR_COUNT / 2);
      const wave = Math.sin(this.syntheticMeterPhase + idx * 0.55) * 0.18;
      const val = Math.max(0.08, Math.min(1, rms * (0.65 + centerWeight * 0.75) + wave * rms));
      return Number(val.toFixed(3));
    });
  }

  async toggle(): Promise<void> {
    if (this.active) {
      await this.stop();
    } else {
      await this.start();
    }
  }

  async start(): Promise<void> {
    if (this.active) return;
    this.active = true;
    this.usingBackendTranscript = false;
    this.callbacks.onStateChange(true, 'Microphone');
    this.callbacks.onBarsChange(ZERO_BARS, 0);

    let backendStarted = false;

    // 1. Tauri native macOS helper IPC (`voice_start`)
    if (isTauriRuntime()) {
      try {
        const un1 = await tauriListen<Record<string, unknown>>(
          'baton://voice-event',
          (payload) => this.handleExternalVoiceEvent(payload)
        );
        const un2 = await tauriListen<Record<string, unknown>>(
          'voice.transcript',
          (payload) => this.handleExternalVoiceEvent(payload)
        );
        this.unlistenTauriEvents.push(un1, un2);

        const res = await tauriInvoke<{ device?: string }>('voice_start', {
          locale: this.locale,
        });
        backendStarted = true;
        this.usingBackendTranscript = true;
        if (res?.device) {
          this.callbacks.onStateChange(true, res.device);
        }
      } catch {
        // Fall through to daemon REST or browser WebAudio + SpeechRecognition
      }
    }

    // 2. Daemon REST `/api/v1/voice/start` (streams `voice.transcript` over WS)
    if (!backendStarted && this.isDaemonOnline()) {
      try {
        const status = await this.daemonClient.voiceStart(this.locale);
        if (status && (status.active || status.available)) {
          backendStarted = true;
          this.usingBackendTranscript = true;
          if (status.device) {
            this.callbacks.onStateChange(true, status.device);
          }
        }
      } catch {
        // Fall through to browser WebAudio + SpeechRecognition
      }
    }

    // 3. WebAudio `getUserMedia` live waveform analyzer (ONLY when native/daemon voice helper is NOT active, avoiding double mic prompts)
    let hasWebAudio = false;
    if (
      !backendStarted &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia
    ) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
          },
        });
        if (!this.active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        this.mediaStream = stream;
        hasWebAudio = true;
        const trackLabel = stream.getAudioTracks()[0]?.label;
        if (trackLabel) {
          this.callbacks.onStateChange(true, trackLabel);
        }
        this.startWebAudioMeter(stream);
      } catch (err) {
        const msg =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Microphone permission denied. Allow microphone access in System Settings or browser site permissions.'
            : 'No active audio input device could be opened.';
        this.callbacks.onError(msg);
        await this.stop();
        return;
      }
    }

    // 4. Browser SpeechRecognition fallback when running in Chrome/Chromium without native helper
    if (!this.usingBackendTranscript) {
      const SpeechCtor =
        (window as unknown as Record<string, unknown>).SpeechRecognition ||
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

      if (typeof SpeechCtor === 'function') {
        try {
          const rec = new (SpeechCtor as new () => SpeechRecognitionLike)();
          rec.lang = this.locale;
          rec.continuous = true;
          rec.interimResults = true;
          rec.onresult = (event) => {
            let interim = '';
            let finalChunk = '';
            for (let i = event.resultIndex; i < event.results.length; i += 1) {
              const res = event.results[i];
              const text = res[0]?.transcript || '';
              if (res.isFinal) {
                finalChunk += text;
              } else {
                interim += text;
              }
            }
            if (finalChunk.trim()) {
              this.callbacks.onFinalTranscript(finalChunk.trim());
            }
            this.callbacks.onPartialTranscript(interim.trim());
          };
          rec.onerror = (evt) => {
            if (evt.error && evt.error !== 'no-speech' && evt.error !== 'aborted') {
              this.callbacks.onError(`Speech recognition error: ${evt.error}`);
            }
          };
          rec.start();
          this.recognition = rec;
        } catch {
          // WebAudio meter still runs cleanly
        }
      } else if (!hasWebAudio && !backendStarted) {
        this.callbacks.onError(
          'Voice recognition unavailable in this browser context. Launch Baton.app or start baton-daemon for native macOS speech.'
        );
        await this.stop();
        return;
      }
    }

    // Subtle idle breathing bars if backend is active before first RMS frame arrives
    if (!hasWebAudio && backendStarted) {
      this.fallbackMeterTimer = window.setInterval(() => {
        if (!this.active) return;
        this.callbacks.onBarsChange(this.rmsToBars(0.18), 0.18);
      }, 90);
    }
  }

  private startWebAudioMeter(stream: MediaStream): void {
    try {
      const AudioCtx =
        window.AudioContext ||
        ((window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext as typeof AudioContext);
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      this.audioCtx = ctx;

      const tick = () => {
        if (!this.active || !this.audioCtx) return;
        analyser.getByteFrequencyData(freqData);
        const bars: number[] = [];
        let sumSq = 0;
        for (let i = 0; i < BAR_COUNT; i += 1) {
          const v = (freqData[i + 1] ?? freqData[i] ?? 0) / 255;
          sumSq += v * v;
          bars.push(Math.max(0.08, Math.min(1, v * 1.35)));
        }
        const rms = Math.sqrt(sumSq / BAR_COUNT);
        this.callbacks.onBarsChange(bars, rms);
        this.rafId = window.requestAnimationFrame(tick);
      };

      this.rafId = window.requestAnimationFrame(tick);
    } catch {
      // Ignore AudioContext setup errors if hardware sample rate mismatches
    }
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    this.active = false;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.fallbackMeterTimer !== null) {
      window.clearInterval(this.fallbackMeterTimer);
      this.fallbackMeterTimer = null;
    }

    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.recognition = null;
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }

    if (this.audioCtx) {
      try {
        await this.audioCtx.close();
      } catch {
        // Ignore
      }
      this.audioCtx = null;
    }

    while (this.unlistenTauriEvents.length > 0) {
      const fn = this.unlistenTauriEvents.pop();
      fn?.();
    }

    if (isTauriRuntime()) {
      try {
        const res = await tauriInvoke<{ finalText?: string }>('voice_stop');
        if (res?.finalText?.trim()) {
          this.callbacks.onFinalTranscript(res.finalText.trim());
        }
      } catch {
        // Ignore
      }
    } else if (this.isDaemonOnline() && this.usingBackendTranscript) {
      try {
        const status = await this.daemonClient.voiceStop();
        if (status?.finalText?.trim()) {
          this.callbacks.onFinalTranscript(status.finalText.trim());
        }
      } catch {
        // Ignore
      }
    }

    this.callbacks.onPartialTranscript('');
    this.callbacks.onBarsChange(ZERO_BARS, 0);
    this.callbacks.onStateChange(false);
  }
}

/**
 * Appends dictated speech cleanly to existing composer draft without overwriting user input.
 */
export function appendDictatedText(existingDraft: string, chunk: string): string {
  const clean = chunk.trim();
  if (!clean) return existingDraft;
  if (!existingDraft) return clean;
  const endsWithWhitespaceOrCJK =
    /[\s\u4e00-\u9fff，。！？；：、（《「『]$/.test(existingDraft) ||
    /^[\u4e00-\u9fff，。！？；：、）》」』]/.test(clean);
  return endsWithWhitespaceOrCJK ? `${existingDraft}${clean}` : `${existingDraft} ${clean}`;
}
