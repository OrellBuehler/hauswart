<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import RotateCwIcon from "@lucide/svelte/icons/rotate-cw";
  import { onDestroy, untrack } from "svelte";
  import { resolve } from "$app/paths";
  import { api } from "#lib/api/browser.ts";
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
    allAlreadyImported,
    answerFits,
    bookedListQuery,
    effectiveMapping,
    fileProblem,
    hasSomethingToBook,
    IMPORT_PACING,
    importFailure,
    importOptions,
    importQuestions,
    newImportForm,
    personsProblem,
    rememberUnmatched,
    withHeaderRow,
    withRowAction,
    withSheet,
    type ImportFailure,
    type ImportForm,
    type ImportOptionsInput,
  } from "#lib/costs/import-form.ts";
  import {
    forgetImportChoices,
    loadImportChoices,
    rememberImportChoices,
  } from "#lib/costs/import-memory.ts";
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
  /** The sheets of the workbook as last seen, so another sheet can be picked after a sheet without a header row. */
  let sheets = $state.raw<CostImportResult["sheets"]>([]);
  let pending = $state(false);
  let booked = $state.raw<CostImportResult | null>(null);
  let confirmOpen = $state(false);
  let skipInvalid = $state(false);
  /** When trying again makes sense after a 429 (ms), and the clock that counts down to it. */
  let retryAt = $state(0);
  let now = $state(Date.now());
  /** The first answer for a newly chosen file is still to be checked for the choices it was booked with before. */
  let checkMemory = false;
  /** The remembered choices went out and have not been answered yet (the file they belong to). */
  let restoring: string | null = null;
  /** The choices of a file booked before are in use, or were dropped because they no longer fit. */
  let memory = $state<{ state: "restored" | "dropped"; sha256: string } | null>(
    null,
  );

  const queue = new LatestOnly<Request, CostImportResult>(
    ({ file, options }) =>
      api.call(endpoints.costsImport, {
        body: { file, options: JSON.stringify(options) },
      }),
    {
      onPending: (value) => (pending = value),
      onOutcome: (outcome) => {
        if (outcome.ok) {
          // The form may have changed meanwhile without a request (per-person columns that cannot be sent yet).
          const current = form;
          form = rememberUnmatched(current, outcome.value);
          answeredForm =
            current === outcome.input.form ? form : outcome.input.form;
          result = outcome.value;
          sheets = outcome.value.sheets;
          failure = null;
          restoring = null;
          if (checkMemory) {
            checkMemory = false;
            const sha256 = outcome.value.file.sha256;
            const remembered = loadImportChoices(data.user.id, sha256);
            if (remembered) {
              // Read the rows as they were booked, so what was booked shows as such.
              memory = { state: "restored", sha256 };
              restoring = sha256;
              update(remembered);
            }
          }
          return;
        }
        if (restoring !== null) {
          const sha256 = restoring;
          restoring = null;
          const code = importFailure(outcome.error).code;
          if (code === "mapping_invalid" || code === "unknown_sheet") {
            // The books or people the choices name are gone: start from the proposal again and say so.
            forgetImportChoices(data.user.id, sha256);
            memory = { state: "dropped", sha256 };
            update(newImportForm(form.defaults.bookId));
            return;
          }
        }
        const failed = importFailure(outcome.error);
        failure = failed;
        if (failed.retryAfterSeconds) {
          now = Date.now();
          retryAt = now + failed.retryAfterSeconds * 1000;
        }
        // An answer for another sheet or header row, or for a file that cannot be read, no longer fits.
        if (
          failed.fileProblem ||
          failed.code === "no_header_row" ||
          failed.code === "unknown_sheet"
        ) {
          result = null;
          answeredForm = null;
        }
      },
    },
    IMPORT_PACING,
  );

  onDestroy(() => queue.reset());

  $effect(() => {
    if (retryAt <= now) return;
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const waitSeconds = $derived(Math.max(0, Math.ceil((retryAt - now) / 1000)));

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
  /** The answer on screen is not the one for what the form says now. */
  const stale = $derived(pending || (result !== null && answeredForm !== form));
  const canBook = $derived(
    result !== null &&
      !stale &&
      failure === null &&
      problem === undefined &&
      hasSomethingToBook(result),
  );
  const bookName = $derived(
    result ? (bookNames.get(result.defaults.bookId) ?? "") : "",
  );
  const what = $derived(
    result
      ? result.counts.payments > 0
        ? m.costs_import_and({
            a: m.costs_import_n_entries({ count: result.counts.entries }),
            b: m.costs_import_n_payments({ count: result.counts.payments }),
          })
        : m.costs_import_n_entries({ count: result.counts.entries })
      : "",
  );
  const costsHref = $derived(
    booked
      ? resolve(
          `costs?book=${encodeURIComponent(bookedListQuery(booked).book)}`,
        )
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
    sheets = [];
    skipInvalid = false;
    const problem = fileProblem(picked);
    if (problem) {
      file = null;
      fileError = problem;
      return;
    }
    fileError = undefined;
    file = picked;
    checkMemory = true;
    restoring = null;
    memory = null;
    update(newImportForm(form.defaults.bookId));
  }

  /** Leaves the choices of the last import of this file and starts from the server's proposal. */
  function startOver() {
    if (memory) forgetImportChoices(data.user.id, memory.sha256);
    memory = null;
    restoring = null;
    update(newImportForm(form.defaults.bookId));
  }

  function again() {
    queue.reset();
    checkMemory = false;
    restoring = null;
    memory = null;
    booked = null;
    file = null;
    result = null;
    answeredForm = null;
    failure = null;
    sheets = [];
    form = newImportForm(form.defaults.bookId);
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
    const answer = await api.call(endpoints.costsImport, {
      body: {
        file,
        options: JSON.stringify(
          importOptions(form, { dryRun: false, skipInvalid }),
        ),
      },
    });
    rememberImportChoices(data.user.id, answer.file.sha256, form);
    booked = answer;
  }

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
    <ImportDone result={booked} {costsHref} onagain={again} />
  {:else}
    <ImportFile {file} error={fileError ?? fileFailure} onchoose={choose} />

    {#if memory}
      <Alert.Root>
        <Alert.Description class="flex flex-col gap-3">
          <span class="text-pretty">
            {memory.state === "restored"
              ? m.costs_import_restored()
              : m.costs_import_restored_dropped()}
          </span>
          {#if memory.state === "restored"}
            <Button
              type="button"
              variant="outline"
              class="self-start"
              onclick={startOver}
            >
              {m.costs_import_restored_reset()}
            </Button>
          {/if}
        </Alert.Description>
      </Alert.Root>
    {/if}

    {#if file && !result && pending && !failure}
      <p
        class="text-muted-foreground flex items-center gap-2 text-sm"
        role="status"
      >
        <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" />
        {m.costs_import_reading()}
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

    {#if file && (result || failure?.code === "no_header_row" || sheets.length > 1)}
      <ImportOverview
        {result}
        {sheets}
        sheet={form.sheet}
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
          onchange={update}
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
          {#if pending}
            <LoaderCircleIcon
              class="size-4 shrink-0 animate-spin"
              aria-hidden="true"
            />
            <span>{m.costs_import_updating()}</span>
          {:else if problem}
            <span class="text-destructive text-pretty">{problem}</span>
          {:else if allAlreadyImported(result)}
            <span class="text-pretty">{m.costs_import_nothing_new()}</span>
          {:else if !hasSomethingToBook(result)}
            <span class="text-pretty">{m.costs_import_nothing_to_book()}</span>
          {:else}
            <span class="text-foreground font-medium text-pretty">{what}</span>
          {/if}
        </p>
        <Button
          type="button"
          size="lg"
          disabled={!canBook}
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
    errorMessage={(err) => importFailure(err).message}
  >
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
