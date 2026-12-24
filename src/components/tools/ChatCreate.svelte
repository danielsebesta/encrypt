<script lang="ts">
  import { glide } from '../ui/glide';
  import Disclosure from '../ui/Disclosure.svelte';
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
  import { newAlias, saveAlias, saveNickname } from '../../lib/alias';
  import { copyText } from '../../lib/clipboard';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import { handOffPassword } from '../../lib/roomVault';
  import { inviteText } from '../../lib/inviteText';
  import Field from '../ui/Field.svelte';
  import { roving } from '../ui/roving';

  export let locale = 'en';
  export let dict: Record<string, string>;

  const KEEPS = ['local', 'ttl'] as const;
  type Keep = (typeof KEEPS)[number];

  let setupOpen = false;
  let setupStep = 0;
  let alias = newAlias();
  let nick = '';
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
    saveNickname(roomId, nick || null);
    await copyText(inviteText(dict, 'chat', withRoomKey(`${location.origin}/chat/${roomId}`, password.trim())));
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
    handOffPassword('chat', roomId, typedPassword);
    sessionStorage.setItem('chat-room-config', JSON.stringify({ room: roomId, created: true, mode, authMode: 'password', createdAt: Date.now(), v: 3, weakOk: !strong }));
    window.location.href = `${window.location.origin}/chat/${roomId}`;
  }
</script>

<div class="stack text-left">
  <form class="quick-start" method="dialog" on:submit|preventDefault={startChat}>
    <button class="btn btn-block" type="submit"><Icon name="message-circle" />{t(dict, 'chat.createRoom')}</button>
    <button class="btn-ghost btn-sm" type="button" on:click={() => { setupStep = 0; setupOpen = true; }}>{t(dict, 'common.setup.link')}</button>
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
              <PasswordChecklist id="chat-pass-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} invalid={!!passwordError} filled={!!password.trim()} {password} bind:weakOk room />
            {/snippet}
          </Field>
      {:else if id === 'keep'}
        <div class="choice-chips choice-chips--wide" role="radiogroup" aria-label={t(dict, 'chat.retention')} use:roving use:glide>
          {#each KEEPS as option (option)}
            <button type="button" class="chip" role="radio" aria-checked={keep === option} on:click={() => (keep = option)}>{t(dict, option === 'local' ? 'chat.setup.keep.local' : 'chat.modeTtlTitle')}</button>
          {/each}
        </div>
        {#if keep === 'ttl'}
          <div class="choice-chips" role="radiogroup" aria-label={t(dict, 'chat.modeTtlTitle')} use:roving use:glide>
            {#each RETENTION_CHOICES as seconds, i (seconds)}
              <button type="button" class="chip" role="radio" aria-checked={retentionIndex === i} on:click={() => (retentionIndex = i)}>{formatDuration(seconds, locale, 'short')}</button>
            {/each}
          </div>
        {/if}
        <Disclosure title={t(dict, 'chat.setup.keep.diff')} bodyClass="hint">
          <p>{t(dict, 'chat.modeLiveHint')}</p>
          <p>{t(dict, 'chat.modeTtlHint')}</p>
        </Disclosure>
      {:else}
        <AliasPicker {dict} bind:alias bind:nick />
      {/if}
    {/snippet}
  </Steps>
</Modal>
