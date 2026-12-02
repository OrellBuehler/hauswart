<script lang="ts">
  import CarIcon from "@lucide/svelte/icons/car";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { GaragePart } from "#lib/garage/parts.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /**
   * The area at the top of a car's page that shows the car. For now it is the car's photo, or a neutral
   * placeholder; `active` (the part the page shows) and `hovered` (the row of the part menu under the pointer
   * or focus) are on the element as `data-` attributes, so whatever replaces the photo with a viewer
   * can follow them without a change to the page.
   */
  let {
    asset,
    active,
    hovered = null,
    class: className,
  }: {
    asset: Pick<Asset, "name" | "photoUrl">;
    /** The part the page shows below. */
    active: GaragePart;
    /** The part whose row is hovered or focused, if any. */
    hovered?: GaragePart | null;
    class?: string;
  } = $props();

  let failed = $state(false);

  $effect(() => {
    void asset.photoUrl;
    failed = false;
  });
</script>

<div
  data-garage-stage
  data-active={active}
  data-hovered={hovered ?? undefined}
  class={cn(
    "bg-muted/40 relative flex aspect-video items-center justify-center overflow-hidden rounded-xl border lg:aspect-auto lg:min-h-72",
    className,
  )}
>
  {#if asset.photoUrl && !failed}
    <img
      src={asset.photoUrl}
      alt=""
      decoding="async"
      class="absolute inset-0 size-full object-cover"
      onerror={() => (failed = true)}
    />
  {:else}
    <div class="text-muted-foreground flex flex-col items-center gap-2 p-6">
      <CarIcon class="size-20 opacity-50" aria-hidden="true" />
      <p class="text-sm">{m.garage_stage_no_photo()}</p>
    </div>
  {/if}
</div>
