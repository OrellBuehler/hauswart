<script lang="ts">
  import type { CostForecastMonth } from "#lib/api/schemas/cost-forecast.ts";
  import {
    chartTop,
    monthSummary,
    monthTitle,
    monthTotal,
  } from "#lib/costs/forecast.ts";
  import { monthName } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import ForecastFill from "./forecast-fill.svelte";
  import ForecastSwatch from "./forecast-swatch.svelte";

  let {
    months,
    currency,
    selected,
    onselect,
  }: {
    months: CostForecastMonth[];
    currency: string;
    /** `YYYY-MM` */
    selected: string;
    onselect: (month: string) => void;
  } = $props();

  const top = $derived(chartTop(months));
  const height = (value: number) => `height: ${(value / top) * 100}%`;
  const yearOf = (month: string, index: number) =>
    index === 0 || month.endsWith("-01") ? `’${month.slice(2, 4)}` : "";
</script>

<div class="flex flex-col gap-1">
  <p class="text-muted-foreground text-xs tabular-nums" aria-hidden="true">
    {formatMoney(top, currency)}
  </p>
  <div class="relative">
    <div class="absolute inset-x-0 top-0 h-40" aria-hidden="true">
      <div class="absolute inset-x-0 top-0 border-t border-dashed"></div>
      <div class="absolute inset-x-0 top-1/2 border-t border-dashed"></div>
      <div class="absolute inset-x-0 bottom-0 border-t"></div>
    </div>
    <div
      class="relative grid"
      style="grid-template-columns: repeat({months.length}, minmax(0, 1fr))"
      role="group"
      aria-label={m.forecast_by_month()}
    >
      {#each months as month, index (month.month)}
        {@const active = month.month === selected}
        <button
          type="button"
          class={cn(
            "group hover:bg-accent/60 focus-visible:ring-ring/50 relative flex min-w-0 flex-col items-stretch rounded-md outline-none focus-visible:z-10 focus-visible:ring-[3px]",
            active && "bg-accent",
          )}
          aria-pressed={active}
          aria-label={monthSummary(month, currency)}
          onclick={() => onselect(month.month)}
        >
          <span class="flex h-40 flex-col items-center justify-end gap-0.5">
            {#if month.estimatedMinor > 0}
              <ForecastFill
                certain={false}
                class="min-h-1 w-3/5 max-w-6 rounded-t-sm"
                style={height(month.estimatedMinor)}
              />
            {/if}
            {#if month.certainMinor > 0}
              <ForecastFill
                certain
                class={cn(
                  "min-h-0.5 w-3/5 max-w-6",
                  month.estimatedMinor === 0 && "rounded-t-sm",
                )}
                style={height(month.certainMinor)}
              />
            {/if}
          </span>
          <span
            class={cn(
              "flex flex-col items-center py-1 text-xs leading-tight",
              active ? "font-semibold" : "text-muted-foreground",
            )}
          >
            <span class="sm:hidden">
              {monthName(Number(month.month.slice(5)), "short").slice(0, 1)}
            </span>
            <span class="max-sm:hidden">
              {monthName(Number(month.month.slice(5)), "short")}
            </span>
            <span class="text-muted-foreground min-h-[1lh] font-normal">
              {yearOf(month.month, index)}
            </span>
          </span>
          <span
            class={cn(
              "bg-popover text-popover-foreground pointer-events-none absolute top-0 z-20 hidden w-max flex-col gap-1 rounded-lg border px-3 py-2 text-start text-xs shadow-md",
              "group-hover:flex group-focus-visible:flex pointer-coarse:hidden",
              index < months.length / 2 ? "start-full" : "end-full",
            )}
            aria-hidden="true"
          >
            <span class="font-medium">{monthTitle(month.month)}</span>
            <span class="text-sm font-semibold tabular-nums">
              {formatMoney(monthTotal(month), currency)}
            </span>
            {#each [["certain", month.certainMinor, m.forecast_certain()], ["estimated", month.estimatedMinor, m.forecast_estimated()]] as const as [certainty, value, label] (certainty)}
              {#if value > 0}
                <span class="flex items-center gap-1.5">
                  <ForecastSwatch {certainty} />
                  <span class="text-muted-foreground flex-1">{label}</span>
                  <span class="ps-3 tabular-nums">
                    {formatMoney(value, currency)}
                  </span>
                </span>
              {/if}
            {/each}
          </span>
        </button>
      {/each}
    </div>
  </div>
</div>
