export interface GlideOptions {
  attr?: 'aria-checked' | 'aria-pressed';
}

/** Moves one highlight between the options of a group instead of switching it on and off, across rows as well. */
export function glide(node: HTMLElement, { attr = 'aria-checked' }: GlideOptions = {}) {
  const thumb = document.createElement('span');
  thumb.className = 'glide-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  node.insertBefore(thumb, node.firstChild);

  function place() {
    const current = node.querySelector<HTMLElement>(`[${attr}="true"]`);
    if (!current?.offsetWidth) {
      if (!current) node.classList.remove('glides');
      return;
    }
    let x = 0;
    let y = 0;
    for (let el: HTMLElement | null = current; el && el !== node && node.contains(el); el = el.offsetParent as HTMLElement | null) {
      x += el.offsetLeft;
      y += el.offsetTop;
    }
    thumb.style.transform = `translate(${x}px, ${y}px)`;
    thumb.style.width = `${current.offsetWidth}px`;
    thumb.style.height = `${current.offsetHeight}px`;
    node.classList.add('glides');
  }

  const resized = new ResizeObserver(place);
  const changed = new MutationObserver(place);
  node.classList.add('glide');
  resized.observe(node);
  changed.observe(node, { subtree: true, attributes: true, attributeFilter: [attr] });
  place();
  const frame = requestAnimationFrame(() => node.classList.add('glides--live'));

  return {
    destroy() {
      cancelAnimationFrame(frame);
      resized.disconnect();
      changed.disconnect();
      thumb.remove();
    },
  };
}
