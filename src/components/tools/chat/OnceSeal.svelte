<script lang="ts">
  import LockIcon from '../../ui/LockIcon.svelte';
  import { prefersReducedMotion } from '../../../lib/appPrefs';
  import { formatDuration } from '../../../lib/chatRoomSettings';
  import { t } from '../../../lib/t';

  /** The seal of a view-once message. It never receives the message. */
  let { dict, locale, seconds, onopen }: { dict: Record<string, string>; locale: string; seconds: number; onopen: () => void } = $props();

  const SHACKLE_MS = 200;
  let lifted = $state(false);

  function open() {
    if (lifted) return;
    lifted = true;
    setTimeout(onopen, prefersReducedMotion() ? 0 : SHACKLE_MS);
  }
</script>

<div class="once-seal">
  <button type="button" class="btn-secondary once-seal__open" onclick={open}>
    <LockIcon locked={!lifted} />
    {t(dict, 'chat.onceOpen')}
  </button>
  <p class="once-seal__note">{t(dict, 'chat.onceSealNote').replace('{time}', formatDuration(seconds, locale))}</p>
</div>

<style>
  .once-seal {
    display: grid;
    gap: 0.375rem;
    width: 15rem;
    max-width: 100%;
    padding-block: 0.25rem;
  }
  .once-seal__open { min-height: 2.75rem; }
  .once-seal__note {
    margin: 0;
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--muted);
    text-wrap: pretty;
  }
</style>
