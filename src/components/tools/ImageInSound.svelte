<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { prefersReducedMotion } from '../../lib/appPrefs';
  import { focusFirstInvalid } from '../../lib/focusInvalid';
  import { pixelReveal } from '../../lib/motion';
  import { fitBox, fullLevel, ink, openWav, pictureBox, readPicture, soundColumns, soundPicture, wavBlob, FRAME, RATE, SIDE, type Box, type Found, type Sound } from '../../lib/soundPicture';
  import { t } from '../../lib/t';
  import { formatBytes } from '../../lib/transferProgress';
  import Icon from '../Icon.svelte';
  import type { IconName } from '../../lib/iconManifest';
  import Button from '../ui/Button.svelte';
  import Disclosure from '../ui/Disclosure.svelte';
  import Field from '../ui/Field.svelte';
  import Tabs from '../ui/Tabs.svelte';
  import { dropFiles } from './dropFiles';
  import { loadMusic } from './soundMusic';
  import SoundPlayer from './SoundPlayer.svelte';
  import ToolStatus from './ToolStatus.svelte';

  let { dict }: { dict: Record<string, string> } = $props();

  type Mode = 'encode' | 'decode';

  const SWEEP_MS = 280;
  const BREATH_MS = 12;
  const LOWEST = 0.1;

  let mode = $state<Mode>('encode');
  let over = $state(false);
  let root = $state<HTMLElement>();

  let photo = $state<{ src: string; box: Box } | null>(null);
  let making = $state(false);
  let done = $state(0);
  let strength = $state(0.8);
  let soundUrl = $state('');
  let wav: Blob | null = null;
  let soundSize = $state(0);
  let pictureError = $state('');
  let stuck = $state<Mode | null>(null);
  const madeTones = new Uint8Array(SIDE * SIDE);
  let madePlayer = $state<SoundPlayer>();
  let picture: ReturnType<typeof soundPicture> | null = null;
  let grey: Uint8Array | null = null;
  let mixed = -1;
  let mixTimer: ReturnType<typeof setTimeout> | undefined;
  let makeRun = 0;

  let reading = $state(false);
  let found = $state<{ kind: Found['kind']; image: string; url: string; seconds: number; span: number } | null>(null);
  let soundError = $state('');
  let foundTones = $state.raw(new Uint8Array(SIDE * SIDE));
  let foundPlayer = $state<SoundPlayer>();
  let soundFile: File | null = null;
  let readRun = 0;
  let soundOpen = $state(false);

  const rows = $derived.by(() => {
    const height = Math.min(SIDE, Math.max(SIDE / 2, photo?.box.height ?? SIDE));
    return { top: Math.floor((SIDE - height) / 2), height };
  });

  const nextFrame = () => new Promise<void>((go) => {
    const timer = setTimeout(go, 50);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      go();
    });
  });

  /** Lets the page draw and answer whenever the work has held it for long enough. */
  function breather() {
    let since = performance.now();
    return async () => {
      if (performance.now() - since < BREATH_MS) return;
      await nextFrame();
      since = performance.now();
    };
  }

  const free = (url: string | undefined) => { if (url) URL.revokeObjectURL(url); };

  async function toTitle(id: string) {
    await tick();
    const active = document.activeElement;
    if (!active || active === document.body) document.getElementById(id)?.focus({ preventScroll: true });
  }

  async function loadPhoto(file: File): Promise<{ src: string; box: Box; grey: Uint8Array }> {
    const src = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = src;
      await img.decode();
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('No size');
      const box = fitBox(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIDE;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const values = (paper: string) => {
        context.fillStyle = 'black';
        context.fillRect(0, 0, SIDE, SIDE);
        context.fillStyle = paper;
        context.fillRect(box.x, box.y, box.width, box.height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(img, box.x, box.y, box.width, box.height);
        const { data } = context.getImageData(0, 0, SIDE, SIDE);
        return Uint8Array.from({ length: SIDE * SIDE }, (_, i) => Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]));
      };
      const light = (list: Uint8Array) => list.some((value) => value > 24);
      let result = values('black');
      // Dark ink on a see-through background would be silence, so it gets paper under it.
      if (!light(result)) result = values('white');
      if (!light(result)) throw new RangeError('Black');
      return { src, box, grey: result };
    } catch (e) {
      free(src);
      throw e;
    }
  }

  function inkColumn(x: number, out: Float32Array, full: number) {
    if (!picture) return;
    picture.hear(x, strength, out);
    for (let y = 0; y < SIDE; y++) madeTones[y * SIDE + x] = ink(out[y], full);
  }

  async function hide(file: File) {
    const run = ++makeRun;
    pictureError = '';
    let next;
    try {
      next = await loadPhoto(file);
    } catch (e) {
      if (run !== makeRun) return;
      pictureError = t(dict, e instanceof RangeError ? 'tools.imageInSound.tooDark' : 'tools.imageInSound.pictureUnreadable');
      void focusFirstInvalid(root);
      return;
    }
    if (run !== makeRun) return free(next.src);
    madePlayer?.pause();
    free(photo?.src);
    free(soundUrl);
    clearTimeout(mixTimer);
    soundUrl = '';
    photo = { src: next.src, box: next.box };
    grey = next.grey;
    void toTitle('sound-made');
    await make(run);
  }

  async function make(run = ++makeRun) {
    if (!grey) return;
    stuck = null;
    making = true;
    done = 0;
    picture = null;
    try {
      const music = await loadMusic();
      if (run !== makeRun) return;
      picture = soundPicture(grey, music.sound);
      const column = new Float32Array(SIDE);
      const full = picture.full(strength);
      const start = performance.now();
      let held = start;
      for (let x = 0; x < SIDE; x++) {
        const wait = music.column(x);
        if (wait) await wait;
        if (run !== makeRun) return;
        picture.make(x);
        inkColumn(x, column, full);
        const now = performance.now();
        const early = !prefersReducedMotion() && now - start < ((x + 1) / SIDE) * SWEEP_MS;
        if (!early && now - held < BREATH_MS && x < SIDE - 1) continue;
        madePlayer?.draw(done, x + 1);
        done = x + 1;
        await nextFrame();
        held = performance.now();
        if (run !== makeRun) return;
      }
      await music.all;
      if (run !== makeRun) return;
      mix();
    } catch {
      if (run === makeRun) stuck = 'encode';
    } finally {
      if (run === makeRun) making = false;
    }
  }

  function mix() {
    clearTimeout(mixTimer);
    if (!picture) return;
    wav = wavBlob(picture.mix(strength));
    const last = soundUrl;
    mixed = strength;
    soundSize = wav.size;
    soundUrl = URL.createObjectURL(wav);
    if (last) setTimeout(() => free(last), 1000);
  }

  function balance() {
    if (!picture || making) return;
    const column = new Float32Array(SIDE);
    const full = picture.full(strength);
    for (let x = 0; x < SIDE; x++) inkColumn(x, column, full);
    madePlayer?.draw();
    clearTimeout(mixTimer);
    mixTimer = setTimeout(mix, 180);
  }

  function save(href: string, name: string) {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
  }

  function saveSound() {
    if (mixed !== strength) mix();
    save(soundUrl, 'image-in-sound.wav');
  }

  async function toImage(values: Uint8Array): Promise<string> {
    const box = pictureBox(values);
    const canvas = document.createElement('canvas');
    canvas.width = box.width;
    canvas.height = box.height;
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(box.width, box.height);
    for (let y = 0; y < box.height; y++) for (let x = 0; x < box.width; x++) {
      const o = (y * box.width + x) * 4;
      image.data[o] = image.data[o + 1] = image.data[o + 2] = values[(box.y + y) * SIDE + box.x + x];
      image.data[o + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const blob = await new Promise<Blob | null>((go) => canvas.toBlob(go));
    if (!blob) throw new Error('No picture');
    return URL.createObjectURL(blob);
  }

  async function reveal(file: File) {
    const run = ++readRun;
    soundFile = file;
    soundError = '';
    stuck = null;
    let sound: Sound;
    try {
      sound = openWav(await file.arrayBuffer());
    } catch {
      if (run !== readRun) return;
      reading = false;
      soundError = t(dict, 'tools.imageInSound.soundUnreadable');
      void focusFirstInvalid(root);
      return;
    }
    if (run !== readRun) return;
    foundPlayer?.pause();
    reading = true;
    try {
      const music = await loadMusic();
      await music.all;
      const breathe = breather();
      const gone = () => { if (run !== readRun) throw new Error('Replaced'); };
      const result = await readPicture(sound, music.sound, async () => {
        await breathe();
        gone();
      });
      const framed = result.kind !== 'other';
      const columns = soundColumns(sound, framed);
      const heard = new Float32Array(SIDE * SIDE);
      const column = new Float32Array(SIDE);
      for (let x = 0; x < SIDE; x++) {
        columns(x, column);
        for (let y = 0; y < SIDE; y++) heard[y * SIDE + x] = column[y];
        await breathe();
        gone();
      }
      const full = fullLevel(heard) * (result.kind === 'picture' ? 1.4 : 1);
      const tones = Uint8Array.from(heard, (level) => ink(level, full));
      const image = result.kind === 'picture' ? await toImage(result.grey) : '';
      gone();
      free(found?.image);
      free(found?.url);
      foundTones = tones;
      const seconds = sound.length / sound.rate;
      soundOpen = false;
      found = { kind: result.kind, image, url: URL.createObjectURL(file), seconds, span: framed ? Math.min(seconds, (SIDE * FRAME) / RATE) : seconds };
      void toTitle('sound-found');
    } catch {
      if (run === readRun) stuck = 'decode';
    } finally {
      if (run === readRun) reading = false;
    }
  }

  function go(next: Mode) {
    mode = next;
    madePlayer?.pause();
    foundPlayer?.pause();
  }

  /** Whatever lands here goes to the side it belongs to. */
  function take(file: File | undefined | null, from: Mode) {
    if (!file) return;
    const isSound = file.type.startsWith('audio/') || /\.wav$/i.test(file.name);
    const side: Mode = isSound ? 'decode' : file.type.startsWith('image/') ? 'encode' : from;
    if (side !== mode) go(side);
    void (side === 'encode' ? hide(file) : reveal(file));
  }

  function pick(event: Event, from: Mode) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    take(file, from);
  }

  function paste(event: ClipboardEvent) {
    take([...(event.clipboardData?.files ?? [])].find((file) => /^(image|audio)\//.test(file.type)), mode);
  }

  async function turnBack() {
    if (mixed !== strength) mix();
    if (!wav) return;
    go('decode');
    await reveal(new File([wav], 'image-in-sound.wav', { type: 'audio/wav' }));
  }

  onDestroy(() => {
    makeRun++;
    readRun++;
    clearTimeout(mixTimer);
    for (const url of [photo?.src, soundUrl, found?.image, found?.url]) free(url);
  });
</script>

<svelte:window onpaste={paste} />

{#snippet empty(side: Mode, from: IconName, to: IconName, accept: string, error: string)}
  <Field id="sound-{side}" label={t(dict, side === 'encode' ? 'tools.imageInSound.sourceImage' : 'tools.imageInSound.sourceAudio')} {error} hideLabel required>
    {#snippet children(control)}
      <div class="dropzone sound-drop" use:dropFiles={{ page: true, onkind: (kind) => { over = !!kind; } }}>
        <span class="sound-drop__turn" aria-hidden="true">
          <span class="icon-tile"><Icon name={from} size={20} /></span>
          <Icon name="arrow-right" />
          <span class="icon-tile icon-tile--accent"><Icon name={to} size={20} /></span>
        </span>
        {#if side === 'decode' && reading}
          <span class="dropzone__title sound-drop__busy"><span class="spinner" aria-hidden="true"></span>{t(dict, 'tools.imageInSound.reading')}</span>
        {:else if over}
          <span class="dropzone__title">{t(dict, 'common.dropNow')}</span>
        {:else}
          <span class="dropzone__title dropzone__drop">{t(dict, side === 'encode' ? 'common.dropOrChooseImage' : 'common.dropOrChooseAudio')}</span>
          <span class="dropzone__title dropzone__choose">{t(dict, side === 'encode' ? 'common.chooseImage' : 'common.chooseAudio')}</span>
        {/if}
        <span>{t(dict, side === 'encode' ? 'tools.imageInSound.hintImage' : 'tools.imageInSound.hintSound')}</span>
        <input {...control} type="file" {accept} onchange={(event) => pick(event, side)} class="sr-only" />
        <label class="absolute inset-0 cursor-pointer" for={control.id} aria-hidden="true"></label>
      </div>
    {/snippet}
  </Field>
{/snippet}

{#snippet another(side: Mode, accept: string, label: string)}
  <label class="btn-ghost btn-sm tool-foot__pick">
    <input type="file" {accept} class="sr-only" aria-label={label} onchange={(event) => pick(event, side)} />
    <Icon name="plus" />{label}
  </label>
{/snippet}

{#snippet noMusic(again: () => void)}
  <ToolStatus tone="error">{t(dict, 'tools.imageInSound.musicFailed')}</ToolStatus>
  <Button block onclick={again}>{t(dict, 'tools.imageInSound.retry')}</Button>
{/snippet}

<div class="stack" bind:this={root}>
  <Tabs items={[{ id: 'encode', label: t(dict, 'tools.imageInSound.encode') }, { id: 'decode', label: t(dict, 'tools.imageInSound.decode') }]} value={mode} label={t(dict, 'tools.imageInSound.h1')} idBase="sound" panelClass="stack" onchange={go}>
    {#snippet panel(side)}
      {#if side === 'encode'}
        {#if !photo}
          {@render empty('encode', 'image', 'audio-lines', 'image/*', pictureError)}
        {:else}
          <div class="sound-result" use:dropFiles={{ page: true }}>
            <div class="flex flex-col gap-1">
              <h2 class="wizard__title" id="sound-made" tabindex="-1">{t(dict, making || stuck === 'encode' ? 'tools.imageInSound.wait.title' : 'tools.imageInSound.made.title')}</h2>
              <p class="wizard__sub" role="status">{t(dict, making ? 'tools.imageInSound.making' : stuck === 'encode' ? 'tools.imageInSound.wait.sub' : 'tools.imageInSound.made.sub')}</p>
            </div>
            {#key photo}
              <SoundPlayer bind:this={madePlayer} {dict} tones={madeTones} src={soundUrl} seconds={(551 * FRAME) / RATE} span={(SIDE * FRAME) / RATE} {rows} {photo} {done} facts={soundSize ? `WAV ${formatBytes(soundSize)}` : ''} />
            {/key}
            {#if stuck === 'encode'}
              {@render noMusic(() => void make())}
            {:else}
              <div class="sound-mix">
                <div class="sound-mix__ends" aria-hidden="true"><span>{t(dict, 'tools.imageInSound.moreMusic')}</span><span>{t(dict, 'tools.imageInSound.morePicture')}</span></div>
                <input type="range" min={LOWEST} max="1" step="0.05" bind:value={strength} oninput={balance} disabled={making} aria-label={t(dict, 'tools.imageInSound.mix')} aria-valuetext="{t(dict, 'tools.imageInSound.morePicture')} {Math.round(strength * 100)} %" style="--fill: {(strength - LOWEST) / (1 - LOWEST)}" />
              </div>
              <div class="grid gap-2">
                <Button block icon="download" disabled={!soundUrl} onclick={saveSound}>{t(dict, 'tools.imageInSound.downloadWav')}</Button>
                <p class="hint">{t(dict, 'tools.imageInSound.howToSee')}</p>
              </div>
            {/if}
            {#if pictureError}<p class="field-error" role="alert">{pictureError}</p>{/if}
            <div class="tool-foot">
              <Button variant="ghost" size="sm" icon="undo-2" disabled={!soundUrl} onclick={turnBack}>{t(dict, 'tools.imageInSound.turnBack')}</Button>
              {@render another('encode', 'image/*', t(dict, 'tools.imageInSound.anotherImage'))}
            </div>
          </div>
        {/if}
      {:else if !found || reading || stuck === 'decode'}
        {#if stuck === 'decode'}
          {@render noMusic(() => { if (soundFile) void reveal(soundFile); })}
        {:else}
          {@render empty('decode', 'audio-lines', 'image', '.wav,audio/wav', soundError)}
        {/if}
      {:else}
        {@const name = found.kind === 'picture' ? 'found' : found.kind}
        {#snippet player()}
          {#if found}<SoundPlayer bind:this={foundPlayer} {dict} tones={foundTones} src={found.url} seconds={found.seconds} span={found.span} />{/if}
        {/snippet}
        <div class="sound-result" use:dropFiles={{ page: true }}>
          <div class="flex flex-col gap-1">
            <h2 class="wizard__title" id="sound-found" tabindex="-1">{t(dict, `tools.imageInSound.${name}.title`)}</h2>
            <p class="wizard__sub" role="status">{t(dict, `tools.imageInSound.${name}.sub`)}</p>
          </div>
          {#if found.kind === 'picture'}
            {#key found.image}<div class="sound-picture"><img src={found.image} alt={t(dict, 'tools.imageInSound.foundAlt')} use:pixelReveal /></div>{/key}
            <Button block icon="download" onclick={() => { if (found) save(found.image, 'image-from-sound.png'); }}>{t(dict, 'tools.imageInSound.savePicture')}</Button>
            <Disclosure title={t(dict, 'tools.imageInSound.seeSound')} bind:open={soundOpen}>
              {#if soundOpen}{@render player()}{/if}
            </Disclosure>
          {:else}
            {@render player()}
          {/if}
          {#if soundError}<p class="field-error" role="alert">{soundError}</p>{/if}
          <div class="tool-foot">
            <Button variant="ghost" size="sm" icon="image-plus" onclick={() => go('encode')}>{t(dict, 'tools.imageInSound.makeOwn')}</Button>
            {@render another('decode', '.wav,audio/wav', t(dict, 'tools.imageInSound.anotherSound'))}
          </div>
        </div>
      {/if}
    {/snippet}
  </Tabs>
</div>
