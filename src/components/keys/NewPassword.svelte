<script lang="ts">
  import PassphraseField from '../PassphraseField.svelte';
  import PasswordChecklist from '../PasswordChecklist.svelte';
  import Field from '../ui/Field.svelte';
  import { generatePassphrase } from '../../lib/passphrase';
  import { checkRoomPassword } from '../../lib/chatRoomSettings';
  import { t } from '../../lib/t';

  interface Props {
    dict: Record<string, string>;
    id: string;
    label: string;
    hint?: string;
    value?: string;
    attempted?: boolean;
    weakOk?: boolean;
  }

  let { dict, id, label, hint = '', value = $bindable(''), attempted = false, weakOk = $bindable(false) }: Props = $props();

  const checks = $derived(checkRoomPassword(value, ''));
  const rules = $derived([
    { ok: checks.length, label: t(dict, 'common.passwordRuleLength') },
    { ok: checks.variety, label: t(dict, 'common.passwordRuleVariety') },
    { ok: checks.strength, label: t(dict, 'common.passwordRuleStrength') },
  ]);
  const reason = $derived.by(() => {
    if (!attempted) return '';
    if (!value) return t(dict, 'common.error.newPassword');
    return !weakOk && rules.some((rule) => !rule.ok) ? t(dict, 'common.passwordWeak') : '';
  });
</script>

<Field {label} {hint} {id} required>
  {#snippet children(control)}
    <PassphraseField {dict} {id} bind:value describedby={[`${id}-rules`, control['aria-describedby']].filter(Boolean).join(' ')} invalid={!!reason} required generate={generatePassphrase} />
  {/snippet}
  {#snippet below()}
    <PasswordChecklist id="{id}-rules" label={t(dict, 'common.passwordRules')} {rules} {dict} {reason} invalid={!!reason} filled={!!value} password={value} bind:weakOk />
  {/snippet}
</Field>
