<script lang="ts">
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';

  /** An icon that turns into a check mark once the action is done. */
  let { done, name = 'copy' }: { done: boolean; name?: IconName } = $props();
</script>

<span class="morph" class:morph--done={done} aria-hidden="true"><Icon {name} class="morph__before" /><Icon name="check" class="morph__check" /></span>
