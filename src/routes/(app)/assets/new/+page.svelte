<script lang="ts">
  import { resolve } from "$app/paths";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import AssetForm from "#lib/components/assets/asset-form.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { garageHref, garageListHref } from "#lib/garage/links.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const isPlant = $derived(data.kind === "plant");
  const isVehicle = $derived(data.kind === "vehicle");
  /** Started from the accessories of a car (`?vehicle=`): back leads there, and the form is the one for an accessory. */
  const parent = $derived(data.parent);
  const backHref = $derived(
    parent
      ? garageHref(parent.id, "accessories")
      : isPlant
        ? resolve("plants")
        : isVehicle
          ? garageListHref()
          : resolve("inventory"),
  );
  const backLabel = $derived(
    parent
      ? parent.name
      : isPlant
        ? m.nav_plants()
        : isVehicle
          ? m.nav_garage()
          : m.nav_inventory(),
  );
  const heading = $derived(
    parent
      ? m.garage_accessories_add()
      : isPlant
        ? m.plants_create()
        : isVehicle
          ? m.vehicle_create()
          : m.inventory_create(),
  );
</script>

<svelte:head>
  <title>
    {heading} · {m.app_name()}
  </title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-4">
    <Button
      href={backHref}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-md:hidden"
    >
      <ArrowLeftIcon />{backLabel}
    </Button>
    <PageHeader
      title={heading}
      keepDescription
      description={parent
        ? m.garage_accessories_create_description({ vehicle: parent.name })
        : m.asset_create_description()}
    />
  </div>
  {#key `${data.kind}:${data.parent?.id}`}
    <AssetForm
      rooms={data.rooms}
      books={data.books}
      cars={data.cars}
      today={data.today}
      currency={data.currency}
      initialKind={data.kind}
      initialRoomId={data.roomId}
      initialParentId={data.parent?.id ?? null}
    />
  {/key}
</div>
