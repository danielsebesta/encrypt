<script lang="ts">
  import { t } from '../../../lib/t';
  import Icon from '../../Icon.svelte';
  import { arrive } from '../../../lib/motion';

  interface Props {
    dict: Record<string, string>;
    /** The app lays its first strip out by the class of the call strip. */
    appMode?: boolean;
    name: string;
    /** Somebody else here has the same name right now. */
    shared: boolean;
    oncompare: () => void;
    onclose: () => void;
  }

  let { dict, appMode = false, name, shared, oncompare, onclose }: Props = $props();
</script>

<section class="room-strip room-strip--warn key-strip" class:chat-call-banner={appMode} aria-labelledby="key-strip-title" {@attach (node) => arrive(node, { y: -8 })}>
  <Icon name="shield" size={20} />
  <div class="room-strip__text key-strip__text" role="status">
    <p id="key-strip-title" class="room-strip__title">{t(dict, shared ? 'chat.sameNameTitle' : 'chat.keyNewTitle').replace('{name}', name)}</p>
    <p class="room-strip__sub">{t(dict, shared ? 'chat.sameNameHint' : 'chat.keyNewHint')}</p>
  </div>
  <button type="button" class="btn-secondary btn-sm key-strip__compare" onclick={oncompare}>{t(dict, 'chat.compare')}</button>
  <button type="button" class="btn-ghost btn-sm btn-icon key-strip__close" aria-label={t(dict, 'common.close')} title={t(dict, 'common.close')} onclick={onclose}><Icon name="x" /></button>
</section>

<style>
  .key-strip { flex: none; }
  .chat-call-banner .room-strip__text,
  .chat-call-banner .room-strip__sub { color: var(--text); }
  .key-strip__close {
    margin-inline-end: -0.5rem;
    color: inherit;
  }
  @container chat-body (max-width: 479px) {
    .key-strip {
      flex-wrap: wrap;
      align-items: flex-start;
      row-gap: 0.5rem;
    }
    .key-strip__text { flex-basis: calc(100% - 6rem); }
    .key-strip__close {
      margin-block-start: -0.25rem;
    }
    .key-strip__compare {
      order: 1;
      margin-inline-start: 2rem;
    }
  }
</style>
