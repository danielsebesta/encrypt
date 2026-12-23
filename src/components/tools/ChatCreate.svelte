<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../lib/t';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import { RETENTION_CHOICES, checkRoomPassword, roomPasswordOk, formatDuration, type ChatMode } from '../../lib/chatRoomSettings';
  import { genRoomPassphrase } from '../../lib/roomPassphrase';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import Icon from '../Icon.svelte';
  import MyRooms from './MyRooms.svelte';
  import Modal from '../Modal.svelte';
  import Steps from '../ui/Steps.svelte';
  import AliasPicker from '../share/AliasPicker.svelte';
  import { newAlias, saveAlias } from '../../lib/alias';
  import { copyText } from '../../lib/clipboard';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import Field from '../ui/Field.svelte';
  import { roving } from '../ui/roving';

  export let locale = 'en';
  export let dict: Record<string, string>;

  type Keep = 'local' | 'ttl';

  let setupOpen = false;
  let setupStep = 0;
  let alias = newAlias();
  let keep: Keep = 'local';
  let customRoomId = '';
  let password = '';
  let retentionIndex = RETENTION_CHOICES.indexOf(3600);
  let roomAttempted = false;
  let passwordAttempted = false;
  let weakOk = false;

  const DIACRITICS: Record<string, string> = {
    'á':'a','à':'a','â':'a','ä':'a','ã':'a','å':'a','ą':'a',
    'č':'c','ć':'c','ç':'c',
    'ď':'d','đ':'d',
    'é':'e','è':'e','ê':'e','ë':'e','ě':'e','ę':'e',
    'í':'i','ì':'i','î':'i','ï':'i',
    'ľ':'l','ĺ':'l','ł':'l',
    'ň':'n','ń':'n','ñ':'n',
    'ó':'o','ò':'o','ô':'o','ö':'o','õ':'o','ø':'o',
    'ř':'r','ŕ':'r',
    'š':'s','ś':'s','ß':'ss',
    'ť':'t','ţ':'t',
    'ú':'u','ù':'u','û':'u','ü':'u','ů':'u',
    'ý':'y','ÿ':'y',
    'ž':'z','ź':'z','ż':'z',
  };

  function stripDiacritics(s: string): string {
    return s.split('').map(c => DIACRITICS[c] || c).join('');
  }

  function sanitizeRoomId(input: string, final = false): string {
    let s = stripDiacritics(input.toLowerCase())
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-+/g, '-')
      .slice(0, 48);
    if (final) s = s.replace(/^-|-$/g, '');
    return s;
  }

  function handleRoomIdInput() {
    customRoomId = sanitizeRoomId(customRoomId);
  }


  onMount(() => {
    const requested = new URLSearchParams(location.search).get('room');
    if (!password) password = genRoomPassphrase();
    if (requested) {
      customRoomId = sanitizeRoomId(requested, true);
      setupOpen = true;
    } else if (!customRoomId) customRoomId = suggestRoomName();
  });

  $: roomId = sanitizeRoomId(customRoomId.trim(), true);
  $: checks = checkRoomPassword(password, roomId);
  $: rules = [
    { ok: checks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: checks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: checks.strength, label: t(dict, 'common.passwordRuleStrength') },
    { ok: checks.distinct, label: t(dict, 'common.passwordRuleDistinct') },
  ];
  $: roomError = roomAttempted && !roomId ? t(dict, 'chat.roomNameRequired') : '';
  $: passwordError = passwordAttempted && !roomPasswordOk(password, roomId) && !(weakOk && password.trim())
    ? t(dict, checks.length ? 'common.passwordWeak' : 'common.passwordTooShort')
    : '';
  $: retentionSeconds = RETENTION_CHOICES[retentionIndex];

  function accessOk(): boolean {
    roomAttempted = true;
    passwordAttempted = true;
    return !!roomId && (roomPasswordOk(password, roomId) || !!(weakOk && password.trim()));
  }

  async function createAndCopy() {
    saveAlias(roomId, alias);
    await copyText(withRoomKey(`${location.origin}/chat/${roomId}`, password.trim()));
    startChat();
  }

  function startChat() {
    if (!accessOk()) {
      setupStep = 0;
      setupOpen = true;
      return;
    }
    const strong = roomPasswordOk(password, roomId);
    if (!strong && !(weakOk && password.trim())) return;
    const typedPassword = password.trim();
    const mode: ChatMode = keep === 'ttl' ? `ttl-${retentionSeconds}` : 'live';
    sessionStorage.setItem('chat-password', typedPassword);
    sessionStorage.setItem('chat-room-config', JSON.stringify({ mode, authMode: 'password', createdAt: Date.now(), v: 3, weakOk: !strong }));
    sessionStorage.setItem('chat-share-password', typedPassword);
    window.location.href = `${window.location.origin}/chat/${roomId}`;
  }
