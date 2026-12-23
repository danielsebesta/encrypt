<script lang="ts">
  import { pixelReveal, refuse } from '../../lib/motion';
  import Disclosure from '../ui/Disclosure.svelte';
  import Button from '../ui/Button.svelte';
  import Field from '../ui/Field.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { encrypt, decrypt as decryptMsg } from '../../lib/aesGcm';
  import { checkRoomPassword, passwordLongEnough } from '../../lib/chatRoomSettings';
  import { generatePassphrase } from '../../lib/passphrase';
  import { t } from '../../lib/t';
  import Icon from '../Icon.svelte';
  import { dropFiles } from './dropFiles';
  import PassphraseField from '../PassphraseField.svelte';
  import CopyButton from '../CopyButton.svelte';
  import Steps from '../ui/Steps.svelte';
  import { onMount } from 'svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import ToolResult from './ToolResult.svelte';
  import ToolStatus from './ToolStatus.svelte';

  export let dict: Record<string, string>;

  let imageFiles: File[] = [];
  let imageUrl: string | null = null;
  let message = '';
  let step = 0;
  let detailsOpen = false;

  onMount(() => {
    if (!password) password = generatePassphrase();
  });

  function checkStep(id: string): boolean {
    attempted = true;
    if (id === 'picture') {
      attempted = !imageFiles.length;
      return imageFiles.length > 0;
    }
    const passwordOk = !!password && (weakOk || passwordLongEnough(password));
    if (!passwordOk) detailsOpen = true;
    return !!message && passwordOk;
  }

  function again() {
    setMode('decode');
    setMode('encode');
    message = '';
    weakOk = false;
  }

  let password = '';
  let canvas: HTMLCanvasElement;
  let fileInput: HTMLInputElement;
  let status = '';
  let statusTone: 'info' | 'ok' | 'warn' | 'error' = 'info';
  let attempted = false;
  let panelEl: HTMLElement;
  let mode: 'encode' | 'decode' = 'encode';
  let decodedMessage = '';
  let encodedImageUrl: string | null = null;
  let processing = false;
  const MAX_BYTES = 10 * 1024 * 1024;
  const MAGIC = 'ECMD';

  let weakOk = false;
  $: passwordChecks = checkRoomPassword(password, '');
  $: passwordRules = [
    { ok: passwordChecks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: passwordChecks.variety, label: t(dict, 'common.passwordRuleVariety'), recommended: true },
    { ok: passwordChecks.strength, label: t(dict, 'common.passwordRuleStrength'), recommended: true },
  ];
  $: multiEncode = mode === 'encode' && imageFiles.length > 1;
  $: passwordError = attempted && !password ? t(dict, 'common.fieldRequired') : attempted && mode === 'encode' && !weakOk && !passwordLongEnough(password) ? t(dict, 'common.passwordTooShort') : '';
  $: messageError = attempted && !message ? t(dict, 'common.fieldRequired') : '';
  $: imageError = attempted && !imageFiles.length ? t(dict, 'common.fieldRequired') : '';

  function say(text: string, tone: 'info' | 'ok' | 'warn' | 'error' = 'info') {
    status = text;
    statusTone = tone;
  }

  function revokePreview() {
    if (imageUrl?.startsWith('blob:')) URL.revokeObjectURL(imageUrl);
  }

  function setMode(next: 'encode' | 'decode') {
    if (mode === next) return;
    mode = next;
    revokePreview();
    imageFiles = [];
    imageUrl = null;
    encodedImageUrl = null;
    decodedMessage = '';
    status = '';
    attempted = false;
    step = 0;
    password = next === 'encode' ? generatePassphrase() : '';
    if (fileInput) fileInput.value = '';
  }

  function handleImageFile(e: Event) {
    const target = e.target as HTMLInputElement;
    const picked = target.files ? Array.from(target.files) : [];
    revokePreview();
    imageFiles = [];
    imageUrl = null;
    encodedImageUrl = null;
    decodedMessage = '';
    if (!picked.length) return;

    if (mode === 'decode') {
      const file = picked[0];
      if (file.size > MAX_BYTES) {
        say(t(dict, 'tools.steganography.imageTooLarge'), 'error');
        return;
      }
      imageFiles = [file];
      imageUrl = URL.createObjectURL(file);
      say(t(dict, 'tools.steganography.imageLoaded'));
      return;
    }

    const ok: File[] = [];
    let skipped = 0;
    for (const file of picked) {
      if (file.size > MAX_BYTES) skipped++;
      else ok.push(file);
    }
    if (!ok.length) {
      say(t(dict, 'tools.steganography.imageTooLarge'), 'error');
      return;
    }
    imageFiles = ok;
    imageUrl = URL.createObjectURL(ok[0]);
    const loaded = ok.length === 1
      ? t(dict, 'tools.steganography.imageLoaded')
      : t(dict, 'tools.steganography.batchSelected').replace('{count}', String(ok.length));
    attempted = false;
    step = 1;
    if (skipped) say(`${loaded} ${t(dict, 'tools.steganography.imageTooLarge')}`, 'warn');
    else say(ok.length > 1 ? loaded : '');
  }

  function loadImageFromFile(file: File): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('load'));
      };
      img.src = url;
    });
  }

  async function encodeIntoDataUrl(img: HTMLImageElement): Promise<string> {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('ctx');
    canvas.width = img.width;
    canvas.height = img.height;
    ctx.drawImage(img, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    const msgBytes = await encrypt(message, password, Math.floor(data.length * 0.75 / 8) - 8);
    const magicBytes = new TextEncoder().encode(MAGIC);
    const length = msgBytes.length;
    const totalRequiredBits = (magicBytes.length + 4 + msgBytes.length) * 8;
    if (totalRequiredBits > data.length * 0.75) throw new Error('tooLong');
    const fullData = new Uint8Array(magicBytes.length + 4 + msgBytes.length);
    fullData.set(magicBytes, 0);
    fullData[4] = (length >> 24) & 0xff;
    fullData[5] = (length >> 16) & 0xff;
    fullData[6] = (length >> 8) & 0xff;
    fullData[7] = length & 0xff;
    fullData.set(msgBytes, 8);
    let bitIdx = 0;
    for (let i = 0; i < fullData.length; i++) {
      for (let bit = 7; bit >= 0; bit--) {
        const pixelIdx = Math.floor(bitIdx / 3);
        const channelIdx = bitIdx % 3;
        const byteIdx = pixelIdx * 4 + channelIdx;
        const bitVal = (fullData[i] >> bit) & 1;
        data[byteIdx] = (data[byteIdx] & 0xfe) | bitVal;
        data[pixelIdx * 4 + 3] = 255;
        bitIdx++;
      }
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas.toDataURL('image/png');
  }

  function downloadDataUrl(dataUrl: string, filename: string) {
    const link = document.createElement('a');
    link.download = filename;
    link.href = dataUrl;
    link.click();
  }

  function outName(file: File, index: number): string {
    const base = file.name.replace(/\.[^.]+$/, '') || 'secret-image';
    return imageFiles.length > 1 ? `${base}-secret-${index + 1}.png` : `${base}-secret.png`;
  }

  async function encode() {
    attempted = true;
    if (!canvas || !imageFiles.length || !message || !password || (!weakOk && !passwordLongEnough(password))) {
      void focusFirstInvalid(panelEl);
      return;
    }
    processing = true;
    encodedImageUrl = null;
    const total = imageFiles.length;
    let ok = 0;
    let failed = 0;
    for (let i = 0; i < total; i++) {
      say(t(dict, 'tools.steganography.batchProgress')
        .replace('{current}', String(i + 1))
        .replace('{total}', String(total)));
      try {
        const img = await loadImageFromFile(imageFiles[i]);
        const dataUrl = await encodeIntoDataUrl(img);
        if (total > 1) downloadDataUrl(dataUrl, outName(imageFiles[i], i));
        ok++;
        if (total === 1) encodedImageUrl = dataUrl;
        else if (i === total - 1) encodedImageUrl = dataUrl;
      } catch (e) {
        failed++;
        if (total === 1) {
          say((e as Error)?.message === 'tooLong'
            ? t(dict, 'tools.steganography.messageTooLong')
            : t(dict, 'tools.steganography.encryptionFailed'), 'error');
          processing = false;
          return;
        }
      }
      if (total > 1) await new Promise((r) => setTimeout(r, 120));
    }
    if (ok) step = 2;
    if (failed === 0) {
      if (total === 1) say('');
      else say(t(dict, 'tools.steganography.batchDone')
        .replace('{ok}', String(ok))
        .replace('{total}', String(total)), 'ok');
    } else {
      say(t(dict, 'tools.steganography.batchPartial')
        .replace('{ok}', String(ok))
        .replace('{total}', String(total))
        .replace('{failed}', String(failed)), 'warn');
    }
    processing = false;
  }

  function downloadEncoded() {
    if (!encodedImageUrl) return;
    const name = imageFiles[0] ? outName(imageFiles[0], 0) : 'secret-image.png';
    downloadDataUrl(encodedImageUrl, name);
  }

  function decode() {
    attempted = true;
    if (!canvas || !imageUrl || !password) {
      void focusFirstInvalid(panelEl);
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    decodedMessage = '';
    processing = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      try {
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imageData.data;
        let bitIdx = 0;
        function readBits(count: number): Uint8Array {
          const bytes = new Uint8Array(Math.ceil(count / 8));
          for (let i = 0; i < count; i++) {
            const pixelIdx = Math.floor(bitIdx / 3);
            const channelIdx = bitIdx % 3;
            const byteIdx = pixelIdx * 4 + channelIdx;
            const bitVal = data[byteIdx] & 1;
            const bytePos = Math.floor(i / 8);
            const bitPos = 7 - (i % 8);
            bytes[bytePos] |= (bitVal << bitPos);
            bitIdx++;
          }
          return bytes;
        }
        const extractedMagic = new TextDecoder().decode(readBits(32));
        if (extractedMagic !== MAGIC) {
          say(t(dict, 'tools.steganography.noHiddenMessage'), 'error');
          return;
        }
        const lengthBytes = readBits(32);
        const lengthHeader = (lengthBytes[0] << 24) | (lengthBytes[1] << 16) | (lengthBytes[2] << 8) | lengthBytes[3];
        if (lengthHeader <= 0 || lengthHeader > (data.length / 8)) {
          say(t(dict, 'tools.steganography.corrupted'), 'error');
          return;
        }
        const msgBytes = readBits(lengthHeader * 8);
        say(t(dict, 'tools.steganography.decryptingMessage'));
        decodedMessage = await decryptMsg(msgBytes, password);
        say(t(dict, 'tools.steganography.decryptSuccess'), 'ok');
      } catch (e) {
        say(t(dict, 'tools.steganography.decryptFailed'), 'error');
        refuse(panelEl.querySelector('form input[type=password]'));
        decodedMessage = '';
      } finally {
        processing = false;
      }
    };
    img.onerror = () => {
      say(t(dict, 'tools.steganography.decryptFailed'), 'error');
      processing = false;
    };
    img.src = imageUrl;
  }
</script>
<div class="stack" bind:this={panelEl}>
  <Tabs items={[{ id: 'encode', label: t(dict, 'tools.steganography.encode') }, { id: 'decode', label: t(dict, 'tools.steganography.decode') }]} value={mode} label={t(dict, 'tools.steganography.h1')} idBase="stego" panelClass="stack" onchange={setMode}>
    {#if mode === 'encode'}
      <Steps
        {dict}
        bind:step
        result
        busy={processing}
        steps={[
          { id: 'picture', title: t(dict, 'tools.steganography.step.1.title'), sub: t(dict, 'tools.steganography.step.1.sub') },
          { id: 'secret', title: t(dict, 'tools.steganography.step.2.title'), sub: t(dict, 'tools.steganography.step.2.sub') },
          { id: 'done', title: t(dict, 'tools.steganography.step.3.title'), sub: t(dict, 'tools.steganography.step.3.sub') },
        ]}
        finishLabel={t(dict, 'tools.steganography.injectPixels')}
        check={checkStep}
        onfinish={encode}
      >
        {#snippet children(id)}
          {#if id === 'picture'}
      <Field label={t(dict, 'tools.steganography.sourceImage')} error={imageError} hideLabel required>
        {#snippet children(control)}
          <div class="dropzone aspect-video" use:dropFiles class:dropzone--active={!!imageUrl}>
            {#if imageUrl}
              <img src={imageUrl} alt={t(dict, 'tools.steganography.previewAlt')} />
            {:else}
              <Icon name="image" size={20} />
              <span class="dropzone__title">{t(dict, 'common.dropOrChoose')}</span>
              <span>{t(dict, 'tools.steganography.batchHint')}</span>
            {/if}
            <input {...control} bind:this={fileInput} type="file" accept="image/*" multiple on:change={handleImageFile} class="sr-only" />
            <label class="absolute inset-0 cursor-pointer" for={control.id} aria-hidden="true"></label>
          </div>
        {/snippet}
      </Field>
          {:else if id === 'secret'}
        <Field label={t(dict, 'tools.steganography.secretMessage')} error={messageError} hideLabel required>
          {#snippet children(control)}
            <textarea {...control} bind:value={message} placeholder={t(dict, 'tools.steganography.messagePlaceholder')} class="input" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
          {/snippet}
        </Field>
        <Disclosure title={t(dict, 'tools.steganography.securityPassword')} bind:open={detailsOpen}>
          <Field label={t(dict, 'tools.steganography.securityPassword')} error={passwordError} hideLabel required>
            {#snippet children(control)}
              <PassphraseField {dict} id={control.id} bind:value={password} placeholder={t(dict, 'tools.steganography.encPasswordPlaceholder')} describedby={[control['aria-describedby'], 'stego-password-rules'].filter(Boolean).join(' ')} invalid={!!passwordError} required generate={generatePassphrase} />
            {/snippet}
            {#snippet below()}
              <PasswordChecklist id="stego-password-rules" label={t(dict, 'common.passwordRules')} rules={passwordRules} {dict} invalid={!!passwordError} filled={!!password} {password} bind:weakOk />
            {/snippet}
          </Field>
        </Disclosure>
          {:else}
            {#if encodedImageUrl && !multiEncode}
              <img class="wizard__picture" use:pixelReveal src={encodedImageUrl} alt={t(dict, 'tools.steganography.encodedResultAlt')} />
              <Button block icon="download" onclick={downloadEncoded}>{t(dict, 'tools.steganography.downloadEncrypted')}</Button>
            {/if}
            <CopyButton text={password} label={t(dict, 'tools.steganography.copyPassword')} copiedLabel={t(dict, 'common.copied')} variant="secondary" block />
            <button type="button" class="btn-ghost btn-sm flush-start justify-self-start" on:click={again}><Icon name="plus" />{t(dict, 'tools.steganography.again')}</button>
          {/if}
        {/snippet}
      </Steps>
    {:else}
      <form class="stack" novalidate on:submit|preventDefault={decode}>
      <Field label={t(dict, 'tools.steganography.sourceImage')} error={imageError} required>
        {#snippet children(control)}
          <div class="dropzone aspect-video" use:dropFiles class:dropzone--active={!!imageUrl}>
            {#if imageUrl}
              <img src={imageUrl} alt={t(dict, 'tools.steganography.previewAlt')} />
            {:else}
              <Icon name="image" size={20} />
              <span class="dropzone__title">{t(dict, 'common.dropOrChoose')}</span>
              <span>{t(dict, 'tools.steganography.pngRecommended')}</span>
            {/if}
            <input {...control} bind:this={fileInput} type="file" accept="image/*" on:change={handleImageFile} class="sr-only" />
            <label class="absolute inset-0 cursor-pointer" for={control.id} aria-hidden="true"></label>
          </div>
        {/snippet}
      </Field>
        <Field label={t(dict, 'tools.steganography.securityPassword')} error={passwordError} required>
          {#snippet children(control)}
            <input {...control} type="password" bind:value={password} placeholder={t(dict, 'tools.steganography.decPasswordPlaceholder')} class="input" autocomplete="current-password" spellcheck="false" autocapitalize="off" data-lpignore="true" data-1p-ignore />
          {/snippet}
        </Field>
        <Button type="submit" block busy={processing}>{t(dict, 'tools.steganography.scanPixels')}</Button>
        {#if decodedMessage}
          <ToolResult {dict} id="stego-out" label={t(dict, 'tools.steganography.foundMessage')} text={decodedMessage} prose class="min-h-32" />
        {/if}
      </form>
    {/if}
    {#if status}
      <ToolStatus tone={processing ? 'busy' : statusTone}>{status}</ToolStatus>
    {/if}
  </Tabs>
  <canvas bind:this={canvas} class="hidden"></canvas>
</div>
