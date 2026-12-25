<script lang="ts">
  import { onMount } from 'svelte';
  import Modal from './Modal.svelte';
  import { t } from '../lib/t';
  import { proveUpload, type UploadCheckHandlers } from '../lib/uploadCheck';

  let { dict, onpass, oncancel }: { dict: Record<string, string> } & UploadCheckHandlers = $props();

  let open = $state(true);
  let progress = $state(0);
  let failed = $state(false);
  let passed = false;
  const abort = new AbortController();

  function closed() {
    abort.abort();
    if (passed) return;
    passed = true;
    oncancel();
  }

  async function prove() {
    failed = false;
    progress = 0;
    try {
      const pass = await proveUpload((share) => { progress = share; }, abort.signal);
      if (!pass) return;
      passed = true;
      open = false;
      onpass(pass);
    } catch {
      if (!abort.signal.aborted) failed = true;
    }
  }

  onMount(() => {
    void prove();
    return () => abort.abort();
  });
</script>

<Modal bind:open {dict} size="sm" title={t(dict, 'common.uploadChallenge.title')} description={t(dict, 'common.uploadChallenge.body')} onclose={closed}>
  {#if failed}
    <p class="status status--error" role="alert">{t(dict, 'common.uploadChallenge.failed')}</p>
  {:else}
    <progress class="progress" max="1" value={progress} aria-label={t(dict, 'common.uploadChallenge.title')}></progress>
  {/if}
  {#snippet actions()}
    <button type="button" class="btn-secondary" onclick={() => { open = false; }}>{t(dict, 'common.uploadChallenge.cancel')}</button>
    {#if failed}
      <button type="button" class="btn" onclick={prove}>{t(dict, 'common.uploadChallenge.retry')}</button>
    {/if}
  {/snippet}
</Modal>

