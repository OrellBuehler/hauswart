<script lang="ts">
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import { ROOM_NAME_MAX, type Room } from "#lib/api/schemas/rooms.ts";
  import { roomIconNames, roomIcons } from "#lib/assets/room-icons.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import AreaPicker from "#lib/components/connections/area-picker.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let {
    open = $bindable(false),
    room,
    nextSortOrder = 0,
    onsaved,
  }: {
    open?: boolean;
    /** The room to edit; undefined creates a new one. */
    room: Room | undefined;
    /** Sort order given to a new room so it lands at the end. */
    nextSortOrder?: number;
    onsaved: (room: Room) => void | Promise<void>;
  } = $props();

  let name = $state("");
  let icon = $state<string | null>(null);
  let notes = $state("");
  let haAreaId = $state("");
  let nameError = $state<string | undefined>();
  let moreOpen = $state(false);
  /** The form as it opened, to tell whether anything was typed. */
  let opened = $state("");
  const snapshot = () => JSON.stringify([name, icon, notes, haAreaId]);
  const changed = $derived(snapshot() !== opened);

  const editing = $derived(room !== undefined);

  $effect(() => {
    if (!open) return;
    untrack(() => {
      name = room?.name ?? "";
      icon = room?.icon ?? null;
      notes = room?.notes ?? "";
      haAreaId = room?.haAreaId ?? "";
      nameError = undefined;
      moreOpen = false;
      opened = snapshot();
    });
  });

  async function submit(): Promise<string | void> {
    nameError = name.trim() ? undefined : m.field_required();
    if (nameError) return m.form_check_fields();
    try {
      const fields = { name, icon, notes, haAreaId };
      const saved = room
        ? await api.call(endpoints.roomsUpdate, {
            params: { id: room.id },
            body: fields,
          })
        : await api.call(endpoints.roomsCreate, {
            body: { ...fields, sortOrder: nextSortOrder },
          });
      toast.success(
        editing
          ? m.rooms_saved_toast({ name: saved.name })
          : m.rooms_created_toast({ name: saved.name }),
      );
      await onsaved(saved);
    } catch (err) {
      return apiErrorMessage(err, { conflict: m.rooms_error_name_taken() });
    }
  }
</script>

<FormDialog
  bind:open
  title={editing ? m.rooms_edit_title() : m.rooms_create_title()}
  description={editing
    ? m.rooms_edit_description()
    : m.rooms_create_description()}
  submitLabel={editing ? m.common_save() : m.common_create()}
  pendingLabel={editing ? m.common_saving() : m.common_creating()}
  onsubmit={submit}
  dirty={changed}
>
  <Field id="room-name" label={m.rooms_name()} error={nameError}>
    {#snippet children({ describedby, invalid })}
      <Input
        id="room-name"
        autocomplete="off"
        maxlength={ROOM_NAME_MAX}
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={name}
      />
    {/snippet}
  </Field>
  <fieldset class="flex flex-col gap-2">
    <legend class="mb-1 text-sm leading-none font-medium">
      {m.rooms_icon()}
    </legend>
    <div
      role="radiogroup"
      aria-label={m.rooms_icon()}
      class="grid grid-cols-6 gap-1.5 sm:grid-cols-8"
    >
      {#each roomIconNames as iconName (iconName)}
        {@const entry = roomIcons[iconName]}
        {@const selected = icon === iconName}
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={entry.label()}
          title={entry.label()}
          class={cn(
            "text-muted-foreground hover:bg-accent focus-visible:ring-ring/50 flex aspect-square items-center justify-center rounded-md border transition-colors outline-none focus-visible:ring-[3px]",
            selected && "border-brand bg-brand/10 text-brand hover:bg-brand/15",
          )}
          onclick={() => (icon = selected ? null : iconName)}
        >
          <entry.icon class="size-5" aria-hidden="true" />
        </button>
      {/each}
    </div>
  </fieldset>
  <Field
    id="room-notes"
    label={m.rooms_notes()}
    optional
    hint={m.common_markdown_hint()}
  >
    {#snippet children({ describedby })}
      <Textarea
        id="room-notes"
        aria-describedby={describedby}
        rows={3}
        maxlength={10000}
        placeholder={m.rooms_notes_placeholder()}
        bind:value={notes}
      />
    {/snippet}
  </Field>
  <FormMore bind:open={moreOpen} filled={haAreaId.trim() === "" ? 0 : 1}>
    <div class="flex min-w-0 flex-col gap-2">
      <Label for="room-ha-area">{m.rooms_ha_area()}</Label>
      <AreaPicker id="room-ha-area" roomId={room?.id} bind:value={haAreaId} />
    </div>
  </FormMore>
</FormDialog>
