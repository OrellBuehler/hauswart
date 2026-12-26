<script lang="ts">
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import { resolve } from "$app/paths";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { Vehicle } from "#lib/api/schemas/vehicles.ts";
  import NoteText from "#lib/components/markdown/note-text.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { fuelLabels } from "#lib/vehicles/labels.ts";

  let {
    assetId,
    vehicle,
    books = [],
    canWrite,
  }: {
    assetId: string;
    vehicle: Vehicle;
    /** Every cost book, to name the one the vehicle's fuel fills are booked into. */
    books?: CostBook[];
    canWrite: boolean;
  } = $props();

  const costBook = $derived(books.find((b) => b.id === vehicle.costBookId));
  const facts = $derived(
    (
      [
        [m.vehicle_vin(), vehicle.vin],
        [m.vehicle_registration_number(), vehicle.registrationNumber],
        [
          m.vehicle_first_registration(),
          vehicle.firstRegistration
            ? formatDay(vehicle.firstRegistration)
            : null,
        ],
        [
          m.vehicle_fuel(),
          vehicle.fuelType ? fuelLabels[vehicle.fuelType]() : null,
        ],
        [m.vehicle_tire_summer(), vehicle.tireSizeSummer],
        [m.vehicle_tire_winter(), vehicle.tireSizeWinter],
        [m.vehicle_location(), vehicle.location],
        [
          m.vehicle_cost_book(),
          costBook
            ? costBook.archivedAt
              ? m.cost_book_archived_option({ name: costBook.name })
              : costBook.name
            : null,
        ],
      ] as const
    ).flatMap(([label, value]) => (value ? [[label, value] as const] : [])),
  );
</script>

<Card.Root>
  <Card.Header>
    <Card.Title class="flex items-center gap-2">
      <GaugeIcon class="text-muted-foreground size-5" aria-hidden="true" />
      {m.vehicle_card_title()}
    </Card.Title>
  </Card.Header>
  <Card.Content class="flex flex-col gap-5">
    {#if facts.length > 0}
      <dl
        class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm sm:gap-x-6"
      >
        {#each facts as [label, value] (label)}
          <div class="min-w-0">
            <dt class="text-muted-foreground text-xs">{label}</dt>
            <dd class="mt-0.5 font-medium wrap-anywhere">{value}</dd>
          </div>
        {/each}
      </dl>
    {:else if canWrite}
      <div class="flex flex-col items-start gap-2">
        <p class="text-muted-foreground text-sm text-pretty">
          {m.vehicle_facts_empty()}
        </p>
        <Button
          href={resolve(`assets/${assetId}/edit`)}
          variant="outline"
          size="sm"
        >
          <PencilIcon />{m.vehicle_facts_edit()}
        </Button>
      </div>
    {/if}

    {#if vehicle.notes}
      <div class="border-t pt-4">
        <h3 class="text-muted-foreground mb-1.5 text-sm">
          {m.vehicle_notes()}
        </h3>
        <NoteText html={vehicle.notesHtml} text={vehicle.notes} />
      </div>
    {/if}
  </Card.Content>
</Card.Root>
