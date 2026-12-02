<script lang="ts">
  import BoxIcon from "@lucide/svelte/icons/box";
  import CarIcon from "@lucide/svelte/icons/car";
  import Settings2Icon from "@lucide/svelte/icons/settings-2";
  import type { VehicleModelPart } from "#lib/api/enums.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { VehicleModel } from "#lib/api/schemas/vehicle-models.ts";
  import CarViewer from "#lib/components/garage/car-viewer.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import type { GaragePart } from "#lib/garage/parts.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /**
   * The area at the top of a car's page that shows the car: the 3D view of its model where it has one, else its
   * photo, or a neutral placeholder. `active` (the part the page shows) and `hovered` (the row of the part menu
   * under the pointer or with focus) are on the element as `data-` attributes; `modelPart` is the part of the model
   * that moves out of the car, which the page works out from them.
   */
  let {
    asset,
    active,
    hovered = null,
    model = null,
    modelPart = null,
    canWrite = false,
    onpick,
    onmanage,
    class: className,
  }: {
    asset: Pick<Asset, "id" | "name" | "photoUrl">;
    /** The part the page shows below. */
    active: GaragePart;
    /** The part whose row is hovered or focused, if any. */
    hovered?: GaragePart | null;
    /** The car's 3D model, if it has one. */
    model?: VehicleModel | null;
    /** The part of the model to pull out of the car and stand out; null leaves the car together. */
    modelPart?: VehicleModelPart | null;
    /** The `write` scope: offers to upload and to manage the model. */
    canWrite?: boolean;
    /** A click or tap on the model: the file name of the node, null on the background. */
    onpick?: (node: string | null) => void;
    /** Opens the dialog for the model. */
    onmanage?: () => void;
    class?: string;
  } = $props();

  let failed = $state(false);

  $effect(() => {
    void asset.photoUrl;
    failed = false;
  });
</script>

{#snippet photo()}
  {#if asset.photoUrl && !failed}
    <img
      src={asset.photoUrl}
      alt=""
      decoding="async"
      class="absolute inset-0 size-full object-cover"
      onerror={() => (failed = true)}
    />
  {:else}
    <div
      class="text-muted-foreground absolute inset-0 flex flex-col items-center justify-center gap-2 p-6"
    >
      <CarIcon class="size-20 opacity-50" aria-hidden="true" />
      <p class="text-sm">{m.garage_stage_no_photo()}</p>
    </div>
  {/if}
{/snippet}

<div
  data-garage-stage
  data-active={active}
  data-hovered={hovered ?? undefined}
  data-model={model ? "" : undefined}
  data-model-part={modelPart ?? undefined}
  class={cn(
    "bg-muted/40 relative aspect-video overflow-hidden rounded-xl border lg:aspect-auto lg:min-h-72",
    className,
  )}
>
  {#if model}
    <CarViewer
      assetId={asset.id}
      {model}
      parts={model.parts}
      active={modelPart}
      name={asset.name}
      {onpick}
    >
      {#snippet fallback()}{@render photo()}{/snippet}
    </CarViewer>
  {:else}
    {@render photo()}
  {/if}

  {#if canWrite && onmanage}
    {#if model}
      <Button
        variant="secondary"
        size="icon-sm"
        class="absolute end-2 top-2 shadow-sm"
        aria-label={m.garage_model_manage()}
        title={m.garage_model_manage()}
        onclick={onmanage}
      >
        <Settings2Icon />
      </Button>
    {:else}
      <Button
        variant="secondary"
        size="sm"
        class="absolute end-2 bottom-2 shadow-sm"
        onclick={onmanage}
      >
        <BoxIcon />{m.garage_model_upload()}
      </Button>
    {/if}
  {/if}
</div>
