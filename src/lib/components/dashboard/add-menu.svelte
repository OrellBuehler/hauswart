<script lang="ts">
  import CoinsIcon from "@lucide/svelte/icons/coins";
  import GaugeIcon from "@lucide/svelte/icons/gauge";
  import ListChecksIcon from "@lucide/svelte/icons/list-checks";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import ReceiptIcon from "@lucide/svelte/icons/receipt";
  import WrenchIcon from "@lucide/svelte/icons/wrench";
  import { toast } from "svelte-sonner";
  import { resolve } from "$app/paths";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Vehicle } from "#lib/api/schemas/vehicles.ts";
  import Fab from "#lib/components/app/fab.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import OdometerDialog from "#lib/components/vehicles/odometer-dialog.svelte";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    cars,
    today,
    canBook,
  }: {
    /** The household's cars: each gets an entry for its odometer. */
    cars: { id: string; name: string }[];
    today: string;
    /** The person may book costs and hand in receipts. */
    canBook: boolean;
  } = $props();

  const links = $derived([
    ...(canBook
      ? [
          {
            href: resolve("costs/quick"),
            label: m.dashboard_costs_quick(),
            icon: CoinsIcon,
          },
          {
            href: resolve("costs/quick?mode=receipt"),
            label: m.receipts_submit(),
            icon: ReceiptIcon,
          },
        ]
      : []),
    {
      href: resolve("defects/new"),
      label: m.defect_new(),
      icon: WrenchIcon,
    },
    { href: resolve("tasks/new"), label: m.task_new(), icon: ListChecksIcon },
  ]);

  let vehicle = $state.raw<Vehicle | null>(null);
  let recordOpen = $state(false);

  async function recordOdometer(id: string) {
    try {
      vehicle = await api.call(endpoints.vehiclesGet, { params: { id } });
      recordOpen = true;
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  }
</script>

{#snippet items()}
  <DropdownMenu.Content align="end" class="min-w-56">
    {#each links as link (link.href)}
      <DropdownMenu.Item class="min-h-10">
        {#snippet child({ props })}
          <a href={link.href} {...props}>
            <link.icon />
            {link.label}
          </a>
        {/snippet}
      </DropdownMenu.Item>
    {/each}
    {#each cars as car (car.id)}
      <DropdownMenu.Item
        class="min-h-10"
        onSelect={() => recordOdometer(car.id)}
      >
        <GaugeIcon />
        <span class="wrap-anywhere">
          {cars.length === 1
            ? m.vehicle_record_odometer()
            : m.dashboard_add_odometer({ car: car.name })}
        </span>
      </DropdownMenu.Item>
    {/each}
  </DropdownMenu.Content>
{/snippet}

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button {...props} size="lg" class="max-md:hidden">
        <PlusIcon />
        {m.common_add()}
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  {@render items()}
</DropdownMenu.Root>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Fab {...props} label={m.common_add()} />
    {/snippet}
  </DropdownMenu.Trigger>
  {@render items()}
</DropdownMenu.Root>

{#if vehicle}
  <OdometerDialog
    bind:open={recordOpen}
    assetId={vehicle.assetId}
    unit={vehicle.odometerUnit}
    {today}
    latest={vehicle.odometer}
    onsaved={invalidateAfterOverlay}
  />
{/if}
