<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import Check from '../ui/Check.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import RecipientPicker from './RecipientPicker.svelte';
  import ShareLater, { type LaterPick } from './ShareLater.svelte';
  import ShareOptions from './ShareOptions.svelte';
  import SharePromise, { type PromiseFact } from './SharePromise.svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { madePassword } from '../../lib/madePassword';
  import { pageLocale, plural } from '../../lib/plural';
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
    /** `row` is the line under the Encrypt button, `dialog` what it opens. In the app the settings stand in the page, one row each, and there is no dialog. */
    part: 'row' | 'dialog';
    open?: boolean;
    /** The form asks for the section with the wrong field. */
    moreOpen?: boolean;
    mode: 'link' | 'upload' | 'local';
    short: boolean;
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
    recipientError: string;
    /** The app has a sheet for keys and contacts; the site opens the page. */
    onkeys?: () => void;
    keysOpen?: boolean;
  }

  let {
    dict,
    appMode = false,
    part,
    open = $bindable(false),
    moreOpen = $bindable(false),
    mode,
    short,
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
    recipientError,
    onkeys,
    keysOpen = false,
  }: Props = $props();

  type Section = '' | 'storage' | 'who' | 'password' | 'later';

  const NAMES_SHOWN = 2;
  const UNFOLD_MS = 200;
  let section = $state<Section>('');
  let checked = $state(false);
  let root = $state<HTMLElement>();
  let unfolding: ReturnType<typeof setTimeout> | undefined;

  const forContacts = $derived(protection === 'contacts');
  const names = $derived([...contacts.filter((contact) => recipientIds.includes(contact.id)).map((contact) => contact.name), ...(own && includeSelf ? [t(dict, 'tools.shareForm.recipients.you')] : [])]);
  const unlockMs = $derived(unlockAt ? new Date(unlockAt).getTime() : NaN);

  const passwordProblem = $derived(forContacts ? '' : !password ? t(dict, 'tools.shareForm.errorPasswordRequired') : !weakOk && passwordRules.some((rule) => !rule.ok) ? t(dict, 'common.passwordWeak') : '');
  const unlockProblem = $derived.by(() => {
    if (forContacts) return '';
    if (!unlockAt) return pick === 'own' ? t(dict, 'tools.shareForm.options.unlockMissing') : '';
    if (mode === 'local') return t(dict, 'tools.shareForm.options.unlockLocal');
    if (!(unlockMs > Date.now() + 5000)) return t(dict, 'tools.shareForm.options.unlockPast');
    return mode === 'upload' && !effectiveRetention ? t(dict, 'tools.shareForm.options.unlockTooFar') : '';
  });
  const passwordReason = $derived(passwordError || (checked ? passwordProblem : ''));
  const tooFar = $derived(mode === 'upload' && !!unlockAt && !effectiveRetention);
  const unlockReason = $derived(unlockError || (checked || tooFar ? unlockProblem : ''));

  const moment = $derived(Number.isFinite(unlockMs) ? formatMoment(unlockMs, pageLocale(), undefined, 'short') : '');
  const nameList = $derived(new Intl.ListFormat(pageLocale(), { type: 'conjunction' }).format(
    names.length > NAMES_SHOWN + 1 ? [...names.slice(0, NAMES_SHOWN), plural(dict, pageLocale(), 'tools.shareForm.chip.others', names.length - NAMES_SHOWN)] : names,
  ));
  const who = $derived.by(() => {
    if (forContacts) return (nameList && nameList[0].toLocaleUpperCase(pageLocale()) + nameList.slice(1)) || t(dict, 'tools.shareForm.protection.nobody');
    return t(dict, mode === 'local' || separate ? 'tools.shareForm.protection.withPassword' : 'tools.shareForm.protection.anyone');
  });
  const facts = $derived.by(() => {
    const list: PromiseFact[] = [];
    if (unlockProblem) list.push({ id: 'later', text: t(dict, 'tools.shareForm.chip.noDate'), open: true });
    else if (unlockAt) list.push({ id: 'later', text: t(dict, 'tools.shareForm.chip.locked').replace('{date}', moment) });
    if (mode === 'local') {
      for (const [i, text] of t(dict, 'tools.shareForm.chip.local').split(' · ').entries()) list.push({ id: `local${i}`, text });
    } else {
      list.push({ id: 'storage', text: mode === 'link' ? t(dict, 'tools.shareForm.chip.inline') : t(dict, 'tools.shareForm.chip.deleted').replace('{time}', t(dict, `tools.shareForm.options.retention${effectiveRetention ?? retention}`)) });
    }
    if (forContacts) list.push({ id: 'opens', text: names.length ? t(dict, 'tools.shareForm.chip.only').replace('{names}', nameList) : t(dict, 'tools.shareForm.chip.nobody'), open: !names.length });
    else if (mode !== 'local') {
      list.push({ id: 'opens', text: t(dict, burn ? 'tools.shareForm.chip.burn' : 'tools.shareForm.chip.noBurn') });
      if (separate) list.push({ id: 'separate', text: t(dict, 'tools.shareForm.chip.separate') });
    }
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
        // With the reason under the field, which the bar with Done would cover on a phone.
        clearTimeout(unfolding);
        unfolding = setTimeout(() => (target.closest('.field') ?? target).scrollIntoView({ block: 'nearest' }), UNFOLD_MS);
        return;
      }
      await new Promise(requestAnimationFrame);
    }
  }

  const fold = (id: Section, unfolded: boolean) => { if (unfolded) show(id); else if (section === id) show(''); };

  $effect.pre(() => {
    if (!moreOpen || (part !== 'dialog' && !appMode)) return;
    untrack(() => {
      const next = forContacts ? 'who' : unlockError && !passwordError ? 'later' : 'password';
      const field = { who: names.length ? '#rp-key-password' : '.rp-list :is(input, a)', password: '#share-pass', later: '#share-unlock' }[next];
      show(next);
      void land(field);
      moreOpen = false;
    });
  });

  $effect(() => {
    if (open || appMode) return;
    untrack(() => {
      checked = false;
      if (!unlockAt) pick = 'now';
      show('');
    });
  });

  async function finish() {
    checked = true;
    if (!passwordProblem && !unlockProblem) {
      open = false;
      return;
    }
    show(passwordProblem ? 'password' : 'later');
    await land('[aria-invalid="true"]');
  }

  onDestroy(() => clearTimeout(unfolding));
