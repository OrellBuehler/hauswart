<script lang="ts">
  import BoxIcon from "@lucide/svelte/icons/box";
  import CarIcon from "@lucide/svelte/icons/car";
  import Settings2Icon from "@lucide/svelte/icons/settings-2";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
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
    modelUnavailable = false,
    suspended = false,
    canWrite = false,
    onpick,
    onmanage,
    onretry,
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
    /** The car has a model, but reading it failed: the stage says so, offers to try again and keeps the dialog reachable. */
    modelUnavailable?: boolean;
    /** Something else shows the model (the dialog's own view): the stage lets go of its WebGL context meanwhile. */
    suspended?: boolean;
    /** The `write` scope: offers to upload and to manage the model. */
    canWrite?: boolean;
    /** A click or tap on the model: the file name of the node, null on the background. */
    onpick?: (node: string | null) => void;
    /** Opens the dialog for the model. */
    onmanage?: () => void;
    /** Reads the model again. */
    onretry?: () => void;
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
  data-model={model || modelUnavailable ? "" : undefined}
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
      {suspended}
      onmanage={canWrite ? onmanage : undefined}
    >
      {#snippet fallback()}{@render photo()}{/snippet}
    </CarViewer>
  {:else}
    {@render photo()}
    {#if modelUnavailable}
      <div
        role="alert"
        class="bg-background/90 absolute inset-x-2 bottom-2 flex flex-col gap-2 rounded-lg border p-3 text-sm shadow-sm backdrop-blur"
      >
        <div class="flex items-start gap-2">
          <TriangleAlertIcon
            class="text-warning mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <p class="min-w-0 flex-1 wrap-anywhere">
            {m.garage_model_unavailable()}
          </p>
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          {#if canWrite && onmanage}
            <Button variant="outline" size="sm" onclick={onmanage}>
              {m.garage_model_manage()}
            </Button>
          {/if}
          {#if onretry}
            <Button variant="outline" size="sm" onclick={onretry}>
              {m.common_retry()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}
  {/if}

  {#if canWrite && onmanage}
    {#if model || modelUnavailable}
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
