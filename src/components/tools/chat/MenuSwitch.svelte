<script lang="ts">
  /** The look of a switch in a menu row. The row itself is the control and says its state with `aria-checked`. */
  let { on }: { on: boolean } = $props();
</script>

<span class="menu-switch rounded-full" class:menu-switch--on={on} aria-hidden="true"></span>

<style>
  .menu-switch {
    flex: none;
    position: relative;
    width: 2.25rem;
    height: 1.25rem;
    margin-inline-start: auto;
    background: var(--control-line);
    transition: background-color var(--duration-fast) var(--ease-out);
  }
  .menu-switch::before {
    content: "";
    position: absolute;
    inset: 3px auto 3px 3px;
    width: 14px;
    border-radius: 50%;
    background: var(--bg);
    transition: translate var(--duration-base) var(--ease-spring);
  }
  .menu-switch--on { background: var(--accent); }
  .menu-switch--on::before { translate: 1rem 0; }
  @media (forced-colors: active) {
    .menu-switch { border: 1px solid ButtonText; }
    .menu-switch::before { inset-block: 2px; background: ButtonText; }
    .menu-switch--on::before { background: Highlight; }
  }
</style>
