<script lang="ts">
  import Icon from '../Icon.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import type { IconName } from '../../lib/iconManifest';
  import { t } from '../../lib/t';

  interface Tool {
    label: string;
    text: string;
    href: string;
    icon: IconName;
  }

  let { dict, tools }: { dict: Record<string, string>; tools: Tool[] } = $props();

  type Id = 'share' | 'chat' | 'board' | 'capsule' | 'more';
  const HREF: Record<Exclude<Id, 'more'>, string> = { share: '/share', chat: '/chat', board: '/whiteboard', capsule: '/tools/time-capsule' };

  let active = $state<Id>('share');
  const items = $derived([
    { id: 'share' as Id, label: t(dict, 'landing.try.tab.send'), icon: 'upload' as IconName },
    { id: 'chat' as Id, label: t(dict, 'landing.try.tab.chat'), icon: 'message-circle' as IconName },
    { id: 'board' as Id, label: t(dict, 'landing.try.tab.whiteboard'), icon: 'presentation' as IconName },
    { id: 'capsule' as Id, label: t(dict, 'nav.tool.timeCapsule'), icon: 'clock' as IconName },
    { id: 'more' as Id, label: t(dict, 'home.features.more'), icon: 'apps' as IconName },
  ]);
</script>

<Tabs {items} bind:value={active} label={t(dict, 'home.features.title')} idBase="features" variant="segmented" class="feature-tabs">
  {#snippet panel(id)}
    {#if id === 'more'}
      <ul class="feature-more">
        {#each tools as tool (tool.href)}
          <li>
            <a href={tool.href}>
              <Icon name={tool.icon} size={20} />
              <span><strong>{tool.label}</strong><span>{tool.text}</span></span>
            </a>
          </li>
        {/each}
      </ul>
    {:else}
      <div class="feature">
        <div class="feature__copy">
          <h3>{t(dict, `home.features.${id}.title`)}</h3>
          <ul>
            {#each [1, 2, 3] as n (n)}
              <li><Icon name="check" />{t(dict, `home.features.${id}.${n}`)}</li>
            {/each}
          </ul>
          <a class="btn" href={HREF[id]}>{t(dict, `home.features.${id}.cta`)}</a>
        </div>
        <div class="feature__shot" aria-hidden="true">
          {#each ['light', 'dark'] as scheme (scheme)}
            <img class="app-showcase__img app-showcase__img--{scheme}" src="/screens/feature-{id}-{scheme}.webp?v=2" alt="" width="1120" height="760" loading="lazy" decoding="async" />
          {/each}
        </div>
      </div>
    {/if}
  {/snippet}
</Tabs>
