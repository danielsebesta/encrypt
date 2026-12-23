<script lang="ts">
  import Disclosure from '../ui/Disclosure.svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { t } from '../../lib/t';

  let { dict, sections }: { dict: Record<string, string>; sections: { title: string; body: string }[] } = $props();

  let open = $state(false);
</script>

<button type="button" class="btn-ghost btn-sm flush-end about-open" aria-haspopup="dialog" onclick={() => { open = true; }}><Icon name="help" /><span>{t(dict, 'tools.about.title')}</span></button>

<Modal bind:open {dict} title={t(dict, 'tools.about.title')} size="lg" initialFocus="summary">
  <div class="about-list">
    {#each sections as section, i (i)}
      <Disclosure title={section.title} name="about">
        <p>{section.body}</p>
      </Disclosure>
    {/each}
  </div>
</Modal>
