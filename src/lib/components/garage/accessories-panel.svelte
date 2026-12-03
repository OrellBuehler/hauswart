<script lang="ts">
  import { goto, refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import LinkIcon from "@lucide/svelte/icons/link";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import LuggageIcon from "@lucide/svelte/icons/luggage";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import UnlinkIcon from "@lucide/svelte/icons/unlink";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import { warrantyStatus } from "#lib/assets/warranty.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import AssetPhoto from "#lib/components/assets/asset-photo.svelte";
  import WarrantyBadge from "#lib/components/assets/warranty-badge.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDay } from "#lib/format.ts";
  import { listedAccessories } from "#lib/garage/accessories.ts";
  import { newAccessoryHref } from "#lib/garage/links.ts";
  import { invalidateAfterOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import LinkAccessoryDialog from "./link-accessory-dialog.svelte";

  let {
    vehicle,
    accessories,
    today,
    canWrite,
  }: {
    vehicle: Pick<Asset, "id" | "name">;
    /** The assets linked to the car, the archived ones too. */
    accessories: Asset[];
    /** The household's today, for the state of each warranty. */
    today: string;
    canWrite: boolean;
  } = $props();

  let linkOpen = $state(false);
  let showArchived = $state(false);
  /** The accessory whose link is being changed: its menu is locked and the row dimmed until the API answers. */
  let busyId = $state<string | null>(null);

  const activeCount = $derived(
    accessories.filter((asset) => asset.archivedAt === null).length,
  );
  const hasArchived = $derived(
    accessories.some((asset) => asset.archivedAt !== null),
  );
  const listed = $derived(listedAccessories(accessories, showArchived));

  async function setParent(asset: Asset, parentAssetId: string | null) {
    await api.call(endpoints.assetsUpdate, {
      params: { id: asset.id },
      body: { parentAssetId },
    });
    await refreshAll();
  }

  async function relink(asset: Asset, vehicleId: string) {
    try {
      await setParent(asset, vehicleId);
      toast.success(m.toast_undone());
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  }

  async function unlink(asset: Asset) {
    if (busyId) return;
    busyId = asset.id;
    // The car of this moment: the toast outlives a change of page to another car.
    const vehicleId = vehicle.id;
    try {
      await setParent(asset, null);
      toast.success(
        m.garage_accessory_unlinked_toast({
          name: asset.name,
          vehicle: vehicle.name,
        }),
        {
          action: {
            label: m.common_undo(),
            onClick: () => void relink(asset, vehicleId),
          },
        },
      );
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      busyId = null;
    }
  }
</script>

{#snippet actionButtons()}
  <Button href={newAccessoryHref(vehicle.id)} class="max-sm:flex-1">
    <PlusIcon />{m.garage_accessories_add()}
  </Button>
  <Button
    variant="outline"
    class="max-sm:flex-1"
    onclick={() => (linkOpen = true)}
  >
    <LinkIcon />{m.garage_accessories_link()}
  </Button>
{/snippet}

<Card.Root>
  <Card.Header>
    <Card.Title>{m.garage_part_accessories()}</Card.Title>
    {#if activeCount > 0}
      <Card.Description>
        {m.garage_accessories_count({ count: activeCount })}
      </Card.Description>
    {/if}
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    {#if accessories.length === 0}
      <EmptyState
        icon={LuggageIcon}
        title={m.garage_accessories_empty_title()}
        description={m.garage_accessories_empty_body()}
        class="py-8"
      >
        {#snippet actions()}
          {#if canWrite}
            {@render actionButtons()}
          {/if}
        {/snippet}
      </EmptyState>
    {:else}
      {#if canWrite}
        <div class="flex flex-wrap gap-2">
          {@render actionButtons()}
        </div>
      {/if}
      {#if hasArchived}
        <div class="flex items-center gap-2">
          <Switch id="accessories-archived" bind:checked={showArchived} />
          <Label for="accessories-archived" class="font-normal">
            {m.garage_show_archived()}
          </Label>
        </div>
      {/if}
      {#if listed.length === 0}
        <p class="text-muted-foreground text-sm">
          {m.garage_accessories_all_archived()}
        </p>
      {:else}
        <ul class="divide-y rounded-lg border">
          {#each listed as asset (asset.id)}
            {@const busy = busyId === asset.id}
            {@const subtitle = [asset.manufacturer, asset.model]
              .filter(Boolean)
              .join(" ")}
            <li
              class={cn(
                "hover:bg-accent/50 relative flex items-center gap-3 px-3 py-3 transition-colors first:rounded-t-lg last:rounded-b-lg",
                busy && "opacity-60",
              )}
              aria-busy={busy}
            >
              <AssetPhoto
                kind={asset.kind}
                photoUrl={asset.photoUrl}
                class="size-12 rounded-lg"
              />
              <div class="min-w-0 flex-1">
                <a
                  href={resolve(`assets/${asset.id}`)}
                  class="focus-visible:after:ring-ring/50 block text-sm font-medium wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px]"
                >
                  {asset.name}
                </a>
                {#if subtitle}
                  <p class="text-muted-foreground truncate text-xs">
                    {subtitle}
                  </p>
                {/if}
                {#if asset.purchaseDate}
                  <p class="text-muted-foreground text-xs tabular-nums">
                    {m.garage_accessory_purchased({
                      date: formatDay(asset.purchaseDate),
                    })}
                  </p>
                {/if}
                {#if asset.archivedAt}
                  <Badge variant="secondary" class="mt-1.5">
                    {m.asset_archived()}
                  </Badge>
                {:else if asset.kind !== "plant"}
                  <WarrantyBadge
                    info={warrantyStatus(asset, today)}
                    class="mt-1.5"
                  />
                {/if}
              </div>
              {#if canWrite}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant="ghost"
                        size="icon"
                        class="relative z-10 -me-1.5 self-start"
                        disabled={busyId !== null}
                        aria-label={m.garage_accessory_actions({
                          name: asset.name,
                        })}
                      >
                        {#if busy}
                          <LoaderCircleIcon class="animate-spin" />
                        {:else}
                          <EllipsisVerticalIcon />
                        {/if}
                      </Button>
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    <DropdownMenu.Item
                      onSelect={() => goto(resolve(`assets/${asset.id}/edit`))}
                    >
                      <PencilIcon />{m.common_edit()}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={() => unlink(asset)}>
                      <UnlinkIcon />{m.garage_accessory_unlink()}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </Card.Content>
</Card.Root>

{#if canWrite}
  <LinkAccessoryDialog
    bind:open={linkOpen}
    {vehicle}
    onlinked={invalidateAfterOverlay}
  />
{/if}
