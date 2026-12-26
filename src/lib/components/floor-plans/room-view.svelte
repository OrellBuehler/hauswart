<script lang="ts">
  import { refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import BoxesIcon from "@lucide/svelte/icons/boxes";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import MapPinIcon from "@lucide/svelte/icons/map-pin";
  import MapPinOffIcon from "@lucide/svelte/icons/map-pin-off";
  import MoveIcon from "@lucide/svelte/icons/move";
  import PencilLineIcon from "@lucide/svelte/icons/pencil-line";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { tick } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type {
    FloorPlanAsset,
    FloorPlanRoom,
  } from "#lib/api/schemas/floor-plans.ts";
  import { kindLabels } from "#lib/assets/kinds.ts";
  import { newAssetHref } from "#lib/assets/links.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import AssetKindIcon from "#lib/components/assets/asset-kind-icon.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import {
    onFloor,
    toPlan,
    toShape,
    type Point,
  } from "#lib/floor-plans/geometry.ts";
  import { shapeTitle } from "#lib/floor-plans/labels.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import FloorPlanDrawing from "./floor-plan-drawing.svelte";

  let {
    shape,
    assets,
    canWrite,
    highlight = null,
    onassign,
  }: {
    shape: FloorPlanRoom;
    /** Every asset of the household: those of the room that are not placed are listed here. */
    assets: Asset[];
    canWrite: boolean;
    highlight?: string | null;
    onassign: () => void;
  } = $props();

  type Target = { id: string; name: string };

  let placing = $state.raw<Target | null>(null);
  let pending = $state.raw<Point | null>(null);
  let removing = $state<string | null>(null);
  let stage = $state<HTMLElement>();

  const unplaced = $derived.by(() => {
    if (!shape.roomId) return [];
    const placed = new Set(shape.assets.map((asset) => asset.assetId));
    return assets
      .filter(
        (asset) =>
          asset.roomId === shape.roomId &&
          asset.kind !== "vehicle" &&
          !asset.archivedAt &&
          !placed.has(asset.id),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  async function startPlacing(target: Target) {
    placing = target;
    await tick();
    stage?.scrollIntoView({ block: "nearest" });
    stage?.querySelector("svg")?.focus({ preventScroll: true });
  }

  function cancelPlacing() {
    if (!pending) placing = null;
  }

  async function placeAt(point: Point) {
    if (!placing || pending) return;
    const { id, name } = placing;
    const at = onFloor(shape.geometry.floor, toShape(shape, point));
    pending = toPlan(shape, at);
    try {
      await api.call(endpoints.floorPlanAssetsPlace, {
        params: { id },
        body: { planRoomId: shape.id, ...at },
      });
      toast.success(m.floorplan_placed_toast({ name }));
      await refreshAll();
      placing = null;
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      pending = null;
    }
  }

  async function takeOff(asset: FloorPlanAsset) {
    if (removing) return;
    removing = asset.assetId;
    try {
      await api.call(endpoints.floorPlanAssetsRemove, {
        params: { id: asset.assetId },
      });
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      removing = null;
    }
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === "Escape" && !event.defaultPrevented) cancelPlacing();
  }}
/>

<div class="flex min-w-0 flex-col gap-6">
  <div bind:this={stage} class="flex min-w-0 flex-col gap-3">
    {#if placing}
      <div
        class="bg-brand/10 border-brand/40 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-3 py-2"
      >
        <p class="min-w-0 flex-1 basis-48 text-sm font-medium wrap-anywhere">
          <span role="status">
            {m.floorplan_place_hint({ name: placing.name })}
          </span>
        </p>
        <div class="flex items-center gap-2">
          {#if pending}
            <span
              class="text-muted-foreground flex items-center gap-2 text-xs"
              role="status"
            >
              <LoaderCircleIcon
                class="size-4 animate-spin"
              />{m.common_saving()}
            </span>
          {/if}
          <Button
            variant="outline"
            size="sm"
            disabled={Boolean(pending)}
            onclick={cancelPlacing}
          >
            {m.common_cancel()}
          </Button>
        </div>
      </div>
    {/if}
    <div class="bg-card shadow-card rounded-xl border p-2">
      <FloorPlanDrawing
        shapes={[shape]}
        variant="room"
        label={m.floorplan_picture({ name: shapeTitle(shape) })}
        placing={Boolean(placing)}
        {pending}
        {highlight}
        onpoint={placeAt}
        class="max-h-[60dvh]"
      />
    </div>
  </div>

  {#if canWrite && !shape.roomId}
    <div
      class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed px-4 py-3"
    >
      <p class="text-muted-foreground min-w-0 flex-1 basis-48 text-sm">
        {m.floorplan_assign_hint()}
      </p>
      <Button variant="outline" onclick={onassign}>
        <PencilLineIcon />{m.floorplan_assign()}
      </Button>
    </div>
  {/if}

  {#if shape.assets.length === 0 && unplaced.length === 0}
    <EmptyState icon={BoxesIcon} title={m.floorplan_no_devices()} class="py-8">
      {#snippet actions()}
        {#if canWrite && shape.roomId}
          <Button href={newAssetHref("device", shape.roomId)} variant="outline">
            <PlusIcon />{m.rooms_add_asset()}
          </Button>
        {/if}
      {/snippet}
    </EmptyState>
  {/if}

  {#if shape.assets.length > 0}
    <Card.Root>
      <Card.Header>
        <Card.Title>{m.floorplan_placed()}</Card.Title>
      </Card.Header>
      <Card.Content>
        <ul class="divide-y rounded-lg border">
          {#each shape.assets as asset, index (asset.assetId)}
            <li
              class={cn(
                "flex items-center gap-3 px-3 py-2 first:rounded-t-lg last:rounded-b-lg",
                asset.assetId === highlight && "bg-brand/10",
              )}
              aria-current={asset.assetId === highlight || undefined}
            >
              <span
                class="bg-brand text-brand-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums"
              >
                {index + 1}
              </span>
              <a
                href={resolve(`assets/${asset.assetId}`)}
                class="focus-visible:ring-ring/50 flex min-h-10 min-w-0 flex-1 flex-col justify-center rounded-sm outline-none focus-visible:ring-[3px]"
              >
                <span class="text-sm font-medium wrap-anywhere">
                  {asset.name}
                </span>
                <span class="text-muted-foreground text-xs wrap-anywhere">
                  {asset.category ?? kindLabels[asset.kind]()}
                </span>
              </a>
              {#if canWrite}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger disabled={removing === asset.assetId}>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant="ghost"
                        size="icon-lg"
                        aria-label={m.floorplan_device_actions({
                          name: asset.name,
                        })}
                      >
                        {#if removing === asset.assetId}
                          <LoaderCircleIcon class="animate-spin" />
                        {:else}
                          <EllipsisVerticalIcon />
                        {/if}
                      </Button>
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content
                    align="end"
                    onCloseAutoFocus={(event) => {
                      // the drawing has the focus while a device is placed
                      if (placing) event.preventDefault();
                    }}
                  >
                    <DropdownMenu.Item
                      onSelect={() =>
                        startPlacing({ id: asset.assetId, name: asset.name })}
                    >
                      <MoveIcon />{m.floorplan_move()}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={() => takeOff(asset)}>
                      <MapPinOffIcon />{m.floorplan_take_off()}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            </li>
          {/each}
        </ul>
      </Card.Content>
    </Card.Root>
  {/if}

  {#if unplaced.length > 0}
    <Card.Root>
      <Card.Header>
        <Card.Title>{m.floorplan_not_placed()}</Card.Title>
      </Card.Header>
      <Card.Content>
        <ul class="divide-y rounded-lg border">
          {#each unplaced as asset (asset.id)}
            <li
              class={cn(
                "flex items-center gap-3 px-3 py-2 first:rounded-t-lg last:rounded-b-lg",
                asset.id === highlight && "bg-brand/10",
              )}
              aria-current={asset.id === highlight || undefined}
            >
              <AssetKindIcon kind={asset.kind} tile class="size-8" />
              <a
                href={resolve(`assets/${asset.id}`)}
                class="focus-visible:ring-ring/50 flex min-h-10 min-w-0 flex-1 flex-col justify-center rounded-sm outline-none focus-visible:ring-[3px]"
              >
                <span class="text-sm font-medium wrap-anywhere">
                  {asset.name}
                </span>
                <span class="text-muted-foreground text-xs wrap-anywhere">
                  {asset.category ?? kindLabels[asset.kind]()}
                </span>
              </a>
              {#if canWrite}
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={m.floorplan_place_named({ name: asset.name })}
                  disabled={Boolean(pending)}
                  onclick={() =>
                    startPlacing({ id: asset.id, name: asset.name })}
                >
                  <MapPinIcon />{m.floorplan_place()}
                </Button>
              {/if}
            </li>
          {/each}
        </ul>
      </Card.Content>
    </Card.Root>
  {/if}
</div>
