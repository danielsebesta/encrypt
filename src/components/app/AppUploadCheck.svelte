<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Sheet } from 'konsta/svelte';
  import { t, tApp } from '../../lib/t';
  import { proveUpload, type UploadCheckHandlers } from '../../lib/uploadCheck';

  let { dict, check, opened, header }: {
    dict: Record<string, string>;
    check: UploadCheckHandlers | null;
    opened: boolean;
    header: Snippet<[string, () => void, undefined, string]>;
  } = $props();

  let progress = $state(0);
  let failed = $state(false);
  let attempt = $state(0);

  $effect(() => {
    if (!check) return;
    void attempt;
    const { onpass } = check;
    const abort = new AbortController();
    progress = 0;
    failed = false;
    proveUpload((share) => { progress = share; }, abort.signal)
      .then((pass) => { if (pass) onpass(pass); })
      .catch(() => { if (!abort.signal.aborted) failed = true; });
    return () => abort.abort();
  });

  const cancel = () => check?.oncancel();
</script>

<Sheet
  {opened}
  inert={!opened}
  onBackdropClick={cancel}
  class="app-sheet pb-[env(safe-area-inset-bottom)]"
  data-app-overlay="uploadCheck"
  role="dialog"
  aria-modal="true"
  aria-labelledby="app-upload-check-title"
  aria-describedby="app-upload-check-body"
  tabindex="-1"
>
  <div class="app-sheet__handle"></div>
  <div class="app-sheet-body app-upload-check">
    {@render header(t(dict, 'common.uploadChallenge.title'), cancel, undefined, 'app-upload-check-title')}
    <p id="app-upload-check-body" class="app-upload-check__body">{tApp(dict, 'common.uploadChallenge.body', true)}</p>
    {#if failed}
      <p class="field-error" role="alert">{t(dict, 'common.uploadChallenge.failed')}</p>
      <button type="button" class="app-sheet-btn" onclick={() => { attempt++; }}>{t(dict, 'common.uploadChallenge.retry')}</button>
    {:else}
      <progress class="progress" max="1" value={progress} aria-label={t(dict, 'common.uploadChallenge.title')}></progress>
    {/if}
  </div>
</Sheet>
