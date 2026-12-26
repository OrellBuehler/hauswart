<script lang="ts">
  import { resolve } from "$app/paths";
  import type { DuePeriod } from "#lib/api/enums.ts";
  import type { Dashboard } from "#lib/api/schemas/dashboard.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { DEFAULT_FILTERS, taskFilterQuery } from "#lib/tasks/filters.ts";
  import { cn } from "#lib/utils.ts";

  let {
    counts,
    preparationsId,
  }: {
    counts: Dashboard["counts"];
    /** The heading of the preparations on the same page: they have no list of their own. */
    preparationsId: string;
  } = $props();

  const listHref = (due: DuePeriod) =>
    resolve(`tasks${taskFilterQuery({ ...DEFAULT_FILTERS, due })}`);

  const tiles = $derived([
    {
      key: "overdue",
      label: m.dashboard_overdue(),
      value: counts.overdue,
      href: listHref("overdue"),
    },
    {
      key: "today",
      label: m.dashboard_today(),
      value: counts.today,
      href: listHref("today"),
    },
    {
      key: "week",
      label: m.dashboard_this_week(),
      value: counts.thisWeek,
      href: listHref("thisWeek"),
    },
    {
      key: "preparations",
      label: m.dashboard_preparations(),
      value: counts.preparations,
      href: counts.preparations > 0 ? `#${preparationsId}` : null,
    },
  ]);

  const box = "bg-card shadow-card block min-w-0 rounded-xl border px-4 py-3";
</script>

{#snippet content(tile: (typeof tiles)[number])}
  <span class="text-muted-foreground block text-xs font-medium break-words">
    {tile.label}
  </span>
  <span
    class={cn(
      "mt-1 block text-2xl font-semibold tabular-nums",
      tile.key === "overdue" && tile.value > 0 && "text-destructive",
    )}
  >
    {tile.value}
  </span>
{/snippet}

<ul class="grid grid-cols-2 gap-3 lg:grid-cols-4">
  {#each tiles as tile (tile.key)}
    <li class="min-w-0">
      {#if tile.href}
        <!-- eslint-disable svelte/no-navigation-without-resolve -- the address is resolved above -->
        <a
          href={tile.href}
          class={cn(
            box,
            "hover:bg-accent active:bg-accent focus-visible:ring-ring/50 transition-colors outline-none focus-visible:ring-[3px]",
          )}
        >
          {@render content(tile)}
        </a>
        <!-- eslint-enable svelte/no-navigation-without-resolve -->
      {:else}
        <div class={box}>{@render content(tile)}</div>
      {/if}
    </li>
  {/each}
</ul>
