import { solvePow } from './pow';
import type { PowChallenge } from '../server/pow';

export interface UploadPass {
  pass: string;
  expires: number;
}

export interface UploadCheckHandlers {
  onpass: (pass: UploadPass) => void;
  oncancel: () => void;
}

/** Puts the check on the screen and returns what takes it away again. */
export type UploadCheckView = (dict: Record<string, string>, handlers: UploadCheckHandlers) => () => void;

let appView: UploadCheckView | null = null;

/** The app draws the check as a sheet of its platform; without it the website dialog comes. */
export function drawUploadCheckWith(view: UploadCheckView): () => void {
  appView = view;
  return () => { if (appView === view) appView = null; };
}

export function uploadCheckView(): UploadCheckView | null {
  return appView;
}

/** Null when it was called off. */
export async function proveUpload(onprogress: (share: number) => void, signal: AbortSignal): Promise<UploadPass | null> {
  const issued = await fetch('/upload/challenge', { cache: 'no-store' });
  if (!issued.ok) throw new Error();
  const challenge = (await issued.json()) as PowChallenge;
  const solution = await solvePow(challenge, onprogress, signal);
  if (signal.aborted) return null;
  if (!solution) throw new Error();
  const res = await fetch('/upload/pass', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ solution }) });
  const data = (await res.json()) as Partial<UploadPass>;
  if (!res.ok || typeof data.pass !== 'string' || !Number.isSafeInteger(data.expires)) throw new Error();
  return { pass: data.pass, expires: data.expires as number };
}
