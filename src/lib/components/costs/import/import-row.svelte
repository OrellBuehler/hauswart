<script lang="ts">
  import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import InfoIcon from "@lucide/svelte/icons/info";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
  import {
    COST_IMPORT_ROW_ACTIONS,
    type CostImportRowAction,
  } from "#lib/api/enums.ts";
  import type {
    CostImportIssue,
    CostImportRow,
  } from "#lib/api/schemas/cost-import.ts";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import {
    importFieldLabels,
    importRowActionLabels,
    importSkipReasonLabels,
    importRowCodeLabels,
  } from "#lib/costs/import-labels.ts";
  import { categoryLabels, splitModeLabels } from "#lib/costs/labels.ts";
  import { formatDay } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /**
   * One row of the sheet: what booking makes of it (its entries, one per payer when several paid, or a payment between
   * two people) or why it is left out, its errors and warnings, and the person's decision for it.
   */
  let {
    id,
    row,
    override,
    people,
    books,
    disabled = false,
    onaction,
  }: {
    /** Unique on the page: a row can be listed among the issues and on its page of the preview at once. */
    id: string;
    row: CostImportRow;
    /** What the person decided for the row; undefined while the server decides. */
    override: CostImportRowAction | undefined;
    /** Names by user id. */
    people: ReadonlyMap<string, string>;
    /** Names by book id. */
    books: ReadonlyMap<string, string>;
    disabled?: boolean;
    onaction: (action: CostImportRowAction | "auto") => void;
  } = $props();

  const nameOf = (id: string | null) =>
    id === null
      ? m.cost_payer_open()
      : (people.get(id) ?? m.cost_person_unknown());
  const bookOf = (id: string | null) =>
    id === null ? m.costbook_all() : (books.get(id) ?? id);

  /** A total line is only information: it is never booked, and nothing is to be done about it. */
  const footer = $derived(row.skipReason === "footer");
  /**
   * Footers and empty rows are not rows the server takes decisions for, and a row booked from this file before is skipped
   * whatever is decided for it.
   */
  const decidable = $derived(
    !footer && row.skipReason !== "empty" && !row.alreadyImported,
  );
  const status = $derived(
    footer
      ? m.costs_import_footer_row()
      : row.action === "skip"
        ? importSkipReasonLabels[row.skipReason ?? "invalid"]()
        : row.action === "payment"
          ? m.costs_import_status_payment()
          : m.costs_import_status_entries({ count: row.entries.length }),
  );
  const looksLikePayment = $derived(
    row.warnings.some((w) => w.code === "looks_like_payment"),
  );
  const actionOptions = $derived([
    { value: "auto", label: m.costs_import_action_auto() },
    ...COST_IMPORT_ROW_ACTIONS.map((action) => ({
      value: action,
      label: importRowActionLabels[action](),
    })),
  ]);
  const muted = $derived(row.action === "skip");

  function issueText(issue: CostImportIssue): string {
    const field = issue.field ? importFieldLabels[issue.field]() : "";
    const value = issue.value ? `«${issue.value}»` : "";
    const where = [field, value].filter(Boolean).join(" ");
    return where
      ? m.costs_import_issue({
          where,
          message: importRowCodeLabels[issue.code](),
        })
      : importRowCodeLabels[issue.code]();
  }
</script>

<li
  id={`${id}-item`}
  tabindex="-1"
  class={cn(
    "focus-visible:ring-ring/50 flex min-w-0 flex-col gap-3 rounded-lg border p-3 outline-none focus-visible:ring-[3px]",
    row.errors.length > 0 && !row.alreadyImported && "border-destructive/40",
    footer && "bg-muted/30 border-dashed",
  )}
