<script lang="ts">
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { t } from '../../lib/t';

  let { dict, sections }: { dict: Record<string, string>; sections: { title: string; body: string }[] } = $props();

  let open = $state(false);
</script>

<button type="button" class="btn-ghost btn-sm about-open" aria-haspopup="dialog" onclick={() => { open = true; }}><Icon name="help" /><span>{t(dict, 'tools.about.title')}</span></button>

<Modal bind:open {dict} title={t(dict, 'tools.about.title')} size="lg" initialFocus="summary">
  <div class="about-list">
    {#each sections as section, i (i)}
      <details class="more" name="about">
        <summary>{section.title}</summary>
        <p>{section.body}</p>
      </details>
    {/each}
  </div>
</Modal>
