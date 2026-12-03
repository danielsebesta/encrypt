import { cachedPasskeyId, createPasskey, lastPasskeyError, lockVaultSession, unlockVault, vaultState, type VaultState } from './roomVault';
import { clearRoomPasswordHandoffs } from './appWipe';

const STORAGE_KEY = 'encrypt-app-lock';
const VAULT_MARK = 'vault';
const ID_RE = /^[A-Za-z0-9_-]{16,1024}$/;

export const LOCK_AFTER_MS = 30_000;

let engaged = false;

export function shouldLock(hiddenAt: number, now: number, afterMs = LOCK_AFTER_MS): boolean {
  if (hiddenAt <= 0) return false;
  if (afterMs <= 0) return true;
  return now - hiddenAt >= afterMs;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export function storedLock(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === VAULT_MARK || (value && ID_RE.test(value)) ? value : null;
  } catch {
    return null;
  }
}

export async function lockSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.isSecureContext || typeof PublicKeyCredential !== 'function') return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export type EnableResult = { ok: true } | { ok: false; detail: string };

const describe = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 120) : 'unknown');

export async function enableLock(displayName: string, known: VaultState | null = null): Promise<EnableResult> {
  let detail = '';
  try {
    const state = known ?? (await vaultState());
    if (state === 'new') {
      const made: { id?: ArrayBuffer } = {};
      const created = await createPasskey(displayName, (id) => { made.id = id; });
      if (created === 'ok') {
        localStorage.setItem(STORAGE_KEY, VAULT_MARK);
        return { ok: true };
      }
      if (created === 'cancelled' || created === 'failed') return { ok: false, detail: lastPasskeyError() || created };
      if (made.id) {
        localStorage.setItem(STORAGE_KEY, toBase64Url(new Uint8Array(made.id)));
        return { ok: true };
      }
    } else if (state === 'locked' || state === 'unlocked') {
      if (await unlockVault()) {
        localStorage.setItem(STORAGE_KEY, VAULT_MARK);
        return { ok: true };
      }
      return { ok: false, detail: 'vault' };
    }
  } catch (error) {
    detail = describe(error);
  }
  try {
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: displayName, id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: displayName, displayName },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        timeout: 60_000,
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required' },
        attestation: 'none',
      },
    }) as PublicKeyCredential | null;
    if (!credential) return { ok: false, detail: detail || 'no credential' };
    localStorage.setItem(STORAGE_KEY, toBase64Url(new Uint8Array(credential.rawId)));
    return { ok: true };
  } catch (error) {
    return { ok: false, detail: describe(error) };
  }
}

export type UnlockOptions = { signal?: AbortSignal };

/**
 * Asks for the passkey. Call only from a user gesture: IndexedDB / vaultState must not run first or iOS
 * drops transient activation and credentials.get() fails with NotAllowedError.
 */
export async function unlock(options: UnlockOptions = {}): Promise<boolean> {
  const ok = await verifyLock(options);
  if (ok && !options.signal?.aborted) engaged = false;
  return ok;
}

async function verifyLock(options: UnlockOptions): Promise<boolean> {
  const id = storedLock();
  if (!id) return true;
  if (id === VAULT_MARK) {
    const ok = await unlockVault({ signal: options.signal, force: true });
    if (ok) return true;
    // A vault that is gone, or reads as gone, never lifts the lock by itself: the user still has to pass a passkey check.
    try {
      const state = await vaultState();
      if ((state === 'new' || state === 'names') && await assertPasskey(null, options)) {
        clearLock();
        return true;
      }
    } catch {}
    return false;
  }
  return assertPasskey(fromBase64Url(id), options);
}

async function assertPasskey(credentialId: Uint8Array | null, options: UnlockOptions): Promise<boolean> {
  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: location.hostname,
        ...(credentialId ? { allowCredentials: [{ type: 'public-key' as const, id: credentialId as BufferSource }] } : {}),
        userVerification: 'required',
        timeout: 60_000,
      },
      signal: options.signal,
    });
    return Boolean(assertion);
  } catch {
    return false;
  }
}

/** With the vault lock, only the vault's own passkey counts once its id is known. */
export async function confirmPresence(options: UnlockOptions = {}): Promise<boolean> {
  if (storedLock() !== VAULT_MARK) return unlock(options);
  return assertPasskey(cachedPasskeyId(), options);
}

export function isAppLocked(): boolean {
  return engaged;
}

// The standalone room pages do not know about the lock, so no room password may stay behind it.
export function prepareLockScreen(): void {
  engaged = true;
  lockVaultSession();
  clearRoomPasswordHandoffs();
}

export function clearLock() {
  engaged = false;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}
