<script lang="ts">
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import {
    SERVICE_LOG_KINDS,
    type OdometerUnit,
    type ServiceLogKind,
  } from "#lib/api/enums.ts";
  import { MAX_ODOMETER_VALUE } from "#lib/api/schemas/vehicles.ts";
  import { parseOdometerValue } from "#lib/vehicles/format.ts";
  import {
    refusedMessage,
    refusedReading,
  } from "#lib/vehicles/odometer-error.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { ServiceLogEntry } from "#lib/api/schemas/service-log.ts";
  import NoteChoices from "#lib/components/asset-notes/note-choices.svelte";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import ContactSelect from "#lib/components/contacts/contact-select.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import {
    serviceMoreFilled,
    serviceMoreInvalid,
  } from "#lib/assets/service-more.ts";
  import { serviceLogKindLabels } from "#lib/hints/labels.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { readMoney } from "#lib/format-money.ts";
  import { minor, toDecimalString } from "#lib/money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";

  let {
    open = $bindable(false),
    assetId,
    entry,
    today,
    currency,
    odometerUnit = null,
    onsaved,
  }: {
    open?: boolean;
    assetId: string;
    /** The entry to edit; undefined adds a new one. */
    entry?: ServiceLogEntry | undefined;
    today: string;
    currency: string;
    /** The unit of the vehicle's odometer; set for a vehicle only, which asks for the odometer. */
    odometerUnit?: OdometerUnit | null;
    onsaved: () => void | Promise<void>;
  } = $props();

  let kind = $state<string>("maintenance");
  let date = $state<string | undefined>("");
  let title = $state("");
  let description = $state("");
  let contactId = $state<string | null>(null);
  let cost = $state("");
  let odometer = $state("");
  let resolvedNoteIds = $state<string[]>([]);
  let errors = $state<Record<string, string>>({});
  let moreOpen = $state(false);
  /** The form as it opened, to tell whether anything was typed. */
  let opened = $state("");
  const snapshot = () =>
    JSON.stringify([
      kind,
      date,
      title,
      description,
      contactId,
      cost,
      odometer,
      resolvedNoteIds,
    ]);
  const changed = $derived(snapshot() !== opened);

  const editing = $derived(entry !== undefined);
  const entryCurrency = $derived(entry?.currency ?? currency);
  const kindOptions = SERVICE_LOG_KINDS.map((value) => ({
    value,
    label: serviceLogKindLabels[value](),
  }));

  $effect(() => {
    if (!open) return;
    untrack(() => {
      kind = entry?.kind ?? "maintenance";
      date = entry?.date ?? today;
      title = entry?.title ?? "";
      description = entry?.descriptionMd ?? "";
      contactId = entry?.contactId ?? null;
      cost =
        entry?.costMinor == null
          ? ""
          : toDecimalString(minor(entry.costMinor), 2);
      odometer = entry?.odometer == null ? "" : String(entry.odometer);
      resolvedNoteIds = [];
      errors = {};
      moreOpen = false;
      opened = snapshot();
    });
  });

  async function submit(): Promise<string | void> {
    const found: Record<string, string> = {};
    if (!title.trim()) found.title = m.field_required();
    if (!date) found.date = m.field_required();
    const costMinor = readMoney(cost, entryCurrency);
    if (costMinor === undefined) found.costMinor = m.field_number();
    const reading = odometerUnit
      ? parseOdometerValue(odometer, MAX_ODOMETER_VALUE)
      : null;
    if (reading === undefined) found.odometer = m.field_number();
    errors = found;
    if (Object.keys(found).length > 0) return m.form_check_fields();

    const fields = {
      date: date!,
      kind: kind as ServiceLogKind,
      title,
      descriptionMd: description,
      contactId,
      costMinor: costMinor ?? null,
      ...(costMinor === null || costMinor === undefined
        ? { currency: null }
        : { currency: entryCurrency }),
      ...(odometerUnit && (reading !== null || entry)
        ? { odometer: reading ?? null }
        : {}),
      ...(resolvedNoteIds.length > 0
        ? { resolvedNoteIds: [...resolvedNoteIds] }
        : {}),
    };
    try {
      const saved = entry
        ? await api.call(endpoints.assetServiceLogUpdate, {
            params: { id: assetId, entryId: entry.id },
            body: fields,
          })
        : await api.call(endpoints.assetServiceLogCreate, {
            params: { id: assetId },
            body: fields,
          });
      toast.success(
        editing
          ? m.service_saved_toast({ title: saved.title })
          : m.service_created_toast({ title: saved.title }),
      );
      await onsaved();
    } catch (err) {
      const refused = refusedReading(err, "odometer");
      if (refused && odometerUnit) {
        errors = { odometer: refusedMessage(refused, odometerUnit) };
        return m.form_check_fields();
      }
      errors = apiFieldErrors(err);
      if (Object.keys(errors).length > 0) return m.form_check_fields();
      return apiErrorMessage(err);
    }
  }
