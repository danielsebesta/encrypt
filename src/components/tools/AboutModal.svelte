<script lang="ts">
  import Disclosure from '../ui/Disclosure.svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { t } from '../../lib/t';

  let { dict, short, sections }: { dict: Record<string, string>; short: string[]; sections: { title: string; body: string }[] } = $props();

  let open = $state(false);
  /** Every visit starts with all sections closed again. */
  let visit = $state(0);
</script>

<button type="button" class="btn-ghost btn-sm flush-end about-open" aria-haspopup="dialog" onclick={() => { visit += 1; open = true; }}><Icon name="help" /><span>{t(dict, 'tools.about.title')}</span></button>

<Modal bind:open {dict} title={t(dict, 'tools.about.title')} size="lg" class="about-modal" initialFocus=".modal__panel">
  <div class="about-list">
    <ul class="about-short">
      {#each short as fact (fact)}<li>{fact}</li>{/each}
    </ul>
    <h3 class="about-details">{t(dict, 'tools.about.details')}</h3>
    {#key visit}
      {#each sections as section, i (i)}
        <Disclosure title={section.title}>
          {#each section.body.split('\n\n') as paragraph (paragraph)}<p>{paragraph}</p>{/each}
        </Disclosure>
      {/each}
    {/key}
  </div>
</Modal>
