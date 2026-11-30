<script lang="ts">
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import { untrack } from "svelte";
  import type { CostImportRowAction } from "#lib/api/enums.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import type { ImportForm } from "#lib/costs/import-form.ts";
  import { nextFocusRow } from "#lib/costs/import-page.ts";
  import { m } from "#lib/paraglide/messages.js";
  import ImportRow from "./import-row.svelte";

  /** Every row with an error, a warning or the duplicate flag (at most 500 from the server), a few at a time. */
  let {
    result,
    form,
    people,
    books,
    disabled = false,
    onaction,
  }: {
    result: CostImportResult;
    form: ImportForm;
    people: ReadonlyMap<string, string>;
    books: ReadonlyMap<string, string>;
    disabled?: boolean;
    onaction: (row: number, action: CostImportRowAction | "auto") => void;
  } = $props();

  const STEP = 20;
  let shown = $state(STEP);

  /**
   * Rows whose errors stop them, as the summary counts them: a row booked before only shows what it cannot read, and a row
   * the person left out is not booked either way.
   */
  const errors = $derived(
    result.issues.filter(
      (row) =>
        row.errors.length > 0 &&
        !row.alreadyImported &&
        row.skipReason !== "override",
    ).length,
  );
  const visible = $derived(result.issues.slice(0, shown));

  /** The row a decision was taken for, so focus can follow when it leaves the list with the next answer. */
  let decided: { row: number; index: number } | null = null;

  function decide(row: number, action: CostImportRowAction | "auto") {
    decided = { row, index: visible.findIndex((r) => r.row === row) };
    onaction(row, action);
  }

  $effect(() => {
    const rows = result.issues.slice(0, shown).map((r) => r.row);
    untrack(() => {
      if (!decided) return;
      const target = nextFocusRow(rows, decided);
      decided = null;
      // Only when the decided row took the focus with it.
      if (target === undefined || document.activeElement !== document.body) {
        return;
      }
      const next =
        target === null
          ? null
          : (document.getElementById(`import-issue-${target}`) ??
            document.getElementById(`import-issue-${target}-item`));
      (next ?? document.getElementById("import-issues-title"))?.focus();
    });
  });
</script>

<Card.Root>
  <Card.Header>
    <Card.Title id="import-issues-title" tabindex={-1} class="outline-none"
      >{m.costs_import_issues_title()}</Card.Title
    >
    <Card.Description class="text-pretty">
      {result.issues.length === 0
        ? m.costs_import_issues_none_short()
        : errors === 0
          ? m.costs_import_issues_count_notes({ count: result.issues.length })
          : m.costs_import_issues_count({
              count: result.issues.length,
              errors,
            })}
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-3">
    {#if result.issues.length === 0}
      <EmptyState
        icon={CircleCheckIcon}
        title={m.costs_import_issues_none()}
        description={m.costs_import_issues_none_hint()}
      />
    {:else}
      <ul class="flex flex-col gap-2">
        {#each visible as row (row.row)}
          <ImportRow
            id={`import-issue-${row.row}`}
            {row}
            override={form.rowOverrides[row.row]}
            {people}
            {books}
            {disabled}
            onaction={(action) => decide(row.row, action)}
          />
        {/each}
      </ul>
      {#if result.issues.length > shown}
        <Button
          type="button"
          variant="outline"
          class="self-center"
          onclick={() => (shown += STEP)}
        >
          {m.costs_import_issues_more({
            count: Math.min(STEP, result.issues.length - shown),
          })}
        </Button>
      {/if}
      {#if result.issuesTruncated}
        <p class="text-muted-foreground text-xs text-pretty">
          {m.costs_import_issues_truncated({ count: result.issues.length })}
        </p>
      {/if}
    {/if}
  </Card.Content>
</Card.Root>
