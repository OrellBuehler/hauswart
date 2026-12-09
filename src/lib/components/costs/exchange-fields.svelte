<script lang="ts">
  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import Field from "#lib/components/tasks/field.svelte";
  import type { ExchangeRates } from "#lib/api/schemas/costs.ts";
  import {
    lastRate,
    withConverted,
    withRate,
    type ExchangeDraft,
    type ExchangeView,
  } from "#lib/costs/exchange-form.ts";
  import { formatDay } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let {
    id,
    draft = $bindable(),
    view,
    from,
    to,
    amountMinor,
    rates = null,
    payment = false,
    disabled = false,
    class: className,
  }: {
    id: string;
    draft: ExchangeDraft;
    /** The fields and errors for the draft (`exchangeView`). */
    view: ExchangeView;
    /** The currency of the amount. */
    from: string;
    /** The household currency the amount is converted into. */
    to: string;
    /** The amount as typed (signed), for the sentence under the fields; undefined while it is unknown. */
    amountMinor: number | undefined;
    /** The rates the household used (`GET /costs/exchange-rates`); undefined while they could not be read. */
    rates?: Pick<ExchangeRates, "items"> | null;
    /** The amount is a payment between people, not an entry: the words say so. */
    payment?: boolean;
    disabled?: boolean;
    class?: string;
  } = $props();

  const last = $derived(lastRate(rates, from));
  const showLast = $derived(
    last !== undefined && last.rate !== view.rate.trim(),
  );
  const result = $derived(
    view.convertedMinor !== null &&
      amountMinor !== undefined &&
      view.request !== null
      ? m.cost_exchange_result({
          amount: formatMoney(Math.abs(amountMinor), from),
          converted: formatMoney(view.convertedMinor, to),
          rate: view.rate.trim() || draft.rate.trim(),
        })
      : null,
  );
</script>

<fieldset
  class={cn("bg-muted/30 flex flex-col gap-3 rounded-lg border p-3", className)}
  {disabled}
>
  <legend class="px-1 text-sm font-medium">
    {m.cost_exchange_title({ currency: to })}
  </legend>
  <p class="text-muted-foreground text-xs text-pretty">
    {payment
      ? m.cost_exchange_description_payment()
      : m.cost_exchange_description()}
  </p>
  <div class="grid gap-4 sm:grid-cols-2">
    <Field
      id={`${id}-rate`}
      label={m.cost_exchange_rate()}
      hint={m.cost_exchange_rate_unit({ from, to })}
      error={view.errors.exchangeRate}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id={`${id}-rate`}
          class="h-10 text-end tabular-nums"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          placeholder="0.9432"
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={() => view.rate, (text) => (draft = withRate(text))}
        />
      {/snippet}
    </Field>
    <Field
      id={`${id}-converted`}
      label={m.cost_exchange_converted({ currency: to })}
      error={view.errors.convertedAmountMinor}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id={`${id}-converted`}
          class="h-10 text-end tabular-nums"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          placeholder="0.00"
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={
            () => view.converted, (text) => (draft = withConverted(text))
          }
        />
      {/snippet}
    </Field>
  </div>
  {#if result}
    <p class="text-sm tabular-nums" aria-live="polite">{result}</p>
  {:else if view.empty}
    <p class="text-muted-foreground text-xs text-pretty" aria-live="polite">
      {payment
        ? m.cost_exchange_empty_hint_payment()
        : m.cost_exchange_empty_hint()}
    </p>
  {/if}
  <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
    {#if showLast && last}
      <p class="text-muted-foreground min-w-0 text-xs text-pretty">
        {m.cost_exchange_last({
          rate: last.rate,
          date: formatDay(last.date),
        })}
      </p>
    {:else}
      <span></span>
    {/if}
    {#if !view.empty}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onclick={() => (draft = withRate(""))}
      >
        {m.cost_exchange_clear()}
      </Button>
    {/if}
  </div>
</fieldset>
