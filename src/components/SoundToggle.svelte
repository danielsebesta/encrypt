<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { playSound, setSounds, soundsOn } from '../lib/sounds';

  let { label }: { label: string } = $props();
  let on = $state(false);

  onMount(() => { on = soundsOn(); });

  function toggle() {
    on = !on;
    setSounds(on);
    playSound('lock');
  }
</script>

<button type="button" class="btn-ghost btn-sm" aria-pressed={on} onclick={toggle}><Icon name={on ? 'volume-2' : 'volume-x'} />{label}</button>
