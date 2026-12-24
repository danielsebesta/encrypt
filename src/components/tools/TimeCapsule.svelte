<script lang="ts">
  import Odometer from '../ui/Odometer.svelte';
  import { refuse } from '../../lib/motion';
  import { glide } from '../ui/glide';
  import Disclosure from '../ui/Disclosure.svelte';
  import { onMount, tick } from 'svelte';
  import Button from '../ui/Button.svelte';
  import Field from '../ui/Field.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { readLimited } from '../../lib/httpLimits';
  import { checkRoomPassword, passwordLongEnough } from '../../lib/chatRoomSettings';
  import { generatePassphrase } from '../../lib/passphrase';
  import { openPassword as openEnvelope, sealPassword as sealEnvelope, PASSWORD_ENVELOPE_MAGIC } from '../../lib/passwordEnvelope';
  import { t } from '../../lib/t';
  import { trimTrailing } from '../../lib/trailing';
  import { DRAND_CHAIN, lockTimeSecret, roundAt, unlockTimeSecret } from '../../lib/timelock';
  import HandOff from '../share/HandOff.svelte';
  import Steps from '../ui/Steps.svelte';
  import Icon from '../Icon.svelte';
  import { roving } from '../ui/roving';
  import { decodeShareKey, encodeShareKey } from '../../lib/shareLink';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import ToolResult from './ToolResult.svelte';
  import ToolStatus from './ToolStatus.svelte';

  export let dict: Record<string, string>;

  let mode: 'encrypt' | 'decrypt' = 'encrypt';

  let message = '';
  let step = 0;
  let passwordOpen = false;
  let timingOpen = false;

  const MOMENTS = ['hour', 'morning', 'year', 'custom'] as const;
  type Moment = (typeof MOMENTS)[number];
  let moment: Moment = 'morning';

  function momentTime(which: Moment): Date {
    const at = new Date();
    if (which === 'hour') at.setMinutes(at.getMinutes() + 61);
    else if (which === 'year') at.setFullYear(at.getFullYear() + 1);
    else at.setDate(at.getDate() + 1);
    if (which === 'morning') at.setHours(8, 0, 0, 0);
    return at;
  }

  const isoLocal = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

  function pickMoment(which: Moment) {
    moment = which;
    if (which !== 'custom') {
      targetLocal = isoLocal(momentTime(which));
      useManualUnix = false;
    }
    updateDerived();
  }

  function reveal(found: ReturnType<typeof encryptProblems>) {
    if (found.password) passwordOpen = true;
    if (found.date || found.unix) moment = 'custom';
    if (found.unix) timingOpen = true;
  }

  function unlockLine(local: string): string {
    const at = new Date(local);
    if (Number.isNaN(at.getTime())) return '';
    const locale = pageLang();
    const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
    const day = days < 2 ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day') : new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(at);
    const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at);
    return t(dict, 'tools.timeCapsule.unlocks').replace('{day}', day).replace('{time}', time);
  }

  function checkStep(id: string): boolean {
    attempted = true;
    const found = encryptProblems(message, password, weakOk, targetLocal, useManualUnix, manualUnix);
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
    useManualUnix = false;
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
  let decryptLoading = false;

  function encryptProblems(text: string, pass: string, weak: boolean, local: string, manualOn: boolean, manualRaw: unknown) {
    const out = { message: '', password: '', date: '', unix: '', timeMs: NaN };
    if (!text.trim()) out.message = t(dict, 'tools.timeCapsule.errorMessage');
    if (!passwordLongEnough(pass) && !(weak && pass.trim())) out.password = t(dict, 'common.passwordTooShort');
    const manual = String(manualRaw ?? '').trim();
    const usesUnix = manualOn && !!manual;
    if (usesUnix) {
      const unix = Number(manual);
      if (!Number.isFinite(unix) || unix <= 0) out.unix = t(dict, 'tools.timeCapsule.errorInvalidUnix');
      else out.timeMs = unix * 1000;
    } else if (!local) {
      out.date = t(dict, 'tools.timeCapsule.errorUnlockTime');
    } else {
      out.timeMs = new Date(local).getTime();
    }
    if (!out.unix && !out.date) {
      const timeError = !Number.isFinite(out.timeMs) ? t(dict, 'tools.timeCapsule.errorInvalidDate') : out.timeMs <= Date.now() ? t(dict, 'tools.timeCapsule.errorFuture') : '';
      if (usesUnix) out.unix = timeError;
      else out.date = timeError;
    }
    return out;
  }

  $: problems = encryptProblems(message, password, weakOk, targetLocal, useManualUnix, manualUnix);
  $: messageError = attempted ? problems.message : '';
  $: passwordError = attempted ? problems.password : '';
  $: dateError = attempted ? problems.date : '';
  $: unixError = attempted ? problems.unix : '';
  $: if (decryptInput.trim()) pasteError = '';
  $: if (openPassword) openPasswordError = '';

  let debugUtc = '';
  let debugUnix = '';
  let debugRound: number | null = null;

  let manualUnix: number | string | null = '';
  let useManualUnix = false;

  let capsuleLink = '';
  let fromLink = false;
  let linkKey = false;
  let retries = 0;
  let opening = false;
  const MAX_RETRIES = 10;
  const CAPSULE_HASH_RE = /^#c=([A-Za-z0-9_-]+)(?:&k=([A-Za-z0-9_-]{1,1024}))?$/;
  const MAX_TOKEN_CHARS = 3 * 1024 * 1024;
  const MAX_CAPSULE_BYTES = 2 * 1024 * 1024;

  let countdownTarget: number | null = null;
  let countdownDisplay = '';
  let countdownInterval: ReturnType<typeof setInterval> | null = null;

  const pageLang = () => document.documentElement.lang || undefined;

  function unlockLabel(unlockUnix: number): string {
    return new Date(unlockUnix * 1000).toLocaleString(pageLang(), { dateStyle: 'medium', timeStyle: 'short' });
  }

  function startCountdown(unlockUnix: number) {
    countdownTarget = unlockUnix;
    decryptError = '';
    if (countdownInterval) clearInterval(countdownInterval);
    function tick() {
      const diff = unlockUnix - Math.floor(Date.now() / 1000);
      if (diff <= 0) {
        countdownDisplay = '';
        countdownTarget = null;
        if (countdownInterval) clearInterval(countdownInterval);
        if (fromLink) {
          opening = true;
          setTimeout(() => void handleDecrypt(), 4000);
        }
        return;
      }
      const d = Math.floor(diff / 86400);
      const h = Math.floor((diff % 86400) / 3600);
      const m = Math.floor((diff % 3600) / 60);
      const s = diff % 60;
      const unit = (value: number, name: string) => new Intl.NumberFormat(pageLang(), { style: 'unit', unit: name, unitDisplay: 'narrow', minimumIntegerDigits: name === 'day' ? 1 : 2 }).format(value);
      countdownDisplay = [d > 0 ? unit(d, 'day') : '', unit(h, 'hour'), unit(m, 'minute'), unit(s, 'second')].filter(Boolean).join(' ');
    }
    tick();
    countdownInterval = setInterval(tick, 1000);
  }

  function updateDerived() {
    debugUtc = '';
    debugUnix = '';
    debugRound = null;
    if (!targetLocal) return;
    const localDate = new Date(targetLocal);
    const timeMs = localDate.getTime();
    if (!Number.isFinite(timeMs)) return;
    const round = roundAt(timeMs);
    debugUtc = new Date(timeMs).toISOString();
    debugUnix = String(Math.floor(timeMs / 1000));
    debugRound = round > 0 ? round : null;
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
        decryptError = t(dict, 'tools.timeCapsule.tooEarly').replace('{time}', t(dict, 'tools.timeCapsule.unlockTimeUtcLabel'));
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
    pickMoment(moment);
    takeCapsuleLink();
    return () => { if (countdownInterval) clearInterval(countdownInterval); };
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
    decrypted = '';
    attempted = true;
    if (moment !== 'custom') targetLocal = isoLocal(momentTime(moment));
    const found = encryptProblems(message, password, weakOk, targetLocal, useManualUnix, manualUnix);
    const timeMs = found.timeMs;
    if (found.message || found.password || found.date || found.unix) {
      reveal(found);
      void focusFirstInvalid(panelEl);
      return;
    }

    loading = true;
    try {
      if (timeMs < DRAND_CHAIN.genesis * 1000) {
        throw new Error(t(dict, 'tools.timeCapsule.errorAfterGenesis'));
      }

      const round = roundAt(timeMs);

      const { secret, lock } = await lockTimeSecret(timeMs);
      const messageBytes = new TextEncoder().encode(message);
      const envelopeBytes = await sealEnvelope(messageBytes, password, { timeSecret: secret });

      const unix = Math.floor(timeMs / 1000);
      const packed = {
        v: 2,
        r: lock.round,
        t: unix,
        c: toB64Url(lock.ciphertext),
        e: toB64Url(envelopeBytes)
      };
      const token = toB64Url(await gzipBytes(new TextEncoder().encode(JSON.stringify(packed))));

      ciphertext = token;
      capsuleLink = `${location.origin}/tools/time-capsule#c=${token}`;
      debugUtc = new Date(timeMs).toISOString();
      debugUnix = String(unix);
      debugRound = round > 0 ? round : null;
      step = 2;
    } catch (e: any) {
      error = e?.message || t(dict, 'tools.timeCapsule.errorEncryptFailed');
    } finally {
      loading = false;
    }
  }

  async function handleDecrypt() {
    decryptError = '';
    openPasswordError = '';
    decrypted = '';

    const input = decryptInput.trim();
    if (!input) {
      pasteError = t(dict, 'tools.timeCapsule.errorPaste');
      void focusFirstInvalid(panelEl);
      return;
    }

    decryptLoading = true;
    const capsule = await tryDecodeCapsule(input);
    const unlock = capsule?.t && Number.isFinite(capsule.t) ? capsule.t : null;

    let secret: Uint8Array;
    let payloadBytes: Uint8Array;
    try {
      if (!capsule) throw new Error('Invalid capsule');
      const lockBytes = fromB64Url(capsule.c);
      const envelopeBytes = fromB64Url(capsule.e);
      if (!lockBytes || !envelopeBytes) throw new Error('Invalid capsule');
      secret = await unlockTimeSecret({ round: capsule.r, ciphertext: lockBytes });
      payloadBytes = envelopeBytes;
    } catch {
      if (unlock && unlock > Math.floor(Date.now() / 1000)) {
        startCountdown(unlock);
      } else if (fromLink && capsule && retries < MAX_RETRIES) {
        // The time has come, but the drand round may take a moment to reach us.
        retries += 1;
        opening = true;
        setTimeout(() => void handleDecrypt(), 4000);
      } else {
        opening = false;
        const label = unlock ? new Date(unlock * 1000).toISOString() : t(dict, 'tools.timeCapsule.unlockTimeUtcLabel');
        decryptError = t(dict, 'tools.timeCapsule.tooEarly').replace('{time}', label);
      }
      decryptLoading = false;
      return;
    }
    opening = false;
    // Every capsule is sealed under the time secret and a password together; one without a password is not accepted.
    try {
      if (!PASSWORD_ENVELOPE_MAGIC.every((byte, i) => payloadBytes[i] === byte)) throw new Error('Invalid capsule');
      if (!openPassword) {
        openPasswordError = t(dict, 'tools.timeCapsule.errorPasswordNeeded');
        if (fromLink) setTimeout(() => document.getElementById('tc-open-password')?.focus(), 0);
      } else {
        decrypted = new TextDecoder().decode(await openEnvelope(payloadBytes, openPassword, secret));
      }
    } catch {
      openPasswordError = t(dict, 'tools.timeCapsule.errorWrongPassword');
      void tick().then(() => refuse(document.getElementById('tc-open-password')));
      linkKey = false;
    } finally {
      decryptLoading = false;
    }
  }
</script>
<svelte:window on:hashchange={openNextCapsule} />

<div class="stack" bind:this={panelEl}>
  <Tabs items={[{ id: 'encrypt', label: t(dict, 'tools.timeCapsule.createCapsule') }, { id: 'decrypt', label: t(dict, 'tools.timeCapsule.openCapsule') }]} value={mode} label={t(dict, 'tools.timeCapsule.h1')} idBase="tc" panelClass="stack" onchange={(next) => (mode = next)}>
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
          { id: 'sealed', title: t(dict, 'tools.timeCapsule.step.3.title'), sub: t(dict, 'tools.timeCapsule.step.3.sub').replace('{time}', debugUnix ? unlockLabel(Number(debugUnix)) : '') },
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
        <div class="choice-chips choice-chips--four" role="radiogroup" aria-label={t(dict, 'tools.timeCapsule.unlockAfter')} use:roving use:glide>
          {#each MOMENTS as option (option)}
            <button type="button" class="chip" role="radio" aria-checked={moment === option} on:click={() => pickMoment(option)}>{t(dict, `tools.timeCapsule.when.${option}`)}</button>
          {/each}
        </div>
        {#if moment === 'custom'}
        <Field label={t(dict, 'tools.timeCapsule.unlockAfter')} error={dateError} hideLabel required>
          {#snippet children(control)}
            <input {...control} type="datetime-local" class="input" bind:value={targetLocal} on:change={updateDerived} />
          {/snippet}
        </Field>
        <Disclosure title={t(dict, 'tools.timeCapsule.advancedTiming')} bind:open={timingOpen}>
          <dl class="grid gap-1 text-sm text-muted sm:grid-cols-[auto_1fr] sm:gap-x-4">
            {#if debugUtc}
              <dt class="font-semibold text-text">{t(dict, 'tools.timeCapsule.utc')}</dt>
              <dd class="font-mono">{debugUtc}</dd>
              <dt class="font-semibold text-text">{t(dict, 'tools.timeCapsule.unixTimestamp')}</dt>
              <dd class="font-mono">{debugUnix}</dd>
              {#if debugRound}
                <dt class="font-semibold text-text">{t(dict, 'tools.timeCapsule.drandRound')}</dt>
                <dd class="font-mono">{debugRound}</dd>
              {/if}
            {/if}
          </dl>
          <Field label={t(dict, 'tools.timeCapsule.manualUnix')} error={unixError}>
            {#snippet children(control)}
              <input {...control} type="number" inputmode="numeric" class="input input--mono" bind:value={manualUnix} placeholder={t(dict, 'tools.timeCapsule.manualUnixPlaceholder')} />
            {/snippet}
          </Field>
          <label class="check">
            <input type="checkbox" bind:checked={useManualUnix} />
            <span>{t(dict, 'tools.timeCapsule.useManualUnix')}</span>
          </label>
        </Disclosure>
        {:else}
          <p class="hint" role="status">{unlockLine(targetLocal)}</p>
        {/if}
        <Disclosure title={t(dict, 'tools.timeCapsule.passwordLabel')} bind:open={passwordOpen}>
          <Field label={t(dict, 'tools.timeCapsule.passwordLabel')} error={passwordError} hideLabel required>
            {#snippet children(control)}
              <PassphraseField {dict} id={control.id} bind:value={password} placeholder={t(dict, 'tools.timeCapsule.passwordPlaceholder')} describedby={[control['aria-describedby'], password && 'tc-password-rules'].filter(Boolean).join(' ')} invalid={!!passwordError} generate={generatePassphrase} />
            {/snippet}
            {#snippet below()}
              {#if password}
                <PasswordChecklist id="tc-password-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} filled={!!password.trim()} {password} bind:weakOk />
              {/if}
            {/snippet}
          </Field>
        </Disclosure>
        {#if error}
          <ToolStatus tone="error">{error}</ToolStatus>
        {/if}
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
        <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" on:click={again}><Icon name="plus" />{t(dict, 'tools.timeCapsule.again')}</button>
        <Disclosure title={t(dict, 'tools.timeCapsule.raw')}>
          <ToolResult {dict} id="tc-output" label={t(dict, 'tools.timeCapsule.ciphertext')} text={ciphertext} class="output--scroll" />
        </Disclosure>
          {/if}
        {/snippet}
      </Steps>
    {:else}
      <form class="stack" novalidate on:submit|preventDefault={handleDecrypt}>
        {#if !linkKey}
        <Field label={t(dict, 'tools.timeCapsule.ciphertext')} error={pasteError} required>
          {#snippet children(control)}
            <textarea {...control} class="input input--mono" bind:value={decryptInput} placeholder={t(dict, 'tools.timeCapsule.pastePlaceholder')}></textarea>
          {/snippet}
        </Field>
        <Field id="tc-open-password" label={t(dict, 'tools.timeCapsule.openPasswordLabel')} error={openPasswordError}>
          {#snippet children(control)}
            <input {...control} type="password" class="input" bind:value={openPassword} autocomplete="off" spellcheck="false" autocapitalize="off" data-lpignore="true" data-1p-ignore />
          {/snippet}
        </Field>
        {/if}
        {#if !linkKey || !(countdownTarget || opening || decrypted)}
        <Button type="submit" block busy={decryptLoading}>{t(dict, 'tools.timeCapsule.openCapsule')}</Button>
        {/if}
        {#if decryptError}
          <ToolStatus tone="error">{decryptError}</ToolStatus>
        {/if}
        {#if opening && !countdownTarget}
          <ToolStatus tone="busy">{t(dict, 'tools.timeCapsule.opening')}</ToolStatus>
        {/if}
        {#if countdownTarget}
          <div class="status status--warn">
            <div>
              <p class="status__title" role="status">{t(dict, 'tools.timeCapsule.waiting').replace('{time}', unlockLabel(countdownTarget))}</p>
              <p class="mt-1 font-mono text-2xl font-semibold tabular-nums text-text" role="timer"><Odometer text={countdownDisplay} /></p>
            </div>
          </div>
        {/if}
        {#if decrypted}
          <ToolResult {dict} id="tc-decrypted" label={t(dict, 'tools.timeCapsule.decryptedMessage')} text={decrypted} prose />
        {/if}
      </form>
    {/if}
  </Tabs>
</div>
