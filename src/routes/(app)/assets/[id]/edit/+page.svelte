<script lang="ts">
  import { resolve } from "$app/paths";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import AssetForm from "#lib/components/assets/asset-form.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { garageHref } from "#lib/garage/links.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  /** A vehicle's page is in the Garage. */
  const backHref = $derived(
    data.asset.kind === "vehicle"
      ? garageHref(data.asset.id)
      : resolve(`assets/${data.asset.id}`),
  );
</script>

<svelte:head>
  <title>{m.asset_edit_title({ name: data.asset.name })} · {m.app_name()}</title
  >
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-4">
    <Button
      href={backHref}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-w-full max-md:hidden"
    >
      <ArrowLeftIcon /><span class="truncate">{data.asset.name}</span>
    </Button>
    <PageHeader
      class="wrap-anywhere"
      title={m.asset_edit_title({ name: data.asset.name })}
    />
  </div>
  {#key data.asset.id}
    <AssetForm
      rooms={data.rooms}
      books={data.books}
      asset={data.asset}
      vehicle={data.vehicle}
      cars={data.cars}
      today={data.today}
      currency={data.currency}
    />
  {/key}
</div>
