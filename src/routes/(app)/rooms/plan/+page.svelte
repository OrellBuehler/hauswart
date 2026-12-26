<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import DoorOpenIcon from "@lucide/svelte/icons/door-open";
  import EllipsisVerticalIcon from "@lucide/svelte/icons/ellipsis-vertical";
  import LandPlotIcon from "@lucide/svelte/icons/land-plot";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import PencilLineIcon from "@lucide/svelte/icons/pencil-line";
  import SquareMinusIcon from "@lucide/svelte/icons/square-minus";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type {
    FloorPlan,
    FloorPlanRoom,
  } from "#lib/api/schemas/floor-plans.ts";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import AssignRoomDialog from "#lib/components/floor-plans/assign-room-dialog.svelte";
  import PlanView from "#lib/components/floor-plans/plan-view.svelte";
  import RenamePlanDialog from "#lib/components/floor-plans/rename-plan-dialog.svelte";
  import RoomView from "#lib/components/floor-plans/room-view.svelte";
  import Segmented from "#lib/components/tasks/segmented.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { areaText, shapeTitle, sizeText } from "#lib/floor-plans/labels.ts";
  import { floorPlanHref } from "#lib/floor-plans/links.ts";
  import { viewOf } from "#lib/floor-plans/view.ts";
  import { m } from "#lib/paraglide/messages.js";
  import {
    gotoFromOverlay,
    invalidateAfterOverlay,
  } from "#lib/overlays/use-overlay-history.svelte.ts";
  import type { PageProps } from "./$types";

  type Target = { plan: FloorPlan; shape: FloorPlanRoom };

  let { data }: PageProps = $props();

  const canWrite = $derived(data.scopes.includes("write"));
  const highlight = $derived(page.url.searchParams.get("asset"));
  const view = $derived(
    viewOf(
      data.plans,
      {
        plan: page.url.searchParams.get("plan"),
        room: page.url.searchParams.get("room"),
        asset: highlight,
      },
      data.assets,
    ),
  );
  const plan = $derived(view.plan);
  const shape = $derived(view.shape);
  const title = $derived(shape ? shapeTitle(shape) : m.floorplan_title());
  const description = $derived.by(() => {
    if (shape) return `${sizeText(shape)} · ${areaText(shape.areaSqm)}`;
    return plan ? m.floorplan_description() : undefined;
  });

  /** The room chosen while arranging; the menu's room actions are about it, or about the room shown. */
  let selected = $state<string | null>(null);
  const menuShape = $derived(
    shape ?? plan?.rooms.find((room) => room.id === selected),
  );

  let renameOpen = $state(false);
  let renaming = $state.raw<FloorPlan>();
  let deleteOpen = $state(false);
  let deleting = $state.raw<FloorPlan>();
  let assignOpen = $state(false);
  let assigning = $state.raw<Target>();
  let removeOpen = $state(false);
  let removing = $state.raw<Target>();

  function askAssign(target: Target) {
    assigning = target;
    assignOpen = true;
  }

  async function deletePlan() {
    if (!deleting) return;
    const { id, name } = deleting;
    await api.call(endpoints.floorPlansDelete, { params: { id } });
    toast.success(m.floorplan_deleted_toast({ name }));
    await gotoFromOverlay(floorPlanHref(), { refreshAll: true });
  }

  async function removeRoom() {
    if (!removing) return;
    const { plan: from, shape: removed } = removing;
    const shown = shape?.id === removed.id;
    await api.call(endpoints.floorPlanRoomsDelete, {
      params: { id: from.id, planRoomId: removed.id },
    });
    if (shown) {
      await gotoFromOverlay(floorPlanHref({ plan: from.id }), {
        refreshAll: true,
      });
    } else {
      selected = null;
      await invalidateAfterOverlay();
    }
  }
</script>

<svelte:head>
  <title>{title} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-4">
    <Button
      href={shape && plan ? floorPlanHref({ plan: plan.id }) : resolve("rooms")}
      variant="ghost"
      size="sm"
      class="text-muted-foreground -ms-2 w-fit max-md:hidden"
    >
      <ArrowLeftIcon />{shape ? m.floorplan_whole() : m.nav_rooms()}
    </Button>
    <!-- the menu alone stays beside the title on a phone -->
    <PageHeader
      {title}
      {description}
      class={shape?.roomId ? "" : "max-sm:flex-nowrap max-sm:items-start"}
    >
      {#snippet actions()}
        {#if shape?.roomId}
          <Button href={resolve(`rooms/${shape.roomId}`)} variant="outline">
            <DoorOpenIcon />{m.floorplan_open_room()}
          </Button>
        {/if}
        {#if canWrite && plan}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="outline"
                  size="icon"
                  aria-label={m.floorplan_actions()}
                >
                  <EllipsisVerticalIcon />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {#if menuShape}
                <DropdownMenu.Item
                  onclick={() => askAssign({ plan, shape: menuShape })}
                >
                  <PencilLineIcon />{m.floorplan_assign()}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  variant="destructive"
                  onclick={() => {
                    removing = { plan, shape: menuShape };
                    removeOpen = true;
                  }}
                >
                  <SquareMinusIcon />{m.floorplan_remove_room()}
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
              {/if}
              <DropdownMenu.Item
                onclick={() => {
                  renaming = plan;
                  renameOpen = true;
                }}
              >
                <PencilIcon />{m.floorplan_rename()}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                variant="destructive"
                onclick={() => {
                  deleting = plan;
                  deleteOpen = true;
                }}
              >
                <Trash2Icon />{m.floorplan_delete()}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      {/snippet}
    </PageHeader>
  </div>

  {#if !plan}
    <EmptyState
      icon={LandPlotIcon}
      title={m.floorplan_empty_title()}
      description={m.floorplan_empty_body()}
    />
  {:else if shape}
    {#key shape.id}
      <RoomView
        {shape}
        assets={data.assets}
        {canWrite}
        {highlight}
        onassign={() => askAssign({ plan, shape })}
      />
    {/key}
  {:else}
    <div class="flex min-w-0 flex-col gap-4">
      {#if data.plans.length > 1}
        <Segmented
          label={m.floorplan_plan_choice()}
          options={data.plans.map((p) => ({ value: p.id, label: p.name }))}
          value={plan.id}
          onchange={(id) =>
            void goto(floorPlanHref({ plan: id }), { reset: false })}
          class="sm:self-start"
        />
      {/if}
      {#key plan.id}
        <PlanView
          {plan}
          {canWrite}
          named={data.plans.length === 1}
          bind:selected
        />
      {/key}
    </div>
  {/if}
</div>

<RenamePlanDialog
  bind:open={renameOpen}
  plan={renaming}
  onrenamed={invalidateAfterOverlay}
/>

<AssignRoomDialog
  bind:open={assignOpen}
  target={assigning}
  plans={data.plans}
  rooms={data.rooms}
  onchanged={invalidateAfterOverlay}
/>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.floorplan_delete()}
  description={m.floorplan_delete_body({ name: deleting?.name ?? "" })}
  confirmLabel={m.common_delete()}
  pendingLabel={m.common_deleting()}
  destructive
  onconfirm={deletePlan}
/>

<ConfirmDialog
  bind:open={removeOpen}
  title={m.floorplan_remove_room()}
  description={m.floorplan_remove_room_body({
    name: removing ? shapeTitle(removing.shape) : "",
  })}
  confirmLabel={m.floorplan_take_off()}
  pendingLabel={m.common_saving()}
  destructive
  onconfirm={removeRoom}
/>
