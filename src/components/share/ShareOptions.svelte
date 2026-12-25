<script lang="ts">
  import { RETENTIONS, type Retention } from '../../lib/retention';
  import { t } from '../../lib/t';
  import Check from '../ui/Check.svelte';
  import { glide } from '../ui/glide';
  import { roving } from '../ui/roving';

  interface Props {
    dict: Record<string, string>;
    /** Whether it opens once, or how long it is stored. */
    part: 'once' | 'storage';
    mode: 'link' | 'upload';
    short: boolean;
    burnUnavailable?: boolean;
    /** Opening once needs a password, and there is none. */
    forContacts?: boolean;
    asSwitch?: boolean;
    retention?: Retention;
    burn?: boolean;
    onchange?: () => void;
  }

  let { dict, part, mode, short, burnUnavailable = false, forContacts = false, asSwitch = false, retention = $bindable(), burn = $bindable(false), onchange }: Props = $props();
</script>

{#if part === 'once'}
  <Check
    role={asSwitch ? 'switch' : undefined}
    label={t(dict, 'tools.shareForm.options.burn')}
    hint={t(dict, forContacts ? 'tools.shareForm.options.recipientsHint' : burnUnavailable ? 'tools.shareForm.options.burnUnavailable' : 'tools.shareForm.options.burnHint')}
    disabled={burnUnavailable || forContacts}
    bind:checked={burn}
    {onchange}
  />
{:else}
  <div class="grid gap-1.5">
    <span class="label" id="share-retention-label">{t(dict, mode === 'upload' && short && burn ? 'tools.shareForm.options.burnStoredHint' : 'tools.shareForm.options.retention')}</span>
    {#if mode === 'upload'}
      <div class="choice-chips" role="radiogroup" aria-labelledby="share-retention-label" use:roving use:glide>
        {#each RETENTIONS as option (option)}
          <button type="button" class="chip" role="radio" aria-checked={retention === option} onclick={() => { retention = option; }}>{t(dict, `tools.shareForm.options.retention${option}`)}</button>
        {/each}
      </div>
    {:else}
      <p class="share-nothing">{t(dict, 'tools.shareForm.options.inlineHint')}</p>
    {/if}
  </div>
{/if}