>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <span
        class="bg-muted rounded px-1.5 py-0.5 font-mono text-xs tabular-nums"
      >
        {m.costs_import_row_number({ row: row.row })}
      </span>
      <span
        class={cn(
          "flex items-center gap-1 text-xs font-medium",
          row.action === "skip"
            ? row.skipReason === "invalid"
              ? "text-destructive"
              : "text-muted-foreground"
            : "text-success",
        )}
      >
        {#if footer}<InfoIcon
            class="size-3.5 shrink-0"
            aria-hidden="true"
          />{/if}{status}
      </span>
    </div>
    {#if decidable}
      <Label for={id} class="sr-only">
        {m.costs_import_row_action_label({ row: row.row })}
      </Label>
      <OptionSelect
        {id}
        value={override ?? "auto"}
        options={actionOptions}
        {disabled}
        class="w-full sm:w-52"
        onchange={(value) => onaction(value as CostImportRowAction | "auto")}
      />
    {/if}
  </div>

  {#if row.entries.length > 0}
    <ul class={cn("flex flex-col gap-3", muted && "opacity-70")}>
      {#each row.entries as entry, i (i)}
        <li class="flex min-w-0 flex-col gap-1">
          <div class="flex items-start justify-between gap-3">
            <span class="min-w-0 text-sm font-medium wrap-anywhere">
              {entry.title}
            </span>
            <span
              class="shrink-0 text-end text-sm font-medium whitespace-nowrap tabular-nums"
            >
              {formatMoney(entry.amountMinor, entry.currency)}
            </span>
          </div>
          <p class="text-muted-foreground text-xs wrap-anywhere">
            {[
              formatDay(entry.date),
              categoryLabels[entry.category](),
              bookOf(entry.bookId),
              entry.paidByUserId
                ? m.costs_import_paid_by({ name: nameOf(entry.paidByUserId) })
                : m.cost_payer_open(),
            ].join(" · ")}
          </p>
          {#if entry.parts.length > 0}
            <p class="text-xs wrap-anywhere">
              <span class="text-muted-foreground">
                {m.costs_import_parts()}
              </span>
              {#each entry.parts as part, j (part.userId)}
                {#if j > 0}<span
                    class="text-muted-foreground mx-1"
                    aria-hidden="true"
                  >
                    ·
                  </span>{/if}
                <span>
                  {nameOf(part.userId)}
                  <span class="whitespace-nowrap tabular-nums">
                    {formatMoney(part.amountMinor, entry.currency)}
                  </span>
                </span>
              {/each}
            </p>
          {:else}
            <p class="text-muted-foreground text-xs">
              {splitModeLabels[entry.splitMode]()}
            </p>
          {/if}
          {#if entry.payee && entry.payee !== entry.title}
            <p class="text-muted-foreground text-xs wrap-anywhere">
              {m.costs_import_payee({ payee: entry.payee })}
            </p>
          {/if}
          {#if entry.tags.length > 0}
            <ul class="flex flex-wrap gap-1" aria-label={m.cost_tags()}>
              {#each entry.tags as tag (tag)}
                <li
                  class="bg-muted max-w-full rounded-full px-2 py-0.5 text-xs wrap-anywhere"
                >
                  {tag}
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if row.payment}
    <div class={cn("flex min-w-0 flex-col gap-1", muted && "opacity-70")}>
      <div class="flex items-start justify-between gap-3">
        <span class="min-w-0 text-sm font-medium wrap-anywhere">
          {m.costs_import_payment({
            from: nameOf(row.payment.fromUserId),
            to: nameOf(row.payment.toUserId),
          })}
        </span>
        <span
          class="shrink-0 text-end text-sm font-medium whitespace-nowrap tabular-nums"
        >
          {formatMoney(row.payment.amountMinor, row.payment.currency)}
        </span>
      </div>
      <p class="text-muted-foreground text-xs wrap-anywhere">
        {[formatDay(row.payment.date), bookOf(row.payment.bookId)].join(" · ")}
      </p>
      {#if row.payment.note}
        <p class="text-muted-foreground text-xs wrap-anywhere">
          {row.payment.note}
        </p>
      {/if}
    </div>
  {:else}
    {@const summary = row.summary}
    <div class="flex items-start justify-between gap-3 opacity-70">
      <span class="line-clamp-2 min-w-0 text-sm wrap-anywhere">
        {[summary.date ? formatDay(summary.date) : null, summary.title]
          .filter(Boolean)
          .join(" · ") || m.costs_import_row_unread()}
      </span>
      {#if summary.amountMinor !== null && summary.currency}
        <span class="shrink-0 text-sm whitespace-nowrap tabular-nums">
          {formatMoney(summary.amountMinor, summary.currency)}
        </span>
      {/if}
    </div>
  {/if}

  {#if row.errors.length > 0 || row.warnings.length > 0 || row.duplicate || row.alreadyImported}
    <ul class="flex flex-col gap-1.5 text-xs">
      {#if row.alreadyImported}
        <li class="text-muted-foreground flex items-start gap-1.5">
          <CopyIcon class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0">{m.costs_import_already_flag()}</span>
        </li>
        {#if row.errors.length > 0}
          <!-- Booked before: what this run cannot read stops nothing, so it is information, not something to fix. -->
          <li class="text-muted-foreground flex items-start gap-1.5">
            <InfoIcon class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span class="min-w-0">{m.costs_import_already_errors_note()}</span>
          </li>
          {#each row.errors as issue, i (`e${i}`)}
            <li class="text-muted-foreground flex items-start gap-1.5 ps-5">
              <span class="min-w-0 wrap-anywhere">
                <span class="sr-only">
                  {m.costs_import_warning_label()}
                </span>{issueText(issue)}
              </span>
            </li>
          {/each}
        {/if}
      {:else}
        {#each row.errors as issue, i (`e${i}`)}
          <li class="text-destructive flex items-start gap-1.5">
            <CircleAlertIcon
              class="mt-0.5 size-3.5 shrink-0"
              aria-hidden="true"
            />
            <span class="min-w-0 wrap-anywhere">
              <span class="sr-only">
                {m.costs_import_error_label()}
              </span>{issueText(issue)}
            </span>
          </li>
        {/each}
      {/if}
      {#each row.warnings as issue, i (`w${i}`)}
        <li class="flex items-start gap-1.5">
          <TriangleAlertIcon
            class="text-warning mt-0.5 size-3.5 shrink-0"
            aria-hidden="true"
          />
          <span class="min-w-0 wrap-anywhere">
            <span class="sr-only">
              {m.costs_import_warning_label()}
            </span>{issueText(issue)}
          </span>
        </li>
      {/each}
      {#if row.duplicate}
        <li class="flex items-start gap-1.5">
          <CopyIcon
            class="text-warning mt-0.5 size-3.5 shrink-0"
            aria-hidden="true"
          />
          <span class="min-w-0">
            {row.payment
              ? m.costs_import_duplicate_flag_payment()
              : m.costs_import_duplicate_flag()}
          </span>
        </li>
      {/if}
    </ul>
  {/if}

  {#if decidable && override !== undefined}
    <!-- What the person decided can be taken back right here: the answer for it no longer shows why it was decided. -->
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-muted-foreground text-xs">
        {m.costs_import_override_chosen({
          action: importRowActionLabels[override](),
        })}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        {disabled}
        onclick={() => onaction("auto")}
      >
        {m.common_undo()}
      </Button>
    </div>
  {:else if decidable && looksLikePayment}
    <div class="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        {disabled}
        onclick={() => onaction("payment")}
      >
        {importRowActionLabels.payment()}
      </Button>
    </div>
  {/if}
</li>
