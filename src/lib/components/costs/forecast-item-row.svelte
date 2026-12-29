<script lang="ts">
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import EyeOffIcon from "@lucide/svelte/icons/eye-off";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import type { CostForecastChoice } from "#lib/api/enums.ts";
  import type { CostForecastItem } from "#lib/api/schemas/cost-forecast.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import {
    basisText,
    certaintyOf,
    forecastItemHref,
    forecastSourceLabels,
    hasForecastValues,
    leftOutText,
    lifeText,
    rhythmText,
  } from "#lib/costs/forecast.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import ForecastSwatch from "./forecast-swatch.svelte";

  let {
    item,
    busy = false,
    onchoose,
    onedit,
  }: {
    item: CostForecastItem;
    busy?: boolean;
    /** Decides whether the line counts; left out for a person who may not. */
    onchoose?: ((choice: CostForecastChoice | null) => void) | undefined;
    /** Opens the form for what a task or a device costs; left out for a person who may not. */
    onedit?: (() => void) | undefined;
  } = $props();

  const dated = $derived(item.payments.length > 0);
  const amount = $derived(
    item.amountMinor === null
      ? null
      : dated
        ? item.totalMinor
        : item.amountMinor,
  );
  const leftOut = $derived(leftOutText(item));
  const life = $derived(lifeText(item));
  const rhythm = $derived(rhythmText(item));
  const edit = $derived(hasForecastValues(item) ? onedit : undefined);
</script>

<li class="flex min-w-0 items-start gap-2 py-3">
  <div class="flex min-w-0 flex-1 flex-col gap-0.5 text-xs">
    <p class="text-sm font-medium wrap-anywhere">
      <a
        href={forecastItemHref(item)}
        class="tap-area focus-visible:ring-ring/50 rounded underline-offset-4 outline-none hover:underline focus-visible:ring-[3px]"
      >
        {item.title}
      </a>
    </p>
    {#if leftOut}
      <p class="text-muted-foreground text-pretty wrap-anywhere">
        {forecastSourceLabels[item.source]()}
        <span aria-hidden="true">·</span>
        {leftOut}
      </p>
      {#if onchoose && (item.state === "duplicate" || item.state === "excluded")}
        <div>
          <Button
            variant="outline"
            size="sm"
            class="mt-1.5"
            disabled={busy}
            onclick={() =>
              onchoose(item.state === "duplicate" ? "include" : null)}
          >
            {item.state === "duplicate"
              ? m.forecast_include()
              : m.forecast_restore()}
          </Button>
        </div>
      {/if}
    {:else}
      {#if item.amountMinor !== null}
        <p class="text-muted-foreground flex items-start gap-1.5 text-pretty">
          <span class="flex h-[1lh] items-center">
            <ForecastSwatch certainty={certaintyOf(item)} />
          </span>
          {basisText(item)}
        </p>
      {/if}
      {#if life}
        <p class="text-muted-foreground text-pretty">{life}</p>
      {/if}
      {#if rhythm}
        <p class="text-muted-foreground text-pretty tabular-nums">{rhythm}</p>
      {/if}
      {#if item.amountMinor === null && edit}
        <div>
          <Button variant="outline" size="sm" class="mt-1.5" onclick={edit}>
            {m.forecast_enter_price()}
          </Button>
        </div>
      {/if}
    {/if}
  </div>
  <p
    class={cn(
      "shrink-0 text-end text-sm whitespace-nowrap tabular-nums",
      leftOut || amount === null ? "text-muted-foreground" : "font-semibold",
    )}
  >
    {amount === null
      ? m.forecast_basis_unknown()
      : formatMoney(amount, item.currency)}
  </p>
  {#if !leftOut && (onchoose || edit)}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon"
            class="-me-2 -mt-1.5"
            aria-label={m.forecast_actions({ name: item.title })}
          >
            <EllipsisVerticalIcon />
          </Button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        {#if edit}
          <DropdownMenu.Item onclick={edit}>
            <PencilIcon />
            {item.source === "replacement"
              ? m.forecast_edit_device()
              : m.forecast_edit_task()}
          </DropdownMenu.Item>
        {/if}
        {#if onchoose}
          <DropdownMenu.Item
            disabled={busy}
            onSelect={() => onchoose("exclude")}
          >
            <EyeOffIcon />{m.forecast_exclude()}
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/if}
</li>
