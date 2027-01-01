export type ZoomController = {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
  setScale: (next: number) => void;
  panBy: (dx: number, dy: number) => void;
};

type Options = {
  onDismiss?: () => void;
  onScale?: (scale: number) => void;
  onReady?: (controls: ZoomController) => void;
  max?: number;
};

const DOUBLE_TAP_MS = 300;
const TAP_SLOP_PX = 10;
const DISMISS_PX = 110;
const STEP_FACTOR = 1.4;

export function zoomPan(node: HTMLElement, options: Options = {}) {
  let opts = options;
  const target = () => node.firstElementChild as HTMLElement | null;
  const pointers = new Map<number, { x: number; y: number }>();
  let scale = 1;
  let x = 0;
  let y = 0;
  let startDistance = 0;
  let startScale = 1;
  let lastMidX = 0;
  let lastMidY = 0;
  let travel = 0;
  let pullY = 0;
  let lastTap = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let downOnStage = false;
  let dragging = false;
  let reportedScale = 1;

  const max = () => opts.max ?? 6;

  function updateCursor() {
    node.style.cursor = scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in';
  }

  function clamp() {
    const el = target();
    if (!el) return;
    scale = Math.min(max(), Math.max(1, scale));
    const limitX = Math.max(0, (el.offsetWidth * scale - node.clientWidth) / 2);
    const limitY = Math.max(0, (el.offsetHeight * scale - node.clientHeight) / 2);
    x = scale === 1 ? 0 : Math.min(limitX, Math.max(-limitX, x));
    y = scale === 1 ? Math.min(Math.max(pullY, 0), 400) : Math.min(limitY, Math.max(-limitY, y));
  }

  function paint(animate: boolean) {
    const el = target();
    if (!el) return;
    el.style.transition = animate ? 'transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
    el.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    updateCursor();
    if (Math.abs(scale - reportedScale) > 0.001) {
      reportedScale = scale;
      opts.onScale?.(scale);
    }
  }

  /** Zooms around a viewport point (or the centre when omitted). */
  function zoomAt(nextScale: number, clientX?: number, clientY?: number, animate = false) {
    const clamped = Math.min(max(), Math.max(1, nextScale));
    if (clamped === 1) {
      scale = 1;
      x = 0;
      y = 0;
    } else if (clientX !== undefined && clientY !== undefined) {
      const rect = node.getBoundingClientRect();
      const cx = clientX - (rect.left + rect.width / 2);
      const cy = clientY - (rect.top + rect.height / 2);
      const ratio = clamped / scale;
      x = cx - (cx - x) * ratio;
      y = cy - (cy - y) * ratio;
      scale = clamped;
    } else {
      const ratio = clamped / scale;
      x *= ratio;
      y *= ratio;
      scale = clamped;
    }
    pullY = 0;
    clamp();
    paint(animate);
  }

  function distance() {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function midpoint() {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function down(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    node.setPointerCapture?.(event.pointerId);
    if (pointers.size === 1) {
      travel = 0;
      pullY = 0;
      downOnStage = event.target === node;
      dragging = scale > 1;
      updateCursor();
    }
    if (pointers.size === 2) {
      startDistance = distance();
      startScale = scale;
      const mid = midpoint();
      lastMidX = mid.x;
      lastMidY = mid.y;
    }
  }

  function move(event: PointerEvent) {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const dx = event.clientX - previous.x;
    const dy = event.clientY - previous.y;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    travel += Math.abs(dx) + Math.abs(dy);
    if (pointers.size >= 2 && startDistance > 0) {
      const mid = midpoint();
      x += mid.x - lastMidX;
      y += mid.y - lastMidY;
      lastMidX = mid.x;
      lastMidY = mid.y;
      zoomAt(startScale * (distance() / startDistance), mid.x, mid.y, false);
      return;
    } else if (scale > 1) {
      x += dx;
      y += dy;
      clamp();
    } else {
      pullY += dy;
      clamp();
    }
    paint(false);
  }

  function up(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    node.releasePointerCapture?.(event.pointerId);
    if (pointers.size > 0) {
      if (pointers.size === 2) {
        startDistance = distance();
        startScale = scale;
        const mid = midpoint();
        lastMidX = mid.x;
        lastMidY = mid.y;
      } else {
        startDistance = 0;
      }
      return;
    }
    dragging = false;
    const tapped = travel < TAP_SLOP_PX;
    if (scale === 1 && pullY > DISMISS_PX) {
      opts.onDismiss?.();
      return;
    }
    if (tapped && event.type === 'pointerup') {
      const now = event.timeStamp;
      if (now - lastTap < DOUBLE_TAP_MS && Math.hypot(event.clientX - lastTapX, event.clientY - lastTapY) < 30) {
        lastTap = 0;
        zoomAt(scale > 1 ? 1 : Math.min(max(), 2.5), event.clientX, event.clientY, true);
        return;
      }
      lastTap = now;
      lastTapX = event.clientX;
      lastTapY = event.clientY;
      if (downOnStage && scale === 1) {
        opts.onDismiss?.();
        return;
      }
    }
    pullY = 0;
    clamp();
    paint(true);
  }

  function wheel(event: WheelEvent) {
    event.preventDefault();
    const factor = event.ctrlKey
      ? Math.exp(-event.deltaY * 0.01)
      : event.deltaY < 0
        ? 1.18
        : 1 / 1.18;
    zoomAt(scale * factor, event.clientX, event.clientY, false);
  }

  const controls: ZoomController = {
    zoomIn: () => zoomAt(scale * STEP_FACTOR, undefined, undefined, true),
    zoomOut: () => zoomAt(scale / STEP_FACTOR, undefined, undefined, true),
    reset: () => zoomAt(1, undefined, undefined, true),
    setScale: (next) => zoomAt(next, undefined, undefined, true),
    panBy: (dx, dy) => {
      if (scale <= 1) return;
      x += dx;
      y += dy;
      clamp();
      paint(true);
    },
  };

  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    clamp();
    paint(false);
  }) : null;
  resize?.observe(node);

  node.style.touchAction = 'none';
  updateCursor();
  node.addEventListener('pointerdown', down);
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', up);
  node.addEventListener('pointercancel', up);
  node.addEventListener('wheel', wheel, { passive: false });
  opts.onReady?.(controls);

  return {
    update(next: Options) { opts = next; },
    destroy() {
      resize?.disconnect();
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      node.removeEventListener('wheel', wheel);
    },
  };
}
