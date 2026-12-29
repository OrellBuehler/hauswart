<script lang="ts">
  import ChevronLeftIcon from "@lucide/svelte/icons/chevron-left";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import type { CostForecast } from "#lib/api/schemas/cost-forecast.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import {
    firstMonth,
    forecastItemHref,
    monthPart,
    monthTitle,
    monthTotal,
    paymentsOf,
  } from "#lib/costs/forecast.ts";
  import { formatDateShort } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import ForecastChart from "./forecast-chart.svelte";
  import ForecastSwatch from "./forecast-swatch.svelte";

  let { forecast }: { forecast: CostForecast } = $props();

  let chosen = $state<string | undefined>();
  const index = $derived.by(() => {
    const at = (month: string | undefined) =>
      forecast.months.findIndex((entry) => entry.month === month);
    const found = at(chosen);
    return found >= 0 ? found : at(firstMonth(forecast.months));
  });
  const month = $derived(forecast.months[index]!);
  const payments = $derived(paymentsOf(forecast, month.month));
  const part = $derived(monthPart(month));
  const step = (delta: number) => {
    chosen = forecast.months[index + delta]?.month ?? month.month;
  };
</script>

<Card.Root class="gap-4">
  <Card.Header>
    <Card.Title class="text-base">{m.forecast_by_month()}</Card.Title>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    <ForecastChart
      months={forecast.months}
      currency={forecast.currency}
      selected={month.month}
      onselect={(next) => (chosen = next)}
    />

    <div class="flex items-center gap-2">
      <Button
        variant="outline"
        size="icon-lg"
        aria-label={m.budgets_prev_month()}
        disabled={index === 0}
        onclick={() => step(-1)}
      >
        <ChevronLeftIcon />
      </Button>
      <div class="min-w-0 flex-1 text-center" aria-live="polite">
        <h3 class="text-sm font-semibold">
          {monthTitle(month.month)}
          {#if part}
            <span class="text-muted-foreground font-normal">({part})</span>
          {/if}
        </h3>
        <p class="text-sm tabular-nums">
          {formatMoney(monthTotal(month), forecast.currency)}
        </p>
      </div>
      <Button
        variant="outline"
        size="icon-lg"
        aria-label={m.budgets_next_month()}
        disabled={index === forecast.months.length - 1}
        onclick={() => step(1)}
      >
        <ChevronRightIcon />
      </Button>
    </div>

    {#if payments.length === 0}
      <p class="text-muted-foreground text-center text-sm">
        {m.forecast_month_empty()}
      </p>
    {:else}
      <ul class="flex flex-col divide-y text-sm">
        {#each payments as payment (payment.key)}
          <li class="flex items-baseline gap-2 py-2 sm:gap-3">
            <span
              class="text-muted-foreground w-12 shrink-0 text-xs whitespace-nowrap tabular-nums"
            >
              {formatDateShort(payment.date, {
                today: payment.date,
                weekday: false,
              })}
            </span>
            <span class="min-w-0 flex-1 wrap-anywhere">
              <a
                href={forecastItemHref(payment.item)}
                class="tap-area focus-visible:ring-ring/50 rounded underline-offset-4 outline-none hover:underline focus-visible:ring-[3px]"
              >
                {payment.item.title}
              </a>
            </span>
            <span
              class="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums"
            >
              <ForecastSwatch
                certainty={payment.certain ? "certain" : "estimated"}
              />
              <span class="sr-only">
                {payment.certain
                  ? m.forecast_certain()
                  : m.forecast_estimated()}
              </span>
              {formatMoney(payment.amountMinor, forecast.currency)}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </Card.Content>
</Card.Root>
