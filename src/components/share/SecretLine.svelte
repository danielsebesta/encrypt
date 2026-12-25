<script lang="ts">
  import { untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import { peek } from '../ui/peek';
  import { madePassword } from '../../lib/madePassword';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    value: string;
    /** Readable from the start, if this page generated the value and nobody has covered it. */
    open?: boolean;
  }

  let { dict, value, open = false }: Props = $props();

  const DOTS = '•'.repeat(16);
  const startsOpen = () => { const made = madePassword(value); return open && !!made && !made.hidden; };

  let shown = $state(untrack(startsOpen));
  let peeking = $state(false);
  const visible = $derived(shown || peeking);

  let seen = untrack(() => value);
  $effect.pre(() => {
    if (value === seen) return;
    seen = value;
    shown = untrack(startsOpen);
  });

  function toggle() {
    shown = !shown;
    const made = madePassword(value);
    if (made) made.hidden = !shown;
  }
</script>

<div class="two-step__secret">
  <code class:two-step__hidden={!visible} aria-hidden={!visible}>{visible ? value : DOTS}</code>
  <button type="button" class="btn-ghost btn-sm btn-icon" aria-label={t(dict, 'common.showPassword')} title={t(dict, shown ? 'common.hidePassword' : 'common.showPassword')} aria-pressed={shown} use:peek={{ onpeek: (on) => { peeking = on; } }} onclick={toggle}><Icon name={shown ? 'eye-off' : 'eye'} /></button>
</div>
