<script lang="ts">
  import Icon from '../Icon.svelte';
  import { aliasGradient, aliasName, newAlias, type Alias } from '../../lib/alias';
  import { t } from '../../lib/t';

  let { dict, alias = $bindable() }: { dict: Record<string, string>; alias: Alias } = $props();

  const name = $derived(aliasName(dict, alias));
</script>

<div class="alias-picker">
  <span class="alias-picker__face" style="background: {aliasGradient(alias, name)}" aria-hidden="true"></span>
  <p class="alias-picker__name" role="status">{name}</p>
  <button type="button" class="btn-ghost btn-sm flush-start" onclick={() => { alias = newAlias(); }}><Icon name="dices" />{t(dict, 'chat.empty.reroll')}</button>
</div>
