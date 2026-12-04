<script lang="ts">
  import {
    COST_IMPORT_DATE_ORDERS,
    COST_IMPORT_PERSON_MODES,
    COST_IMPORT_SHARE_UNITS,
    type CostImportDateOrder,
    type CostImportPersonMode,
    type CostImportPersonRole,
    type CostImportShareUnit,
  } from "#lib/api/enums.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import {
    COLUMN_FIELDS,
    assignColumn,
    columnChoice,
    rolesFor,
    setPersonColumn,
    withPersonMode,
    withShareUnit,
    type ColumnChoice,
    type ImportForm,
    type ImportMapping,
    type ImportQuestions,
  } from "#lib/costs/import-form.ts";
  import {
    importColumnKindLabels,
    importDateOrderLabels,
    importFieldLabels,
    importPersonModeLabels,
    importRoleLabels,
    importShareUnitLabels,
  } from "#lib/costs/import-labels.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /**
   * Which column holds what: every column with its letter, header, samples and kind, and a select for the field it is,
   * or a person's column (with role and member). Fields are moved, never doubled: a field picked for a column leaves the
   * column it was at. How per-person columns are read, and the date order and decimal separator when the sheet needs them.
   */
  let {
    result,
    form,
    mapping,
    people,
    questions,
    problem,
    disabled = false,
    onchange,
  }: {
    result: CostImportResult;
    form: ImportForm;
    mapping: ImportMapping;
    people: DirectoryUser[];
    questions: ImportQuestions;
    /** What stops the per-person columns from being sent. */
    problem?: string | undefined;
    disabled?: boolean;
    onchange: (next: ImportForm) => void;
  } = $props();

  const letterOf = (index: number) =>
    result.columns.find((c) => c.index === index)?.letter ?? String(index + 1);

  /** The choices of one column: a field held by another column says which, so picking it here is seen to move it. */
  function choicesFor(column: number) {
    return [
      { value: "ignore", label: m.costs_import_column_ignore() },
      ...COLUMN_FIELDS.map((field) => {
        const at = mapping.columns[field];
        return {
          value: field,
          label:
            at === null || at === column
              ? importFieldLabels[field]()
              : m.costs_import_field_in_column({
                  field: importFieldLabels[field](),
                  letter: letterOf(at),
                }),
        };
      }),
      { value: "person", label: m.costs_import_column_person() },
    ];
  }
  const modeOptions = $derived(
    COST_IMPORT_PERSON_MODES.map((value) => ({
      value,
      label: importPersonModeLabels[value](),
    })),
  );
  const unitOptions = $derived(
    COST_IMPORT_SHARE_UNITS.map((value) => ({
      value,
      label: importShareUnitLabels[value](),
    })),
  );
  const roleOptions = $derived(
    rolesFor(mapping.persons.mode).map((value) => ({
      value,
      label: importRoleLabels[value](),
    })),
  );
  const memberOptions = $derived([
    { value: "", label: m.costs_import_member_none() },
    ...people.map((p) => ({ value: p.id, label: p.displayName })),
  ]);
  const dateOrderOptions = $derived(
    COST_IMPORT_DATE_ORDERS.map((value) => ({
      value,
      label: importDateOrderLabels[value](),
    })),
  );
  const separatorOptions = $derived([
    { value: ".", label: m.costs_import_separator_point() },
    { value: ",", label: m.costs_import_separator_comma() },
  ]);
  const showUnit = $derived(
    mapping.persons.mode === "share" ||
      mapping.persons.mode === "paid_and_share",
  );

  function choose(index: number, header: string, value: string) {
    onchange(
      assignColumn(form, mapping, index, value as ColumnChoice, {
        header,
        members: people,
      }),
    );
  }
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.costs_import_mapping_title()}</Card.Title>
    <Card.Description class="text-pretty">
      {m.costs_import_mapping_description()}
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-5">
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <Field
        id="import-persons-mode"
        label={m.costs_import_persons_mode()}
        hint={m.costs_import_persons_mode_hint()}
        error={problem}
      >
        {#snippet children({ describedby, invalid })}
          <OptionSelect
            id="import-persons-mode"
            value={mapping.persons.mode}
            options={modeOptions}
            {disabled}
            {invalid}
            {describedby}
            onchange={(value) =>
              onchange(
                withPersonMode(form, mapping, value as CostImportPersonMode),
              )}
          />
        {/snippet}
      </Field>
      {#if showUnit}
        <Field id="import-share-unit" label={m.costs_import_share_unit()}>
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="import-share-unit"
              value={mapping.persons.shareUnit}
              options={unitOptions}
              {disabled}
              {invalid}
              {describedby}
              onchange={(value) =>
                onchange(
                  withShareUnit(form, mapping, value as CostImportShareUnit),
                )}
            />
          {/snippet}
        </Field>
      {/if}
    </div>

    {#if result.columns.length === 0}
      <p class="text-muted-foreground text-sm">
        {m.costs_import_columns_empty()}
      </p>
    {:else}
      <ul class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {#each result.columns as column (column.index)}
          {@const choice = columnChoice(mapping, column.index)}
          {@const person = mapping.persons.columns.find(
            (c) => c.column === column.index,
          )}
          {@const id = `import-column-${column.index}`}
          <li
            class={cn(
              "flex min-w-0 flex-col gap-3 rounded-lg border p-3",
              choice === "ignore" && "bg-muted/30",
            )}
          >
            <div class="flex min-w-0 items-start gap-2">
              <span
                class="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 font-mono text-xs"
                aria-hidden="true"
              >
                {column.letter}
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium wrap-anywhere" id={`${id}-name`}>
                  {column.header.trim() ||
                    m.costs_import_column_untitled({ letter: column.letter })}
                </p>
                <p class="text-muted-foreground text-xs">
                  {m.costs_import_column_kind({
                    letter: column.letter,
                    kind: importColumnKindLabels[column.kind](),
                  })}
                </p>
              </div>
            </div>
            {#if column.samples.length > 0}
              <ul
                class="text-muted-foreground flex flex-col gap-0.5 text-xs"
                aria-label={m.costs_import_column_samples()}
              >
                {#each column.samples as sample, i (i)}
                  <li class="truncate">{sample}</li>
                {/each}
              </ul>
            {:else}
              <p class="text-muted-foreground text-xs">
                {m.costs_import_column_no_samples()}
              </p>
            {/if}
            <Field id={`${id}-field`} label={m.costs_import_column_holds()}>
              {#snippet children({ describedby, invalid })}
                <OptionSelect
                  id={`${id}-field`}
                  value={choice}
                  options={choicesFor(column.index)}
                  {disabled}
                  {invalid}
                  describedby={[`${id}-name`, describedby]
                    .filter(Boolean)
                    .join(" ")}
                  onchange={(value) =>
                    choose(column.index, column.header, value)}
                />
              {/snippet}
            </Field>
            {#if person}
              <div class="grid grid-cols-1 gap-3">
                {#if roleOptions.length > 1}
                  <Field id={`${id}-role`} label={m.costs_import_column_role()}>
                    {#snippet children({ describedby, invalid })}
                      <OptionSelect
                        id={`${id}-role`}
                        value={person.role}
                        options={roleOptions}
                        {disabled}
                        {invalid}
                        {describedby}
                        onchange={(value) =>
                          onchange(
                            setPersonColumn(form, mapping, column.index, {
                              role: value as CostImportPersonRole,
                            }),
                          )}
                      />
                    {/snippet}
                  </Field>
                {/if}
                <Field
                  id={`${id}-member`}
                  label={m.costs_import_column_member()}
                  hint={person.userId === null
                    ? m.costs_import_member_none_hint()
                    : undefined}
                >
                  {#snippet children({ describedby, invalid })}
                    <OptionSelect
                      id={`${id}-member`}
                      value={person.userId ?? ""}
                      options={memberOptions}
                      {disabled}
                      {invalid}
                      {describedby}
                      onchange={(value) =>
                        onchange(
                          setPersonColumn(form, mapping, column.index, {
                            userId: value || null,
                          }),
                        )}
                    />
                  {/snippet}
                </Field>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if questions.dateOrder || questions.decimalSeparator}
      <div class="grid grid-cols-1 gap-4 border-t pt-4 sm:grid-cols-2">
        {#if questions.dateOrder}
          <Field
            id="import-date-order"
            label={m.costs_import_date_order()}
            hint={result.dates.needsOrder
              ? m.costs_import_date_order_needed()
              : m.costs_import_date_order_hint()}
          >
            {#snippet children({ describedby, invalid })}
              <OptionSelect
                id="import-date-order"
                value={form.dateOrder ?? result.dates.order ?? ""}
                options={dateOrderOptions}
                placeholder={m.costs_import_choose()}
                {disabled}
                {invalid}
                {describedby}
                onchange={(value) =>
                  onchange({
                    ...form,
                    dateOrder: value as CostImportDateOrder,
                  })}
              />
            {/snippet}
          </Field>
        {/if}
        {#if questions.decimalSeparator}
          <Field
            id="import-separator"
            label={m.costs_import_separator()}
            hint={result.amounts.needsSeparator
              ? m.costs_import_separator_hint()
              : m.costs_import_separator_hint_set()}
          >
            {#snippet children({ describedby, invalid })}
              <OptionSelect
                id="import-separator"
                value={form.decimalSeparator ?? result.amounts.separator ?? ""}
                options={separatorOptions}
                placeholder={m.costs_import_choose()}
                {disabled}
                {invalid}
                {describedby}
                onchange={(value) =>
                  onchange({
                    ...form,
                    decimalSeparator: value === "," ? "," : ".",
                  })}
              />
            {/snippet}
          </Field>
        {/if}
      </div>
    {/if}
  </Card.Content>
</Card.Root>
