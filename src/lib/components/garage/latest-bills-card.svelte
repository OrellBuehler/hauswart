<script lang="ts">
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { resolve } from "$app/paths";
  import type { CostEntry } from "#lib/api/schemas/costs.ts";
  import EmptySection from "#lib/components/app/empty-section.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { categoryLabels } from "#lib/costs/labels.ts";
  import { formatDay } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { newVehicleCostHref } from "#lib/vehicles/links.ts";

  let {
    assetId,
    entries,
    canAddCost,
  }: {
    assetId: string;
    /** The newest cost entries of the vehicle, newest first. */
    entries: CostEntry[];
    canAddCost: boolean;
  } = $props();
</script>

{#if entries.length === 0}
  <EmptySection
    title={m.garage_bills_title()}
    note={m.garage_bills_empty_title()}
  >
    {#snippet actions()}
      {#if canAddCost}
        <Button href={newVehicleCostHref(assetId)} size="sm" variant="outline">
          <PlusIcon />{m.vehicle_costs_add()}
        </Button>
      {/if}
    {/snippet}
  </EmptySection>
{:else}
  <Card.Root>
    <Card.Header>
      <Card.Title>{m.garage_bills_title()}</Card.Title>
      <Card.Description>{m.garage_bills_description()}</Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-4">
      <ul class="divide-y rounded-lg border">
        {#each entries as entry (entry.id)}
          <li>
            <a
              href={resolve(`costs/${encodeURIComponent(entry.id)}`)}
              class="hover:bg-accent/50 focus-visible:ring-ring/50 flex items-center justify-between gap-3 px-4 py-3 transition-colors outline-none first:rounded-t-lg last:rounded-b-lg focus-visible:ring-[3px]"
            >
              <span class="min-w-0">
                <span class="block truncate text-sm font-medium">
                  {entry.title}
                </span>
                <span
                  class="text-muted-foreground block truncate text-xs tabular-nums"
                >
                  {formatDay(entry.date)} · {categoryLabels[entry.category]()}
                </span>
              </span>
              <span
                class="shrink-0 text-end text-sm font-medium whitespace-nowrap tabular-nums"
              >
                {formatMoney(entry.amountMinor, entry.currency)}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    </Card.Content>
  </Card.Root>
{/if}
