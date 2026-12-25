<script lang="ts">
  import { haptic } from '../../lib/haptics';
  import { hapticTap } from '../../lib/hapticTap';
  import { onDestroy, onMount } from 'svelte';
  import { t } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import { MAX_VOICE_SECONDS, VoiceRecorder, formatClock, type VoiceRecording } from '../../lib/voiceMessage';

  const WAVE_BARS = 44;

  /** Draws only while it records. The composer has the one button that starts it, and sends what was said. */
  let { dict, appMode = false, recording = $bindable(false), supported = $bindable(false), onrecorded, onerror, onend }: {
    dict: Record<string, string>;
    appMode?: boolean;
    recording?: boolean;
    supported?: boolean;
    onrecorded: (recording: VoiceRecording) => void;
    onerror: (message: string) => void;
    onend: () => void;
  } = $props();

  let starting = false;
  let left = false;
  let elapsed = $state(0);
  let recorder: VoiceRecorder | null = null;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let meterTimer: ReturnType<typeof setInterval> | undefined;
  let levels = $state<number[]>(Array(WAVE_BARS).fill(0));

  onMount(() => {
    supported = VoiceRecorder.supported();
  });

  onDestroy(() => {
    left = true;
    clearInterval(ticker);
    clearInterval(meterTimer);
    recorder?.cancel();
  });

  export async function start() {
    if (recording || starting) return;
    starting = true;
    if (appMode) haptic('medium');
    const next = new VoiceRecorder(() => void stop(), true);
    try {
      await next.start();
    } catch (error) {
      onerror(t(dict, (error as DOMException)?.name === 'NotAllowedError' ? 'chat.voiceMicDenied' : 'chat.voiceFailed'));
      return;
    } finally {
      starting = false;
    }
    if (left) {
      next.cancel();
      return;
    }
    recorder = next;
    elapsed = 0;
    recording = true;
    ticker = setInterval(() => { elapsed = (recorder?.elapsedMs ?? 0) / 1000; }, 250);
    levels = Array(WAVE_BARS).fill(0);
    meterTimer = setInterval(() => { levels = [...levels.slice(1), recorder?.level ?? 0]; }, 70);
  }

  export async function stop() {
    const current = recorder;
    if (!current) return;
    recorder = null;
    clearInterval(ticker);
    clearInterval(meterTimer);
    recording = false;
    onend();
    const result = await current.stop();
    if (result) onrecorded(result);
    else onerror(t(dict, 'chat.voiceFailed'));
  }

  function cancel() {
    recorder?.cancel();
    recorder = null;
    if (appMode) haptic('warning');
    clearInterval(ticker);
    clearInterval(meterTimer);
    recording = false;
    onend();
  }
</script>

{#if recording}
  <button
    type="button"
    class={appMode ? 'voice-rec-app__cancel' : 'btn-ghost btn-icon voice-rec__cancel'}
    use:hapticTap={'warning'}
    onclick={cancel}
    aria-label={t(dict, 'chat.voiceCancel')}
    title={t(dict, 'chat.voiceCancel')}
  >
    <Icon name="trash" size={20} />
  </button>
  <div class={appMode ? 'voice-rec-app' : 'input voice-rec'} role="status">
    <span class={appMode ? 'voice-rec-app__dot' : 'voice-rec__dot'} aria-hidden="true"></span>
    <span class="sr-only">{t(dict, 'chat.voiceRecording')}</span>
    <span class={appMode ? 'voice-rec-app__time' : 'voice-rec__time'} role="timer" aria-live="off">{formatClock(elapsed)}{#if !appMode}<span class="voice-rec__max">{` / ${formatClock(MAX_VOICE_SECONDS)}`}</span>{/if}</span>
    <span class={appMode ? 'voice-rec-app__wave' : 'voice-rec__wave'} aria-hidden="true">
      {#each levels as level, i (i)}
        <span style:height="{Math.round(14 + Math.min(1, level) * 86)}%"></span>
      {/each}
    </span>
  </div>
{/if}

<style>
  .voice-rec {
    flex: 1 1 0;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    width: auto;
    font-size: 0.875rem;
  }
  .voice-rec__cancel { --btn-fg: var(--danger); }
  .voice-rec__dot {
    flex: none;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: 50%;
    background: var(--danger);
    animation: voice-pulse calc(var(--duration-slow) * 4) var(--ease-move) infinite;
  }
  .voice-rec__time {
    flex: none;
    font-family: var(--font-mono);
    color: var(--text);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .voice-rec__max {
    white-space: pre;
    color: var(--muted);
  }
  .voice-rec__wave {
    flex: 1;
    min-width: 0;
    height: 1.25rem;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    overflow: hidden;
  }
  .voice-rec__wave > span {
    flex: 0 0 2px;
    min-height: 2px;
    background: var(--accent);
  }
  @keyframes voice-pulse {
    50% { opacity: 0.35; }
  }
  @media (prefers-reduced-motion: reduce) {
    .voice-rec__dot { animation: none; }
  }
  @media (forced-colors: active) {
    .voice-rec__dot,
    .voice-rec__wave > span { background: CanvasText; }
  }
</style>
