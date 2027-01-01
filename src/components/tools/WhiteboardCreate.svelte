<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '../../lib/t';
  import { acceptWeakBoard, checkRoomPassword, roomPasswordOk } from '../../lib/chatRoomSettings';
  import Field from '../ui/Field.svelte';
  import PassphraseField from '../PassphraseField.svelte';
  import { genRoomPassphrase } from '../../lib/roomPassphrase';
  import { markMade } from '../../lib/madePassword';
  import { suggestRoomName } from '../../lib/roomSuggestion';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import MyRooms from './MyRooms.svelte';
  import RoomSentence from './RoomSentence.svelte';
  import { newAlias, saveAlias, saveNickname } from '../../lib/alias';
  import { copyText } from '../../lib/clipboard';
  import { withRoomKey } from '../../lib/roomLinkKey';
  import { inviteText } from '../../lib/inviteText';
  import { handOffPassword } from '../../lib/roomVault';

  export let locale = 'en';
  export let dict: Record<string, string>;

  let ready = false;
  let leaving = false;
  let open: 'name' | 'room' | 'keep' | 'access' | null = null;
  let alias = newAlias();
  let nick = '';
  let suggestedRoom = '';
  let customRoomId = '';
  let password = '';
  let suggested = '';
  let separate = false;
  let copyInvite = false;
  let attempted = false;
  let weakOk = false;

  function genRoomId(): string {
    const arr = crypto.getRandomValues(new Uint8Array(6));
    return Array.from(arr, b => b.toString(36).padStart(2, '0')).join('').slice(0, 8);
  }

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

  // A suggestion can happen to contain the board name, which the rules refuse.
  function genPassphrase(): string {
    let phrase = genRoomPassphrase();
    for (let tries = 0; tries < 20 && !roomPasswordOk(phrase, roomName); tries++) phrase = genRoomPassphrase();
    suggested = phrase;
    return markMade(phrase);
  }

  // Only in the browser: the page itself is built once and served to everyone.
  onMount(() => {
    customRoomId = sanitizeRoomId(new URLSearchParams(location.search).get('name') ?? '', true);
    suggestedRoom = suggestRoomName();
    roomName = customRoomId || suggestedRoom;
    password = genPassphrase();
    ready = true;
  });

  $: roomName = sanitizeRoomId(customRoomId.trim(), true) || suggestedRoom;
  $: if (password && password === suggested && !roomPasswordOk(password, roomName)) password = genPassphrase();
  $: checks = checkRoomPassword(password, roomName);
  $: rules = [
    { ok: checks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: checks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: checks.strength, label: t(dict, 'common.passwordRuleStrength') },
    { ok: checks.distinct, label: t(dict, 'common.passwordRuleDistinct') },
  ];
  $: passwordError = attempted && !roomPasswordOk(password, roomName) && !(weakOk && password.trim())
    ? t(dict, !password.trim() ? 'common.error.newPassword' : checks.length ? 'common.passwordWeak' : 'common.passwordTooShort')
    : '';
  $: accepted = roomPasswordOk(password, roomName) || !!(weakOk && password.trim());
  $: passwordNote = t(dict, separate ? 'common.send.separateNote' : password === suggested ? 'common.setup.password.made' : password.trim() ? 'common.setup.password.own' : 'common.error.newPassword');

  function accessOk(): boolean {
    attempted = true;
    return roomPasswordOk(password, roomName) || !!(weakOk && password.trim());
  }

  async function start() {
    if (!ready || leaving) return;
    if (!accessOk()) {
      open = 'access';
      return;
    }
    leaving = true;
    const url = `${location.origin}/whiteboard/${roomName}`;
    const copied = copyInvite && await copyText(inviteText(dict, 'board', separate ? url : withRoomKey(url, password.trim()), separate));
    openBoard(copied);
  }

  function openBoard(inviteCopied: boolean) {
    const roomId = roomName || genRoomId();
    const strong = roomPasswordOk(password, roomId);
    if (!strong && !(weakOk && password.trim())) return;
    saveAlias(roomId, alias);
    saveNickname(roomId, nick || null);
    handOffPassword('whiteboard', roomId, password.trim());
    sessionStorage.setItem('whiteboard-share', roomId);
    if (inviteCopied) sessionStorage.setItem('whiteboard-invite-copied', roomId);
    else sessionStorage.removeItem('whiteboard-invite-copied');
    if (separate) sessionStorage.setItem('whiteboard-separate', roomId);
    else sessionStorage.removeItem('whiteboard-separate');
    if (!strong) acceptWeakBoard(sessionStorage, roomId);
    window.location.href = `${window.location.origin}/whiteboard/${roomId}`;
  }
</script>

<svelte:window on:pageshow={() => { leaving = false; }} />

<div class="stack text-left">
  <RoomSentence
    {dict}
    text={t(dict, 'whiteboard.start.text')}
    {ready}
    bind:alias
    bind:nick
    bind:suggestedRoom
    bind:typedRoom={customRoomId}
    room={roomName}
    roomLabel={t(dict, 'whiteboard.start.roomLabel')}
    roomAnother={t(dict, 'whiteboard.start.anotherRoom')}
    roomHint={t(dict, 'whiteboard.customRoomIdHint')}
    cleanRoom={sanitizeRoomId}
    place={t(dict, 'whiteboard.start.place')}
    cursor
    passwordOk={accepted}
    {passwordNote}
    bind:separate
    bind:copyInvite
    bind:open
    icon="presentation"
    startLabel={t(dict, copyInvite ? 'common.setup.create' : 'whiteboard.createRoom')}
    busy={leaving}
    onstart={start}
    onconfirm={accessOk}
  >
    {#snippet answer()}
      <Field id="wb-pass" label={t(dict, 'whiteboard.password')} required>
        {#snippet children(control)}
          <PassphraseField {dict} id={control.id} bind:value={password} describedby="wb-pass-rules" invalid={!!passwordError} required generate={genPassphrase} />
        {/snippet}
        {#snippet below()}
          <PasswordChecklist id="wb-pass-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} invalid={!!passwordError} reason={passwordError} filled={!!password.trim()} {password} bind:weakOk room />
        {/snippet}
      </Field>
    {/snippet}
  </RoomSentence>
  <MyRooms {dict} {locale} kind="whiteboard" />
</div>