</script>

<FormDialog
  bind:open
  title={editing ? m.service_edit_title() : m.service_create_title()}
  description={m.service_form_description()}
  submitLabel={editing ? m.common_save() : m.common_create()}
  pendingLabel={editing ? m.common_saving() : m.common_creating()}
  onsubmit={submit}
  dirty={changed}
>
  <div class="grid gap-5 sm:grid-cols-2">
    <Field id="service-title" label={m.service_title()} error={errors.title}>
      {#snippet children({ describedby, invalid })}
        <Input
          id="service-title"
          autocomplete="off"
          maxlength={200}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          class="h-10"
          bind:value={title}
        />
      {/snippet}
    </Field>
    <Field id="service-date" label={m.service_date()} error={errors.date}>
      {#snippet children({ describedby, invalid })}
        <Input
          id="service-date"
          type="date"
          max={today}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          class="h-10"
          bind:value={date}
        />
      {/snippet}
    </Field>
  </div>
  {#if odometerUnit}
    <Field
      id="service-odometer"
      label={m.service_odometer({ unit: odometerUnit })}
      optional
      hint={m.service_odometer_hint()}
      error={errors.odometer}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="service-odometer"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          class="h-10 tabular-nums sm:max-w-56"
          bind:value={odometer}
        />
      {/snippet}
    </Field>
  {/if}
  <FormMore
    bind:open={moreOpen}
    filled={serviceMoreFilled({
      kind,
      description,
      contactId,
      cost,
      resolvedNoteIds,
    })}
    invalid={serviceMoreInvalid(errors)}
  >
    <Field id="service-kind" label={m.service_kind()} error={errors.kind}>
      {#snippet children({ describedby })}
        <OptionSelect
          id="service-kind"
          options={kindOptions}
          bind:value={kind}
          {describedby}
        />
      {/snippet}
    </Field>
    <Field
      id="service-description"
      hint={m.common_markdown_hint()}
      label={m.service_description()}
      optional
      error={errors.descriptionMd}
    >
      {#snippet children({ describedby, invalid })}
        <Textarea
          id="service-description"
          rows={3}
          maxlength={50000}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={description}
        />
      {/snippet}
    </Field>
    <div class="grid gap-5 sm:grid-cols-2">
      <Field
        id="service-contact"
        label={m.service_contact()}
        optional
        error={errors.contactId}
      >
        <ContactSelect id="service-contact" bind:value={contactId} />
      </Field>
      <Field
        id="service-cost"
        label={m.service_cost({ currency: entryCurrency })}
        optional
        error={errors.costMinor}
      >
        {#snippet children({ describedby, invalid })}
          <Input
            id="service-cost"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            placeholder="0.00"
            aria-invalid={invalid || undefined}
            aria-describedby={describedby}
            class="h-10 tabular-nums"
            bind:value={cost}
          />
        {/snippet}
      </Field>
    </div>
    <NoteChoices
      {assetId}
      bind:selected={resolvedNoteIds}
      idPrefix="service-notes"
    />
  </FormMore>
</FormDialog>
