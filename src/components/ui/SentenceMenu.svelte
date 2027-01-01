<script lang="ts" module>
  // Whether the last thing anybody did was a press or a key. Known before the menu exists, because that press opens it.
  let byPointer = false;
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', () => { byPointer = true; }, true);
    document.addEventListener('keydown', () => { byPointer = false; }, true);
  }
</script>

<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';

  interface Props {
    id: string;
    /** The id of the word that opened it. It names the menu, and the menu stands under it. */
    word: string;
    /** As wide as what is in it: a list, one field, a password with its rules. */
    size?: 'list' | 'field' | 'form';
    onclose: () => void;
    children: Snippet;
  }

  let { id, word, size = 'list', onclose, children }: Props = $props();

  const INSET = 12;
  const GAP = 10;
  let menu = $state<HTMLElement>();
  let place = $state({ left: 0, top: 0, tip: 16 });
  const opener = () => document.getElementById(word);

  function settle() {
    const from = opener()?.getBoundingClientRect();
    const box = menu?.offsetParent?.getBoundingClientRect();
    if (!from || !box || !menu) return;
    // The text of a row stands under the text of the word, and the tip points at the word wherever the menu had to go.
    const left = Math.max(0, Math.min(from.left - box.left - INSET, box.width - menu.offsetWidth));
    place = { left, top: from.bottom - box.top + GAP, tip: Math.min(from.left - box.left - left + Math.min(from.width / 2, 28), menu.offsetWidth - 20) };
  }

  $effect(() => {
    if (!menu?.offsetParent) return;
    settle();
    const watch = new ResizeObserver(settle);
    watch.observe(menu);
    watch.observe(menu.offsetParent);
    untrack(() => {
      const field = menu?.querySelector<HTMLElement>('[aria-invalid="true"], [data-menu-focus]');
      if (field) field.focus({ preventScroll: true });
      else if (!byPointer) (menu?.querySelector<HTMLElement>('input:checked, [aria-checked="true"]') ?? menu)?.focus({ preventScroll: true });
      menu?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
    return () => watch.disconnect();
  });

  const inside = (node: EventTarget | null) => node instanceof Node && (!!menu?.contains(node) || !!opener()?.contains(node));

  export function close() {
    const from = opener();
    onclose();
    void tick().then(() => from?.focus({ preventScroll: true }));
  }

  /** A plain answer is done with the press. With the arrows one only looks around, so there it stays. */
  export function picked() {
    if (byPointer) close();
  }
</script>

<svelte:document
  onpointerdowncapture={(event) => { if (!inside(event.target)) onclose(); }}
  onkeydown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); } }}
/>

<div {id} class="popover sentence-menu sentence-menu--{size}" role="dialog" tabindex="-1" aria-labelledby={word} style="left: {place.left}px; top: {place.top}px; --tip: {place.tip}px" bind:this={menu} onfocusout={(event) => { if (event.relatedTarget && !inside(event.relatedTarget)) onclose(); }}>
  {@render children()}
</div>
