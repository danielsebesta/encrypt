/** Moves one highlight between the options of a radio group instead of switching it on and off. */
export function glide(node: HTMLElement) {
  const thumb = document.createElement('span');
  thumb.className = 'glide-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  node.insertBefore(thumb, node.firstChild);

  function place() {
    const current = node.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!current?.offsetWidth) return;
    thumb.style.transform = `translate(${current.offsetLeft}px, ${current.offsetTop}px)`;
    thumb.style.width = `${current.offsetWidth}px`;
    thumb.style.height = `${current.offsetHeight}px`;
    node.classList.add('glides');
  }

  const resized = new ResizeObserver(place);
  const changed = new MutationObserver(place);
  resized.observe(node);
  changed.observe(node, { subtree: true, attributes: true, attributeFilter: ['aria-checked'] });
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
