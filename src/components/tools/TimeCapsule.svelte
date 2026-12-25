<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { haptic } from '../../lib/haptics';
  import { refuse } from '../../lib/motion';
  import { glide } from '../ui/glide';
  import { roving } from '../ui/roving';
  import Button from '../ui/Button.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import Settle from '../ui/Settle.svelte';
  import Steps from '../ui/Steps.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { readLimited } from '../../lib/httpLimits';
  import { checkRoomPassword, passwordLongEnough } from '../../lib/chatRoomSettings';
  import { madePassword } from '../../lib/madePassword';
  import { generatePassphrase } from '../../lib/passphrase';
  import { openPassword as openEnvelope, sealPassword as sealEnvelope, PASSWORD_ENVELOPE_MAGIC } from '../../lib/passwordEnvelope';
  import { t } from '../../lib/t';
  import { trimTrailing } from '../../lib/trailing';
  import { DRAND_CHAIN, lockTimeSecret, roundAt, roundTime, unlockTimeSecret } from '../../lib/timelock';
  import { formatMoment } from '../../lib/when';
  import HandOff from '../share/HandOff.svelte';
  import Icon from '../Icon.svelte';
  import { decodeShareKey, encodeShareKey } from '../../lib/shareLink';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import CapsuleClock from './CapsuleClock.svelte';
  import { calendarEntry, clockShort } from './capsuleClock';
  import ToolResult from './ToolResult.svelte';
  import ToolStatus from './ToolStatus.svelte';

  export let dict: Record<string, string>;
  export let locale: string = 'en';

  let mode: 'encrypt' | 'decrypt' = 'encrypt';

  let message = '';
  let step = 0;
  let passwordOpen = false;
  let timingOpen = false;

  const MOMENTS = ['hour', 'morning', 'year'] as const;
  type Moment = (typeof MOMENTS)[number];
  let moment: Moment | null = 'morning';
  let now = Date.now();

  function momentTime(which: Moment): Date {
    const at = new Date();
    if (which === 'hour') at.setMinutes(at.getMinutes() + 61);
    else if (which === 'year') at.setFullYear(at.getFullYear() + 1);
    else at.setDate(at.getDate() + 1);
    if (which === 'morning') at.setHours(8, 0);
    at.setSeconds(0, 0);
    return at;
  }

  // The picker shows seconds only when there are some, which is when they came from a Unix time.
  const isoLocal = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, at.getSeconds() ? 19 : 16);

  function pickMoment(which: Moment) {
    moment = which;
    manualUnix = '';
    targetLocal = isoLocal(momentTime(which));
  }

  function pickDate() {
    moment = null;
    manualUnix = '';
  }

  function pickUnix() {
    const at = unixTime(manualUnix);
    if (Number.isNaN(at)) return;
    moment = null;
    targetLocal = isoLocal(new Date(at));
  }

  function unixTime(raw: unknown): number {
    const text = String(raw ?? '').trim();
    const seconds = Number(text);
    return text && Number.isSafeInteger(seconds) && seconds > 0 && seconds * 1000 <= MAX_DATE ? seconds * 1000 : NaN;
  }

  function reveal(found: ReturnType<typeof encryptProblems>) {
    if (found.password) passwordOpen = true;
    if (found.unix) timingOpen = true;
  }

  function checkStep(id: string): boolean {
    attempted = true;
    const found = encryptProblems(message, password, weakOk, targetLocal, manualUnix);
    if (id === 'what') {
      attempted = !!found.message;
      return !found.message;
    }
    reveal(found);
    return !found.password && !found.date && !found.unix;
  }

  function again() {
    message = '';
    ciphertext = '';
    capsuleLink = '';
    attempted = false;
    weakOk = false;
    passwordOpen = false;
    timingOpen = false;
    password = generatePassphrase();
    pickMoment('morning');
    step = 0;
  }

  let targetLocal = '';
  let ciphertext = '';

  let decryptInput = '';
  let decrypted = '';
  let password = '';
  let openPassword = '';

  $: passwordValue = password ? t(dict, madePassword(password) ? 'common.password.made' : 'common.password.own') : '';

  let weakOk = false;
  $: passwordChecks = checkRoomPassword(password, '');
  $: passwordRules = [
    { ok: passwordChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: passwordChecks.variety, label: t(dict, 'common.passwordRuleVariety'), recommended: true },
    { ok: passwordChecks.strength, label: t(dict, 'common.passwordRuleStrength'), recommended: true },
  ];

  let error = '';
  let decryptError = '';
  let attempted = false;
  let pasteError = '';
  let openPasswordError = '';
  let panelEl: HTMLElement;
  let loading = false;
  let asked = false;
  let decryptLoading = false;

  function encryptProblems(text: string, pass: string, weak: boolean, local: string, manual: unknown) {
    const out = { message: '', password: '', date: '', unix: '', timeMs: NaN };
    if (!text.trim()) out.message = t(dict, 'common.error.message');
    if (!pass.trim()) out.password = t(dict, 'common.error.newPassword');
    else if (!passwordLongEnough(pass) && !weak) out.password = t(dict, 'common.passwordTooShort');
    const usesUnix = !!String(manual ?? '').trim();
    out.timeMs = usesUnix ? unixTime(manual) : new Date(local).getTime();
    if (usesUnix && Number.isNaN(out.timeMs)) out.unix = t(dict, 'tools.timeCapsule.errorInvalidUnix');
    else if (!usesUnix && !local) out.date = t(dict, 'tools.timeCapsule.errorUnlockTime');
    else if (Number.isNaN(out.timeMs)) out.date = t(dict, 'tools.timeCapsule.errorInvalidDate');
    else if (out.timeMs <= Date.now()) out[usesUnix ? 'unix' : 'date'] = t(dict, 'tools.timeCapsule.errorFuture');
    return out;
  }

  $: problems = encryptProblems(message, password, weakOk, targetLocal, manualUnix);
  $: messageError = attempted ? problems.message : '';
  $: passwordError = attempted ? problems.password : '';
  $: dateError = attempted ? problems.date : '';
  $: unixError = attempted ? problems.unix : '';
  $: if (decryptInput.trim()) pasteError = decryptError = '';
  $: if (openPassword) openPasswordError = '';

  const MAX_DATE = 8.64e15;
  let manualUnix: number | string | null = '';
  $: chosenMs = problems.timeMs;
  $: chosenRound = Number.isNaN(chosenMs) ? 0 : roundAt(chosenMs);

  let capsuleLink = '';
  let sealedAt = 0;
  let fromLink = false;
  let linkKey = false;
  let retries = 0;
  const MAX_RETRIES = 10;
  const RETRY_MS = 4000;
  const CAPSULE_HASH_RE = /^#c=([A-Za-z0-9_-]+)(?:&k=([A-Za-z0-9_-]{1,1024}))?$/;
  const MAX_TOKEN_CHARS = 3 * 1024 * 1024;
  const MAX_CAPSULE_BYTES = 2 * 1024 * 1024;

  let stage: 'form' | 'waiting' | 'opening' | 'password' | 'stuck' | 'opened' = 'form';
  let opensAt = 0;
  let waited = false;
  let unlocked = false;
  let ownPage = false;
  let run = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let pageTitle = '';
  let calendarDone = false;
  let calendarNote = false;
  let calendarTimer: ReturnType<typeof setTimeout> | undefined;

  /** Someone came here through a link, so the page speaks to them and not to a sender. */
  $: arrived = fromLink && !ownPage;
  $: secondsLeft = Math.max(0, Math.ceil((opensAt - now) / 1000));
  $: ticking = stage === 'waiting' || (mode === 'encrypt' && step === 1);
  $: setTicking(ticking);
  $: if (stage === 'waiting' && now >= opensAt) timeHasCome();
  $: tabTitle = mode === 'encrypt' ? '' : stage === 'waiting' ? `${clockShort(secondsLeft, locale)} · ${t(dict, 'tools.timeCapsule.h1')}` : stage === 'opened' ? t(dict, 'tools.timeCapsule.opened.title') : '';
  $: if (pageTitle) document.title = tabTitle || pageTitle;

  function setTicking(on: boolean) {
    clearInterval(clock);
    if (!on || typeof window === 'undefined') return;
    now = Date.now();
    clock = setInterval(() => { now = Date.now(); }, 1000);
  }

  function timeHasCome() {
    stage = 'opening';
    asked = false;
    clearTimeout(retryTimer);
    // The members of drand sign the round at its time and the relays pass it on a moment later.
    retryTimer = setTimeout(() => void handleDecrypt(), RETRY_MS);
  }

  /** The round decides when it opens. The time written beside it is only what the sender picked, up to one round later. */
  function openingTime(capsule: { r: number; t?: number }): number {
    const real = roundTime(capsule.r);
    const said = (capsule.t ?? NaN) * 1000;
    return Math.abs(said - real) <= DRAND_CHAIN.period * 1000 ? said : real;
  }

  /** People paste what the copy button gave them, which is a link with the password behind the token. */
  function readPasted(text: string): { token: string; key: string } {
    const raw = text.trim();
    const shared = raw.length <= MAX_TOKEN_CHARS && raw.includes('#') ? raw.slice(raw.indexOf('#')).match(CAPSULE_HASH_RE) : null;
    return shared ? { token: shared[1], key: (shared[2] && decodeShareKey(shared[2])) || '' } : { token: raw, key: '' };
  }

  function addToCalendar(at: number) {
    const url = URL.createObjectURL(new Blob([calendarEntry(at, t(dict, 'tools.timeCapsule.calendar.event'))], { type: 'text/calendar;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${t(dict, 'tools.timeCapsule.h1')} ${isoLocal(new Date(at)).slice(0, 10)}.ics`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    calendarDone = calendarNote = true;
    clearTimeout(calendarTimer);
    calendarTimer = setTimeout(() => { calendarDone = false; }, 1500);
  }

  function openAnother() {
    run += 1;
    clearTimeout(retryTimer);
    stage = 'form';
    decryptInput = openPassword = decrypted = '';
    openPasswordError = pasteError = '';
    fromLink = linkKey = waited = asked = calendarNote = decryptLoading = false;
    retries = 0;
    void tick().then(() => panelEl.querySelector('textarea')?.focus());
  }

  function makeOwn() {
    ownPage = true;
    mode = 'encrypt';
    document.documentElement.classList.remove('capsule-arriving');
    void tick().then(() => panelEl.querySelector('textarea')?.focus());
  }

  function takeCapsuleLink() {
    const hash = location.hash;
    const shared = hash.match(CAPSULE_HASH_RE);
    if (hash.startsWith('#c=') && hash.includes('&')) {
      history.replaceState(history.state, '', `${location.pathname}${location.search}${hash.slice(0, hash.indexOf('&'))}`);
    }
    if (shared) {
      mode = 'decrypt';
      if (shared[1].length > MAX_TOKEN_CHARS) {
        decryptError = t(dict, 'tools.timeCapsule.errorNotCapsule');
      } else {
        decryptInput = shared[1];
        fromLink = true;
        openPassword = (shared[2] && decodeShareKey(shared[2])) || '';
        linkKey = !!openPassword;
        void handleDecrypt();
      }
    }
  }

  function openNextCapsule() {
    if (CAPSULE_HASH_RE.test(location.hash)) location.reload();
  }

  onMount(() => {
    if (!password) password = generatePassphrase();
    pickMoment('morning');
    pageTitle = document.title;
    takeCapsuleLink();
    if (!fromLink) document.documentElement.classList.remove('capsule-arriving');
    return () => {
      run += 1;
      clearInterval(clock);
      clearTimeout(retryTimer);
      clearTimeout(calendarTimer);
    };
  });

  const B64URL_RE = /^[A-Za-z0-9_-]+$/;

  function toB64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromB64Url(text: string): Uint8Array | null {
    if (!B64URL_RE.test(text) || text.length % 4 === 1) return null;
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '='));
    return Uint8Array.from(binary, c => c.charCodeAt(0));
  }

  async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
    // A capsule token is a few hundred bytes, so a crafted one is cut off long before it can inflate into one
    // that buries the tab.
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream('gzip'));
    return readLimited(new Response(stream), MAX_CAPSULE_BYTES);
  }

  async function tryDecodeCapsule(input: string): Promise<{ v: 2; r: number; t?: number; c: string; e: string } | null> {
    if (input.length > MAX_TOKEN_CHARS) return null;
    const raw = trimTrailing(input.trim(), '=');
    if (!raw || !B64URL_RE.test(raw)) return null;
    try {
      const bytes = fromB64Url(raw);
      if (!bytes) return null;
      const json = JSON.parse(new TextDecoder().decode(await gunzipBytes(bytes))) as { v: number; r?: number; t?: number; c: string; e?: string };
      if (json?.v === 2 && Number.isSafeInteger(json.r) && json.r > 0 && typeof json.c === 'string' && json.c
        && typeof json.e === 'string' && json.e && fromB64Url(json.c) && fromB64Url(json.e)) {
        return { v: 2, r: json.r, t: json.t, c: json.c, e: json.e };
      }
    } catch {}
    return null;
  }

  async function handleEncrypt() {
    error = '';
    ciphertext = '';
    capsuleLink = '';
    attempted = true;
    // Someone who left the page open for longer than the hour they picked still means an hour.
    if (moment && new Date(targetLocal).getTime() <= Date.now()) pickMoment(moment);
    const found = encryptProblems(message, password, weakOk, targetLocal, manualUnix);
    const timeMs = found.timeMs;
    if (found.message || found.password || found.date || found.unix) {
      reveal(found);
      void focusFirstInvalid(panelEl);
      return;
    }

    loading = true;
    try {
      const { secret, lock } = await lockTimeSecret(timeMs);
      const messageBytes = new TextEncoder().encode(message);
      const envelopeBytes = await sealEnvelope(messageBytes, password, { timeSecret: secret });

      const packed = {
        v: 2,
        r: lock.round,
        t: Math.floor(timeMs / 1000),
        c: toB64Url(lock.ciphertext),
        e: toB64Url(envelopeBytes)
      };
      const token = toB64Url(await gzipBytes(new TextEncoder().encode(JSON.stringify(packed))));

      ciphertext = token;
      capsuleLink = `${location.origin}/tools/time-capsule#c=${token}`;
      sealedAt = timeMs;
      calendarNote = false;
      step = 2;
    } catch {
      error = t(dict, 'tools.timeCapsule.errorEncryptFailed');
    } finally {
      loading = false;
    }
  }

  async function submitOpen() {
    if (stage === 'waiting' || stage === 'opening' || decryptLoading) return;
    asked = true;
    await handleDecrypt();
  }

  async function handleDecrypt() {
    decryptError = '';
    openPasswordError = '';
    decrypted = '';
    unlocked = false;
    clearTimeout(retryTimer);
    const current = ++run;

    const { token, key } = readPasted(decryptInput);
    if (!token) {
      pasteError = t(dict, 'tools.timeCapsule.errorPaste');
      void focusFirstInvalid(panelEl);
      return;
    }
    if (key && !openPassword) {
      openPassword = key;
      linkKey = true;
    }

    decryptLoading = true;
    const capsule = await tryDecodeCapsule(token);
    if (current !== run) return;
    const at = capsule ? openingTime(capsule) : NaN;
    if (!capsule || !(at <= MAX_DATE)) {
      decryptLoading = fromLink = linkKey = false;
      stage = 'form';
      document.documentElement.classList.remove('capsule-arriving');
      pasteError = t(dict, 'tools.timeCapsule.errorNotCapsule');
      void focusFirstInvalid(panelEl);
      return;
    }
    opensAt = at;
    if (at > Date.now()) {
      now = Date.now();
      waited = true;
      stage = 'waiting';
    } else if ((fromLink || waited) && stage !== 'password') {
      stage = 'opening';
    }

    let secret: Uint8Array;
    let payloadBytes: Uint8Array;
    try {
      const lockBytes = fromB64Url(capsule.c);
      const envelopeBytes = fromB64Url(capsule.e);
      if (!lockBytes || !envelopeBytes) throw new Error('Invalid capsule');
      secret = await unlockTimeSecret({ round: capsule.r, ciphertext: lockBytes });
      payloadBytes = envelopeBytes;
    } catch {
      if (current !== run) return;
      decryptLoading = false;
      if (at > Date.now()) return;
      if ((fromLink || waited) && retries < MAX_RETRIES) {
        // The time has come, but the drand round may take a moment to reach us.
        retries += 1;
        stage = 'opening';
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => void handleDecrypt(), RETRY_MS);
      } else {
        stage = 'stuck';
      }
      return;
    }
    if (current !== run) return;
    clearTimeout(retryTimer);
    // Every capsule is sealed under the time secret and a password together; one without a password is not accepted.
    try {
      if (!PASSWORD_ENVELOPE_MAGIC.every((byte, i) => payloadBytes[i] === byte)) throw new Error('Invalid capsule');
      if (!openPassword) {
        if (stage !== 'form') stage = 'password';
        if (asked) openPasswordError = t(dict, 'tools.timeCapsule.errorPasswordNeeded');
        void tick().then(() => document.getElementById('tc-open-password')?.focus());
      } else {
        const text = new TextDecoder().decode(await openEnvelope(payloadBytes, openPassword, secret));
        if (current !== run) return;
        decrypted = text;
        stage = 'opened';
        // The padlock is on screen for a moment before it opens.
        setTimeout(() => {
          unlocked = true;
          haptic('medium');
        }, 140);
      }
    } catch {
      if (current !== run) return;
      if (stage !== 'form') stage = 'password';
      openPasswordError = t(dict, 'tools.timeCapsule.errorWrongPassword');
      void tick().then(() => {
        const field = document.getElementById('tc-open-password');
        field?.focus();
        refuse(field);
      });
      linkKey = false;
    } finally {
      if (current === run) decryptLoading = false;
    }
  }

  async function tryAgain() {
    retries = MAX_RETRIES;
    await handleDecrypt();
  }
