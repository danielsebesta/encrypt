const PHONE = '(max-width: 639px) and (pointer: coarse)';
const TIGHT = 560;
const WRITES = 'textarea, input:not([type="checkbox"], [type="radio"], [type="file"], [type="button"])';

/**
 * While somebody writes on a phone, the keyboard leaves half a screen. The room then takes all of it: `data-typing` puts it over
 * the bar of the site, and --view-top and --view-height follow the part of the page the keyboard leaves visible.
 */
export function keyboardFit(node: HTMLElement, onfit: (() => void) | null) {
  const view = window.visualViewport;
  if (!view || !onfit) return;
  const phone = matchMedia(PHONE);
  let writing = false;
  let shown = '';

  function fit() {
    const on = writing && phone.matches && view!.height < TIGHT && view!.scale < 1.05;
    const now = on ? `${Math.round(view!.offsetTop)} ${Math.round(view!.height)}` : '';
    if (now === shown) return;
    shown = now;
    node.toggleAttribute('data-typing', on);
    if (on) {
      node.style.setProperty('--view-top', `${Math.round(view!.offsetTop)}px`);
      node.style.setProperty('--view-height', `${Math.round(view!.height)}px`);
    }
    onfit!();
  }

  const onfocusin = (event: FocusEvent) => { writing ||= event.target instanceof HTMLElement && event.target.matches(WRITES); fit(); };
  // Pressing Send moves the focus for a moment, and the room must not jump back for it.
  const onfocusout = () => { setTimeout(() => { if (!node.contains(document.activeElement)) { writing = false; fit(); } }, 0); };

  node.addEventListener('focusin', onfocusin);
  node.addEventListener('focusout', onfocusout);
  view.addEventListener('resize', fit);
  view.addEventListener('scroll', fit);
  return {
    destroy() {
      node.removeEventListener('focusin', onfocusin);
      node.removeEventListener('focusout', onfocusout);
      view.removeEventListener('resize', fit);
      view.removeEventListener('scroll', fit);
    },
  };
}
