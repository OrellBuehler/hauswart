<script lang="ts">
  import { untrack } from "svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import {
    CURRENCIES,
    currencyChoices,
    currencyLabel,
  } from "#lib/currencies.ts";
  import { getLocale } from "#lib/paraglide/runtime.js";

  let {
    value = $bindable(""),
    household = "",
    compact = false,
    ...rest
  }: {
    id?: string;
    value?: string;
    /** The household's currency, offered first. */
    household?: string;
    /** The closed field shows the code alone; give it a `label` then. */
    compact?: boolean;
    label?: string;
    disabled?: boolean;
    invalid?: boolean;
    describedby?: string | undefined;
    class?: string;
    onchange?: (value: string) => void;
  } = $props();

  // The first currency the field held stays near the top, and a code that is not on the list (an entry's own)
  // stays choosable after another one was picked. A dialog may hand over its draft after the field is drawn.
  let kept = $state<string[]>([]);
  $effect.pre(() => {
    const current = value;
    untrack(() => {
      if (!current || kept.includes(current)) return;
      if (
        kept.length === 0 ||
        !(CURRENCIES as readonly string[]).includes(current)
      )
        kept = [...kept, current];
    });
  });
  const options = $derived(
    currencyChoices(household, ...kept, value).map((code) => ({
      value: code,
      label: currencyLabel(code, getLocale()),
      ...(compact ? { short: code } : {}),
    })),
  );
</script>

<OptionSelect bind:value {options} {...rest} />
