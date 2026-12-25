<script lang="ts">
  import { fade } from 'svelte/transition';
  import { gradientFor, type Alias } from '../../../lib/alias';
  import { prefersReducedMotion } from '../../../lib/appPrefs';
  import { arrive } from '../../../lib/motion';
  import { t } from '../../../lib/t';

  interface Props {
    dict: Record<string, string>;
    /** `shown` says when the name is not to be trusted, `name` draws the face. */
    people: { id: string; name: string; shown: string; alias?: Alias }[];
    /** Whether names are written out, which a room of two does not need. */
    named: boolean;
  }

  let { dict, people, named }: Props = $props();
</script>

<div class="typing" {@attach (node) => arrive(node, { x: -8 })} out:fade={{ duration: prefersReducedMotion() ? 0 : 100 }} aria-hidden="true">
  <span class="typing__faces">
    {#each people.slice(0, 3) as { id, name, alias } (id)}<span class="avatar" style="background: {gradientFor(alias, name)}"></span>{/each}
  </span>
  <span class="typing__bubble"><i></i><i></i><i></i></span>
  {#if named}
    <span class="typing__text">
      {#if people.length === 1}<strong>{people[0].shown}</strong> {t(dict, 'chat.isTyping')}
      {:else if people.length === 2}<strong>{people[0].shown}</strong> {t(dict, 'chat.typingAnd')} <strong>{people[1].shown}</strong> {t(dict, 'chat.areTyping')}
      {:else}{t(dict, 'chat.severalTyping')}{/if}
    </span>
  {/if}
</div>

<style>
  .typing {
    display: flex;
    flex: none;
    align-items: center;
    gap: 0.5rem;
    margin-top: 0.75rem;
    --avatar-size: 1.75rem;
  }
  .typing__faces { display: inline-flex; flex: none; }
  .typing__faces .avatar + .avatar { margin-inline-start: -0.75rem; box-shadow: 0 0 0 2px var(--field); }
  .typing__bubble {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    height: 2rem;
    padding-inline: 0.75rem;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface-2);
    color: var(--muted);
  }
  .typing__bubble i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
    animation: typing-dot calc(var(--duration-slow) * 4) var(--ease-move) infinite;
  }
  .typing__bubble i:nth-child(2) { animation-delay: 160ms; }
  .typing__bubble i:nth-child(3) { animation-delay: 320ms; }
  @keyframes typing-dot {
    0%, 60%, 100% { opacity: 0.4; transform: none; }
    30% { opacity: 1; transform: translateY(-3px); }
  }
  .typing__text {
    min-width: 0;
    overflow: hidden;
    font-size: 0.75rem;
    line-height: 1rem;
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .typing__text strong { font-weight: 500; color: var(--text); }
</style>
