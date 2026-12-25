<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { arrive, refuse } from '../../lib/motion';
  import Disclosure from '../ui/Disclosure.svelte';
  import Button from '../ui/Button.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import Settle from '../ui/Settle.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { checkRoomPassword, passwordLongEnough } from '../../lib/chatRoomSettings';
  import { languages } from '../../lib/languages';
  import { madePassword } from '../../lib/madePassword';
  import { generatePassphrase } from '../../lib/passphrase';
  import { t } from '../../lib/t';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import CoverStream from './CoverStream.svelte';
  import Icon from '../Icon.svelte';
  import Steps from '../ui/Steps.svelte';
  import TwoStepCopy from '../share/TwoStepCopy.svelte';
  import ToolResult from './ToolResult.svelte';
  import { loadCoverCodec } from '../../lib/chatCipher/coverTable';
  import {
    COVER_LANGS,
    chatCipherErrorKey,
    chatCipherErrorRetryable,
    decryptFromChat,
    decryptFromChatAuto,
    dropRetiredModels,
    encryptToChat,
    preferredCoverLang,
    reloadCoverCodec,
    warmCoverTable,
    type CoverLang,
  } from '../../lib/chatCipher';

  export let dict: Record<string, string>;
  export let pageLang: string = 'en';

  const SAMPLE_BYTES = 32;
  const SAMPLE_BUBBLES = 3;
  const LOCK_MS = 140;

  let mode: 'encrypt' | 'decrypt' = 'encrypt';
  let panelEl: HTMLElement;
  let busy = false;
  let error = '';
  let failed: (() => Promise<void>) | null = null;

  let secret = '';
  let step = 0;
  let coverLang: CoverLang = preferredCoverLang(pageLang);
  let sample = '';
  let sampling = false;
  let sampleRun = 0;
  let password = '';
  let passwordOpen = false;
  let attempted = false;
  let secretTooLong = '';
  let chat = '';

  let cover = '';
  let openPassword = '';
  let openLang: CoverLang | 'auto' = 'auto';
  let openAttempted = false;
  let coverRefused = '';
  let openPasswordRefused = '';
  let opened = '';
  let openedLang: CoverLang | null = null;
  let openedTitle: HTMLElement;
  let shut = true;

  $: secretError = attempted && !secret ? t(dict, 'common.error.message') : secretTooLong;
  $: passwordError = !attempted ? '' : !password ? t(dict, 'common.error.newPassword') : !weakOk && !passwordLongEnough(password) ? t(dict, 'common.passwordTooShort') : '';
  $: coverError = openAttempted && !cover.trim() ? t(dict, 'common.error.chatText') : coverRefused;
  $: openPasswordError = openAttempted && !openPassword ? t(dict, 'common.error.password') : openPasswordRefused;
  $: if (secret) secretTooLong = '';
  $: if (cover || openLang) coverRefused = '';
  $: if (openPassword) openPasswordRefused = '';
  $: forgetError(step, mode);

  let weakOk = false;
  $: passwordChecks = checkRoomPassword(password, '');
  $: passwordRules = [
    { ok: passwordChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: passwordChecks.variety, label: t(dict, 'common.passwordRuleVariety'), recommended: true },
    { ok: passwordChecks.strength, label: t(dict, 'common.passwordRuleStrength'), recommended: true },
  ];
  $: passwordValue = password ? t(dict, madePassword(password) ? 'common.password.made' : 'common.password.own') : '';

  function forgetError(..._: unknown[]) {
    error = '';
    failed = null;
  }

  onMount(() => {
    if (!password) password = generatePassphrase();
    coverLang = preferredCoverLang(pageLang, navigator.languages?.length ? navigator.languages : [navigator.language]);
    void warmCoverTable(coverLang);
    void dropRetiredModels().catch(() => {});
  });

  function checkStep(id: string): boolean {
    attempted = true;
    if (id === 'secret') {
      attempted = !secret;
      if (secret && !sample) void showSample();
      return !!secret;
    }
    const ok = !!password && (weakOk || passwordLongEnough(password));
    if (!ok) passwordOpen = true;
    return ok;
  }

  // Sealed bytes look like random ones, so random bytes sound exactly like the real thing and need no password.
  async function showSample() {
    const run = ++sampleRun;
    sampling = true;
    forgetError();
    try {
      const codec = await loadCoverCodec(coverLang);
      const text = await codec.encode(crypto.getRandomValues(new Uint8Array(SAMPLE_BYTES)));
      if (run === sampleRun) sample = text;
    } catch (e) {
      if (run === sampleRun) showError(e, showSample);
    } finally {
      if (run === sampleRun) sampling = false;
    }
  }

  function showError(e: unknown, again: () => Promise<void>) {
    const key = chatCipherErrorKey(e);
    if (e instanceof Error && e.message) console.error('[chat-cipher]', e.message, e);
    if (key === 'tools.chatCipher.errorTooLong') {
      secretTooLong = t(dict, key);
      step = 0;
    } else if (key === 'tools.chatCipher.errorPassword' && mode === 'decrypt') {
      openPasswordRefused = t(dict, key);
      void tick().then(() => {
        const field = document.getElementById('chat-cipher-open-password');
        field?.focus();
        refuse(field);
      });
    } else if (key === 'tools.chatCipher.errorCoverMismatch' || key === 'tools.chatCipher.errorCoverCorrupt') {
      coverRefused = openLang === 'auto' ? t(dict, key) : `${t(dict, key)} ${t(dict, 'tools.chatCipher.errorTryAuto')}`;
      void focusFirstInvalid(panelEl);
    } else {
      error = t(dict, key);
      failed = chatCipherErrorRetryable(key) ? again : null;
    }
  }

  async function run(work: () => Promise<void>, again: () => Promise<void>) {
    busy = true;
    try {
      await work();
    } catch (e: unknown) {
      showError(e, again);
    } finally {
      busy = false;
    }
  }

  async function hide() {
    forgetError();
    attempted = true;
    if (!secret || !password || (!weakOk && !passwordLongEnough(password))) {
      void focusFirstInvalid(panelEl);
      return;
    }
    await run(async () => {
      chat = await encryptToChat(secret, password, undefined, coverLang);
      step = 2;
    }, hide);
  }

  async function reveal() {
    if (busy) return;
    forgetError();
    openAttempted = true;
    coverRefused = openPasswordRefused = '';
    if (!cover.trim() || !openPassword) {
      void focusFirstInvalid(panelEl);
      return;
    }
    await run(async () => {
      shut = true;
      if (openLang === 'auto') {
        const found = await decryptFromChatAuto(cover, openPassword, undefined, coverLang);
        openedLang = found.lang;
        opened = found.text;
      } else {
        const text = await decryptFromChat(cover, openPassword, undefined, openLang);
        openedLang = openLang;
        opened = text;
      }
      await tick();
      openedTitle?.focus({ preventScroll: true });
      openedTitle?.scrollIntoView({ block: 'nearest' });
      setTimeout(() => { shut = false; }, LOCK_MS);
    }, reveal);
  }

  async function retry() {
    const again = failed;
    const lang = mode === 'decrypt' && openLang !== 'auto' ? openLang : coverLang;
    forgetError();
    if (!again) return;
    let ready = false;
    await run(async () => {
      await reloadCoverCodec(lang);
      ready = true;
    }, again);
    if (ready) await again();
  }

  function hideAnother() {
    secret = chat = sample = '';
    weakOk = attempted = passwordOpen = false;
    password = generatePassphrase();
    step = 0;
  }

  function revealAnother() {
    cover = openPassword = opened = '';
    openLang = 'auto';
    openAttempted = false;
    void tick().then(() => {
      arrive(panelEl.querySelector('form'), { x: -8 });
      document.getElementById('chat-cipher-cover')?.focus();
    });
  }

  function seeItTurnBack() {
    cover = chat;
    openPassword = password;
    openLang = 'auto';
    opened = '';
    openAttempted = false;
    mode = 'decrypt';
    void reveal();
  }
