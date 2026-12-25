<script lang="ts">
  import { untrack } from "svelte";
  import { api } from "#lib/api/browser.ts";
  import { isApiError } from "#lib/api/errors.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type {
    FloorPlan,
    FloorPlanRoom,
  } from "#lib/api/schemas/floor-plans.ts";
  import type { Room } from "#lib/api/schemas/rooms.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import PickerList from "#lib/components/app/picker-list.svelte";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    open = $bindable(false),
    target,
    plans,
    rooms,
    onchanged,
  }: {
    open?: boolean;
    /** The shape that gets the room. */
    target: { plan: FloorPlan; shape: FloorPlanRoom } | undefined;
    plans: FloorPlan[];
    rooms: Room[];
    /** The plans are not as shown any more: read them again. */
    onchanged: () => void | Promise<void>;
  } = $props();

  let roomId = $state("");

  $effect(() => {
    if (open) roomId = untrack(() => target?.shape.roomId ?? "");
  });

  const items = $derived.by(() => {
    const taken = new Set(
      plans.flatMap((plan) =>
        plan.rooms.flatMap((shape) =>
          shape.id === target?.shape.id ? [] : [shape.roomId],
        ),
      ),
    );
    const sorted = [...rooms].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    );
    return [
      { value: "", label: m.floorplan_no_room() },
      ...sorted.map((room) => ({
        value: room.id,
        label: room.name,
        disabled: taken.has(room.id),
        detail: taken.has(room.id) ? m.floorplan_room_taken() : null,
      })),
    ];
  });

  async function submit(): Promise<string | void> {
    if (!target) return;
    if (roomId === (target.shape.roomId ?? "")) return;
    try {
      await api.call(endpoints.floorPlanRoomsUpdate, {
        params: { id: target.plan.id, planRoomId: target.shape.id },
        body: { roomId: roomId || null },
      });
    } catch (err) {
      // somebody else has put that room on a plan meanwhile: the list says so once read again
      if (isApiError(err) && err.code === "conflict") await onchanged();
      return apiErrorMessage(err, { conflict: m.floorplan_room_taken() });
    }
    await onchanged();
  }
</script>

<FormDialog
  bind:open
  title={m.floorplan_assign()}
  description={m.floorplan_assign_hint()}
  submitLabel={m.common_save()}
  onsubmit={submit}
>
  <PickerList
    id="floorplan-assign-room"
    {items}
    bind:value={roomId}
    label={m.floorplan_assign()}
    emptyText={m.rooms_empty_title()}
  />
</FormDialog>
