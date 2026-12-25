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
  import { onMount, tick } from 'svelte';
  import Icon from './Icon.svelte';
  import LockIcon from './ui/LockIcon.svelte';
  import Odometer from './ui/Odometer.svelte';
  import { prefersReducedMotion } from '../lib/appPrefs';
  import { STRENGTH_LEVELS, ignoreRules, rulesIgnored, strengthLevel, strengthStep } from '../lib/passwordStrength';
  import { checkRoomPassword } from '../lib/chatRoomSettings';
  import { pageLocale, plural } from '../lib/plural';
  import { t } from '../lib/t';

  interface Props {
    /** The password field describes itself with this id: the reason, then every rule. */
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
    /** Why the form refused it. It takes the place of the verdict, so the form shows no error of its own. */
    reason?: string;
  }

  let { id, label, rules, dict, invalid = false, filled = false, password = '', weakOk = $bindable(false), room = false, reason = '' }: Props = $props();

  const open = $derived(rules.filter((rule) => !rule.ok && !rule.recommended));
  const unmet = $derived(open.length > 0);
  const offerWeak = $derived(filled && unmet);
  /** One rule on its own, such as "both passwords match", says more than a meter. */
  const meter = $derived(rules.length > 1);
  const level = $derived(filled ? strengthLevel(password, unmet) : 0);
  /** The one thing that would raise the level. Never says anything about the password itself. */
  const next = $derived.by(() => {
    const step = filled ? strengthStep(password) : null;
    const checks = checkRoomPassword(password, '');
    const known = !checks.length || !checks.variety || !checks.strength;
    if (!step || (!known && open.length)) return open[0]?.label ?? '';
    return 'n' in step ? plural(dict, pageLocale(), `common.strength.${step.kind}`, step.n) : t(dict, `common.strength.${step.kind}`);
  });
  let rulesOpen = $state(false);
  let list = $state<HTMLElement>();

  onMount(() => { ignored = rulesIgnored(); });
  $effect(() => { if (weakOk !== ignored) weakOk = ignored; });

  function setIgnored(on: boolean) {
    ignoreRules(on);
    ignored = on;
  }

  async function toggleRules() {
    rulesOpen = !rulesOpen;
    if (!rulesOpen) return;
    await tick();
    list?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
</script>

<div class="strength strength--{level < 2 ? 'poor' : level < 4 ? 'weak' : 'ok'}" class:strength--bare={!meter}>
  {#if meter}
    <span class="strength__track" aria-hidden="true">{#each Array.from({ length: STRENGTH_LEVELS }) as _, i}<span class:strength__on={i < level} style="--i: {i}"></span>{/each}</span>
  {/if}
  <div {id} class="strength__about">
    {#if meter}
      {#if reason}
        <p class="field-error strength__text">{reason}</p>
      {:else if offerWeak && ignored}
        <p class="strength__text">{t(dict, 'common.weakOk.off')}</p>
      {:else}
        <p class="strength__text">
          {#if level === STRENGTH_LEVELS}<LockIcon locked class="strength__lock" />{/if}{#if level}<span class="strength__verdict">{t(dict, `common.strength.${level}`)}</span>{/if}{#if level && next}<span aria-hidden="true">{' · '}</span>{/if}{#if next}<Odometer text={next} />{/if}
        </p>
      {/if}
    {/if}
    <ul id="{id}-list" class="password-rules" class:sr-only={meter && !rulesOpen} aria-label={label} bind:this={list}>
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
  </div>
  {#if offerWeak}
    <span id="{id}-weak" class="sr-only">{t(dict, room ? 'common.weakOk.room' : 'common.weakOk.warning')}</span>
    <button type="button" class="btn-link strength__weak" aria-describedby="{id}-weak" title={ignored ? undefined : t(dict, 'common.weakOk.warning')} onclick={() => setIgnored(!ignored)}>{t(dict, ignored ? 'common.weakOk.restore' : 'common.weakOk.label')}</button>
  {/if}
  {#if meter}
    <button type="button" class="btn-ghost btn-sm btn-icon strength__help" aria-label={label} title={label} aria-expanded={rulesOpen} aria-controls="{id}-list" onclick={toggleRules}><Icon name="help" /></button>
  {/if}
</div>

<style>
  /* 8 px, the 4 px track, 4 px and one line: 36 px under the field, whatever the line says. */
  .strength {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: start;
    column-gap: 0.75rem;
    padding-top: 0.125rem;
    font-size: 0.875rem;
    line-height: 1.25rem;
    color: var(--muted);
    container-type: inline-size;
  }
  .strength--bare {
    padding-top: 0;
  }
  .strength__track {
    display: grid;
    grid-column: 1 / -1;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: 3px;
    margin-bottom: 0.25rem;
  }
  .strength__track > span {
    height: 4px;
    border-radius: 2px;
    background: var(--line);
    transition: background-color var(--duration-base) var(--ease-out) calc(var(--after, 0ms) + var(--i) * 18ms);
  }
  /* A password that has just been rolled lights the segments behind its last wheel. */
  :global(.field:has(.passphrase--rolling)) .strength {
    --after: 260ms;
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
  .strength__about {
    display: contents;
  }
  .strength__text {
    grid-area: 2 / 1;
    margin: 0;
    font-variant-numeric: tabular-nums;
    text-wrap: pretty;
  }
  .strength__verdict {
    color: var(--text);
  }
  .strength :global(.strength__lock) {
    display: inline-block;
    margin-inline-end: 0.375rem;
    vertical-align: -0.15em;
    color: var(--accent);
  }
  @starting-style {
    .strength :global(.strength__lock .lock-live__shackle) {
      transform: translateY(-3px);
    }
  }
  .strength :global(.strength__lock .lock-live__shackle) {
    transition-delay: calc(var(--after, 0ms) + 108ms);
  }
  .strength__weak {
    grid-area: 2 / 2;
    margin-block: -0.625rem;
  }
  .strength__help {
    grid-area: 2 / 3;
    margin-block: -0.375rem;
    margin-inline-end: calc(-1 * var(--btn-inset));
  }
  @media (pointer: coarse) {
    .strength__weak,
    .strength__help {
      margin-block: -0.75rem;
    }
  }
  @container (max-width: 23rem) {
    .strength__weak {
      grid-area: 3 / 1 / auto / -1;
      justify-self: start;
      margin-block: -0.375rem -0.625rem;
    }
  }
  .password-rules {
    display: grid;
    grid-column: 1 / -1;
    grid-row: 4;
    gap: 0.25rem;
    margin-top: 0.5rem;
    line-height: 1.375;
    scroll-margin-block-end: 6rem;
  }
  .strength--bare .password-rules {
    margin-top: 0;
  }
  .password-rules__rule {
    display: flex;
    align-items: flex-start;
    gap: 0.5rem;
    transition: color var(--duration-fast) var(--ease-out);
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
