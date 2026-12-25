<script lang="ts">
  import { pageLocale } from '../../lib/plural';

  interface Props {
    /** The share of the picture the message takes. More than 1 does not fit. */
    used: number;
    over: boolean;
    /** "{percent} of the picture" */
    words: string;
  }

  let { used, over, words }: Props = $props();

  const percent = $derived(new Intl.NumberFormat(pageLocale(), { style: 'percent', ...(used < 0.1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 0 }) }).format(used));
</script>

<div class="capacity" class:capacity--tight={used > 0.9 && !over} class:capacity--over={over}>
  <span class="capacity__track" aria-hidden="true"><span class="capacity__fill" style:--fill={Math.min(1, used)}></span></span>
  <span class="capacity__count">{words.replace('{percent}', percent)}</span>
</div>
