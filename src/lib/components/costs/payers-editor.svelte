<script lang="ts">
  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import type { CostPerson } from "#lib/costs/people.ts";
  import {
    payerView,
    withPayerInput,
    withPayerRest,
    type PayerInputs,
  } from "#lib/costs/payers.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let {
    id,
    inputs = $bindable(),
    people,
    amountMinor,
    currency,
    error,
    class: className,
  }: {
    id: string;
    /** What the person typed per person id; until they type, the amounts follow the entry's amount. */
    inputs: PayerInputs;
    people: readonly CostPerson[];
    /** The entry's signed amount when it is known and valid. */
    amountMinor: number | undefined;
    currency: string;
    error?: string | undefined;
    class?: string;
  } = $props();

  const ctx = $derived({
    amountMinor,
    ids: people.map((p) => p.id),
    currency,
  });
  const view = $derived(payerView(inputs, ctx));
  const unit = $derived(/^[A-Z]{3}$/.test(currency) ? currency : "");
</script>

<fieldset
  class={cn("flex flex-col gap-3 rounded-lg border p-3", className)}
  aria-describedby={error ? `${id}-error` : `${id}-total`}
>
  <legend class="sr-only">{m.cost_payers_title()}</legend>
  <p class="text-muted-foreground text-xs text-pretty">
    {m.cost_payers_hint()}
  </p>
  <ul class="flex flex-col gap-3">
    {#each view.fields as field (field.id)}
      {@const person = people.find((p) => p.id === field.id)}
      {@const name = person?.displayName ?? m.cost_person_unknown()}
      <li class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3">
        <Label
          id={`${id}-${field.id}-name`}
          for={`${id}-${field.id}`}
          class="block max-w-full truncate leading-snug font-normal"
        >
          {name}
          {#if person?.outside}
            <span class="text-muted-foreground text-xs">
              {m.cost_person_outside()}
            </span>
          {/if}
          {#if person?.archived}
            <span class="text-muted-foreground text-xs">
              {m.cost_person_archived()}
            </span>
          {/if}
        </Label>
        <div class="relative w-36">
          <Input
            id={`${id}-${field.id}`}
            type="text"
            inputmode="decimal"
            autocomplete="off"
            class={cn("h-10 text-end tabular-nums", unit && "pe-12")}
            aria-invalid={field.invalid || Boolean(error) || undefined}
            aria-label={m.cost_payers_person({ name })}
            bind:value={
              () => field.value,
              (value) => (inputs = withPayerInput(inputs, field.id, value, ctx))
            }
          />
          <span
            class="text-muted-foreground pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-sm"
            aria-hidden="true"
          >
            {unit}
          </span>
        </div>
        {#if field.restMinor !== undefined}
          <div class="col-span-2 flex justify-end">
            <Button
              type="button"
              variant="link"
              size="sm"
              class="px-0 tabular-nums"
              aria-describedby={`${id}-${field.id}-name`}
              onclick={() => (inputs = withPayerRest(inputs, field.id, ctx))}
            >
              {m.cost_share_amounts_rest({
                amount: formatMoney(field.restMinor, currency),
              })}
            </Button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
  <p
    id={`${id}-total`}
    class={cn(
      "min-w-0 border-t pt-3 text-sm font-medium tabular-nums",
      view.status?.tone === "ok" ? "text-success" : "text-destructive",
    )}
    aria-live="polite"
  >
    {view.status?.text ?? ""}
  </p>
  {#if error && error !== view.status?.text}
    <p id={`${id}-error`} class="text-destructive text-xs text-pretty">
      {error}
    </p>
  {/if}
</fieldset>
