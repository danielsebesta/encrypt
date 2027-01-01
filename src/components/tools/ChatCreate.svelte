<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../lib/t';
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import { RETENTION_CHOICES, checkRoomPassword, roomPasswordOk, type ChatMode } from '../../lib/chatRoomSettings';
  import { genRoomPassphrase } from '../../lib/roomPassphrase';
  import { markMade } from '../../lib/madePassword';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import MyRooms from './MyRooms.svelte';
  import RoomSentence from './RoomSentence.svelte';
  import Picks from '../ui/Picks.svelte';
  import { newAlias, saveAlias, saveNickname } from '../../lib/alias';
  import { copyText } from '../../lib/clipboard';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import { handOffPassword } from '../../lib/roomVault';
  import { inviteText } from '../../lib/inviteText';
  import Field from '../ui/Field.svelte';

  export let locale = 'en';
  export let dict: Record<string, string>;

  type Keep = 'local' | 'ttl';

  let ready = false;
  let leaving = false;
  let open: 'name' | 'room' | 'keep' | 'access' | null = null;
  let alias = newAlias();
  let nick = '';
  let keep: Keep = 'local';
  let suggestedRoom = '';
  let customRoomId = '';
  let password = '';
  let generated = '';
  let separate = false;
  let copyInvite = false;
  let retentionIndex = RETENTION_CHOICES.indexOf(3600);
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

  // The rules refuse a password that contains the room name, and a name can happen to be one of its words.
  function genPassphrase(): string {
    let phrase = genRoomPassphrase();
    for (let tries = 0; tries < 20 && !roomPasswordOk(phrase, roomId); tries++) phrase = genRoomPassphrase();
    generated = phrase;
    return markMade(phrase);
  }

  // Only in the browser: the page itself is built once and served to everyone.
  onMount(() => {
    customRoomId = sanitizeRoomId(new URLSearchParams(location.search).get('room') ?? '', true);
    suggestedRoom = suggestRoomName();
    roomId = customRoomId || suggestedRoom;
    password = genPassphrase();
    ready = true;
  });

  $: roomId = sanitizeRoomId(customRoomId.trim(), true) || suggestedRoom;
  $: if (password && password === generated && !roomPasswordOk(password, roomId)) password = genPassphrase();
  $: checks = checkRoomPassword(password, roomId);
  $: rules = [
    { ok: checks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: checks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: checks.strength, label: t(dict, 'common.passwordRuleStrength') },
    { ok: checks.distinct, label: t(dict, 'common.passwordRuleDistinct') },
  ];
  $: passwordError = passwordAttempted && !roomPasswordOk(password, roomId) && !(weakOk && password.trim())
    ? t(dict, !password.trim() ? 'common.error.newPassword' : checks.length ? 'common.passwordWeak' : 'common.passwordTooShort')
    : '';
  $: accepted = roomPasswordOk(password, roomId) || !!(weakOk && password.trim());
  $: passwordNote = t(dict, separate ? 'common.send.separateNote' : password === generated ? 'common.setup.password.made' : password.trim() ? 'common.setup.password.own' : 'common.error.newPassword');
  $: retentionSeconds = RETENTION_CHOICES[retentionIndex];
  /** Nothing is 0 seconds: they stay. */
  const keeps = [0, ...RETENTION_CHOICES].map((seconds) => {
    const text = t(dict, seconds ? `chat.start.gone.${seconds}` : 'chat.start.stay');
    return { id: seconds as number, text: text.charAt(0).toLocaleUpperCase(locale) + text.slice(1) };
  });

  function accessOk(): boolean {
    passwordAttempted = true;
    return !!roomId && (roomPasswordOk(password, roomId) || !!(weakOk && password.trim()));
  }

  async function start() {
    if (!ready || leaving) return;
    if (!accessOk()) {
      open = 'access';
      return;
    }
    leaving = true;
    const url = `${location.origin}/chat/${roomId}`;
    startChat(copyInvite && await copyText(inviteText(dict, 'chat', separate ? url : withRoomKey(url, password.trim()), separate)));
  }

  function startChat(inviteCopied: boolean) {
    const strong = roomPasswordOk(password, roomId);
    if (!strong && !(weakOk && password.trim())) return;
    const typedPassword = password.trim();
    const mode: ChatMode = keep === 'ttl' ? `ttl-${retentionSeconds}` : 'live';
    saveAlias(roomId, alias);
    saveNickname(roomId, nick || null);
    handOffPassword('chat', roomId, typedPassword);
    sessionStorage.setItem('chat-room-config', JSON.stringify({ room: roomId, created: true, mode, authMode: 'password', createdAt: Date.now(), v: 3, weakOk: !strong, separate: separate || undefined, inviteCopied: inviteCopied || undefined }));
    window.location.href = `${window.location.origin}/chat/${roomId}`;
  }
</script>

<svelte:window on:pageshow={() => { leaving = false; }} />

<div class="stack text-left">
  <RoomSentence
    {dict}
    text={t(dict, 'chat.start.text')}
    {ready}
    bind:alias
    bind:nick
    bind:suggestedRoom
    bind:typedRoom={customRoomId}
    room={roomId}
    roomLabel={t(dict, 'chat.customRoomId')}
    roomAnother={t(dict, 'chat.start.anotherRoom')}
    roomHint={t(dict, 'chat.customRoomIdHint')}
    cleanRoom={sanitizeRoomId}
    keep={t(dict, keep === 'ttl' ? `chat.start.gone.${retentionSeconds}` : 'chat.start.stay')}
    passwordOk={accepted}
    {passwordNote}
    bind:separate
    bind:copyInvite
    bind:open
    icon="message-circle"
    startLabel={t(dict, copyInvite ? 'common.setup.create' : 'chat.createRoom')}
    busy={leaving}
    onstart={start}
    onconfirm={accessOk}
  >
    {#snippet answer(id, picked)}
      {#if id === 'keep'}
        <Picks label={t(dict, 'chat.setup.keep.title')} options={keeps} value={keep === 'ttl' ? retentionSeconds : 0} onpick={(seconds) => { keep = seconds ? 'ttl' : 'local'; if (seconds) retentionIndex = RETENTION_CHOICES.indexOf(seconds as (typeof RETENTION_CHOICES)[number]); picked(); }} />
        <p class="hint">{t(dict, 'chat.setup.keep.sub')}</p>
      {:else}
        <Field id="chat-pass" label={t(dict, 'chat.password')} required>
          {#snippet children(control)}
            <PassphraseField {dict} id={control.id} bind:value={password} describedby="chat-pass-rules" invalid={!!passwordError} required generate={genPassphrase} />
          {/snippet}
          {#snippet below()}
            <PasswordChecklist id="chat-pass-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} invalid={!!passwordError} reason={passwordError} filled={!!password.trim()} {password} bind:weakOk room />
          {/snippet}
        </Field>
      {/if}
    {/snippet}
  </RoomSentence>
  <MyRooms {dict} {locale} kind="chat" />
</div>
