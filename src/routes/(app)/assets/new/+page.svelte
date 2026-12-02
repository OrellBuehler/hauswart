<script lang="ts">
  import { resolve } from "$app/paths";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import AssetForm from "#lib/components/assets/asset-form.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { garageListHref } from "#lib/garage/links.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const isPlant = $derived(data.kind === "plant");
  const isVehicle = $derived(data.kind === "vehicle");
  const backHref = $derived(
    isPlant
      ? resolve("plants")
      : isVehicle
        ? garageListHref()
        : resolve("inventory"),
  );
  const backLabel = $derived(
    isPlant ? m.nav_plants() : isVehicle ? m.nav_garage() : m.nav_inventory(),
  );
  const heading = $derived(
    isPlant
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
    <PageHeader title={heading} description={m.asset_create_description()} />
  </div>
  {#key data.kind}
    <AssetForm
      rooms={data.rooms}
      books={data.books}
      today={data.today}
      initialKind={data.kind}
      initialRoomId={data.roomId}
    />
  {/key}
</div>
