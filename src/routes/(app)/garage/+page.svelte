<script lang="ts">
  import CarIcon from "@lucide/svelte/icons/car";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { newAssetHref } from "#lib/assets/links.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import Fab from "#lib/components/app/fab.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import CarCard from "#lib/components/garage/car-card.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  let showArchived = $state(false);

  const active = $derived(data.cars.filter(({ asset }) => !asset.archivedAt));
  const hasArchived = $derived(active.length < data.cars.length);
  const visible = $derived(showArchived ? data.cars : active);
</script>

<svelte:head>
  <title>{m.nav_garage()} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader title={m.nav_garage()} description={m.garage_description()}>
    {#snippet actions()}
      <Button href={newAssetHref("vehicle")} class="max-md:hidden">
        <PlusIcon />{m.vehicle_create()}
      </Button>
    {/snippet}
  </PageHeader>

  {#if data.cars.length === 0}
    <EmptyState
      icon={CarIcon}
      title={m.garage_empty_title()}
      description={m.garage_empty_body()}
    >
      {#snippet actions()}
        <Button href={newAssetHref("vehicle")}>
          <PlusIcon />{m.vehicle_create()}
        </Button>
      {/snippet}
    </EmptyState>
  {:else}
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p class="text-muted-foreground text-xs" aria-live="polite">
        {m.garage_count({ count: visible.length })}
      </p>
      {#if hasArchived}
        <div class="flex items-center gap-2">
          <Switch id="garage-archived" bind:checked={showArchived} />
          <Label for="garage-archived" class="font-normal">
            {m.garage_show_archived()}
          </Label>
        </div>
      {/if}
    </div>

    {#if visible.length === 0}
      <EmptyState
        icon={CarIcon}
        title={m.garage_archived_only_title()}
        description={m.garage_archived_only_body()}
      >
        {#snippet actions()}
          <Button href={newAssetHref("vehicle")}>
            <PlusIcon />{m.vehicle_create()}
          </Button>
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {#each visible as { asset, stats } (asset.id)}
          <CarCard {asset} {stats} />
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<Fab href={newAssetHref("vehicle")} label={m.vehicle_create()} />
