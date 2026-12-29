<script lang="ts">
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import TrendingUpIcon from "@lucide/svelte/icons/trending-up";
  import { refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import type { CostForecastChoice } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { CostForecastItem } from "#lib/api/schemas/cost-forecast.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import ForecastItemRow from "#lib/components/costs/forecast-item-row.svelte";
  import ForecastMonths from "#lib/components/costs/forecast-months.svelte";
  import ForecastSwatch from "#lib/components/costs/forecast-swatch.svelte";
  import ForecastValuesDialog from "#lib/components/costs/forecast-values-dialog.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Collapsible from "#lib/components/ui/collapsible/index.js";
  import {
    forecastAreaIcons,
    forecastAreaLabels,
    forecastGroups,
  } from "#lib/costs/forecast.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDay } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const forecast = $derived(data.forecast);
  const groups = $derived(forecastGroups(forecast));
  const total = $derived(forecast.certainMinor + forecast.estimatedMinor);
  const money = (value: number) => formatMoney(value, forecast.currency);
  const canChoose = $derived(data.scopes.includes("costs:write"));
  const canEdit = $derived(data.scopes.includes("write"));
  const nothing = $derived(
    forecast.items.length === 0 && forecast.assetsWithoutDate.length === 0,
  );

  let busy = $state(false);
  let editOpen = $state(false);
  let editing = $state<CostForecastItem | undefined>();

  const keyOf = (item: CostForecastItem) => `${item.source}:${item.ref}`;

  async function choose(
    item: CostForecastItem,
    choice: CostForecastChoice | null,
  ) {
    if (busy) return;
    busy = true;
    try {
      await api.call(endpoints.costForecastChoose, {
        body: { source: item.source, ref: item.ref, choice },
      });
      const name = item.title;
      toast.success(
        choice === "exclude"
          ? m.forecast_excluded_toast({ name })
          : choice === "include"
            ? m.forecast_included_toast({ name })
            : m.forecast_restored_toast({ name }),
      );
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      busy = false;
    }
  }

  function edit(item: CostForecastItem) {
    editing = item;
    editOpen = true;
  }
</script>

<svelte:head>
  <title>{m.forecast_title()} · {m.nav_costs()} · {m.app_name()}</title>
</svelte:head>

{#snippet rows(items: CostForecastItem[])}
  <ul class="flex flex-col divide-y">
    {#each items as item (keyOf(item))}
      <ForecastItemRow
        {item}
        {busy}
        onchoose={canChoose ? (choice) => choose(item, choice) : undefined}
        onedit={canEdit ? () => edit(item) : undefined}
      />
    {/each}
  </ul>
{/snippet}

<div class="flex flex-col gap-6">
  <div class="max-md:hidden">
    <a
      href={resolve("costs")}
      class="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 -ms-1 inline-flex min-h-10 items-center gap-1.5 rounded px-1 text-sm outline-none focus-visible:ring-[3px]"
    >
      <ArrowLeftIcon class="size-4" aria-hidden="true" />
      {m.cost_back()}
    </a>
  </div>

  <PageHeader
    title={m.forecast_title()}
    description={m.forecast_description()}
  />

  {#if nothing}
    <EmptyState
      icon={TrendingUpIcon}
      title={m.forecast_empty_title()}
      description={m.forecast_empty_body()}
    />
  {:else}
    <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <div class="flex min-w-0 flex-col gap-4">
        <Card.Root class="gap-4">
          <Card.Header>
            <Card.Description>
              {m.forecast_period({
                from: formatDay(forecast.from),
                to: formatDay(forecast.to),
              })}
            </Card.Description>
            <Card.Title class="text-3xl font-semibold tabular-nums">
              {money(total)}
            </Card.Title>
            <p class="text-muted-foreground text-sm tabular-nums">
              {m.forecast_per_month({ amount: money(Math.round(total / 12)) })}
            </p>
          </Card.Header>
          <Card.Content class="flex flex-col gap-3 text-sm">
            <dl class="flex flex-col gap-2">
              {#each [["certain", m.forecast_certain(), m.forecast_certain_hint(), forecast.certainMinor], ["estimated", m.forecast_estimated(), m.forecast_estimated_hint(), forecast.estimatedMinor]] as const as [certainty, label, hint, value] (certainty)}
                <div class="flex items-start gap-2">
                  <dt class="flex min-w-0 flex-1 items-start gap-2">
                    <span class="flex h-[1lh] items-center">
                      <ForecastSwatch {certainty} />
                    </span>
                    <span class="flex min-w-0 flex-col">
                      <span class="font-medium">{label}</span>
                      <span class="text-muted-foreground text-xs text-pretty">
                        {hint}
                      </span>
                    </span>
                  </dt>
                  <dd class="font-medium whitespace-nowrap tabular-nums">
                    {money(value)}
                  </dd>
                </div>
              {/each}
            </dl>
            {#if forecast.possibleMinor > 0}
              <p
                class="text-muted-foreground border-t pt-3 text-xs text-pretty tabular-nums"
              >
                {m.forecast_possible_note({
                  amount: money(forecast.possibleMinor),
                })}
              </p>
            {/if}
          </Card.Content>
        </Card.Root>

        <ForecastMonths {forecast} />
      </div>

      <div class="flex min-w-0 flex-col gap-4">
        {#if groups.areas.length > 0}
          <Card.Root class="gap-4">
            <Card.Header>
              <Card.Title class="text-base">
                {m.forecast_areas_title()}
              </Card.Title>
            </Card.Header>
            <Card.Content class="flex flex-col gap-5">
              {#each groups.areas as group (group.area)}
                {@const Icon = forecastAreaIcons[group.area]}
                <section class="flex flex-col">
                  <h3
                    class="flex items-center justify-between gap-3 border-b pb-2 text-sm font-semibold"
                  >
                    <span class="flex min-w-0 items-center gap-2">
                      <Icon
                        class="text-muted-foreground size-4 shrink-0"
                        aria-hidden="true"
                      />
                      {forecastAreaLabels[group.area]()}
                    </span>
                    <span class="whitespace-nowrap tabular-nums">
                      {money(group.totalMinor)}
                    </span>
                  </h3>
                  {@render rows(group.items)}
                </section>
              {/each}
            </Card.Content>
          </Card.Root>
        {/if}

        {#each [["no_amount", m.forecast_no_amount_title(), m.forecast_no_amount_hint(), groups.noAmount], ["possible", m.forecast_possible_title(), m.forecast_possible_hint(), groups.possible]] as const as [state, title, hint, items] (state)}
          {#if items.length > 0}
            <Card.Root class="gap-2">
              <Card.Header>
                <Card.Title class="text-base">{title}</Card.Title>
                <Card.Description class="text-pretty">{hint}</Card.Description>
              </Card.Header>
              <Card.Content>{@render rows([...items])}</Card.Content>
            </Card.Root>
          {/if}
        {/each}

        {#if forecast.assetsWithoutDate.length > 0}
          <Card.Root class="gap-3">
            <Card.Header>
              <Card.Title class="text-base">
                {m.forecast_undated_title()}
              </Card.Title>
              <Card.Description class="text-pretty">
                {m.forecast_undated_hint()}
              </Card.Description>
            </Card.Header>
            <Card.Content>
              <ul class="flex flex-wrap gap-2 text-sm">
                {#each forecast.assetsWithoutDate as asset (asset.id)}
                  <li class="min-w-0">
                    <a
                      href={resolve(
                        canEdit
                          ? `assets/${encodeURIComponent(asset.id)}/edit`
                          : `assets/${encodeURIComponent(asset.id)}`,
                      )}
                      class="hover:bg-accent focus-visible:ring-ring/50 inline-flex min-h-9 items-center rounded-md border px-3 py-1 wrap-anywhere outline-none focus-visible:ring-[3px] pointer-coarse:min-h-10"
                    >
                      {asset.name}
                    </a>
                  </li>
                {/each}
              </ul>
            </Card.Content>
          </Card.Root>
        {/if}

        {#if groups.leftOut.length > 0}
          <Collapsible.Root class="flex min-w-0 flex-col">
            <Collapsible.Trigger
              type="button"
              class="focus-visible:ring-ring/50 flex min-h-12 w-full items-center gap-2 rounded-md px-1 text-start text-sm outline-none focus-visible:ring-[3px] [&[data-state=open]>svg]:rotate-180"
            >
              <span class="flex-1 font-medium">
                {m.forecast_left_out_title()}
                <span class="text-muted-foreground font-normal">
                  · {m.forecast_left_out_count({
                    count: groups.leftOut.length,
                  })}
                </span>
              </span>
              <ChevronDownIcon
                class="text-muted-foreground size-4 shrink-0 transition-transform motion-reduce:transition-none"
                aria-hidden="true"
              />
            </Collapsible.Trigger>
            <Collapsible.Content class="flex flex-col gap-1 px-1">
              <p class="text-muted-foreground text-xs text-pretty">
                {m.forecast_left_out_hint()}
              </p>
              {@render rows(groups.leftOut)}
            </Collapsible.Content>
          </Collapsible.Root>
        {/if}

        <p class="text-muted-foreground px-1 text-xs text-pretty">
          {m.forecast_tasks_hint()}
        </p>
      </div>
    </div>
  {/if}
</div>

<ForecastValuesDialog
  bind:open={editOpen}
  item={editing}
  onsaved={() => invalidateAfterOverlay()}
/>
