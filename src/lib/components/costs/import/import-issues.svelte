<script lang="ts">
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import type { CostImportRowAction } from "#lib/api/enums.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import type { ImportForm } from "#lib/costs/import-form.ts";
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

  /** Rows whose errors stop them; a row booked before only shows what it cannot read. */
  const errors = $derived(
    result.issues.filter((row) => row.errors.length > 0 && !row.alreadyImported)
      .length,
  );
  const visible = $derived(result.issues.slice(0, shown));
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.costs_import_issues_title()}</Card.Title>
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
            onaction={(action) => onaction(row.row, action)}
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
