<script lang="ts">
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { currencyChoices, currencyLabel } from "#lib/currencies.ts";
  import { getLocale } from "#lib/paraglide/runtime.js";

  let {
    value = $bindable(""),
    household = "",
    ...rest
  }: {
    id?: string;
    value?: string;
    /** The household's currency, offered first. */
    household?: string;
    disabled?: boolean;
    invalid?: boolean;
    describedby?: string | undefined;
    class?: string;
    onchange?: (value: string) => void;
  } = $props();

  // The currency the form opened with stays on the list after another one is chosen.
  const initial = value;
  const options = $derived(
    currencyChoices(household, initial, value).map((code) => ({
      value: code,
      label: currencyLabel(code, getLocale()),
    })),
  );
</script>

<OptionSelect bind:value {options} {...rest} />
