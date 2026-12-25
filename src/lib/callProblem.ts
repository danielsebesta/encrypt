type Source = 'microphone' | 'camera' | 'screen';

const NAMES = { microphone: 'Microphone', camera: 'Camera', screen: 'Screen' } as const;

/** The locale key for a device that did not start, or '' when the person closed the window that asks which screen to share. */
export function mediaProblem(error: unknown, source: Source): string {
  const { name = '', message = '' } = (error ?? {}) as { name?: string; message?: string };
  const key = `chat.call${NAMES[source]}`;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return source === 'screen' && !/system/i.test(message) ? '' : `${key}PermissionDenied`;
  }
  if (source !== 'screen' && (name === 'NotFoundError' || name === 'OverconstrainedError')) return `${key}Missing`;
  return `${key}StartFailed`;
}
