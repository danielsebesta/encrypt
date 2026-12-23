<script lang="ts" module>
  export interface PasswordRule {
    ok: boolean;
    label: string;
    recommended?: boolean;
  }

  // Shared by every checklist on the page, and remembered by the browser.
  let ignored = $state(false);
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import { STRENGTH_LEVELS, ignoreRules, rulesIgnored, strengthLevel } from '../lib/passwordStrength';
  import { t } from '../lib/t';

  interface Props {
    id: string;
    label: string;
    rules: PasswordRule[];
    dict: Record<string, string>;
    invalid?: boolean;
    filled?: boolean;
    /** What was typed, for the meter. */
    password?: string;
    weakOk?: boolean;
    room?: boolean;
  }

  let { id, label, rules, dict, invalid = false, filled = false, password = '', weakOk = $bindable(false), room = false }: Props = $props();

  const unmet = $derived(rules.some((rule) => !rule.ok && !rule.recommended));
  const offerWeak = $derived(filled && unmet);
  /** One rule on its own, such as "both passwords match", says more than a meter. */
  const meter = $derived(rules.length > 1);
  const level = $derived(filled ? strengthLevel(password, unmet) : 0);
  let rulesOpen = $state(false);

  onMount(() => { ignored = rulesIgnored(); });
  $effect(() => { if (weakOk !== ignored) weakOk = ignored; });

  function setIgnored(on: boolean) {
    ignoreRules(on);
    ignored = on;
  }
</script>

{#if meter && level}
  <div class="strength strength--{level < 2 ? 'poor' : level < 4 ? 'weak' : 'ok'}">
    <span class="strength__track" aria-hidden="true">{#each Array.from({ length: STRENGTH_LEVELS }) as _, i}<span class:strength__on={i < level} style="--i: {i}"></span>{/each}</span>
    <span class="strength__label">{t(dict, `common.strength.${level}`)}</span>
    <button type="button" class="btn-ghost btn-sm btn-icon flush-end" aria-label={label} title={label} aria-expanded={rulesOpen} aria-controls={id} onclick={() => { rulesOpen = !rulesOpen; }}><Icon name="help" /></button>
  </div>
{/if}
<ul {id} class="password-rules" class:sr-only={meter && !rulesOpen} aria-label={label}>
  {#each rules as rule}
    {@const failed = invalid && !rule.ok && !rule.recommended}
    <li class="password-rules__rule" class:password-rules__rule--met={rule.ok} class:password-rules__rule--failed={failed}>
      <span class="password-rules__icon" aria-hidden="true">
        <Icon name={rule.ok ? 'check' : failed ? 'x' : 'circle'} />
      </span>
      <span>
        <span class="sr-only">{t(dict, rule.ok ? 'common.rule.met' : 'common.rule.unmet')}:</span>
        {rule.label}
        {#if rule.recommended || (weakOk && !rule.ok)}<span class="password-rules__tag">{t(dict, 'common.rule.recommended')}</span>{/if}
      </span>
    </li>
  {/each}
</ul>
{#if offerWeak}
  <div class="weak-ok">
    {#if ignored}<span>{t(dict, 'common.weakOk.off')}</span>{/if}
    <span id="{id}-weak" class="sr-only">{t(dict, room ? 'common.weakOk.room' : 'common.weakOk.warning')}</span>
    <button type="button" class="btn-link" aria-describedby="{id}-weak" onclick={() => setIgnored(!ignored)}>{t(dict, ignored ? 'common.weakOk.restore' : 'common.weakOk.label')}</button>
  </div>
{/if}

<style>
  .strength {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    column-gap: 0.625rem;
    padding-top: 0.5rem;
    font-size: 0.875rem;
    color: var(--muted);
  }
  .strength__track {
    display: grid;
    grid-column: 1 / -1;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: 3px;
  }
  .strength__track > span {
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    transition: background-color var(--duration-base) var(--ease-out) calc(var(--i) * 18ms);
  }
  .strength--poor .strength__on {
    background: var(--danger);
  }
  .strength--weak .strength__on {
    background: var(--warn);
  }
  .strength--ok .strength__on {
    background: var(--accent);
  }
  .weak-ok {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 0.75rem;
    font-size: 0.875rem;
    line-height: 1.4;
    color: var(--muted);
  }
  .password-rules {
    display: grid;
    gap: 0.25rem;
    margin-top: 0.25rem;
    font-size: 0.875rem;
    line-height: 1.375;
    color: var(--muted);
  }
  .password-rules__rule {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    transition: color 100ms;
  }
  .password-rules__icon {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    height: 1.25rem;
  }
  .password-rules__rule--met {
    color: var(--text);
  }
  .password-rules__rule--met .password-rules__icon {
    color: var(--accent);
  }
  .password-rules__rule--failed,
  .password-rules__rule--failed .password-rules__icon {
    color: var(--danger);
  }
  .password-rules__tag {
    color: var(--muted);
  }
  @media (prefers-reduced-motion: reduce) {
    .strength__track > span,
    .password-rules__rule {
      transition: none;
    }
  }
</style>
