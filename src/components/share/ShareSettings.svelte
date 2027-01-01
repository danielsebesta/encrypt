<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import Check from '../ui/Check.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import ShareDemo from './ShareDemo.svelte';
  import RecipientPicker from './RecipientPicker.svelte';
  import ShareLater, { type LaterPick } from './ShareLater.svelte';
  import ShareOptions from './ShareOptions.svelte';
  import type { PromiseFact } from '../../lib/shareSentence';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { madePassword } from '../../lib/madePassword';
  import { pageLocale, plural } from '../../lib/plural';
  import { plainFact, tiedFact } from '../../lib/shareSentence';
  import { t } from '../../lib/t';
  import { formatMoment } from '../../lib/when';
  import { generatePassphrase } from '../../lib/passphrase';
  import type { Contact } from '../../lib/contacts';
  import type { Card } from '../../lib/identity';
  import type { IdentityKind } from '../../lib/identityVault';
  import type { Retention } from '../../lib/retention';

  interface Props {
    dict: Record<string, string>;
    appMode?: boolean;
    /** Somebody has touched the settings, so the form asks whether there is room to store anything. */
    open?: boolean;
    /** The form asks for the section with the wrong field. */
    moreOpen?: boolean;
    mode: 'link' | 'upload' | 'local';
    burnUnavailable: boolean;
    retention: Retention;
    effectiveRetention: Retention | null;
    burn: boolean;
    unlockAt: string;
    unlockError: string;
    separate: boolean;
    protection: 'password' | 'contacts';
    password: string;
    /** What was picked under Open later. An own date that is still empty has to stop the form as well. */
    laterPick: LaterPick;
    passwordRules: { ok: boolean; label: string }[];
    passwordError: string;
    weakOk: boolean;
    recipientIds: string[];
    includeSelf: boolean;
    sign: boolean;
    keyPassword: string;
    contacts: Contact[];
    own: { kind: IdentityKind; card: Card } | null;
    /** What is being sent, for the demonstration. */
    sample?: string;
    filed?: boolean;
    recipientError: string;
    /** The app has a sheet for keys and contacts; the site opens the page. */
    onkeys?: () => void;
    keysOpen?: boolean;
  }

  let {
    dict,
    appMode = false,
    open = $bindable(false),
    moreOpen = $bindable(false),
    mode,
    burnUnavailable,
    retention = $bindable(),
    effectiveRetention,
    burn = $bindable(),
    unlockAt = $bindable(),
    unlockError,
    separate = $bindable(),
    protection = $bindable(),
    password = $bindable(),
    laterPick: pick = $bindable(),
    passwordRules,
    passwordError,
    weakOk = $bindable(),
    recipientIds = $bindable(),
    includeSelf = $bindable(),
    sign = $bindable(),
    keyPassword = $bindable(),
    contacts = $bindable(),
    own = $bindable(),
    sample = '',
    filed = false,
    recipientError,
    onkeys,
    keysOpen = false,
  }: Props = $props();

  type Section = '' | 'storage' | 'who' | 'password' | 'later';

  const NAMES_SHOWN = 2;
  /** Only the button that says so takes the date back. */
  const NOW: LaterPick = 'now';
  const UNFOLD_MS = 200;
  let section = $state<Section>('');
  let root = $state<HTMLElement>();
  let demo = $state<ShareDemo>();
  let unfolding: ReturnType<typeof setTimeout> | undefined;

  const forContacts = $derived(protection === 'contacts');
  const names = $derived([...contacts.filter((contact) => recipientIds.includes(contact.id)).map((contact) => contact.name), ...(own && includeSelf ? [t(dict, 'tools.shareForm.recipients.you')] : [])]);
  const unlockMs = $derived(unlockAt ? new Date(unlockAt).getTime() : NaN);

  const unlockProblem = $derived.by(() => {
    if (forContacts) return '';
    if (!unlockAt && pick !== 'own') return '';
    if (mode === 'local') return t(dict, 'tools.shareForm.options.unlockLocal');
    if (!unlockAt) return t(dict, 'tools.shareForm.options.unlockMissing');
    if (!(unlockMs > Date.now() + 5000)) return t(dict, 'tools.shareForm.options.unlockPast');
    return mode === 'upload' && !effectiveRetention ? t(dict, 'tools.shareForm.options.unlockTooFar') : '';
  });
  const passwordReason = $derived(passwordError);
  const tooFar = $derived(mode === 'upload' && !!unlockAt && !effectiveRetention);
  const unlockReason = $derived(unlockError || (tooFar ? unlockProblem : ''));

  const moment = $derived(Number.isFinite(unlockMs) ? formatMoment(unlockMs, pageLocale(), undefined, 'short') : '');
  const nameList = $derived(new Intl.ListFormat(pageLocale(), { type: 'conjunction' }).format(
    names.length > NAMES_SHOWN + 1 ? [...names.slice(0, NAMES_SHOWN), plural(dict, pageLocale(), 'tools.shareForm.chip.others', names.length - NAMES_SHOWN)] : names,
  // Square brackets mark the words of a sentence that can be changed.
  ).replaceAll('[', '(').replaceAll(']', ')'));
  const whoValue = $derived.by(() => {
    if (forContacts) return (nameList && nameList[0].toLocaleUpperCase(pageLocale()) + nameList.slice(1)) || t(dict, 'tools.shareForm.protection.nobody');
    return t(dict, mode === 'local' || separate ? 'tools.shareForm.protection.withPassword' : 'tools.shareForm.protection.anyone');
  });
  const facts = $derived.by(() => {
    const say = (key: string) => t(dict, `tools.shareForm.says.${key}`);
    const list: PromiseFact[] = [];
    if (mode === 'local') list.push({ id: 'own', text: say('own') });
    if (forContacts) list.push(names.length ? { id: 'who', text: say('names').replace('{names}', nameList) } : { id: 'who', text: say('nobody'), open: true });
    else if (mode === 'local') list.push({ id: 'who', text: say('file') });
    else if (burn) list.push({ id: 'who', text: say(separate ? 'firstApart' : 'first') });
    else list.push({ id: 'who', text: say(separate ? 'apart' : 'anyone') });
    if (mode === 'link') list.push({ id: 'howLong', text: say('inline') });
    else if (mode === 'upload') list.push({ id: 'howLong', text: say(burn ? 'burned' : 'deleted').replace('{time}', t(dict, `tools.shareForm.options.retention${effectiveRetention ?? retention}`)) });
    if (unlockProblem) list.push({ id: 'when', text: say('noDate'), open: true });
    else if (unlockAt && !forContacts) list.push({ id: 'when', text: say('from').replace('{date}', moment) });
    else if (!appMode && !forContacts && mode !== 'local') list.push({ id: 'when', text: say('now') });
    return list;
  });

  function show(next: Section) {
    section = next;
    clearTimeout(unfolding);
    if (!next) return;
    if (appMode) open = true;
    unfolding = setTimeout(() => root?.querySelector('details[open]')?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }), UNFOLD_MS);
  }

  /** What a section holds takes no focus until the unfolding has begun, so it is offered again with every frame. */
  async function land(field: string) {
    await tick();
    for (const until = performance.now() + 2 * UNFOLD_MS; performance.now() < until;) {
      const target = root?.querySelector<HTMLElement>(field);
      target?.focus();
      if (target && document.activeElement === target) {
        // With the reason under the field.
        clearTimeout(unfolding);
        unfolding = setTimeout(() => (target.closest('.field') ?? target).scrollIntoView({ block: 'nearest' }), UNFOLD_MS);
        return;
      }
      await new Promise(requestAnimationFrame);
    }
  }

  const fold = (id: Section, unfolded: boolean) => { if (unfolded) show(id); else if (section === id) show(''); };

  $effect.pre(() => {
    if (!moreOpen) return;
    untrack(() => {
      const next = forContacts ? 'who' : unlockError && !passwordError ? 'later' : 'password';
      const field = { who: names.length ? '#rp-key-password' : '.rp-list :is(input, a)', password: '#share-pass', later: '#share-unlock' }[next];
      if (appMode) show(next);
      else ask(next === 'later' ? 'when' : 'who');
      void land(field);
      moreOpen = false;
    });
  });

  // On the site a password shows only when it is sent on its own. One that somebody typed never stays behind unseen and
  // travels in the link.
  $effect.pre(() => {
    if (appMode || forContacts || separate || mode === 'local' || !password || madePassword(password)) return;
    untrack(() => {
      password = generatePassphrase();
      weakOk = false;
    });
  });

  type Question = 'who' | 'howLong' | 'when';
  type Who = 'anyone' | 'apart' | 'contacts';

  const uid = $props.id();
  let question = $state<Question | ''>('');
  const laterOn = $derived(!forContacts && pick !== 'now');
  const apartOn = $derived(!forContacts && (separate || mode === 'local'));
  const opener = $derived<Who>(forContacts ? 'contacts' : apartOn ? 'apart' : 'anyone');
  const WHO = $derived<{ id: Who; text: string }[]>([
    ...(mode === 'local' ? [] : [{ id: 'anyone' as const, text: 'tools.shareForm.protection.password' }]),
    { id: 'apart', text: mode === 'local' ? 'tools.shareForm.protection.withPassword' : 'tools.shareForm.protection.apart' },
    { id: 'contacts', text: 'tools.shareForm.protection.contacts' },
  ]);
  /** The answer asks for something more or has something to show. A plain one is done with the press. */
  const special = $derived(question === 'who' ? forContacts || apartOn : question === 'howLong' ? burn : laterOn);

  let menu = $state<HTMLElement>();
  let place = $state({ left: 0, top: 0 });
  let byPointer = false;
  const trigger = () => (question ? root?.querySelector<HTMLElement>(`#${uid}-${question}`) : null);

  function ask(next: Question | '') {
    question = next;
    if (next) open = true;
  }

  function close(returnFocus = true) {
    const from = trigger();
    question = '';
    if (returnFocus) from?.focus({ preventScroll: true });
  }

  /** Under the word that was pressed, moved aside where it would stick out. */
  function settle() {
    const from = trigger();
    if (!from || !menu || !root) return;
    const box = root.getBoundingClientRect();
    const word = from.getBoundingClientRect();
    place = { left: Math.max(0, Math.min(word.left - box.left, box.width - menu.offsetWidth)), top: word.bottom - box.top + 6 };
  }

  $effect(() => {
    if (!question || !menu || !root) return;
    settle();
    const watch = new ResizeObserver(settle);
    watch.observe(root);
    watch.observe(menu);
    untrack(() => {
      if (!byPointer) (menu?.querySelector<HTMLElement>('input:checked, [aria-checked="true"]') ?? menu)?.focus({ preventScroll: true });
      menu?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
    return () => watch.disconnect();
  });

  function onOutside(event: PointerEvent) {
    byPointer = true;
    if (question && event.target instanceof Node && !menu?.contains(event.target) && !trigger()?.contains(event.target)) close(false);
  }

  function onLeave(event: FocusEvent) {
    const next = event.relatedTarget;
    if (next instanceof Node && !menu?.contains(next) && !trigger()?.contains(next)) close(false);
  }

  /** With the arrows one only looks around, so the menu closes by itself only under a finger or a mouse. */
  function picked() {
    replay();
    void tick().then(() => { if (byPointer && !special) close(); });
  }

  /** What an answer does is played right below it. */
  function replay() {
    demo?.stop();
    if (!prefersReducedMotion()) void tick().then(() => demo?.play());
  }

  function choose(next: Who) {
    protection = next === 'contacts' ? 'contacts' : 'password';
    if (mode !== 'local') separate = next === 'apart';
    if (next === 'contacts') {
      burn = false;
      unlockAt = '';
      pick = NOW;
    }
    picked();
  }

  onDestroy(() => clearTimeout(unfolding));
</script>

<svelte:document onpointerdowncapture={onOutside} onkeydowncapture={() => { byPointer = false; }} onkeydown={(event) => { if (question && event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); } }} />

{#snippet storage()}
  {#if mode !== 'local'}<ShareOptions {dict} part="storage" {mode} {burn} named={appMode} bind:retention />{/if}
{/snippet}

{#snippet once()}
  {#if mode !== 'local'}<ShareOptions {dict} part="once" {mode} {burnUnavailable} {forContacts} asSwitch={appMode} bind:burn onchange={(on) => { open = true; if (on) replay(); else demo?.stop(); }} />{/if}
{/snippet}

{#snippet who()}
  <Tabs
    items={[{ id: 'password', label: t(dict, 'tools.shareForm.protection.password') }, { id: 'contacts', label: t(dict, 'tools.shareForm.protection.contacts') }]}
    bind:value={protection}
    label={t(dict, 'tools.shareForm.protection.label')}
    idBase="share-protection"
    variant="segmented"
    panelClass="grid gap-4"
  >
    {#if forContacts}
      <div class="rp-list">
        <RecipientPicker {dict} bind:selected={recipientIds} bind:includeSelf bind:sign bind:keyPassword bind:contacts bind:own error={recipientError} {onkeys} {keysOpen} />
      </div>
    {:else}
      <p class="hint">{t(dict, mode === 'local' ? 'tools.shareForm.protection.fileHint' : separate ? 'common.send.separateNote' : 'tools.shareForm.protection.linkHint')}</p>
    {/if}
  </Tabs>
{/snippet}

{#snippet apart()}
  {#if mode !== 'local'}<Check label={t(dict, 'common.send.preferSeparate')} hint={t(dict, 'common.send.separateHint')} bind:checked={separate} />{/if}
{/snippet}

{#snippet secretField()}
  <div class="field">
    <label class={appMode ? 'sr-only' : 'label'} for="share-pass">{t(dict, 'tools.shareForm.passwordLabel')}</label>
    <PassphraseField
      {dict}
      id="share-pass"
      bind:value={password}
      describedby="share-pass-rules"
      invalid={!!passwordReason}
      required
      generate={generatePassphrase}
    />
    <PasswordChecklist id="share-pass-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordReason} reason={passwordReason} filled={!!password} {password} bind:weakOk />
    {#if !appMode}<p class="hint">{t(dict, mode === 'local' ? 'tools.shareForm.protection.fileHint' : 'common.send.separateHint')}</p>{/if}
  </div>
{/snippet}

{#snippet secret()}
  {#if !forContacts}
    <Disclosure class="share-row" title={t(dict, 'tools.shareForm.passwordLabel')} value={t(dict, `tools.shareForm.options.${!password ? 'passwordNone' : madePassword(password) ? 'passwordMade' : 'passwordOwn'}`)} bind:open={() => section === 'password', (on) => fold('password', on)}>
      {@render secretField()}
      {@render apart()}
    </Disclosure>
  {/if}
{/snippet}

{#snippet later()}
  {#if !forContacts}
    {#if mode !== 'local' || pick !== 'now'}
      <Disclosure class="share-row" title={t(dict, 'tools.shareForm.options.later')} value={unlockProblem ? t(dict, 'tools.shareForm.chip.noDate') : moment || t(dict, 'tools.shareForm.options.later.now')} bind:open={() => section === 'later', (on) => fold('later', on)}>
        <ShareLater {dict} shown={section === 'later'} upload={mode === 'upload'} bind:unlockAt bind:pick raisedTo={mode === 'upload' && effectiveRetention !== retention ? effectiveRetention : null} error={unlockReason} onpick={() => show('later')} />
      </Disclosure>
    {/if}
  {/if}
{/snippet}

{#if appMode}
  <div class="share-card" role="group" aria-label={t(dict, 'tools.shareForm.options.title')} bind:this={root}>
    {@render once()}
    {#if mode !== 'local'}
      <Disclosure class="share-row" title={t(dict, 'tools.shareForm.options.stored')} value={t(dict, mode === 'link' ? 'tools.shareForm.options.storedNowhere' : `tools.shareForm.options.retention${effectiveRetention ?? retention}`)} bind:open={() => section === 'storage', (on) => fold('storage', on)}>
        {@render storage()}
      </Disclosure>
    {/if}
    <Disclosure class="share-row" title={t(dict, 'tools.shareForm.protection.label')} value={whoValue} bind:open={() => section === 'who', (on) => fold('who', on)}>
      {@render who()}
    </Disclosure>
    {@render secret()}
    {@render later()}
  </div>
{:else}
  <div class="share-says" role="group" aria-label={t(dict, 'tools.shareForm.options.title')} bind:this={root}>
    <p class="sr-only" role="status">{facts.map((fact) => plainFact(fact.text)).join(' ')}</p>
    <p class="share-says__text">
      {#each facts as fact (fact.id)}
        {@const [before, value, after = ''] = tiedFact(fact.text).split(/[[\]]/)}
        {@const stop = /^[.,]/.exec(after)?.[0] ?? ''}
        {@const rest = after.slice(stop.length)}
        <span class="share-says__one">{before}{#if fact.id === 'own'}<span class="text-text">{value}</span>{stop}{:else}<button type="button" id="{uid}-{fact.id}" class="btn-link sentence__value" class:share-says__open={fact.open} aria-haspopup="dialog" aria-expanded={question === fact.id} aria-controls={question === fact.id ? `${uid}-answer` : undefined} onclick={() => ask(question === fact.id ? '' : fact.id as Question)}><u>{#key value}<span class="swap-in">{value}</span>{/key}</u>{#if stop}<span class="text-muted">{stop}</span>{/if}</button>{/if}{rest}</span>{' '}
      {/each}
    </p>
    {#if question}
      {#key question}
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div id="{uid}-answer" class="popover share-says__menu" class:share-says__menu--wide={question === 'howLong' || special} role="dialog" tabindex="-1" aria-labelledby="{uid}-{question}" style="left: {place.left}px; top: {place.top}px" bind:this={menu} onfocusout={onLeave}>
          {#if question === 'who'}
            <div class="choice-list" role="radiogroup" aria-label={t(dict, 'tools.shareForm.protection.label')}>
              {#each WHO as option (option.id)}
                <label class="choice share-when" class:choice--active={opener === option.id}>
                  <input type="radio" name="{uid}-who" value={option.id} checked={opener === option.id} onchange={() => choose(option.id)} />
                  <span class="choice__title">{t(dict, option.text)}</span>
                </label>
              {/each}
            </div>
            {#if !forContacts && (separate || mode === 'local' || passwordReason)}{@render secretField()}{/if}
            {#if forContacts}
              <div class="rp-list">
                <RecipientPicker {dict} bind:selected={recipientIds} bind:includeSelf bind:sign bind:keyPassword bind:contacts bind:own error={recipientError} {onkeys} {keysOpen} />
              </div>
            {/if}
          {:else if question === 'howLong'}
            {@render storage()}
            {@render once()}
          {:else}
            <ShareLater {dict} shown upload={mode === 'upload'} bind:unlockAt bind:pick raisedTo={mode === 'upload' && effectiveRetention !== retention ? effectiveRetention : null} error={unlockReason} onpick={picked} />
          {/if}
          {#if special}
            <div class="share-says__end">
              <ShareDemo {dict} {sample} {filed} later={laterOn && !unlockProblem ? moment : ''} apart={apartOn} contacts={forContacts} once={burn} bind:this={demo} />
              <button type="button" class="btn-secondary btn-sm" onclick={() => close()}>{t(dict, 'common.done')}</button>
            </div>
          {/if}
        </div>
      {/key}
    {/if}
  </div>
{/if}