</script>
<svelte:window on:hashchange={openNextCapsule} />

{#snippet calendar(at: number)}
  <button type="button" class="btn-ghost btn-sm" on:click={() => addToCalendar(at)}><MorphIcon done={calendarDone} name="calendar-days" />{t(dict, 'tools.timeCapsule.calendar.add')}</button>
{/snippet}

{#snippet openPasswordField(hint: string)}
  <Field id="tc-open-password" label={t(dict, 'tools.timeCapsule.passwordLabel')} {hint} error={openPasswordError} required>
    {#snippet children(control)}
      <PassphraseField {dict} mode="enter" id={control.id} bind:value={openPassword} describedby={control['aria-describedby']} invalid={!!openPasswordError} required />
    {/snippet}
  </Field>
{/snippet}

{#snippet capsule()}
  <form class="capsule-open" novalidate on:submit|preventDefault={submitOpen}>
    <div class="grid gap-1">
      <h2 class="wizard__title"><span class="wizard__seal"><LockIcon locked={!unlocked} size={20} /></span>{t(dict, stage === 'opened' ? 'tools.timeCapsule.opened.title' : stage === 'waiting' || stage === 'form' ? 'tools.timeCapsule.arrived.title' : 'tools.timeCapsule.arrived.now')}</h2>
      {#if stage === 'opened'}
        <p class="wizard__sub">{t(dict, 'tools.timeCapsule.opened.sub').replace('{time}', formatMoment(opensAt, locale, now, 'short'))}</p>
      {:else if stage === 'waiting'}
        <p class="wizard__sub">{t(dict, 'tools.timeCapsule.step.3.sub').replace('{time}', formatMoment(opensAt, locale, now))}</p>
      {:else if stage === 'opening'}
        <p class="wizard__sub capsule-open__busy"><span class="spinner" aria-hidden="true"></span>{t(dict, 'tools.timeCapsule.arrived.key')}</p>
      {:else if stage === 'password'}
        <p class="wizard__sub">{t(dict, 'tools.timeCapsule.arrived.ask')}</p>
      {/if}
    </div>
    {#if stage === 'waiting' || (stage === 'opening' && waited)}
      <CapsuleClock seconds={stage === 'waiting' ? secondsLeft : 0} {dict} {locale} />
    {/if}
    {#if stage === 'waiting'}
      {#if linkKey}
        <p class="hint">{t(dict, 'tools.timeCapsule.arrived.stay')}</p>
      {:else}
        {@render openPasswordField(t(dict, 'tools.timeCapsule.passwordEarly'))}
      {/if}
    {:else if stage === 'password'}
      {@render openPasswordField('')}
      <Button type="submit" block busy={decryptLoading}>{t(dict, 'tools.timeCapsule.arrived.open')}</Button>
    {:else if stage === 'stuck'}
      <ToolStatus tone="error">{t(dict, 'tools.timeCapsule.errorKeyMissing')}</ToolStatus>
      <Button block busy={decryptLoading} onclick={tryAgain}>{t(dict, 'tools.timeCapsule.retry')}</Button>
    {:else if stage === 'opened'}
      <ToolResult {dict} id="tc-decrypted" label={t(dict, 'tools.timeCapsule.decryptedMessage')} text={decrypted}>
        {#snippet output()}
          <output id="tc-decrypted" class="output output--prose" aria-labelledby="tc-decrypted-label"><Settle from={readPasted(decryptInput).token} to={decrypted} run reverse>{decrypted}</Settle></output>
        {/snippet}
      </ToolResult>
    {/if}
    <span class="sr-only" role="status">{stage === 'opened' ? t(dict, 'tools.timeCapsule.opened.title') : stage === 'opening' ? t(dict, 'tools.timeCapsule.arrived.now') : ''}</span>
    <div class="capsule-foot">
      {#if stage === 'waiting'}{@render calendar(opensAt)}{/if}
      {#if arrived}
        <button type="button" class="btn-ghost btn-sm" on:click={makeOwn}><Icon name="plus" />{t(dict, 'tools.timeCapsule.makeOwn')}</button>
      {:else}
        <button type="button" class="btn-ghost btn-sm" on:click={openAnother}><Icon name="plus" />{t(dict, 'tools.timeCapsule.openAnother')}</button>
      {/if}
      {#if calendarNote && stage === 'waiting'}<p class="hint capsule-foot__note swap-in" role="status">{t(dict, 'tools.timeCapsule.calendar.note')}</p>{/if}
    </div>
  </form>
{/snippet}

<div class="stack capsule" class:capsule--arrived={arrived} bind:this={panelEl}>
  {#if arrived}
    {@render capsule()}
  {:else}
  <Tabs items={[{ id: 'encrypt', label: t(dict, 'tools.timeCapsule.createCapsule') }, { id: 'decrypt', label: t(dict, 'tools.timeCapsule.openCapsule') }]} bind:value={mode} label={t(dict, 'tools.timeCapsule.h1')} idBase="tc" panelClass="stack">
    {#if mode === 'encrypt'}
      <Steps
        {dict}
        bind:step
        result
        seal
        busy={loading}
        steps={[
          { id: 'what', title: t(dict, 'tools.timeCapsule.step.1.title'), sub: t(dict, 'tools.timeCapsule.step.1.sub') },
          { id: 'when', title: t(dict, 'tools.timeCapsule.step.2.title'), sub: t(dict, 'tools.timeCapsule.step.2.sub'), ready: true },
          { id: 'sealed', title: t(dict, 'tools.timeCapsule.step.3.title'), sub: t(dict, 'tools.timeCapsule.step.3.sub').replace('{time}', sealedAt ? formatMoment(sealedAt, locale) : '') },
        ]}
        finishLabel={t(dict, 'tools.timeCapsule.lockMessage')}
        check={checkStep}
        onfinish={handleEncrypt}
      >
        {#snippet children(id)}
          {#if id === 'what'}
            <Field label={t(dict, 'tools.timeCapsule.message')} error={messageError} hideLabel required>
              {#snippet children(control)}
                <textarea {...control} class="input" bind:value={message} placeholder={t(dict, 'tools.timeCapsule.messagePlaceholder')} spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
              {/snippet}
            </Field>
          {:else if id === 'when'}
            <CapsuleClock seconds={chosenMs > now ? Math.ceil((chosenMs - now) / 1000) : null} {dict} {locale} />
            <div class="choice-chips" role="radiogroup" aria-label={t(dict, 'tools.timeCapsule.step.2.title')} use:roving use:glide>
              {#each MOMENTS as option (option)}
                <button type="button" class="chip" role="radio" aria-checked={moment === option} on:click={() => pickMoment(option)}>{t(dict, `tools.timeCapsule.when.${option}`)}</button>
              {/each}
            </div>
            <Field label={t(dict, 'tools.timeCapsule.dateLabel')} error={dateError} hint={Number.isNaN(chosenMs) ? '' : t(dict, 'tools.timeCapsule.step.3.sub').replace('{time}', formatMoment(chosenMs, locale, now))} hideLabel required>
              {#snippet children(control)}
                <input {...control} type="datetime-local" class="input" min={isoLocal(new Date(now)).slice(0, 16)} bind:value={targetLocal} on:input={pickDate} />
              {/snippet}
            </Field>
            <div>
              <Disclosure title={t(dict, 'tools.timeCapsule.passwordLabel')} value={passwordValue} bind:open={passwordOpen}>
                <Field label={t(dict, 'tools.timeCapsule.passwordLabel')} hideLabel required>
                  {#snippet children(control)}
                    <PassphraseField {dict} id={control.id} bind:value={password} describedby="tc-password-rules" invalid={!!passwordError} required generate={generatePassphrase} />
                  {/snippet}
                  {#snippet below()}
                    <PasswordChecklist id="tc-password-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} reason={passwordError} filled={!!password.trim()} {password} bind:weakOk />
                  {/snippet}
                </Field>
              </Disclosure>
              <Disclosure title={t(dict, 'tools.timeCapsule.advancedTiming')} bind:open={timingOpen}>
                {#if !Number.isNaN(chosenMs)}
                  <dl class="capsule-exact">
                    <dt>{t(dict, 'tools.timeCapsule.utc')}</dt>
                    <dd>{new Date(chosenMs).toISOString().replace('.000', '')}</dd>
                    {#if chosenRound > 0}
                      <dt>{t(dict, 'tools.timeCapsule.drandRound')}</dt>
                      <dd>{chosenRound}</dd>
                    {/if}
                  </dl>
                {/if}
                <Field label={t(dict, 'tools.timeCapsule.manualUnix')} error={unixError} optional={t(dict, 'common.optional')}>
                  {#snippet children(control)}
                    <input {...control} type="number" inputmode="numeric" class="input input--mono" bind:value={manualUnix} on:input={pickUnix} placeholder={Number.isNaN(chosenMs) ? '' : String(Math.floor(chosenMs / 1000))} />
                  {/snippet}
                </Field>
              </Disclosure>
            </div>
            {#if error}<ToolStatus tone="error">{error}</ToolStatus>{/if}
          {:else}
            <HandOff
              {dict}
              id="tc-link"
              sealFrom={message}
              one={`${capsuleLink}&k=${encodeShareKey(password)}`}
              plain={capsuleLink}
              {password}
              copyLabel={t(dict, 'tools.timeCapsule.copyLink')}
              note={t(dict, 'tools.timeCapsule.linkHint')}
            />
            <div class="capsule-foot">
              {@render calendar(sealedAt)}
              <button type="button" class="btn-ghost btn-sm" on:click={again}><Icon name="plus" />{t(dict, 'tools.timeCapsule.again')}</button>
              {#if calendarNote}<p class="hint capsule-foot__note swap-in" role="status">{t(dict, 'tools.timeCapsule.calendar.note')}</p>{/if}
              <Disclosure title={t(dict, 'tools.timeCapsule.raw')} class="capsule-foot__raw">
                <ToolResult {dict} id="tc-output" label={t(dict, 'tools.timeCapsule.ciphertext')} text={ciphertext} class="output--scroll" />
              </Disclosure>
            </div>
          {/if}
        {/snippet}
      </Steps>
    {:else if stage === 'form'}
      <form class="stack" novalidate on:submit|preventDefault={submitOpen}>
        <Field label={t(dict, 'tools.timeCapsule.paste')} error={pasteError || decryptError} required>
          {#snippet children(control)}
            <textarea {...control} class="input input--mono" bind:value={decryptInput} placeholder={`${location.host}/tools/time-capsule#c=…`} spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
          {/snippet}
        </Field>
        {@render openPasswordField(t(dict, 'tools.timeCapsule.passwordHint'))}
        <Button type="submit" block busy={decryptLoading}>{t(dict, 'tools.timeCapsule.openCapsule')}</Button>
      </form>
    {:else}
      {@render capsule()}
    {/if}
  </Tabs>
  {/if}
</div>