</script>

<div class="stack text-left">
  <form class="quick-start" method="dialog" on:submit|preventDefault={startChat}>
    <button class="btn btn-block" type="submit"><Icon name="message-circle" />{t(dict, 'chat.createRoom')}</button>
    <button class="btn-ghost btn-sm" type="button" on:click={() => { setupStep = 0; setupOpen = true; }}>{t(dict, 'common.setup.open')}</button>
  </form>
  <MyRooms {dict} {locale} kind="chat" />
</div>

<Modal bind:open={setupOpen} {dict} title={t(dict, 'common.setup.open')} initialFocus=".wizard__next">
  <Steps
    {dict}
    level={3}
    bind:step={setupStep}
    steps={[
      { id: 'access', title: t(dict, 'common.setup.access.title'), sub: t(dict, 'common.setup.access.sub'), ready: true },
      { id: 'keep', title: t(dict, 'chat.setup.keep.title'), sub: t(dict, 'chat.setup.keep.sub'), ready: true },
      { id: 'you', title: t(dict, 'common.setup.you.title'), sub: t(dict, 'common.setup.you.sub'), ready: true },
    ]}
    finishLabel={t(dict, 'common.setup.create')}
    check={(id) => id !== 'access' || accessOk()}
    onfinish={createAndCopy}
  >
    {#snippet children(id)}
      {#if id === 'access'}
          <Field id="chat-room" label={t(dict, 'chat.customRoomId')} error={roomError} required>
            {#snippet children(control)}
              <input
                {...control}
                class="input"
                type="text"
                bind:value={customRoomId}
                on:input={handleRoomIdInput}
                placeholder={t(dict, 'chat.customRoomIdPlaceholder')}
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                data-lpignore="true"
                data-1p-ignore
                data-bwignore="true"
              />
            {/snippet}
          </Field>
          <Field id="chat-pass" label={t(dict, 'chat.password')} error={passwordError} required>
            {#snippet children(control)}
              <PassphraseField {dict} id={control.id} bind:value={password} describedby={[control['aria-describedby'], 'chat-pass-rules'].filter(Boolean).join(' ')} invalid={!!passwordError} required generate={genRoomPassphrase} />
            {/snippet}
            {#snippet below()}
              <PasswordChecklist id="chat-pass-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} invalid={!!passwordError} filled={!!password.trim()} bind:weakOk room />
            {/snippet}
          </Field>
      {:else if id === 'keep'}
          <fieldset class="field">
            <legend class="sr-only">{t(dict, 'chat.retention')}</legend>
            <div class="choice-list">
              <label class="choice" class:choice--active={keep === 'local'}>
                <input type="radio" name="chat-keep" value="local" bind:group={keep} />
                <span>
                  <span class="choice__title">{t(dict, 'chat.modeLiveTitle')}</span>
                  <span class="choice__hint">{t(dict, 'chat.modeLiveHint')}</span>
                </span>
              </label>
              <div class="choice flex-col" class:choice--active={keep === 'ttl'}>
                <label class="flex w-full cursor-pointer items-start gap-3">
                  <input type="radio" name="chat-keep" value="ttl" bind:group={keep} />
                  <span class="min-w-0 flex-1">
                    <span id="chat-ttl-title" class="choice__title">{t(dict, 'chat.modeTtlTitle')}</span>
                    <span class="choice__hint">{t(dict, 'chat.modeTtlHint')}</span>
                  </span>
                </label>
                {#if keep === 'ttl'}
                  <div class="ml-7 flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby="chat-ttl-title" use:roving>
                    {#each RETENTION_CHOICES as seconds, i (seconds)}
                      <button
                        type="button"
                        class="chip aria-checked:border-accent aria-checked:bg-accent aria-checked:text-on-accent"
                        role="radio"
                        aria-checked={retentionIndex === i}
                        on:click={() => (retentionIndex = i)}
                        on:focus={() => (retentionIndex = i)}
                      >{formatDuration(seconds, locale, 'short')}</button>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          </fieldset>
      {:else}
        <AliasPicker {dict} bind:alias />
      {/if}
    {/snippet}
  </Steps>
</Modal>
