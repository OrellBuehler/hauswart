<script lang="ts">
  import {
    COST_BOOK_SPLIT_MODES,
    COST_CATEGORIES,
    type CostBookSplitMode,
    type CostCategory,
  } from "#lib/api/enums.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { memberBooks } from "#lib/costs/books.ts";
  import { isGroupBook } from "#lib/costs/people.ts";
  import type { ImportForm, ImportMapping } from "#lib/costs/import-form.ts";
  import { categoryLabels, splitModeLabels } from "#lib/costs/labels.ts";
  import { m } from "#lib/paraglide/messages.js";

  /** What rows get where no column says it: book, payer, category, currency and split. */
  let {
    result,
    form,
    mapping,
    books,
    people,
    currencyDraft,
    currencyError,
    disabled = false,
    onchange,
    oncurrencyinput,
    oncurrencycommit,
  }: {
    result: CostImportResult;
    form: ImportForm;
    mapping: ImportMapping;
    books: CostBook[];
    people: DirectoryUser[];
    /** The currency as typed and not committed yet; null shows the one that goes out. */
    currencyDraft: string | null;
    /** The currency typed is not a code: the page keeps booking off while it is there. */
    currencyError: string | undefined;
    disabled?: boolean;
    onchange: (next: ImportForm) => void;
    /** Every keystroke: the page treats the preview as stale until the field is left. */
    oncurrencyinput: (text: string) => void;
    /** The field was left (or Enter): the page checks the text and sends it. */
    oncurrencycommit: () => void;
  } = $props();

  /** A spreadsheet names household members only: a group book is left out, and the field says so. */
  const bookHint = $derived(
    [
      mapping.columns.book !== null ? m.costs_import_book_column_hint() : "",
      books.some((book) => isGroupBook(book) && !book.archivedAt)
        ? m.costbook_group_not_offered()
        : "",
    ]
      .filter((text) => text !== "")
      .join(" ") || undefined,
  );
  const bookOptions = $derived(
    memberBooks(books).map((book) => ({ value: book.id, label: book.name })),
  );
  const payerOptions = $derived([
    { value: "", label: m.cost_payer_none() },
    ...people.map((p) => ({ value: p.id, label: p.displayName })),
  ]);
  const categoryOptions = $derived(
    COST_CATEGORIES.map((c) => ({ value: c, label: categoryLabels[c]() })),
  );
  const splitOptions = $derived([
    { value: "", label: m.costs_import_split_book() },
    ...COST_BOOK_SPLIT_MODES.map((mode) => ({
      value: mode,
      label: splitModeLabels[mode](),
    })),
  ]);
  const payer = $derived(
    form.defaults.paidByUserId !== undefined
      ? (form.defaults.paidByUserId ?? "")
      : (result.defaults.paidByUserId ?? ""),
  );
  const currencyShown = $derived(
    currencyDraft ?? (form.defaults.currency || result.defaults.currency),
  );

  function set(patch: Partial<ImportForm["defaults"]>) {
    onchange({ ...form, defaults: { ...form.defaults, ...patch } });
  }
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.costs_import_defaults_title()}</Card.Title>
    <Card.Description class="text-pretty">
      {m.costs_import_defaults_description()}
    </Card.Description>
  </Card.Header>
  <Card.Content class="grid grid-cols-1 gap-5 sm:grid-cols-2">
    <Field id="import-book" label={m.cost_book()} hint={bookHint}>
      {#snippet children({ describedby, invalid })}
        <OptionSelect
          id="import-book"
          value={form.defaults.bookId ?? result.defaults.bookId}
          options={bookOptions}
          {disabled}
          {invalid}
          {describedby}
          onchange={(value) => set({ bookId: value })}
        />
      {/snippet}
    </Field>
    <Field
      id="import-payer"
      label={m.cost_paid_by()}
      hint={payer === "" ? m.costs_import_payer_nobody_hint() : undefined}
    >
      {#snippet children({ describedby, invalid })}
        <OptionSelect
          id="import-payer"
          value={payer}
          options={payerOptions}
          {disabled}
          {invalid}
          {describedby}
          onchange={(value) => set({ paidByUserId: value || null })}
        />
      {/snippet}
    </Field>
    <Field
      id="import-category"
      label={m.cost_category()}
      hint={m.costs_import_category_hint()}
    >
      {#snippet children({ describedby, invalid })}
        <OptionSelect
          id="import-category"
          value={form.defaults.category ?? result.defaults.category}
          options={categoryOptions}
          {disabled}
          {invalid}
          {describedby}
          onchange={(value) => set({ category: value as CostCategory })}
        />
      {/snippet}
    </Field>
    <Field
      id="import-currency"
      label={m.cost_currency()}
      hint={m.costs_import_currency_hint()}
      error={currencyError}
    >
      {#snippet children({ describedby, invalid })}
        <Input
          id="import-currency"
          class="h-10 uppercase"
          maxlength={3}
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          {disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          value={currencyShown}
          oninput={(event) => oncurrencyinput(event.currentTarget.value)}
          onchange={oncurrencycommit}
        />
      {/snippet}
    </Field>
    <Field
      id="import-split"
      label={m.cost_split()}
      hint={m.costs_import_split_hint()}
      class="sm:col-span-2"
    >
      {#snippet children({ describedby, invalid })}
        <OptionSelect
          id="import-split"
          value={form.defaults.splitMode ?? ""}
          options={splitOptions}
          {disabled}
          {invalid}
          {describedby}
          onchange={(value) =>
            set({
              splitMode: value ? (value as CostBookSplitMode) : undefined,
            })}
        />
      {/snippet}
    </Field>
  </Card.Content>
</Card.Root>
