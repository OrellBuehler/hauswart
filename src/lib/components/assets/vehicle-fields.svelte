<script lang="ts">
  import { ODOMETER_UNITS, VEHICLE_FUEL_TYPES } from "#lib/api/enums.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import GroupBooksNote from "#lib/components/costs/group-books-note.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import Field from "#lib/components/tasks/field.svelte";
  import FieldSelect from "#lib/components/tasks/option-select.svelte";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import {
    defaultBook,
    memberBookChoices,
    memberDefaultBook,
  } from "#lib/costs/books.ts";
  import { isGroupBook } from "#lib/costs/people.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { VehicleDraft } from "#lib/vehicles/form.ts";
  import { fuelLabels, unitLabels } from "#lib/vehicles/labels.ts";

  let {
    draft = $bindable(),
    errors,
    books,
    today,
    savedBookId,
  }: {
    draft: VehicleDraft;
    /** Errors of the vehicle details, keyed by the request's field names. */
    errors: Record<string, string>;
    /** Every cost book: the vehicle picks the one its fuel fills are booked into. */
    books: CostBook[];
    /** Household "today", the latest first registration. */
    today: string;
    /** The cost book the vehicle has saved, offered even when it is archived by now. */
    savedBookId?: string | null;
  } = $props();

  const fuelOptions = $derived([
    { value: "", label: m.vehicle_fuel_none() },
    ...VEHICLE_FUEL_TYPES.map((value) => ({
      value,
      label: fuelLabels[value](),
    })),
  ]);
  /** Fuel fills name the household's members only, so a vehicle's book is an ordinary one, never a group book. */
  const fillBook = $derived(memberDefaultBook(books));
  const bookOptions = $derived([
    {
      value: "",
      label: fillBook
        ? m.vehicle_cost_book_default({ name: fillBook.name })
        : m.vehicle_cost_book_default_plain(),
    },
    ...memberBookChoices(books, savedBookId).map((book) => ({
      value: book.id,
      label: book.archivedAt
        ? m.cost_book_archived_option({ name: book.name })
        : book.name,
    })),
  ]);
  const unitOptions = ODOMETER_UNITS.map((value) => ({
    value,
    label: unitLabels[value](),
  }));
</script>

<div class="flex flex-col gap-3">
  <h3 class="text-sm font-medium">{m.asset_form_vehicle()}</h3>
  <div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
    <Field
      id="vehicle-first-registration"
      label={m.vehicle_first_registration()}
      optional
      error={errors.firstRegistration}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="vehicle-first-registration"
          class="h-10"
          type="date"
          max={today}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.firstRegistration}
        />
      {/snippet}
    </Field>
    <Field id="vehicle-vin" label={m.vehicle_vin()} optional error={errors.vin}>
      {#snippet children({ describedby, invalid })}
        <Input
          id="vehicle-vin"
          class="h-10 font-mono uppercase"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          maxlength={32}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.vin}
        />
      {/snippet}
    </Field>
    <Field
      id="vehicle-registration-number"
      label={m.vehicle_registration_number()}
      optional
      error={errors.registrationNumber}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="vehicle-registration-number"
          class="h-10"
          autocomplete="off"
          spellcheck={false}
          maxlength={32}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.registrationNumber}
        />
      {/snippet}
    </Field>
    <Field id="vehicle-fuel" label={m.vehicle_fuel()} error={errors.fuelType}>
      {#snippet children({ describedby, invalid })}
        <FieldSelect
          id="vehicle-fuel"
          options={fuelOptions}
          value={draft.fuelType ?? ""}
          {invalid}
          {describedby}
          onchange={(next) =>
            (draft.fuelType =
              VEHICLE_FUEL_TYPES.find((type) => type === next) ?? "")}
        />
      {/snippet}
    </Field>
    <Field
      id="vehicle-unit"
      label={m.vehicle_odometer_unit()}
      hint={m.vehicle_odometer_unit_hint()}
      error={errors.odometerUnit}
    >
      {#snippet children({ describedby, invalid })}
        <FieldSelect
          id="vehicle-unit"
          options={unitOptions}
          value={draft.odometerUnit}
          {invalid}
          {describedby}
          onchange={(next) =>
            (draft.odometerUnit =
              ODOMETER_UNITS.find((unit) => unit === next) ?? "km")}
        />
      {/snippet}
    </Field>
    <Field
      id="vehicle-tire-summer"
      label={m.vehicle_tire_summer()}
      optional
      error={errors.tireSizeSummer}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="vehicle-tire-summer"
          class="h-10"
          autocomplete="off"
          spellcheck={false}
          maxlength={64}
          placeholder={m.vehicle_tire_placeholder()}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.tireSizeSummer}
        />
      {/snippet}
    </Field>
    <Field
      id="vehicle-tire-winter"
      label={m.vehicle_tire_winter()}
      optional
      error={errors.tireSizeWinter}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="vehicle-tire-winter"
          class="h-10"
          autocomplete="off"
          spellcheck={false}
          maxlength={64}
          placeholder={m.vehicle_tire_placeholder()}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.tireSizeWinter}
        />
      {/snippet}
    </Field>
    <Field
      id="vehicle-location"
      label={m.vehicle_location()}
      optional
      class="sm:col-span-2"
      error={errors.location}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="vehicle-location"
          class="h-10"
          autocomplete="off"
          maxlength={200}
          placeholder={m.vehicle_location_placeholder()}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.location}
        />
      {/snippet}
    </Field>
    <Field
      id="vehicle-cost-book"
      label={m.vehicle_cost_book()}
      hint={isGroupBook(defaultBook(books)) && fillBook
        ? `${m.vehicle_cost_book_hint()} ${m.costbook_group_default_note({ name: fillBook.name })}`
        : m.vehicle_cost_book_hint()}
      class="sm:col-span-2"
      error={errors.costBookId}
    >
      {#snippet children({ describedby, invalid })}
        <FieldSelect
          id="vehicle-cost-book"
          options={bookOptions}
          value={draft.costBookId}
          {invalid}
          {describedby}
          onchange={(next) => (draft.costBookId = next)}
        />
      {/snippet}
    </Field>
    <GroupBooksNote {books} class="-mt-3 sm:col-span-2" />
    <Field
      id="vehicle-notes"
      hint={m.common_markdown_hint()}
      label={m.vehicle_notes()}
      optional
      class="sm:col-span-2"
      error={errors.notes}
    >
      {#snippet children({ describedby, invalid })}
        <Textarea
          id="vehicle-notes"
          rows={3}
          maxlength={20000}
          placeholder={m.vehicle_notes_placeholder()}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.notes}
        />
      {/snippet}
    </Field>
  </div>
</div>
