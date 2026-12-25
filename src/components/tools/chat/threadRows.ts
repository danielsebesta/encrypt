import { prefersReducedMotion } from '../../../lib/appPrefs';
import { arrive } from '../../../lib/motion';

/** Reports every change in the height of the thread or of one of its rows, before the browser paints it. */
export function watchHeight(node: HTMLElement, onchange: () => void) {
  const sizes = new ResizeObserver(() => onchange());
  const rows = new MutationObserver((changes) => {
    for (const { addedNodes, removedNodes } of changes) {
      for (const row of addedNodes) if (row instanceof HTMLElement) sizes.observe(row);
      for (const row of removedNodes) if (row instanceof HTMLElement) sizes.unobserve(row);
    }
  });
  sizes.observe(node);
  for (const row of node.children) sizes.observe(row);
  rows.observe(node, { childList: true });
  return {
    destroy() {
      sizes.disconnect();
      rows.disconnect();
    },
  };
}

/** Only for what happens now. A thread that comes back from the history stands still. */
export function enterRow(node: HTMLElement, { live, mine }: { live: boolean; mine: boolean }) {
  if (live) arrive(node, mine ? { y: 8 } : { x: -8 });
}

/** The time of a message is up: its words turn into a bar, then the row closes. */
export function eraseRow(node: HTMLElement, { timed }: { timed: boolean }) {
  if (!timed || node.dataset.burning || prefersReducedMotion()) return { duration: 0 };
  const height = node.offsetHeight;
  const margin = parseFloat(getComputedStyle(node).marginTop) || 0;
  node.dataset.erasing = '';
  return {
    duration: 360,
    css: (t: number) => {
      const left = Math.min(1, t * 2);
      const eased = left * left * (3 - 2 * left);
      return `height: ${height * eased}px; margin-top: ${margin * eased}px; opacity: ${eased}; overflow: clip`;
    },
  };
}
