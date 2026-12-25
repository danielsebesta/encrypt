<script lang="ts">
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';

  /** An icon that turns into another one, a check mark unless told otherwise, once the action is done. */
  let { done, name = 'copy', to = 'check' }: { done: boolean; name?: IconName; to?: IconName } = $props();
</script>

<span class="morph" class:morph--done={done} aria-hidden="true"><Icon {name} class="morph__before" /><Icon name={to} class="morph__check" /></span>
