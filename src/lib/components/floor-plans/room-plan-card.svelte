<script lang="ts">
  import LandPlotIcon from "@lucide/svelte/icons/land-plot";
  import type { FloorPlan } from "#lib/api/schemas/floor-plans.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { areaText, sizeText } from "#lib/floor-plans/labels.ts";
  import { floorPlanHref } from "#lib/floor-plans/links.ts";
  import { shapeOfRoom } from "#lib/floor-plans/view.ts";
  import { m } from "#lib/paraglide/messages.js";
  import FloorPlanDrawing from "./floor-plan-drawing.svelte";
  import RetryLoad from "./retry-load.svelte";

  let {
    plans,
    failed,
    roomId,
  }: {
    plans: FloorPlan[];
    failed: boolean;
    roomId: string;
  } = $props();

  const found = $derived(shapeOfRoom(plans, roomId));
  const href = $derived(
    found
      ? floorPlanHref({ plan: found.plan.id, room: found.shape.id })
      : undefined,
  );
</script>

{#if failed}
  <Card.Root>
    <Card.Header>
      <Card.Title>{m.floorplan_title()}</Card.Title>
    </Card.Header>
    <Card.Content class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-muted-foreground text-sm" role="alert">
        {m.floorplan_load_failed()}
      </p>
      <RetryLoad />
    </Card.Content>
  </Card.Root>
{:else if found && href}
  <Card.Root>
    <Card.Header>
      <Card.Title>{m.floorplan_title()}</Card.Title>
      <Card.Description class="tabular-nums">
        {sizeText(found.shape)} · {areaText(found.shape.areaSqm)}
      </Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-3">
      <!-- the button below is the link for keyboards and screen readers -->
      <a {href} tabindex="-1" aria-hidden="true" class="block">
        <FloorPlanDrawing
          shapes={[found.shape]}
          variant="preview"
          label={m.floorplan_picture({ name: found.plan.name })}
          class="max-h-56"
        />
      </a>
      <Button {href} variant="outline" class="self-start">
        <LandPlotIcon />{m.floorplan_show()}
      </Button>
    </Card.Content>
  </Card.Root>
{/if}
