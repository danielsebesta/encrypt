<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { checkRoomPassword, passwordLongEnough } from '../../lib/chatRoomSettings';
  import { copyText } from '../../lib/clipboard';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { haptic } from '../../lib/haptics';
  import { madePassword } from '../../lib/madePassword';
  import { arrive, refuse } from '../../lib/motion';
  import { generatePassphrase } from '../../lib/passphrase';
  import { pageLocale, plural } from '../../lib/plural';
  import { t } from '../../lib/t';
  import { formatBytes } from '../../lib/transferProgress';
  import Icon from '../Icon.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import Button from '../ui/Button.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Field from '../ui/Field.svelte';
  import LockIcon from '../ui/LockIcon.svelte';
  import MorphIcon from '../ui/MorphIcon.svelte';
  import { peek } from '../ui/peek';
  import Settle from '../ui/Settle.svelte';
  import Steps from '../ui/Steps.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import PictureCompare from './PictureCompare.svelte';
  import PicturePick from './PicturePick.svelte';
  import PictureRoom from './PictureRoom.svelte';
  import PictureThumbs from './PictureThumbs.svelte';
  import ToolResult from './ToolResult.svelte';
  import ToolStatus from './ToolStatus.svelte';
  import { MAX_FILE_BYTES, PictureProblem, download, loadImage, measure, outName, pngFile, type Picked, type PictureCodec, type Result } from './pictureGuide';

  interface Props {
    dict: Record<string, string>;
    /** Where the words of this tool are: "tools.steganography". */
    prefix: string;
    codec: PictureCodec;
    /** The page of the sibling that suits the other case. */
    otherHref: string;
  }

  let { dict, prefix, codec, otherHref }: Props = $props();

  const DOTS = '•'.repeat(16);
  const LOCK_MS = 140;
  const base = $derived(prefix.split('.').pop()!);

  let panelEl = $state<HTMLElement>();
  let mode = $state<'encode' | 'decode'>('encode');
  let busy = $state(false);

  let step = $state(0);
  let pictures = $state.raw<Picked[]>([]);
  let pictureProblem = $state('');
  let leftOut = $state('');
  let reading = $state(false);
  let message = $state('');
  let password = $state('');
  let passwordRevealed = $state(true);
  let passwordOpen = $state(false);
  let weakOk = $state(false);
  let attempted = $state(false);
  let failure = $state('');

  let results = $state.raw<Result[]>([]);
  let seen = $state(false);
  let saved = $state(false);
  let copied = $state(false);
  let looking = $state(false);
  let downloadButton = $state<HTMLButtonElement>();
  let copyButton = $state<HTMLButtonElement>();

  let given = $state.raw<Picked[]>([]);
  let givenProblem = $state('');
  let givenReading = $state(false);
  let openPassword = $state('');
  let openAttempted = $state(false);
  let refused = $state('');
  let opened = $state('');
  let openedFrom = $state('');
  let shut = $state(true);
  let openedTitle = $state<HTMLElement>();

  const room = $derived(pictures.length ? Math.min(...pictures.map((picture) => codec.room(picture.width, picture.height))) : 0);
  const size = $derived(measure(message, room));
  const used = $derived(Math.max(0, ...pictures.map((picture) => codec.used(size.bytes, picture.width, picture.height))));
  const messageError = $derived(size.extra ? plural(dict, pageLocale(), 'tools.picture.over', size.extra) : attempted && !message ? t(dict, 'common.error.message') : '');
  const passwordError = $derived(!attempted ? '' : !password ? t(dict, 'common.error.newPassword') : !weakOk && !passwordLongEnough(password) ? t(dict, 'common.passwordTooShort') : '');
  const pictureError = $derived(pictureProblem || (attempted && !pictures.length ? t(dict, `${prefix}.missing`) : ''));
  const givenError = $derived(givenProblem || (openAttempted && !given.length ? t(dict, `${prefix}.missing`) : ''));
  const openPasswordError = $derived(openAttempted && !openPassword ? t(dict, 'common.error.password') : refused);

  const checks = $derived(checkRoomPassword(password, ''));
  const passwordRules = $derived([
    { ok: checks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: checks.variety, label: t(dict, 'common.passwordRuleVariety'), recommended: true },
    { ok: checks.strength, label: t(dict, 'common.passwordRuleStrength'), recommended: true },
  ]);
  const passwordValue = $derived(password ? t(dict, madePassword(password) ? 'common.password.made' : 'common.password.own') : '');

  const batch = $derived(results.length > 1);
  const passwordShown = $derived(passwordRevealed || looking);
  const note = $derived(saved && copied ? t(dict, 'tools.picture.done') : saved ? t(dict, 'common.send.next') : '');
  const [otherBefore, otherName, otherAfter] = $derived(t(dict, `${prefix}.other`).split(/[[\]]/));

  $effect(() => { if (openPassword) refused = ''; });
  $effect(() => {
    void step;
    void message;
    failure = '';
  });

  onMount(() => { if (!password) password = generatePassphrase(); });
  onDestroy(() => {
    release(pictures);
    release(given);
    release(results);
  });

  function release(list: { url: string }[]) {
    for (const { url } of list) URL.revokeObjectURL(url);
  }

  async function open(file: File): Promise<Picked | string> {
    if (file.size > MAX_FILE_BYTES) return t(dict, 'tools.picture.tooLarge').replace('{size}', formatBytes(file.size));
    const url = URL.createObjectURL(file);
    try {
      const image = await loadImage(url);
      return { file, url, width: image.naturalWidth || image.width, height: image.naturalHeight || image.height };
    } catch {
      URL.revokeObjectURL(url);
      return t(dict, 'tools.picture.unreadable');
    }
  }

  let picking = 0;
  async function pick(files: File[]) {
    const run = ++picking;
    reading = true;
    const ok: Picked[] = [];
    const bad: { name: string; why: string }[] = [];
    for (const file of files) {
      const picture = await open(file);
      if (typeof picture === 'string') bad.push({ name: file.name, why: picture });
      else if (codec.room(picture.width, picture.height) < 1) {
        release([picture]);
        bad.push({ name: file.name, why: t(dict, 'tools.picture.tooSmall') });
      } else ok.push(picture);
      if (run !== picking) return release(ok);
    }
    release(pictures);
    reading = false;
    pictures = ok;
    pictureProblem = ok.length ? '' : bad[0].why;
    leftOut = ok.length && bad.length ? t(dict, 'tools.picture.leftOut').replace('{names}', () => bad.map((file) => file.name).join(', ')) : '';
    attempted = false;
    if (ok.length && !bad.length) step = 1;
    else if (!ok.length) void focusFirstInvalid(panelEl);
  }

  function remove(picture: Picked) {
    pictures = pictures.filter((item) => item !== picture);
    release([picture]);
    document.getElementById(`${base}-picture`)?.focus();
  }

  function checkStep(id: string): boolean {
    attempted = true;
    if (id === 'picture') {
      attempted = !pictures.length;
      return pictures.length > 0 && !reading;
    }
    const passwordOk = !!password && (weakOk || passwordLongEnough(password));
    if (!passwordOk) passwordOpen = true;
    return !!message && !size.extra && passwordOk;
  }

  async function hide() {
    if (busy || !checkStep('secret')) return;
    busy = true;
    failure = '';
    release(results);
    results = [];
    const total = pictures.length;
    const lost: string[] = [];
    for (const [index, source] of pictures.entries()) {
      try {
        const hidden = await codec.hide(await loadImage(source.url), message, password);
        const name = outName(source.file, codec.suffix, index, total);
        const file = pngFile(hidden.dataUrl, name);
        const result: Result = { name, file, url: URL.createObjectURL(file), source, changes: hidden.changes };
        results = [...results, result];
        if (total > 1) {
          download(result);
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
      } catch (e) {
        console.error('[picture]', e);
        lost.push(source.file.name);
      }
    }
    busy = false;
    if (!results.length) {
      failure = t(dict, 'tools.picture.failed');
      return;
    }
    leftOut = lost.length ? t(dict, 'tools.picture.lost').replace('{names}', () => lost.join(', ')) : '';
    seen = copied = false;
    saved = total > 1;
    step = 2;
    // The guide gives focus to the first button it finds, which only compares the pictures.
    setTimeout(() => (saved ? copyButton : downloadButton)?.focus({ preventScroll: true }));
  }

  async function save() {
    for (const result of results) {
      download(result);
      if (batch) await new Promise((resolve) => setTimeout(resolve, 120));
    }
    if (saved) return;
    saved = true;
    haptic('light');
    copyButton?.focus();
  }

  async function copyPassword() {
    if (!(await copyText(password))) return;
    copied = true;
    haptic(saved ? 'success' : 'light');
  }

  function hideAnother() {
    release(pictures);
    release(results);
    pictures = [];
    results = [];
    message = leftOut = '';
    attempted = passwordOpen = weakOk = false;
    password = generatePassphrase();
    step = 0;
  }

  let giving = 0;
  async function give(files: File[]) {
    const run = ++giving;
    givenReading = true;
    const picture = await open(files[0]);
    if (run !== giving) {
      if (typeof picture !== 'string') release([picture]);
      return;
    }
    release(given);
    givenReading = false;
    given = typeof picture === 'string' ? [] : [picture];
    givenProblem = typeof picture === 'string' ? picture : '';
    refused = '';
    if (givenProblem) void focusFirstInvalid(panelEl);
    else document.getElementById(`${base}-open-password`)?.focus();
  }

  async function reveal() {
    if (busy || givenReading) return;
    openAttempted = true;
    refused = '';
    if (givenProblem || !given.length || !openPassword) {
      void focusFirstInvalid(panelEl);
      return;
    }
    busy = true;
    try {
      const found = await codec.reveal(await loadImage(given[0].url), openPassword);
      openedFrom = btoa(String.fromCharCode(...found.sealed.subarray(0, 48)));
      shut = true;
      opened = found.text;
      await tick();
      openedTitle?.focus({ preventScroll: true });
      openedTitle?.scrollIntoView({ block: 'nearest' });
      setTimeout(() => { shut = false; }, LOCK_MS);
    } catch (e) {
      // The field is switched off while this runs, and a field that is off takes no focus.
      busy = false;
      const what = e instanceof PictureProblem ? e.what : 'damaged';
      if (what === 'refused') {
        refused = t(dict, `${prefix}.refused`);
        await tick();
        const field = document.getElementById(`${base}-open-password`) as HTMLInputElement | null;
        field?.focus();
        field?.select();
        refuse(field);
      } else {
        givenProblem = what === 'nothing' ? t(dict, `${prefix}.nothing`) : t(dict, 'tools.picture.damaged');
        void focusFirstInvalid(panelEl);
      }
    } finally {
      busy = false;
    }
  }

  function revealAnother() {
    release(given);
    given = [];
    openPassword = opened = openedFrom = '';
    openAttempted = false;
    void tick().then(() => {
      arrive(panelEl?.querySelector('form'), { x: -8 });
      document.getElementById(`${base}-given`)?.focus();
    });
  }

  function seeItComeBack() {
    const [first] = results;
    release(given);
    given = [{ file: first.file, url: URL.createObjectURL(first.file), width: first.source.width, height: first.source.height }];
    givenProblem = opened = '';
    openPassword = password;
    openAttempted = false;
    mode = 'decode';
    void reveal();
  }
</script>

<div class="stack" bind:this={panelEl}>
  <Tabs items={[{ id: 'encode', label: t(dict, 'tools.picture.encode') }, { id: 'decode', label: t(dict, 'tools.picture.decode') }]} bind:value={mode} label={t(dict, `${prefix}.h1`)} idBase={base} panelClass="stack">
    {#if mode === 'encode'}
      <Steps
        {dict}
        bind:step
        result
        {busy}
        steps={[
          { id: 'picture', title: t(dict, `${prefix}.step.1.title`), sub: t(dict, `${prefix}.step.1.sub`) },
          { id: 'secret', title: t(dict, `${prefix}.step.2.title`), sub: t(dict, `${prefix}.step.2.sub`) },
          { id: 'done', title: batch ? plural(dict, pageLocale(), `${prefix}.ready`, results.length) : t(dict, `${prefix}.step.3.title`), sub: t(dict, `${prefix}.step.3.sub`) },
        ]}
        finishLabel={t(dict, 'tools.picture.hide')}
        check={checkStep}
        onfinish={hide}
      >
        {#snippet recap()}
          {#if pictures.length > 1}
            <PictureThumbs {dict} {pictures} small max={3} done={results.map((result) => result.source)} />
            <span class="wizard__recap-text"><span class="dropzone__meta">{busy ? `${results.length} / ${pictures.length}` : ''}</span></span>
          {:else if pictures[0]}
            <PictureThumbs {dict} {pictures} small />
            <span class="wizard__recap-text"><span class="file-name" title={pictures[0].file.name}><span class="file-name__head">{pictures[0].file.name.slice(0, -9)}</span><span class="file-name__tail">{pictures[0].file.name.slice(-9)}</span></span><span class="dropzone__meta">{pictures[0].width} × {pictures[0].height}</span></span>
          {/if}
          {#if !busy}<Button variant="ghost" size="sm" class="flush-end" onclick={() => { step = 0; }}>{t(dict, 'tools.picture.change')}</Button>{/if}
        {/snippet}
        {#snippet children(id)}
          {#if id === 'picture'}
            <PicturePick {dict} id="{base}-picture" label={t(dict, `${prefix}.sourceImage`)} hideLabel note={t(dict, `${prefix}.batchHint`)} error={pictureError} multiple {pictures} {reading} onfiles={pick} onremove={remove} />
            {#if leftOut}<p class="hint" role="status">{leftOut}</p>{/if}
            <p class="hint">{otherBefore}<a class="link" href={otherHref}>{otherName}</a>{otherAfter}</p>
          {:else if id === 'secret'}
            <Field id="{base}-message" label={t(dict, 'tools.picture.message')} hint={plural(dict, pageLocale(), 'tools.picture.left', Math.max(0, room - size.bytes))} error={messageError} hideLabel required>
              {#snippet children(control)}
                <textarea {...control} bind:value={message} placeholder={t(dict, 'tools.picture.placeholder')} class="input" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
                <PictureRoom {used} over={size.extra > 0} words={t(dict, `${prefix}.used`)} />
              {/snippet}
            </Field>
            <Disclosure title={t(dict, 'tools.picture.password')} value={passwordValue} bind:open={passwordOpen}>
              <Field id="{base}-password" label={t(dict, 'tools.picture.password')} hideLabel required>
                {#snippet children(control)}
                  <PassphraseField {dict} plain id={control.id} bind:value={password} bind:revealed={passwordRevealed} describedby="{base}-password-rules" invalid={!!passwordError} required generate={generatePassphrase} />
                {/snippet}
                {#snippet below()}
                  <PasswordChecklist id="{base}-password-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} reason={passwordError} filled={!!password} {password} bind:weakOk />
                {/snippet}
              </Field>
            </Disclosure>
            {#if failure}<ToolStatus tone="error">{failure}</ToolStatus>{/if}
          {:else}
            {#if batch}
              <PictureThumbs {dict} pictures={results.map((result) => result.source)} done={results.map((result) => result.source)} />
              <p class="hint">{t(dict, 'tools.picture.inDownloads')}</p>
            {:else if results[0]}
              <PictureCompare {dict} {prefix} result={results[0]} bind:seen />
            {/if}
            {#if leftOut}<ToolStatus tone="warn">{leftOut}</ToolStatus>{/if}
            <div class="two-step">
              <button type="button" class={saved ? 'btn-secondary btn-block two-step__done' : 'btn btn-block'} bind:this={downloadButton} onclick={save}>
                <MorphIcon done={saved && !batch} name="download" />{#key saved}<span class:swap-in={saved && !batch}>{batch ? t(dict, 'tools.picture.downloadAgain') : t(dict, saved ? `${prefix}.downloaded` : `${prefix}.download`)}</span>{/key}
              </button>
              <div class="two-step__secret">
                <code class:two-step__hidden={!passwordShown} aria-hidden={!passwordShown}>{passwordShown ? password : DOTS}</code>
                <button type="button" class="btn-ghost btn-sm btn-icon" aria-label={t(dict, 'common.showPassword')} title={t(dict, passwordRevealed ? 'common.hidePassword' : 'common.showPassword')} aria-pressed={passwordRevealed} use:peek={{ onpeek: (on) => { looking = on; } }} onclick={() => { passwordRevealed = !passwordRevealed; }}><Icon name={passwordRevealed ? 'eye-off' : 'eye'} /></button>
              </div>
              <button type="button" class={saved && !copied ? 'btn btn-block' : 'btn-secondary btn-block'} class:two-step__done={copied} bind:this={copyButton} onclick={copyPassword}>
                <MorphIcon done={copied} name="key" />{#key copied}<span class:swap-in={copied}>{t(dict, copied ? 'common.send.step2Done' : 'common.send.step2')}</span>{/key}
              </button>
              <p class="hint two-step__note" role="status">{note}</p>
            </div>
            <div class="cover-chat__foot">
              <button type="button" class="btn-ghost btn-sm" onclick={seeItComeBack}><Icon name="undo-2" />{t(dict, 'tools.picture.seeBack')}</button>
              <button type="button" class="btn-ghost btn-sm" onclick={hideAnother}><Icon name="plus" />{t(dict, 'tools.picture.again')}</button>
            </div>
          {/if}
        {/snippet}
      </Steps>
    {:else if opened}
      <div class="grid gap-1">
        <h2 class="wizard__title" tabindex="-1" bind:this={openedTitle}><span class="wizard__seal"><LockIcon locked={shut} size={20} /></span>{t(dict, 'tools.picture.opened')}</h2>
        {#if given[0]}<p class="wizard__sub">{given[0].file.name}</p>{/if}
      </div>
      <ToolResult {dict} id="{base}-out" label={t(dict, 'tools.picture.message')} text={opened}>
        {#snippet output()}
          <output id="{base}-out" class="output output--prose cover-chat-opened" aria-labelledby="{base}-out-label"><Settle from={openedFrom} to={opened} run reverse>{opened}</Settle></output>
        {/snippet}
      </ToolResult>
      <div class="cover-chat__foot">
        <button type="button" class="btn-ghost btn-sm" onclick={revealAnother}><Icon name="plus" />{t(dict, 'tools.picture.openAnother')}</button>
      </div>
    {:else}
      <form class="stack" novalidate onsubmit={(event) => { event.preventDefault(); void reveal(); }}>
        <PicturePick {dict} id="{base}-given" label={t(dict, `${prefix}.sourceImage`)} note={t(dict, `${prefix}.fileHint`)} error={givenError} pictures={given} reading={givenReading} disabled={busy} onfiles={give} />
        <Field id="{base}-open-password" label={t(dict, 'tools.picture.password')} hint={t(dict, 'tools.picture.passwordHint')} error={openPasswordError} required>
          {#snippet children(control)}
            <PassphraseField {dict} mode="enter" id={control.id} bind:value={openPassword} describedby={control['aria-describedby']} invalid={!!openPasswordError} required disabled={busy} autocomplete="current-password" />
          {/snippet}
        </Field>
        <Button type="submit" block {busy}>{t(dict, 'tools.picture.reveal')}</Button>
      </form>
    {/if}
    <span class="sr-only" role="status">{busy ? t(dict, 'common.working') : ''}</span>
  </Tabs>
</div>
