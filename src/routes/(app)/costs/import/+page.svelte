<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import RotateCwIcon from "@lucide/svelte/icons/rotate-cw";
  import { onDestroy, untrack } from "svelte";
  import { resolve } from "$app/paths";
  import { api } from "#lib/api/browser.ts";
  import { isApiError } from "#lib/api/errors.ts";
  import type { CostImportRowAction } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import ImportDefaults from "#lib/components/costs/import/import-defaults.svelte";
  import ImportDone from "#lib/components/costs/import/import-done.svelte";
  import ImportFile from "#lib/components/costs/import/import-file.svelte";
  import ImportHeaderPicker from "#lib/components/costs/import/import-header-picker.svelte";
  import ImportIssues from "#lib/components/costs/import/import-issues.svelte";
  import ImportMapping from "#lib/components/costs/import/import-mapping.svelte";
  import ImportOverview from "#lib/components/costs/import/import-overview.svelte";
  import ImportRows from "#lib/components/costs/import/import-rows.svelte";
  import ImportSummary from "#lib/components/costs/import/import-summary.svelte";
  import ImportUnmatched from "#lib/components/costs/import/import-unmatched.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import {
    answerFits,
    bookedListQuery,
    effectiveMapping,
    fileProblem,
    IMPORT_PACING,
    importFailure,
    importOptions,
    importQuestions,
    newImportForm,
    personsProblem,
    withHeaderRow,
    withRowAction,
    withSheet,
    type ImportFailure,
    type ImportForm,
    type ImportOptionsInput,
  } from "#lib/costs/import-form.ts";
  import {
    BookingNotSent,
    bookingBlock,
    bookingRefusal,
    bookingWhat,
    clampOffset,
    currencyInput,
    defaultCurrencyNote,
    failureClearsAnswer,
    previewStale,
    sheetChoice,
    sheetsAfterFailure,
    type PageState,
  } from "#lib/costs/import-page.ts";
  import { LatestOnly } from "#lib/costs/import-queue.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const canWrite = $derived(data.scopes.includes("costs:write"));
  const peopleNames = $derived(
    new Map(data.people.map((p) => [p.id, p.displayName])),
  );
  const bookNames = $derived(new Map(data.books.map((b) => [b.id, b.name])));

  type Request = {
    file: File;
    form: ImportForm;
    options: ImportOptionsInput;
  };

  let file = $state.raw<File | null>(null);
  let fileError = $state<string | undefined>();
  // The book in the address only starts the form.
  let form = $state.raw<ImportForm>(untrack(() => newImportForm(data.bookId)));
  let result = $state.raw<CostImportResult | null>(null);
  /** The form the answer on screen was asked for; another one means the answer is stale. */
  let answeredForm = $state.raw<ImportForm | null>(null);
  let failure = $state.raw<ImportFailure | null>(null);
  let pending = $state(false);
  let booked = $state.raw<CostImportResult | null>(null);
  let confirmOpen = $state(false);
  let skipInvalid = $state(false);
  /** When trying again makes sense after a 429 (ms), and the clock that counts down to it. */
  let retryAt = $state(0);
  let now = $state(Date.now());
  /** Until when the next request waits for the page's own budget of requests a minute (ms); 0 when it does not. */
  let waitUntil = $state(0);
  /** The sheets of the workbook as last told (by an answer or a refusal), so another sheet can always be picked. */
  let knownSheets = $state.raw<CostImportResult["sheets"]>([]);
  /** The currency as typed and not committed yet (null: the field shows what goes out), and why it cannot go out. */
  let currencyDraft = $state<string | null>(null);
  let currencyError = $state<string | undefined>();
  /** A booking got no answer: it is unclear whether it booked, so the next booking's done card words it accordingly. */
  let lostAnswer = $state(false);
  let afterLostAnswer = $state(false);

  const queue = new LatestOnly<Request, CostImportResult>(
    ({ file, options }) =>
      api.call(endpoints.costsImport, {
        body: { file, options: JSON.stringify(options) },
      }),
    {
      onPending: (value) => (pending = value),
      onWait: (until) => {
        now = Date.now();
        waitUntil = until ?? 0;
      },
      onOutcome: (outcome) => {
        if (outcome.ok) {
          // The answer is for the form it was asked for: a form changed since (and not sent, such as per-person columns the
          // server would refuse) leaves it stale.
          answeredForm = outcome.input.form;
          result = outcome.value;
          knownSheets = outcome.value.sheets;
          failure = null;
          // Fewer rows than the page on screen starts at (another mapping found other total lines): the last page.
          const { offset, total } = outcome.value.preview;
          const clamped = clampOffset(
            offset,
            total,
            outcome.value.preview.limit,
          );
          if (clamped !== offset && form === outcome.input.form) {
            update({ ...form, offset: clamped });
          }
          return;
        }
        const failed = importFailure(outcome.error);
        failure = failed;
        if (failed.retryAfterSeconds) {
          now = Date.now();
          retryAt = now + failed.retryAfterSeconds * 1000;
        }
        knownSheets = sheetsAfterFailure(knownSheets, failed);
        // A file that cannot be read, or a sheet that cannot be read at all, takes the answer away; a sheet over a cap or a
        // mapping that books too much keeps it, dimmed, with the sheets to pick another one.
        if (failureClearsAnswer(failed)) {
          result = null;
          answeredForm = null;
        }
      },
    },
    IMPORT_PACING,
  );

  onDestroy(() => queue.reset());

  $effect(() => {
    if (retryAt <= now && waitUntil <= now) return;
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const waitSeconds = $derived(Math.max(0, Math.ceil((retryAt - now) / 1000)));
  const budgetSeconds = $derived(
    Math.max(0, Math.ceil((waitUntil - now) / 1000)),
  );

  const fits = $derived(result !== null && answerFits(result, form));
  const mapping = $derived(
    result && fits ? effectiveMapping(result, form) : null,
  );
  const problem = $derived(
    mapping ? personsProblem(mapping.persons) : undefined,
  );
  const questions = $derived(
    result && fits ? importQuestions(result, form) : null,
  );
  const pageState = $derived<PageState>({
    result,
    answeredForm,
    form,
    pending,
    waitSeconds: budgetSeconds,
    failure,
    problem,
    currencyError,
    currencyUncommitted: currencyDraft !== null && currencyError === undefined,
  });
  /** The answer on screen is not the one for what the form says now. */
  const stale = $derived(previewStale(pageState));
  /** Why booking is off, said in the booking bar; undefined when it is on. */
  const block = $derived(bookingBlock(pageState));
  const bookName = $derived(
    result ? (bookNames.get(result.defaults.bookId) ?? "") : "",
  );
  const what = $derived(
    result ? bookingWhat(result.counts.entries, result.counts.payments) : "",
  );
  /** The current year in the household's zone, the one the costs list opens on. */
  const currentYear = $derived(Number(data.today.slice(0, 4)));
  const costsHref = $derived(
    booked
      ? resolve(`costs${bookedListQuery(booked, currentYear)}`)
      : resolve("costs"),
  );

  function send(next: ImportForm) {
    if (!file) return;
    // Per-person columns the server would refuse are not sent; the problem is shown at them instead.
    if (next.persons && personsProblem(next.persons)) return;
    queue.request({ file, form: next, options: importOptions(next) });
  }

  function update(next: ImportForm) {
    form = next;
    send(next);
  }

  function choose(picked: File) {
    queue.reset();
    booked = null;
    result = null;
    answeredForm = null;
    failure = null;
    skipInvalid = false;
    knownSheets = [];
    currencyDraft = null;
    currencyError = undefined;
    lostAnswer = false;
    afterLostAnswer = false;
    const problem = fileProblem(picked);
    if (problem) {
      file = null;
      fileError = problem;
      return;
    }
    fileError = undefined;
    file = picked;
    update(newImportForm(form.defaults.bookId));
  }

  function again() {
    queue.reset();
    booked = null;
    file = null;
    result = null;
    answeredForm = null;
    failure = null;
    knownSheets = [];
    currencyDraft = null;
    currencyError = undefined;
    lostAnswer = false;
    afterLostAnswer = false;
    form = newImportForm(form.defaults.bookId);
  }

  function currencyTyped(text: string) {
    currencyDraft = text;
    currencyError = undefined;
  }

  /** The currency field was left: a code goes out, anything else stays in the field with its error and keeps booking off. */
  function currencyCommit() {
    if (currencyDraft === null) return;
    const input = currencyInput(currencyDraft);
    if (input.error !== undefined) {
      currencyError = input.error;
      return;
    }
    currencyDraft = null;
    currencyError = undefined;
    const currency = input.value ?? "";
    if (currency !== form.defaults.currency) {
      update({ ...form, defaults: { ...form.defaults, currency } });
    }
  }

  function retry() {
    failure = null;
    send(form);
  }

  function rowAction(row: number, action: CostImportRowAction | "auto") {
    update(withRowAction(form, row, action));
  }

  async function book() {
    if (!file || !result) return;
    // A booking certain to be refused is not sent: it would cost one of the imports a minute and change nothing.
    const refusal = bookingRefusal(result, skipInvalid);
    if (refusal) throw new BookingNotSent(refusal);
    try {
      const answer = await api.call(endpoints.costsImport, {
        body: {
          file,
          options: JSON.stringify(
            importOptions(form, { dryRun: false, skipInvalid }),
          ),
        },
      });
      afterLostAnswer = lostAnswer;
      booked = answer;
    } catch (err) {
      if (!isApiError(err)) lostAnswer = true;
      throw err;
    }
  }

  function bookingError(err: unknown): string {
    return err instanceof BookingNotSent
      ? err.message
      : importFailure(err, { booking: true }).message;
  }

  /** The sheet and header row pickers, once an answer or a refusal named the sheets. */
  const sheetPicker = $derived(
    file ? sheetChoice({ result, failure, knownSheets, form }) : null,
  );

  const fileFailure = $derived(
    failure?.fileProblem ? failure.message : undefined,
  );
</script>

<svelte:head>
  <title>{m.costs_import_title()} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title={m.costs_import_title()}
    description={m.costs_import_description()}
  />

  {#if !canWrite}
    <Alert.Root>
      <Alert.Description>{m.costs_import_no_permission()}</Alert.Description>
    </Alert.Root>
  {:else if booked}
    <ImportDone
      result={booked}
      {costsHref}
      {currentYear}
      {afterLostAnswer}
      onagain={again}
    />
  {:else}
    <ImportFile {file} error={fileError ?? fileFailure} onchoose={choose} />

    {#if file && pending && (!result || !fits)}
      <!-- A new file, sheet or header row: what is on screen does not fit, so say that it is being read (or waits). -->
      <p
        class="text-muted-foreground flex items-center gap-2 text-sm"
        role="status"
      >
        <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" />
        {budgetSeconds > 0
          ? m.costs_import_waiting({ seconds: budgetSeconds })
          : m.costs_import_reading()}
      </p>
    {/if}

    {#if failure && !failure.fileProblem}
      <Alert.Root variant={failure.retry ? "default" : "destructive"}>
        <Alert.Description class="flex flex-col gap-3">
          <span class="text-pretty">{failure.message}</span>
          {#if failure.retry}
            <Button
              type="button"
              variant="outline"
              class="self-start"
              disabled={pending || waitSeconds > 0}
              onclick={retry}
            >
              <RotateCwIcon />
              {waitSeconds > 0
                ? m.costs_import_retry_in({ seconds: waitSeconds })
                : m.common_retry()}
            </Button>
          {/if}
        </Alert.Description>
      </Alert.Root>
    {/if}

    {#if sheetPicker}
      <ImportOverview
        {result}
        sheets={sheetPicker.sheets}
        sheet={sheetPicker.sheet}
        header={sheetPicker.header}
        headerRow={form.headerRow}
        onsheet={(name) => update(withSheet(form, name))}
        onheader={(row) => update(withHeaderRow(form, row))}
      />
    {/if}

    {#if failure?.code === "no_header_row" && failure.rows}
      <ImportHeaderPicker
        rows={failure.rows}
        disabled={pending}
        onpick={(row) => update(withHeaderRow(form, row))}
      />
    {/if}

    {#if result && mapping && questions}
      <div
        class={cn(
          "flex flex-col gap-6 transition-opacity",
          stale && "opacity-60",
        )}
        aria-busy={pending}
      >
        <ImportMapping
          {result}
          {form}
          {mapping}
          people={data.people}
          {questions}
          {problem}
          onchange={update}
        />
        <ImportDefaults
          {result}
          {form}
          {mapping}
          books={data.books}
          people={data.people}
          {currencyDraft}
          {currencyError}
          onchange={update}
          oncurrencyinput={currencyTyped}
          oncurrencycommit={currencyCommit}
        />
        <ImportUnmatched
          {result}
          {form}
          books={data.books}
          people={data.people}
          onchange={update}
        />
        <ImportSummary
          {result}
          {form}
          answeredIncludeDuplicates={answeredForm?.includeDuplicates ??
            form.includeDuplicates}
          currency={data.currency}
          onchange={update}
        />
        <ImportIssues
          {result}
          {form}
          people={peopleNames}
          books={bookNames}
          onaction={rowAction}
        />
        <ImportRows
          {result}
          {form}
          people={peopleNames}
          books={bookNames}
          busy={pending}
          onaction={rowAction}
          onpage={(offset) => update({ ...form, offset })}
        />
      </div>

      <div
        class="bg-background sticky bottom-[calc(var(--bottom-nav,0px)+env(safe-area-inset-bottom)+0.5rem)] z-30 flex flex-wrap items-center gap-3 rounded-xl border p-3 shadow-lg"
        role="region"
        aria-label={m.costs_import_book_bar()}
      >
        <p
          class="text-muted-foreground flex min-w-0 flex-1 items-center gap-2 text-sm"
          aria-live="polite"
        >
          {#if block?.reason === "updating" || block?.reason === "waiting"}
            <LoaderCircleIcon
              class="size-4 shrink-0 animate-spin"
              aria-hidden="true"
            />
            <span>{block.text}</span>
          {:else if block}
            <span
              class={cn(
                "text-pretty",
                (block.reason === "problem" || block.reason === "currency") &&
                  "text-destructive",
              )}
            >
              {block.text}
            </span>
          {:else}
            <span class="text-foreground font-medium text-pretty">{what}</span>
          {/if}
        </p>
        <Button
          type="button"
          size="lg"
          disabled={block !== undefined}
          onclick={() => (confirmOpen = true)}
        >
          {m.costs_import_book()}
        </Button>
      </div>
    {/if}
  {/if}
</div>

{#if canWrite}
  <ConfirmDialog
    bind:open={confirmOpen}
    title={mapping?.columns.book != null
      ? m.costs_import_confirm_books({ what })
      : m.costs_import_confirm_book({ what, book: bookName })}
    description={m.costs_import_confirm_description()}
    confirmLabel={m.costs_import_book()}
    pendingLabel={m.costs_import_booking()}
    onconfirm={book}
    errorMessage={bookingError}
  >
    {#if result}
      <p class="text-muted-foreground text-sm text-pretty">
        {defaultCurrencyNote(result)}
      </p>
    {/if}
    {#if result && result.counts.invalid > 0}
      <div class="flex items-start gap-3 rounded-lg border p-3">
        <Checkbox
          id="import-skip-invalid"
          checked={skipInvalid}
          onCheckedChange={(checked) => (skipInvalid = checked)}
        />
        <div class="grid gap-1">
          <Label for="import-skip-invalid" class="leading-snug">
            {m.costs_import_skip_invalid_rows({
              count: result.counts.invalid,
            })}
          </Label>
          <p class="text-muted-foreground text-xs text-pretty">
            {m.costs_import_skip_invalid_hint()}
          </p>
        </div>
      </div>
    {/if}
  </ConfirmDialog>
{/if}
