<script lang="ts">
  import { COST_IMPORT_HEADER_SCAN_ROWS } from "#lib/api/schemas/cost-import.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import {
    importFormatLabels,
    importLayoutLabels,
  } from "#lib/costs/import-labels.ts";
  import { m } from "#lib/paraglide/messages.js";

  /** What was recognised: the kind of file, the layout, the sheet (a picker when there are several) and the header row. */
  let {
    result,
    sheets,
    sheet,
    headerRow,
    header = true,
    disabled = false,
    onsheet,
    onheader,
  }: {
    /** The last answer; null while the sheet has none (no header row found). */
    result: CostImportResult | null;
    /** The sheets of the workbook: the answer's, or those a refusal for a sheet without a header row names. */
    sheets: CostImportResult["sheets"];
    /** The sheet asked for, else the one read. */
    sheet: string | undefined;
    /** The header row asked for, else the one found. */
    headerRow: number | undefined;
    /** Whether the header row can be picked (not for a sheet refused for its size). */
    header?: boolean;
    disabled?: boolean;
    onsheet: (name: string) => void;
    onheader: (row: number) => void;
  } = $props();

  // A sheet is asked for by name, so of two sheets with the same name (a crafted workbook) only the first can be read.
  const sheetOptions = $derived(
    sheets
      .filter((s, i) => sheets.findIndex((t) => t.name === s.name) === i)
      .map((s) => ({
        value: s.name,
        label: s.hidden
          ? m.costs_import_sheet_hidden({ name: s.name })
          : m.costs_import_sheet_rows({ name: s.name, count: s.rows }),
      })),
  );
  const currentHeader = $derived(headerRow ?? result?.headerRow);
  const headerOptions = $derived([
    { value: "0", label: m.costs_import_header_none() },
    ...Array.from(
      {
        length: Math.max(COST_IMPORT_HEADER_SCAN_ROWS, currentHeader ?? 0),
      },
      (_, i) => ({
        value: String(i + 1),
        label: m.costs_import_header_row({ row: i + 1 }),
      }),
    ),
  ]);
  const layoutHint = $derived(
    result?.layout === "generic"
      ? m.costs_import_layout_hint_generic()
      : result?.layout === "splid"
        ? m.costs_import_layout_hint_splid()
        : result?.layout === "hauswart_csv"
          ? m.costs_import_layout_hint_hauswart()
          : undefined,
  );
</script>

<Card.Root>
  <Card.Header>
    <Card.Title
      >{header
        ? m.costs_import_overview_title()
        : m.costs_import_overview_title_sheet()}</Card.Title
    >
    {#if result}
      <Card.Description class="text-pretty">
        {m.costs_import_overview_found({
          layout: importLayoutLabels[result.layout](),
          format: importFormatLabels[result.file.format](),
        })}
      </Card.Description>
    {/if}
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    {#if layoutHint}
      <p class="text-muted-foreground text-sm text-pretty">{layoutHint}</p>
    {/if}
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {#if sheets.length > 1}
        <Field id="import-sheet" label={m.costs_import_sheet()}>
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="import-sheet"
              value={sheet ?? result?.sheet ?? ""}
              options={sheetOptions}
              {disabled}
              {invalid}
              {describedby}
              onchange={onsheet}
            />
          {/snippet}
        </Field>
      {/if}
      {#if header}
        <Field
          id="import-header"
          label={m.costs_import_header()}
          hint={m.costs_import_header_hint()}
        >
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="import-header"
              value={currentHeader === undefined ? "" : String(currentHeader)}
              options={headerOptions}
              placeholder={m.costs_import_header_unknown()}
              {disabled}
              {invalid}
              {describedby}
              onchange={(value) => onheader(Number(value))}
            />
          {/snippet}
        </Field>
      {/if}
    </div>
  </Card.Content>
</Card.Root>
