<script lang="ts">
  import CurrencySelect from "#lib/components/app/currency-select.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { m } from "#lib/paraglide/messages.js";

  /** The amount of an entry with its currency in front of it: the two belong together, so they are one field. */
  let {
    id,
    value = $bindable(""),
    ref = $bindable(null),
    currency,
    household,
    disabled = false,
    error,
    currencyError,
    oncurrency,
  }: {
    id: string;
    /** The amount as typed. */
    value?: string;
    ref?: HTMLInputElement | null;
    currency: string;
    /** The household's currency, offered first. */
    household: string;
    disabled?: boolean;
    error?: string | undefined;
    currencyError?: string | undefined;
    oncurrency: (currency: string) => void;
  } = $props();

  const shown = $derived(error ?? currencyError);
</script>

<div class="flex min-w-0 flex-col gap-2">
  <Label for={id}>{m.cost_amount()}</Label>
  <div class="flex gap-2">
    <CurrencySelect
      id={`${id}-currency`}
      class="w-24 shrink-0 font-medium data-[size=default]:h-14"
      label={m.cost_currency()}
      compact
      value={currency}
      {household}
      {disabled}
      invalid={Boolean(currencyError)}
      describedby={shown ? `${id}-error` : undefined}
      onchange={oncurrency}
    />
    <Input
      {id}
      bind:ref
      class="h-14 min-w-0 flex-1 text-end text-2xl font-semibold tabular-nums md:text-2xl pointer-coarse:min-h-14"
      type="text"
      inputmode="decimal"
      enterkeyhint="done"
      required
      autocomplete="off"
      placeholder="0.00"
      {disabled}
      aria-invalid={Boolean(error) || undefined}
      aria-describedby={shown ? `${id}-error` : undefined}
      bind:value
    />
  </div>
  {#if shown}
    <p id={`${id}-error`} class="text-destructive text-xs text-pretty">
      {shown}
    </p>
  {/if}
</div>
