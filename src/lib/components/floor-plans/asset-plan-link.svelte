<script lang="ts">
  import type { FloorPlan } from "#lib/api/schemas/floor-plans.ts";
  import { floorPlanHref } from "#lib/floor-plans/links.ts";
  import { shapeOfAsset } from "#lib/floor-plans/view.ts";
  import { m } from "#lib/paraglide/messages.js";
  import RetryLoad from "./retry-load.svelte";

  let {
    plans,
    failed,
    assetId,
  }: {
    plans: FloorPlan[];
    failed: boolean;
    assetId: string;
  } = $props();

  const placed = $derived(shapeOfAsset(plans, assetId));
</script>

{#if failed}
  <span aria-hidden="true">·</span>
  <span role="alert">{m.floorplan_load_failed()}</span>
  <RetryLoad variant="link" />
{:else if placed}
  <span aria-hidden="true">·</span>
  <a
    href={floorPlanHref({ asset: assetId })}
    class="tap-area hover:text-foreground underline underline-offset-4"
  >
    {m.floorplan_show()}
  </a>
{/if}