</script>

{#snippet storage()}
  {#if mode !== 'local'}<ShareOptions {dict} part="storage" {mode} {short} {burn} bind:retention />{/if}
{/snippet}

{#snippet once(asSwitch: boolean)}
  {#if mode !== 'local'}<ShareOptions {dict} part="once" {mode} {short} {burnUnavailable} {forContacts} {asSwitch} bind:burn onchange={() => { if (appMode) open = true; }} />{/if}
{/snippet}

{#snippet rows()}
  <Disclosure class="share-row" title={t(dict, 'tools.shareForm.protection.label')} value={who} bind:open={() => section === 'who', (on) => fold('who', on)}>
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
  </Disclosure>
  {#if !forContacts}
    <Disclosure class="share-row" title={t(dict, 'tools.shareForm.passwordLabel')} value={t(dict, `tools.shareForm.options.${!password ? 'passwordNone' : madePassword(password) ? 'passwordMade' : 'passwordOwn'}`)} bind:open={() => section === 'password', (on) => fold('password', on)}>
      <div class="field">
        <label class="sr-only" for="share-pass">{t(dict, 'tools.shareForm.passwordLabel')}</label>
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
      </div>
      {#if mode !== 'local'}<Check label={t(dict, 'common.send.preferSeparate')} hint={t(dict, 'tools.shareForm.options.separateHint')} bind:checked={separate} />{/if}
    </Disclosure>
    {#if mode !== 'local' || unlockAt}
      <Disclosure class="share-row" title={t(dict, 'tools.shareForm.options.later')} value={unlockProblem ? t(dict, 'tools.shareForm.chip.noDate') : moment || t(dict, 'tools.shareForm.options.later.now')} bind:open={() => section === 'later', (on) => fold('later', on)}>
        <ShareLater {dict} shown={section === 'later'} upload={mode === 'upload'} bind:unlockAt bind:pick raisedTo={mode === 'upload' && effectiveRetention !== retention ? effectiveRetention : null} error={unlockReason} onpick={() => show('later')} />
      </Disclosure>
    {/if}
  {/if}
{/snippet}

{#if part === 'dialog'}
  <Modal bind:open {dict} title={t(dict, 'tools.shareForm.options.title')} class="share-dialog" initialFocus="[data-share-done]" onsubmit={() => void finish()}>
    <div class="share-settings" bind:this={root}>
      <p class="share-settings__promise"><SharePromise {facts} /></p>
      {@render once(false)}
      {@render storage()}
      <div class="share-settings__rows">{@render rows()}</div>
    </div>
    {#snippet actions()}
      <button type="submit" class="btn" data-share-done>{t(dict, 'common.done')}</button>
    {/snippet}
  </Modal>
{:else if appMode}
  <div class="share-card" role="group" aria-label={t(dict, 'tools.shareForm.options.title')} bind:this={root}>
    {@render once(true)}
    {#if mode !== 'local'}
      <Disclosure class="share-row" title={t(dict, 'tools.shareForm.options.stored')} value={t(dict, mode === 'link' ? 'tools.shareForm.options.storedNowhere' : `tools.shareForm.options.retention${effectiveRetention ?? retention}`)} bind:open={() => section === 'storage', (on) => fold('storage', on)}>
        {@render storage()}
      </Disclosure>
    {/if}
    {@render rows()}
  </div>
{:else}
  <button type="button" class="chip share-settings-row" aria-haspopup="dialog" aria-label="{t(dict, 'tools.shareForm.options.title')}: {facts.map((fact) => fact.text).join(', ')}" onclick={() => (open = true)}>
    <Icon name="settings" /><SharePromise {facts} /><span class="share-settings-row__change">{t(dict, 'tools.shareForm.chip.change')}</span>
  </button>
{/if}
