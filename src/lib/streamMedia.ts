export type StreamMediaOptions = {
  stream: MediaStream | null | undefined;
  muted?: boolean;
  volume?: number;
  sinkId?: string;
};

function hasLiveStream(node: HTMLMediaElement): boolean {
  const stream = node.srcObject instanceof MediaStream ? node.srcObject : null;
  return Boolean(stream?.getTracks().some((track) => track.readyState === 'live'));
}

function selectOutput(node: HTMLMediaElement, sinkId = '') {
  const output = node as HTMLMediaElement & { setSinkId?: (sinkId: string) => Promise<void>; sinkId?: string };
  if (!output.setSinkId || output.sinkId === sinkId) return;
  void output.setSinkId(sinkId).catch(() => {});
}

function apply(node: HTMLMediaElement, { stream, muted, volume, sinkId }: StreamMediaOptions) {
  if (node.srcObject !== stream) node.srcObject = stream ?? null;
  if (typeof muted === 'boolean') node.muted = muted;
  if (typeof volume === 'number') node.volume = Math.max(0, Math.min(1, volume));
  selectOutput(node, sinkId);
  if (node.paused && hasLiveStream(node)) void node.play().catch(() => {});
}

/** `use:streamMedia` plays a live stream in a <video> or <audio> and lets go of it with the element. */
export function streamMedia(node: HTMLMediaElement, options: StreamMediaOptions) {
  apply(node, options);
  return {
    update(next: StreamMediaOptions) { apply(node, next); },
    destroy() { node.srcObject = null; },
  };
}
