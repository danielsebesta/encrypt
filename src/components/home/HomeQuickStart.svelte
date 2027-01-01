<script lang="ts">
  import { t } from '../../lib/t';
  import ShareForm from '../tools/ShareForm.svelte';
  import Icon from '../Icon.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { sendIcon, chatIcon, whiteboardIcon } from '../../lib/tools';
  import type { IconName } from '../../lib/iconManifest';

  export let locale = 'en';
  export let dict: Record<string, string>;

  type Tab = 'send' | 'chat' | 'whiteboard';

  const tabs: { id: Tab; label: string; text?: string; icon: IconName; href?: string; feature?: string }[] = [
    { id: 'send', label: 'landing.try.tab.send', icon: sendIcon },
    { id: 'chat', label: 'landing.try.tab.chat', text: 'landing.paths.chat.text', icon: chatIcon, href: '/chat', feature: 'chat' },
    { id: 'whiteboard', label: 'landing.try.tab.whiteboard', text: 'landing.paths.whiteboard.text', icon: whiteboardIcon, href: '/whiteboard', feature: 'board' },
  ];

  const loaders: Record<Exclude<Tab, 'send'>, () => Promise<{ default: any }>> = {
    chat: () => import('../tools/ChatCreate.svelte'),
    whiteboard: () => import('../tools/WhiteboardCreate.svelte'),
  };

  let active: Tab = 'send';
</script>

<div class="stack">
  <Tabs
    items={tabs.map((tab) => ({ id: tab.id, label: t(dict, tab.label), icon: tab.icon, href: tab.href }))}
    bind:value={active}
    label={t(dict, 'landing.try.label')}
    idBase="home"
  >
    {#snippet panel(id)}
      {@const tab = tabs.find((x) => x.id === id)!}
      {#if tab.text}<p class="hint max-sm:min-h-10 lg:hidden">{t(dict, tab.text)}</p>{/if}
      {#if id === 'send'}
        <ShareForm {locale} {dict} />
      {:else}
        <div class="home-start">
          {#await loaders[id]()}
            <div class="home-quickstart-pending" role="status" aria-busy="true" aria-label={t(dict, 'common.working')}>
              <span class="home-quickstart-pending__lines">
                <span class="home-quickstart-pending__line home-quickstart-pending__line--first"></span>
                <span class="home-quickstart-pending__line"></span>
                <span class="home-quickstart-pending__line"></span>
                <span class="home-quickstart-pending__line"></span>
              </span>
              <span class="home-quickstart-pending__btn"></span>
            </div>
          {:then mod}
            <svelte:component this={mod.default} {locale} {dict} />
          {/await}
          <div class="home-start__about">
            <p class="section-title">{t(dict, `home.features.${tab.feature}.title`)}</p>
            <p class="text-muted">{t(dict, `home.features.${tab.feature}.text`)}</p>
            <ul>
              {#each [1, 2, 3] as n (n)}<li><Icon name="check" size={20} />{t(dict, `home.features.${tab.feature}.${n}`)}</li>{/each}
            </ul>
          </div>
        </div>
      {/if}
    {/snippet}
  </Tabs>
</div>
