<script lang="ts">
  import { refreshAll } from "$app/navigation";
  import CheckIcon from "@lucide/svelte/icons/check";
  import LandPlotIcon from "@lucide/svelte/icons/land-plot";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import MoveIcon from "@lucide/svelte/icons/move";
  import RotateCwIcon from "@lucide/svelte/icons/rotate-cw";
  import { onDestroy } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { FloorPlan } from "#lib/api/schemas/floor-plans.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatNumber } from "#lib/format.ts";
  import { Arrangement } from "#lib/floor-plans/arrange.svelte.ts";
  import {
    frameAround,
    turnedAbout,
    unionFrames,
    type Frame,
  } from "#lib/floor-plans/drawing.ts";
  import type { Placement } from "#lib/floor-plans/geometry.ts";
  import { floorPlanHref } from "#lib/floor-plans/links.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import FloorPlanDrawing from "./floor-plan-drawing.svelte";

  let {
    plan,
    canWrite,
    named = false,
    selected = $bindable(null),
  }: {
    plan: FloorPlan;
    canWrite: boolean;
    /** Says which plan this is: without a plan chooser above it, the name would show nowhere. */
    named?: boolean;
    /** The room chosen while arranging. */
    selected?: string | null;
  } = $props();

  let arranging = $state(false);
  /** While arranging the view holds still, or the picture would rescale under the finger. */
  let frame = $state.raw<Frame | null>(null);

  const arrangement = new Arrangement(
    async (id, { x, y, rotation }) => {
      await api.call(endpoints.floorPlanRoomsUpdate, {
        params: { id: plan.id, planRoomId: id },
        body: { x, y, rotation },
      });
      await refreshAll();
    },
    (err) => toast.error(apiErrorMessage(err)),
  );

  const shapes = $derived(
    plan.rooms.map((shape) => ({
      ...shape,
      ...arrangement.placement(shape),
    })),
  );
  const chosen = $derived(shapes.find((shape) => shape.id === selected));
  const summary = $derived(
    m.floorplan_summary({
      count: plan.rooms.length,
      area: formatNumber(
        plan.rooms.reduce((sum, shape) => sum + shape.areaSqm, 0),
      ),
    }),
  );

  onDestroy(() => {
    arrangement.flush();
    selected = null;
  });

  function startArranging() {
    frame = frameAround(shapes, 0.12);
    arranging = true;
  }

  function stopArranging() {
    arrangement.flush();
    arranging = false;
    frame = null;
    selected = null;
  }

  function grow() {
    if (frame) frame = unionFrames(frame, frameAround(shapes));
  }

  function turn() {
    if (!chosen) return;
    arrangement.move(chosen.id, turnedAbout(chosen, chosen.geometry.floor, 90));
    grow();
    void arrangement.commit(chosen.id);
  }

  function nudge(id: string, placement: Placement) {
    arrangement.move(id, placement);
    grow();
    arrangement.commitSoon(id);
  }

  function drop(id: string) {
    grow();
    void arrangement.commit(id);
  }
</script>

{#if plan.rooms.length === 0}
  <EmptyState
    icon={LandPlotIcon}
    title={m.floorplan_empty_title()}
    description={m.floorplan_empty_body()}
  />
{:else}
  <div class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p
        class="text-muted-foreground min-w-0 text-sm wrap-anywhere tabular-nums"
      >
        {named ? `${plan.name} · ${summary}` : summary}
      </p>
      {#if canWrite}
        <div class="flex flex-wrap items-center gap-2">
          {#if arranging}
            <Button variant="outline" disabled={!chosen} onclick={turn}>
              <RotateCwIcon />{m.floorplan_turn()}
            </Button>
            <Button onclick={stopArranging}>
              <CheckIcon />{m.floorplan_arrange_done()}
            </Button>
          {:else}
            <Button variant="outline" onclick={startArranging}>
              <MoveIcon />{m.floorplan_arrange()}
            </Button>
          {/if}
        </div>
      {/if}
    </div>

    {#if arranging}
      <div
        class="bg-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg px-3 py-2 text-sm"
      >
        <p class="min-w-0 text-pretty">{m.floorplan_arrange_hint()}</p>
        <p
          class={cn(
            "text-muted-foreground flex items-center gap-2 text-xs",
            !arrangement.saving && "sr-only",
          )}
          role="status"
        >
          {#if arrangement.saving}
            <LoaderCircleIcon
              class="size-4 animate-spin"
              aria-hidden="true"
            />{m.common_saving()}
          {/if}
        </p>
      </div>
    {/if}

    <div class="bg-card shadow-card rounded-xl border p-2">
      <FloorPlanDrawing
        {shapes}
        variant="plan"
        label={m.floorplan_picture({ name: plan.name })}
        {frame}
        {arranging}
        {selected}
        href={(shape) => floorPlanHref({ plan: plan.id, room: shape.id })}
        onselect={(id) => (selected = id)}
        onmove={(id, placement) => arrangement.move(id, placement)}
        ondrop={drop}
        onnudge={nudge}
        class="max-h-[70dvh]"
      />
    </div>
  </div>
{/if}
