<script lang="ts">
  import Icon from '../../Icon.svelte';
  import type { IconName } from '../../../lib/iconManifest';

  /** A microphone or a camera. When it goes off, the slash is drawn across it from corner to corner. */
  let { off, name, offName, size = 20 }: { off: boolean; name: IconName; offName: IconName; size?: 16 | 20 } = $props();
</script>

<span class="slash" class:slash--off={off} aria-hidden="true"><Icon {name} {size} class="slash__on" /><Icon name={offName} {size} class="slash__off" /></span>

<style>
  .slash {
    display: inline-grid;
    flex: none;
    --cut: 0%;
    transition: --cut var(--duration-base) var(--ease-out);
  }
  .slash--off { --cut: 200%; }
  .slash :global(.icon) { grid-area: 1 / 1; }
  .slash :global(.slash__on) { clip-path: polygon(var(--cut) 0, 200% 0, 0 200%, 0 var(--cut)); }
  .slash :global(.slash__off) { clip-path: polygon(0 0, var(--cut) 0, 0 var(--cut)); }
  @property --cut {
    syntax: "<percentage>";
    inherits: true;
    initial-value: 0%;
  }
</style>
