<script lang="ts">
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { CostForecastItem } from "#lib/api/schemas/cost-forecast.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import NumberField from "#lib/components/tasks/number-field.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import {
    lifeYearsError,
    lifeYearsHint,
    priceText,
    readPrice,
  } from "#lib/costs/forecast-values.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";

  let {
    open = $bindable(false),
    item,
    onsaved,
  }: {
    open?: boolean;
    /** A line of the source `task` or `replacement`. */
    item: CostForecastItem | undefined;
    /** Runs after saving (the dialog is already closing). */
    onsaved: () => void | Promise<void>;
  } = $props();

  let price = $state("");
  let years = $state<number | undefined>();
  let errors = $state<Record<string, string | undefined>>({});
  let opened = $state("");

  const device = $derived(item?.source === "replacement");
  const currency = $derived(item?.currency ?? "");
  const entered = $derived(item?.basis === "expected");
  const usual = $derived(item?.life?.entered ? null : item?.life?.years);
  const snapshot = $derived(JSON.stringify([price, years ?? null]));

  $effect(() => {
    if (!open) return;
    untrack(() => {
      price = entered ? priceText(item?.amountMinor, currency) : "";
      years = item?.life?.entered ? item.life.years : undefined;
      errors = {};
      opened = JSON.stringify([price, years ?? null]);
    });
  });

  async function submit(): Promise<string | void> {
    if (!item) return;
    const read = readPrice(price, currency);
    errors = {
      price: read.error,
      years: device ? lifeYearsError(years) : undefined,
    };
    if (read.error !== undefined || errors.years) return m.form_check_fields();
    const money = read.minor === null ? null : currency;
    try {
      if (device) {
        await api.call(endpoints.assetsUpdate, {
          params: { id: item.ref },
          body: {
            expectedLifeYears: years ?? null,
            replacementCostMinor: read.minor,
            replacementCostCurrency: money,
          },
        });
      } else {
        await api.call(endpoints.tasksUpdate, {
          params: { id: item.ref },
          body: {
            expectedCostMinor: read.minor,
            expectedCostCurrency: money,
          },
        });
      }
    } catch (err) {
      const fields = apiFieldErrors(err);
      errors = {
        price: fields.replacementCostMinor ?? fields.expectedCostMinor,
        years: fields.expectedLifeYears,
      };
      throw err;
    }
    toast.success(m.forecast_values_saved_toast({ name: item.title }));
    await onsaved();
  }
</script>

<FormDialog
  bind:open
  title={device ? m.forecast_edit_device() : m.forecast_edit_task()}
  description={item?.title ?? ""}
  submitLabel={m.common_save()}
  onsubmit={submit}
  dirty={snapshot !== opened}
>
  {#if device}
    <Field
      id="forecast-years"
      label={m.asset_expected_life()}
      hint={lifeYearsHint(usual)}
      error={errors.years}
    >
      {#snippet children({ describedby, invalid })}
        <NumberField
          id="forecast-years"
          bind:value={years}
          placeholder={usual ? String(usual) : ""}
          {invalid}
          {describedby}
        />
      {/snippet}
    </Field>
  {/if}
  <Field
    id="forecast-price"
    label={device
      ? m.asset_replacement_cost({ currency })
      : m.task_expected_cost({ currency })}
    hint={device
      ? m.asset_replacement_cost_hint()
      : m.task_expected_cost_hint()}
    error={errors.price}
  >
    {#snippet children({ describedby, invalid })}
      <Input
        id="forecast-price"
        class="h-10 tabular-nums"
        inputmode="decimal"
        autocomplete="off"
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={price}
      />
    {/snippet}
  </Field>
</FormDialog>
