<script lang="ts">
  import { untrack } from "svelte";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import {
    FLOOR_PLAN_NAME_MAX,
    type FloorPlan,
  } from "#lib/api/schemas/floor-plans.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { m } from "#lib/paraglide/messages.js";

  let {
    open = $bindable(false),
    plan,
    onrenamed,
  }: {
    open?: boolean;
    plan: FloorPlan | undefined;
    onrenamed: () => void | Promise<void>;
  } = $props();

  let name = $state("");
  let error = $state<string | undefined>();

  $effect(() => {
    if (!open) return;
    untrack(() => {
      name = plan?.name ?? "";
      error = undefined;
    });
  });

  async function submit(): Promise<string | void> {
    if (!plan) return;
    error = name.trim() ? undefined : m.field_required();
    if (error) return m.form_check_fields();
    await api.call(endpoints.floorPlansUpdate, {
      params: { id: plan.id },
      body: { name },
    });
    await onrenamed();
  }
</script>

<FormDialog
  bind:open
  title={m.floorplan_rename()}
  submitLabel={m.common_save()}
  onsubmit={submit}
>
  <Field id="floorplan-name" label={m.floorplan_name()} {error}>
    {#snippet children({ describedby, invalid })}
      <Input
        id="floorplan-name"
        autocomplete="off"
        maxlength={FLOOR_PLAN_NAME_MAX}
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={name}
      />
    {/snippet}
  </Field>
</FormDialog>
