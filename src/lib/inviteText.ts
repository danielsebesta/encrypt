import { t } from './t';

export type InviteKind = 'chat' | 'call' | 'board';

/** What the sender's app shows above the link, in the language the sender uses here. The password itself is never spelled out. */
export function inviteIntro(dict: Record<string, string>, kind: InviteKind, passwordFollows = false): string {
  const intro = t(dict, `common.invite.${kind}`);
  return passwordFollows ? `${intro} ${t(dict, 'common.invite.password')}` : intro;
}

export function inviteText(dict: Record<string, string>, kind: InviteKind, link: string, passwordFollows = false): string {
  return `${inviteIntro(dict, kind, passwordFollows)}\n\n${link}`;
}
