<script lang="ts">
  import ChevronLeftIcon from "@lucide/svelte/icons/chevron-left";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import TableIcon from "@lucide/svelte/icons/table";
  import type { CostImportRowAction } from "#lib/api/enums.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { IMPORT_PAGE_SIZE, type ImportForm } from "#lib/costs/import-form.ts";
  import { m } from "#lib/paraglide/messages.js";
  import ImportRow from "./import-row.svelte";

  /**
   * The rows of the sheet a page at a time (`preview.offset` and `limit`, 200 a request so looking through a file costs few
   * uploads), each with what booking makes of it; a page renders 50 rows at a time.
   */
  let {
    result,
    form,
    people,
    books,
    disabled = false,
    busy = false,
    onaction,
    onpage,
  }: {
    result: CostImportResult;
    form: ImportForm;
    people: ReadonlyMap<string, string>;
    books: ReadonlyMap<string, string>;
    disabled?: boolean;
    /** A new answer is on its way: paging waits for it. */
    busy?: boolean;
    onaction: (row: number, action: CostImportRowAction | "auto") => void;
    onpage: (offset: number) => void;
  } = $props();

  const CHUNK = 50;
  const total = $derived(result.preview.total);
  const from = $derived(result.preview.offset);
  const to = $derived(Math.min(total, from + result.rows.length));
  let shown = $state(CHUNK);
  // Another page starts with its first rows again.
  $effect(() => {
    void result.preview.offset;
    shown = CHUNK;
  });
  const visible = $derived(result.rows.slice(0, shown));
</script>

<Card.Root>
  <Card.Header>
    <Card.Title id="import-rows-title">
      {m.costs_import_rows_title()}
    </Card.Title>
    {#if total > 0 && from < to}
      <Card.Description class="tabular-nums">
        {m.costs_import_rows_range({ from: from + 1, to, total })}
      </Card.Description>
    {/if}
  </Card.Header>
  <Card.Content class="flex flex-col gap-3">
    {#if total === 0}
      <EmptyState
        icon={TableIcon}
        title={m.costs_import_rows_empty()}
        description={m.costs_import_rows_empty_hint()}
      />
    {:else}
      <ul class="flex flex-col gap-2" aria-labelledby="import-rows-title">
        {#each visible as row (row.row)}
          <ImportRow
            id={`import-preview-${row.row}`}
            {row}
            override={form.rowOverrides[row.row]}
            {people}
            {books}
            {disabled}
            onaction={(action) => onaction(row.row, action)}
          />
        {/each}
      </ul>
      {#if result.rows.length > shown}
        <Button
          type="button"
          variant="outline"
          class="self-center"
          onclick={() => (shown += CHUNK)}
        >
          {m.costs_import_rows_more({
            count: Math.min(CHUNK, result.rows.length - shown),
          })}
        </Button>
      {/if}
      {#if total > IMPORT_PAGE_SIZE}
        <nav
          class="flex items-center justify-between gap-2"
          aria-label={m.costs_import_rows_pages()}
        >
          <Button
            type="button"
            variant="outline"
            disabled={disabled || busy || from === 0}
            onclick={() => onpage(Math.max(0, from - IMPORT_PAGE_SIZE))}
          >
            <ChevronLeftIcon />
            {m.costs_import_rows_previous()}
          </Button>
          <span class="text-muted-foreground text-xs tabular-nums">
            {m.costs_import_rows_page({
              page: Math.floor(from / IMPORT_PAGE_SIZE) + 1,
              pages: Math.ceil(total / IMPORT_PAGE_SIZE),
            })}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || busy || to >= total}
            onclick={() => onpage(from + IMPORT_PAGE_SIZE)}
          >
            {m.costs_import_rows_next()}
            <ChevronRightIcon />
          </Button>
        </nav>
      {/if}
    {/if}
  </Card.Content>
</Card.Root>
