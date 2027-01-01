<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import Check from '../ui/Check.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import LetterDemo from './LetterDemo.svelte';
  import RecipientPicker from './RecipientPicker.svelte';
  import ShareLater, { firstMoment, type LaterPick } from './ShareLater.svelte';
  import ShareOptions from './ShareOptions.svelte';
  import SharePromise, { type PromiseFact } from './SharePromise.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { madePassword } from '../../lib/madePassword';
  import { pageLocale, plural } from '../../lib/plural';
  import { plainFact } from '../../lib/shareSentence';
  import { t } from '../../lib/t';
  import { formatMoment } from '../../lib/when';
  import { generatePassphrase } from '../../lib/passphrase';
  import type { Contact } from '../../lib/contacts';
  import type { IconName } from '../../lib/iconManifest';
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
    /** What is being sent, for the paper of the demonstration. */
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
  let demo = $state<LetterDemo>();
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
    if (unlockProblem) list.push({ id: 'when', text: say('noDate'), open: true });
    else if (unlockAt && !forContacts) list.push({ id: 'when', text: say('from').replace('{date}', moment) });
    if (mode === 'link') list.push({ id: 'howLong', text: say('inline') });
    else if (mode === 'upload') list.push({ id: 'howLong', text: say(burn ? 'burned' : 'deleted').replace('{time}', t(dict, `tools.shareForm.options.retention${effectiveRetention ?? retention}`)) });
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
      show(next);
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

  /** An option that was just turned on is shown at once; one that was taken off has nothing to show. */
  function turn(change: () => void, on: boolean) {
    open = true;
    change();
    demo?.stop();
    if (on && !prefersReducedMotion()) void tick().then(() => demo?.play());
  }

  // A file that has just been added is put on the paper.
  let wasFiled = untrack(() => filed);
  $effect(() => {
    const came = filed && !wasFiled;
    wasFiled = filed;
    if (came && !prefersReducedMotion()) untrack(() => demo?.play());
  });

  const toLink = () => { protection = 'password'; };
  const laterOn = $derived(!forContacts && pick !== 'now');
  const extras = $derived(([
    { id: 'password', icon: 'key', text: 'tools.shareForm.extra.password', on: !forContacts && separate, shown: mode !== 'local', turn: (on) => { toLink(); separate = on; } },
    { id: 'once', icon: 'flame', text: 'tools.shareForm.extra.once', on: burn, off: burnUnavailable, shown: mode !== 'local', turn: (on) => { toLink(); burn = on; } },
    { id: 'later', icon: 'clock', text: 'tools.shareForm.extra.later', on: laterOn, shown: mode !== 'local' || laterOn, turn: (on) => { toLink(); unlockAt = on ? firstMoment() : ''; pick = on ? 'tomorrow' : NOW; } },
    { id: 'contacts', icon: 'users', text: 'tools.shareForm.protection.contacts', on: forContacts, shown: true, turn: (on) => {
      protection = on ? 'contacts' : 'password';
      if (on) { separate = burn = false; unlockAt = ''; pick = NOW; }
    } },
  ] as { id: string; icon: IconName; text: string; on: boolean; off?: boolean; shown: boolean; turn: (on: boolean) => void }[]).filter((extra) => extra.shown));

  onDestroy(() => clearTimeout(unfolding));
</script>

{#snippet storage()}
  {#if mode !== 'local'}<ShareOptions {dict} part="storage" {mode} {burn} named={appMode} bind:retention />{/if}
{/snippet}

{#snippet once()}
  {#if mode !== 'local'}<ShareOptions {dict} part="once" {mode} {burnUnavailable} {forContacts} asSwitch bind:burn onchange={() => { open = true; }} />{/if}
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
  <div class="share-extras" role="group" aria-label={t(dict, 'tools.shareForm.options.title')} bind:this={root}>
    <p class="sr-only" role="status">{facts.map((fact) => plainFact(fact.text)).join(' ')}</p>
    <LetterDemo {dict} {sample} {filed} later={laterOn && !unlockProblem ? moment : ''} apart={!forContacts && (separate || mode === 'local')} contacts={forContacts} once={burn} bind:this={demo}>
      <SharePromise {facts} />
    </LetterDemo>
    <div class="share-extras__row">
      {#each extras as extra (extra.id)}
        <button type="button" class="chip share-extra" aria-pressed={extra.on} disabled={extra.off} onclick={() => turn(() => extra.turn(!extra.on), !extra.on)}><Icon name={extra.icon} size={20} />{t(dict, extra.text)}</button>
      {/each}
    </div>
    {#if burnUnavailable}<p class="hint">{t(dict, 'tools.shareForm.options.burnUnavailable')}</p>{/if}
    {#if !forContacts && (separate || mode === 'local' || passwordReason)}<div class="swap-in">{@render secretField()}</div>{/if}
    {#if laterOn}
      <div class="grid gap-3 swap-in">
        <ShareLater {dict} chips shown upload={mode === 'upload'} bind:unlockAt bind:pick raisedTo={mode === 'upload' && effectiveRetention !== retention ? effectiveRetention : null} error={unlockReason} onpick={() => { open = true; }} />
      </div>
    {/if}
    {#if forContacts}
      <div class="rp-list swap-in">
        <RecipientPicker {dict} bind:selected={recipientIds} bind:includeSelf bind:sign bind:keyPassword bind:contacts bind:own error={recipientError} {onkeys} {keysOpen} />
      </div>
    {/if}
    {#if mode === 'upload'}{@render storage()}{/if}
  </div>
{/if}
