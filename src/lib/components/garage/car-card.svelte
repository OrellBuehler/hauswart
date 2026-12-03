<script lang="ts">
  import CarIcon from "@lucide/svelte/icons/car";
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import ListChecksIcon from "@lucide/svelte/icons/list-checks";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { VehicleStats } from "#lib/api/schemas/vehicle-stats.ts";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { formatDay } from "#lib/format.ts";
  import { garageHref } from "#lib/garage/links.ts";
  import { partIcon } from "#lib/garage/parts.ts";
  import { nextTaskWhen, type StatusTone } from "#lib/garage/status.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { formatOdometer } from "#lib/vehicles/format.ts";
  import { tireSeasonLabels } from "#lib/vehicles/labels.ts";
  import { cn } from "#lib/utils.ts";
  import PlateBadge from "#lib/components/vehicles/plate-badge.svelte";

  let {
    asset,
    stats,
  }: {
    asset: Asset;
    /** The statistics of the vehicle (mounted tires, next tasks); null for an archived one, which is not asked. */
    stats: VehicleStats | null;
  } = $props();

  const TiresIcon = partIcon("tires", null);

  let failed = $state(false);
  $effect(() => {
    void asset.photoUrl;
    failed = false;
  });

  const odometer = $derived(asset.vehicle?.odometer ?? null);
  const tires = $derived(stats?.tireSet ?? null);
  const nextTask = $derived(stats?.nextTasks[0] ?? null);
  const nextWhen = $derived(nextTask ? nextTaskWhen(nextTask) : null);

  const tones: Record<StatusTone, string> = {
    default: "text-muted-foreground",
    warning: "text-warning",
    danger: "text-destructive",
  };
</script>

<li
  class={cn(
    "bg-card hover:bg-accent/30 focus-within:ring-ring/50 relative flex min-w-0 flex-col overflow-hidden rounded-xl border transition-colors focus-within:ring-[3px]",
    asset.archivedAt && "opacity-75",
  )}
>
  <div
    class="bg-muted/40 relative flex aspect-16/9 items-center justify-center overflow-hidden"
  >
    {#if asset.photoUrl && !failed}
      <img
        src={asset.photoUrl}
        alt=""
        loading="lazy"
        decoding="async"
        class="absolute inset-0 size-full object-cover"
        onerror={() => (failed = true)}
      />
    {:else}
      <CarIcon
        class="text-muted-foreground size-14 opacity-50"
        aria-hidden="true"
      />
    {/if}
  </div>
  <div class="flex min-w-0 flex-1 flex-col gap-3 p-4">
    <div class="flex min-w-0 flex-col items-start gap-2">
      <h2 class="text-base font-semibold text-balance wrap-anywhere">
        <a
          href={garageHref(asset.id)}
          class="outline-none after:absolute after:inset-0"
        >
          {asset.name}
        </a>
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        {#if asset.vehicle?.plate}
          <PlateBadge plate={asset.vehicle.plate} />
        {/if}
        {#if asset.archivedAt}
          <Badge variant="secondary">{m.asset_archived()}</Badge>
        {/if}
      </div>
    </div>
    <ul class="flex flex-col gap-2 text-sm">
      <li class="flex items-start gap-2">
        <GaugeIcon
          class="text-muted-foreground mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        {#if odometer}
          <span class="min-w-0 wrap-anywhere tabular-nums">
            <span class="font-medium">
              {formatOdometer(odometer.value, odometer.unit)}
            </span>
            <span class="text-muted-foreground text-xs">
              {m.vehicle_odometer_as_of({ date: formatDay(odometer.date) })}
            </span>
          </span>
        {:else}
          <span class="text-muted-foreground">
            {m.garage_card_odometer_none()}
          </span>
        {/if}
      </li>
      {#if stats}
        <li class="flex items-start gap-2">
          <TiresIcon
            class="text-muted-foreground mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          {#if tires}
            <span
              class={cn(
                "min-w-0 wrap-anywhere",
                tires.treadWarning && tones.warning,
              )}
            >
              {tireSeasonLabels[tires.season]()}
            </span>
          {:else}
            <span class="text-muted-foreground">
              {m.garage_status_tires_unmounted()}
            </span>
          {/if}
        </li>
        <li class="flex items-start gap-2">
          <ListChecksIcon
            class="text-muted-foreground mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          {#if nextTask && nextWhen}
            <span class="min-w-0 wrap-anywhere">
              <span class="font-medium">{nextTask.title}</span>
              <span class={cn("text-xs tabular-nums", tones[nextWhen.tone])}>
                {nextWhen.text}
              </span>
            </span>
          {:else}
            <span class="text-muted-foreground">
              {m.garage_card_no_tasks()}
            </span>
          {/if}
        </li>
      {/if}
    </ul>
  </div>
</li>
