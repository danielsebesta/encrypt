import { locales } from './languages';
import { parseRoomKey } from './roomLinkKey';

export interface RoomInvite {
  kind: 'chat' | 'whiteboard';
  roomId: string;
  /** Empty when the link asks for it. */
  password: string;
}

const ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PAGE = new RegExp(`^(?:/(?:${locales.join('|')}))?/(chat|whiteboard)/([^/]+)/?$`);
const APP = new RegExp(`^(?:/(?:${locales.join('|')}))?/app/?$`);

function readRoom(url: URL): RoomInvite | null {
  let kind: string | null;
  let roomId: string;
  const page = PAGE.exec(url.pathname);
  if (page) [, kind, roomId] = page;
  else if (APP.test(url.pathname)) {
    kind = url.searchParams.get('kind') ?? 'chat';
    roomId = url.searchParams.get('room') ?? '';
  } else return null;
  if ((kind !== 'chat' && kind !== 'whiteboard') || !ROOM_ID.test(roomId)) return null;
  return { kind, roomId, password: parseRoomKey(url.hash) ?? '' };
}

const MAX_LINK = 4096;

/**
 * The room in a pasted link, or in a whole message around one. `null`: there is no link in the text.
 * `'elsewhere'`: there is one, but it leads to no room of this site.
 */
export function readInvite(text: string, host: string): RoomInvite | 'elsewhere' | null {
  let links = text.match(/https?:\/\/[^\s<>"]+/gi) ?? [];
  if (!links.length && text.trim().toLowerCase().startsWith(`${host}/`)) links = [`https://${text.trim().split(/\s/)[0]}`];
  if (!links.length) return null;
  for (const link of links) {
    if (link.length > MAX_LINK) continue;
    try {
      const url = new URL(link.replace(/[).,;:!?]+$/, ''));
      const room = url.host === host ? readRoom(url) : null;
      if (room) return room;
    } catch {}
  }
  return 'elsewhere';
}
