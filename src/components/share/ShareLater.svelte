<script lang="ts" module>
  export type LaterPick = 'now' | 'tomorrow' | 'days' | 'own';

  const localInput = (ms: number) => {
    const d = new Date(ms);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  };

  function morning(from: number): number {
    const d = new Date(from);
    d.setDate(d.getDate() + 1);
    return d.setHours(8, 0, 0, 0);
  }

  /** Tomorrow morning, the first choice on offer, as the field for a date wants it. */
  export const firstMoment = () => localInput(morning(Date.now()));
</script>

<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Field from '../ui/Field.svelte';
  import { glide } from '../ui/glide';
  import { roving } from '../ui/roving';
  import { pageLocale } from '../../lib/plural';
  import { latestUploadUnlock, type Retention } from '../../lib/retention';
  import { t } from '../../lib/t';
  import { formatMoment } from '../../lib/when';

  interface Props {
    dict: Record<string, string>;
    /** The section is unfolded. */
    shown: boolean;
    /** In a row of buttons, without the choice to open it at once. */
    chips?: boolean;
    upload: boolean;
    unlockAt: string;
    pick: LaterPick;
    /** The file stays longer than was asked, so that it is still there when the lock opens. */
    raisedTo: Retention | null;
    error: string;
    onpick?: () => void;
  }

  let { dict, shown, chips = false, upload, unlockAt = $bindable(), pick = $bindable(), raisedTo, error, onpick }: Props = $props();

  const uid = $props.id();
  const OPTIONS: LaterPick[] = ['now', 'tomorrow', 'days', 'own'];
  // Shown from the start, the row has to know the moments before it can say which of them is chosen.
  let now = $state(untrack(() => (chips ? Date.now() : 0)));

  function threeDays(from: number): number {
    const d = new Date(from);
    d.setDate(d.getDate() + 3);
    return d.setSeconds(0, 0);
  }

  const moments = $derived({ tomorrow: morning(now), days: threeDays(now) });
  const momentOf = (option: LaterPick) => {
    if (!now || option === 'now') return '';
    const at = option === 'own' ? (pick === 'own' ? new Date(unlockAt).getTime() : NaN) : moments[option];
    return Number.isFinite(at) ? formatMoment(at, pageLocale(), now, 'short') : '';
  };

  function choose(option: LaterPick) {
    pick = option;
    if (option === 'now') unlockAt = '';
    else if (option === 'own') unlockAt ||= localInput(moments.tomorrow);
    else unlockAt = localInput(moments[option]);
    onpick?.();
  }

  onMount(() => { now = Date.now(); });

  // The moments on offer stand still while one of them is chosen, so the chosen one stays the one that was read.
  $effect.pre(() => {
    if (shown) untrack(() => { if (pick === 'now' || pick === 'own') now = Date.now(); });
  });

  $effect.pre(() => {
    const at = unlockAt;
    const refused = !!error;
    untrack(() => {
      if (at && (refused || pick === 'now' || (pick !== 'own' && at !== localInput(moments[pick])))) pick = 'own';
    });
  });
</script>

{#if chips}
  <div class="choice-chips" role="radiogroup" aria-label={t(dict, 'tools.shareForm.options.later')} use:roving use:glide>
    {#each OPTIONS.slice(1) as option (option)}
      <button type="button" class="chip" role="radio" aria-checked={pick === option} onclick={() => choose(option)}>{t(dict, `tools.shareForm.options.later.${option}`)}</button>
    {/each}
  </div>
{:else}
  <div class="choice-list" role="radiogroup" aria-label={t(dict, 'tools.shareForm.options.later')}>
    {#each OPTIONS as option (option)}
      <label class="choice share-when" class:choice--active={pick === option}>
        <input type="radio" name="{uid}-when" value={option} checked={pick === option} onchange={() => choose(option)} />
        <span class="choice__title">{t(dict, `tools.shareForm.options.later.${option}`)}</span>
        <span class="share-when__at">{momentOf(option)}</span>
      </label>
    {/each}
  </div>
{/if}
{#if pick === 'own'}
  <Field id="share-unlock" label={t(dict, 'tools.shareForm.options.unlockAfter')} {error} required>
    {#snippet children(control)}
      <input type="datetime-local" class="input" bind:value={unlockAt} min={now ? localInput(now + 60_000) : undefined} max={upload && now ? localInput(latestUploadUnlock(now)) : undefined} {...control} />
    {/snippet}
  </Field>
{/if}
{#if unlockAt && !error}
  <p class="hint swap-in">{t(dict, 'tools.shareForm.options.unlockHint')}</p>
  {#if raisedTo}<p class="status" role="status">{t(dict, 'tools.shareForm.options.retentionRaised').replace('{retention}', t(dict, `tools.shareForm.options.retention${raisedTo}`))}</p>{/if}
{/if}