</script>

{#snippet failure()}
  {#if error}
    <div class="status status--error" role="alert">
      <div class="grid justify-items-start gap-2">
        <p class="status__title">{error}</p>
        {#if failed}
          <Button variant="secondary" size="sm" {busy} onclick={retry}>{t(dict, 'tools.chatCipher.errorRetryTable')}</Button>
        {/if}
      </div>
    </div>
  {/if}
{/snippet}

<div class="stack" bind:this={panelEl}>
  <Tabs items={[{ id: 'encrypt', label: t(dict, 'tools.chatCipher.encrypt') }, { id: 'decrypt', label: t(dict, 'tools.chatCipher.decrypt') }]} bind:value={mode} label={t(dict, 'tools.chatCipher.h1')} idBase="chat-cipher" panelClass="stack">
    {#if mode === 'encrypt'}
      <Steps
        {dict}
        bind:step
        result
        {busy}
        steps={[
          { id: 'secret', title: t(dict, 'tools.chatCipher.step.1.title'), sub: t(dict, 'tools.chatCipher.step.1.sub') },
          { id: 'style', title: t(dict, 'tools.chatCipher.step.2.title'), sub: t(dict, 'tools.chatCipher.step.2.sub'), ready: true },
          { id: 'chat', title: t(dict, 'tools.chatCipher.step.3.title'), sub: t(dict, 'tools.chatCipher.step.3.sub') },
        ]}
        finishLabel={t(dict, 'tools.chatCipher.encryptBtn')}
        check={checkStep}
        onfinish={hide}
      >
        {#snippet children(id)}
          {#if id === 'secret'}
            <Field label={t(dict, 'tools.chatCipher.inputText')} error={secretError} hideLabel required>
              {#snippet children(control)}
                <textarea {...control} bind:value={secret} placeholder={t(dict, 'tools.chatCipher.encryptPlaceholder')} class="input" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
              {/snippet}
            </Field>
          {:else if id === 'style'}
            <Field label={t(dict, 'tools.chatCipher.coverLang')} hideLabel required>
              {#snippet children(control)}
                <div class="cover-chat__pick">
                  <select {...control} class="input" bind:value={coverLang} disabled={busy} on:change={showSample}>
                    {#each COVER_LANGS as lang (lang)}<option value={lang} lang={lang}>{languages[lang].name}</option>{/each}
                  </select>
                  <Button variant="secondary" icon="dices" label={t(dict, 'tools.chatCipher.sampleAgain')} disabled={busy} onclick={showSample} />
                </div>
              {/snippet}
            </Field>
            {#if !error || sample}<CoverStream text={sample} label={t(dict, 'tools.chatCipher.sample')} limit={SAMPLE_BUBBLES} busy={sampling} />{/if}
            <Disclosure title={t(dict, 'tools.chatCipher.password')} value={passwordValue} bind:open={passwordOpen}>
              <Field label={t(dict, 'tools.chatCipher.password')} hideLabel required>
                {#snippet children(control)}
                  <PassphraseField {dict} id={control.id} bind:value={password} describedby="chat-cipher-password-rules" invalid={!!passwordError} required generate={generatePassphrase} />
                {/snippet}
                {#snippet below()}
                  <PasswordChecklist id="chat-cipher-password-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} reason={passwordError} filled={!!password} {password} bind:weakOk />
                {/snippet}
              </Field>
            </Disclosure>
            {@render failure()}
          {:else}
            <CoverStream text={chat} label={t(dict, 'tools.chatCipher.coverText')} />
            <TwoStepCopy {dict} shown link={chat} {password} firstLabel={t(dict, 'tools.chatCipher.copyChat')} firstDoneLabel={t(dict, 'tools.chatCipher.chatCopied')} doneNote={t(dict, 'tools.chatCipher.copiedBoth')} />
            <div class="tool-foot">
              <button type="button" class="btn-ghost btn-sm" on:click={seeItTurnBack}><Icon name="undo-2" />{t(dict, 'tools.chatCipher.seeBack')}</button>
              <button type="button" class="btn-ghost btn-sm" on:click={hideAnother}><Icon name="plus" />{t(dict, 'tools.chatCipher.again')}</button>
            </div>
          {/if}
        {/snippet}
      </Steps>
    {:else if opened}
      <div class="grid gap-1">
        <h2 class="wizard__title" tabindex="-1" bind:this={openedTitle}><span class="wizard__seal"><LockIcon locked={shut} size={20} /></span>{t(dict, 'tools.chatCipher.opened.title')}</h2>
        {#if openedLang}<p class="wizard__sub">{t(dict, 'tools.chatCipher.coverLang')}: {languages[openedLang].name}</p>{/if}
      </div>
      <ToolResult {dict} id="chat-cipher-out" label={t(dict, 'tools.chatCipher.inputText')} text={opened}>
        {#snippet output()}
          <output id="chat-cipher-out" class="output output--prose" aria-labelledby="chat-cipher-out-label"><Settle from={cover} to={opened} run reverse>{opened}</Settle></output>
        {/snippet}
      </ToolResult>
      <div class="tool-foot">
        <button type="button" class="btn-ghost btn-sm" on:click={revealAnother}><Icon name="plus" />{t(dict, 'tools.chatCipher.openAnother')}</button>
      </div>
    {:else}
      <form class="stack" novalidate on:submit|preventDefault={reveal}>
        <Field id="chat-cipher-cover" label={t(dict, 'tools.chatCipher.coverText')} error={coverError} required>
          {#snippet children(control)}
            <textarea {...control} bind:value={cover} placeholder={t(dict, 'tools.chatCipher.decryptPlaceholder')} class="input" spellcheck="false" autocomplete="off" autocapitalize="off" disabled={busy}></textarea>
          {/snippet}
        </Field>
        <Field id="chat-cipher-open-password" label={t(dict, 'tools.chatCipher.password')} hint={t(dict, 'tools.chatCipher.passwordHint')} error={openPasswordError} required>
          {#snippet children(control)}
            <PassphraseField {dict} mode="enter" id={control.id} bind:value={openPassword} describedby={control['aria-describedby']} invalid={!!openPasswordError} required disabled={busy} autocomplete="current-password" />
          {/snippet}
        </Field>
        <Field label={t(dict, 'tools.chatCipher.coverLang')} required>
          {#snippet children(control)}
            <select {...control} class="input" bind:value={openLang} disabled={busy}>
              <option value="auto">{t(dict, 'tools.chatCipher.lang.auto')}</option>
              {#each COVER_LANGS as lang (lang)}<option value={lang} lang={lang}>{languages[lang].name}</option>{/each}
            </select>
          {/snippet}
        </Field>
        {@render failure()}
        <Button type="submit" block {busy}>{t(dict, 'tools.chatCipher.decryptBtn')}</Button>
      </form>
    {/if}
    <span class="sr-only" role="status">{busy ? t(dict, 'common.working') : ''}</span>
  </Tabs>
</div>
