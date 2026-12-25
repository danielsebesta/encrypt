<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from '../../Icon.svelte';
  import { gradientFor, type Alias } from '../../../lib/alias';
  import { nameList } from '../../../lib/chatThread';
  import { hop } from '../../../lib/motion';
  import { t } from '../../../lib/t';

  interface Props {
    dict: Record<string, string>;
    locale: string;
    text: string;
    kind?: string;
    people?: { name: string; alias?: Alias }[];
    /** The name is used by a key it was not known for. */
    warn?: boolean;
    /** Somebody else here has the same name right now. */
    shared?: (name: string) => boolean;
    live?: boolean;
    oncompare?: () => void;
  }

  let { dict, locale, text, kind = '', people = [], warn = false, shared = () => false, live = false, oncompare }: Props = $props();

  const MANY: Record<string, string> = { joined: 'chat.joinedMany', left: 'chat.leftMany' };
  const words = $derived(people.length > 1 && MANY[kind] ? t(dict, MANY[kind]).replace('{names}', nameList(people.map(({ name }) => name), locale)) : text);
  let hops = $state(0);
  onMount(() => { if (live && kind === 'joined') hops = 1; });
</script>

<div class="chat-system notice" class:notice--warn={warn} data-kind={kind || undefined}>
  {#if people.length}
    <span class="notice__faces" aria-hidden="true">
      {#each people as { name, alias }}<span class="avatar" use:hop={hops} style="background: {gradientFor(alias, name)}"></span>{/each}
    </span>
  {/if}
  <span class="notice__text">{words}</span>
  {#if warn && people[0]}
    <span class="notice__alarm">
      <Icon name="shield" />
      <span>{t(dict, shared(people[0].name) ? 'chat.sameNameTitle' : 'chat.keyNewTitle').replace('{name}', people[0].name)}</span>
      {#if oncompare}<button type="button" class="btn-link" onclick={oncompare}>{t(dict, 'chat.compare')}</button>{/if}
    </span>
  {/if}
</div>

<style>
  .notice { --avatar-size: 1rem; }
  .notice__faces {
    display: inline-flex;
    gap: 2px;
    margin-inline-end: 0.25rem;
    vertical-align: -0.1875rem;
  }
  .notice__alarm {
    display: block;
    margin-top: 0.25rem;
    color: var(--warn);
  }
  .notice__alarm :global(.icon) { display: inline-block; vertical-align: -0.1875rem; }
  .notice__alarm .btn-link {
    position: relative;
    display: inline;
    min-height: 0;
    font-size: inherit;
    line-height: inherit;
  }
  .notice__alarm .btn-link::after {
    content: "";
    position: absolute;
    inset: -0.875rem -0.5rem;
  }
</style>
