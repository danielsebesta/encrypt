<script lang="ts">
  import { SIZES, type Styles } from '@quickdrawjs/core';

  interface Props {
    /** Drawn as it will look on the board: the width in pixels at 100 %, the line style, or the body of a shape. */
    size?: Styles['size'] | null;
    dash?: Styles['dash'] | null;
    fill?: Styles['fill'];
    /** The pastel body of a filled shape. */
    body?: string;
  }

  let { size, dash, fill, body = 'none' }: Props = $props();

  const width = $derived(SIZES[size ?? 's']);
  const gaps = $derived(dash === 'dashed' ? `${width * 2.4} ${width * 2.2}` : dash === 'dotted' ? `0.1 ${width * 2.2}` : undefined);
</script>

{#if fill}
  <svg class="wb-sample" width="28" height="20" viewBox="0 0 28 20" aria-hidden="true">
    <path d="M1 17 27 3" opacity="0.6" />
    <rect x="5" y="1" width="18" height="18" rx="2" style:fill={fill === 'solid' ? body : fill === 'semi' ? 'var(--field)' : 'none'} fill-opacity={fill === 'semi' ? 0.85 : 1} />
    {#if fill === 'pattern'}<path d="M6 7l5-5M6 12L16 2M6 17L21 2M10 18L22 6M15 18l7-7" stroke-width="1.4" opacity="0.7" />{/if}
  </svg>
{:else}
  <svg class="wb-sample" width="44" height="16" viewBox="0 0 44 16" aria-hidden="true">
    <path
      d={dash === 'draw' ? 'M4 9.2C8 6.1 11.5 6.4 15 8.3s6.300 1.900 9.500-.4 6.700-2.500 9.500-.1 4.500 1.700 6-.4' : dash ? 'M4 8h36' : 'M7 9.500C13 5.500 18 6 22 8s10 2.500 15-1.500'}
      stroke-width={width}
      stroke-dasharray={gaps}
    />
  </svg>
{/if}

<style>
  .wb-sample {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
