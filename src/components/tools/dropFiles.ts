export type FileKind = 'image' | 'audio' | 'file';

export interface DropOptions {
  /** A file may be let go anywhere on the page, not only over this element. */
  page?: boolean;
  /** What is being dragged, before it is dropped. Browsers give away the type by then, never the name. */
  onkind?: (kind: FileKind | null) => void;
}

function kindOf(data: DataTransfer): FileKind {
  const types = [...data.items].filter((item) => item.kind === 'file').map((item) => item.type);
  for (const kind of ['image', 'audio'] as const) if (types.length && types.every((type) => type.startsWith(`${kind}/`))) return kind;
  return 'file';
}

export function dropFiles(node: HTMLElement, options: DropOptions = {}) {
  let opts = options;
  let kind: FileKind | null = null;
  const input = () => node.querySelector<HTMLInputElement>('input[type=file]');

  function tell(next: FileKind | null) {
    node.classList.toggle('dropzone--dragging', next !== null);
    if (next === kind) return;
    kind = next;
    opts.onkind?.(next);
  }

  /** A zone on a hidden tab or behind an open dialog must not catch what was meant for something else. */
  function reachable(): boolean {
    if (!node.offsetParent) return false;
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    return !dialog || dialog.contains(node);
  }

  const over = (e: DragEvent) => {
    if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
    if (e.currentTarget === window && !reachable()) return;
    e.preventDefault();
    if (input()?.disabled) {
      e.dataTransfer.dropEffect = 'none';
      return;
    }
    e.dataTransfer.dropEffect = 'copy';
    tell(kindOf(e.dataTransfer));
  };
  const leave = (e: DragEvent) => {
    const to = e.relatedTarget as Node | null;
    if (to && (opts.page ? document.contains(to) : node.contains(to))) return;
    tell(null);
  };
  const drop = (e: DragEvent) => {
    const mine = kind !== null;
    tell(null);
    const files = e.dataTransfer?.files;
    const el = input();
    if (e.defaultPrevented || !files?.length || !el) return;
    if (e.currentTarget === window && !mine && !(el.disabled && reachable())) return;
    // Also when the zone is switched off: left alone, the browser would open the file in place of the page.
    e.preventDefault();
    if (el.disabled) return;
    const accepted = new DataTransfer();
    for (const file of el.multiple ? Array.from(files) : [files[0]]) accepted.items.add(file);
    el.files = accepted.files;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  let target: HTMLElement | Window;
  function listen() {
    target = opts.page ? window : node;
    target.addEventListener('dragover', over as EventListener);
    target.addEventListener('dragleave', leave as EventListener);
    target.addEventListener('drop', drop as EventListener);
  }
  function stop() {
    target.removeEventListener('dragover', over as EventListener);
    target.removeEventListener('dragleave', leave as EventListener);
    target.removeEventListener('drop', drop as EventListener);
  }
  listen();

  return {
    update(next: DropOptions = {}) {
      stop();
      opts = next;
      listen();
    },
    destroy: stop,
  };
}
