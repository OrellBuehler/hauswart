<script lang="ts">
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import {
    COST_BOOK_SPLIT_MODES,
    type CostBookSplitMode,
  } from "#lib/api/enums.ts";
  import { isApiError } from "#lib/api/errors.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import {
    COST_BOOK_NAME_MAX,
    type CostBook,
    type UpdateCostBookRequest,
  } from "#lib/api/schemas/cost-books.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import SwitchField from "#lib/components/app/switch-field.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import Segmented from "#lib/components/tasks/segmented.svelte";
  import { Input } from "#lib/components/ui/input/index.js";
  import {
    archiveConflicting,
    bookPeopleDraft,
    checkBookPeople,
    createParticipants,
    defaultBookConflict,
    hasPeopleErrors,
    participantsChange,
    peopleConflict,
    type BookPeopleDraft,
    type BookPeopleMode,
    type PeopleConflict,
  } from "#lib/costs/book-people.ts";
  import { bookIconNames, bookIcons } from "#lib/costs/books.ts";
  import { splitModeLabels } from "#lib/costs/labels.ts";
  import {
    BOOK_MORE_FIELDS,
    bookMoreFilled,
    bookMoreSummary,
    hasMoreError,
  } from "#lib/costs/more.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import { cn } from "#lib/utils.ts";
  import BookPeopleEditor from "./book-people-editor.svelte";

  let {
    open = $bindable(false),
    book,
    people,
    onsaved,
  }: {
    open?: boolean;
    /** The book to edit; undefined creates a new one. */
    book: CostBook | undefined;
    /** The household's members: the ones a group book can take. */
    people: DirectoryUser[];
    /** Runs after the book was saved (the dialog is already closing). */
    onsaved: (saved: CostBook) => void | Promise<void>;
  } = $props();

  let name = $state("");
  let icon = $state<string | null>(null);
  let defaultSplitMode = $state<CostBookSplitMode>("ownership");
  let taxRelevant = $state(false);
  let errors = $state<Record<string, string>>({});
  let peopleDraft = $state<BookPeopleDraft>(bookPeopleDraft(undefined));
  /** What is typed into the field for a new person and not added yet. */
  let pendingPerson = $state("");
  /** The people a 409 said cannot be left out, until the person decides what to do about them. */
  let conflicts = $state<PeopleConflict[]>([]);
  /** The people's own mistakes are shown from the first save on, not while somebody is still adding them. */
  let showPeopleErrors = $state(false);
  /** The book as saved so far: a first step that worked is not repeated when the second one failed. */
  let saved = $state.raw<CostBook | undefined>(undefined);
  let moreOpen = $state(false);
  /** The form as it opened, to tell whether anything was typed. */
  let opened = $state("");
  const snapshot = () =>
    JSON.stringify([
      name,
      icon,
      defaultSplitMode,
      taxRelevant,
      peopleDraft,
      pendingPerson,
    ]);
  const changed = $derived(snapshot() !== opened);

  const editing = $derived(book !== undefined);
  const splitHints: Record<CostBookSplitMode, () => string> = {
    ownership: () => m.costbook_split_ownership_hint(),
    equal: () => m.costbook_split_equal_hint(),
    none: () => m.costbook_split_none_hint(),
  };
  const group = $derived(peopleDraft.mode === "own");
  /** A book with people of its own has no split by ownership shares. */
  const splitOptions = $derived(
    COST_BOOK_SPLIT_MODES.filter(
      (value) => !group || value !== "ownership",
    ).map((value) => ({ value, label: splitModeLabels[value]() })),
  );
  const peopleErrors = $derived(checkBookPeople(peopleDraft, pendingPerson));
  /** The default book cannot have people of its own: a group book is never where an entry without a book goes. */
  const defaultProblem = $derived(
    group && book?.isDefault === true && book.group !== true
      ? m.costbook_people_default({ name: book.name })
      : undefined,
  );
  const moreInput = $derived({ icon, defaultSplitMode, taxRelevant, group });
  const moreFilled = $derived(bookMoreFilled(moreInput));
  const moreSummary = $derived(bookMoreSummary(moreInput));
  const moreInvalid = $derived(hasMoreError(errors, BOOK_MORE_FIELDS));
  const shownPeopleErrors = $derived(
    showPeopleErrors
      ? {
          ...peopleErrors,
          people: defaultProblem ?? peopleErrors.people ?? errors.participants,
        }
      : { names: {}, people: defaultProblem ?? errors.participants },
  );

  $effect(() => {
    if (!open) return;
    untrack(() => {
      name = book?.name ?? "";
      icon = book?.icon ?? null;
      defaultSplitMode = book?.defaultSplitMode ?? "ownership";
      taxRelevant = book?.taxRelevant ?? false;
      peopleDraft = bookPeopleDraft(book);
      pendingPerson = "";
      conflicts = [];
      showPeopleErrors = false;
      saved = book;
      errors = {};
      moreOpen = false;
      opened = snapshot();
    });
  });

  function pickMode(mode: BookPeopleMode) {
    conflicts = [];
    if (mode === "own" && defaultSplitMode === "ownership") {
      defaultSplitMode = "equal";
    }
  }

  function archiveInstead() {
    peopleDraft = archiveConflicting(peopleDraft, conflicts, people);
    if (defaultSplitMode === "ownership") defaultSplitMode = "equal";
    conflicts = [];
  }

  async function submit(): Promise<string | void> {
    errors = {};
    const trimmed = name.trim();
    if (!trimmed) errors.name = m.field_required();
    if (!trimmed || hasPeopleErrors(peopleErrors) || defaultProblem) {
      showPeopleErrors = true;
      return m.form_check_fields();
    }
    try {
      let result: CostBook;
      if (book) {
        result = await saveEdit(book, trimmed);
      } else {
        result = await api.call(endpoints.costBooksCreate, {
          body: {
            name: trimmed,
            icon,
            defaultSplitMode,
            taxRelevant,
            ...(group ? { participants: createParticipants(peopleDraft) } : {}),
          },
        });
        toast.success(m.costbook_created_toast({ name: result.name }));
      }
      await onsaved(result);
    } catch (err) {
      const stuck = peopleConflict(err);
      if (stuck.length > 0) {
        conflicts = stuck;
        return m.form_check_fields();
      }
      if (defaultBookConflict(err)) {
        errors = { participants: m.costbook_people_default({ name }) };
        showPeopleErrors = true;
        return m.form_check_fields();
      }
      if (isApiError(err) && err.code === "conflict") {
        errors.name = m.costbook_error_name_taken();
        return m.form_check_fields();
      }
      errors = apiFieldErrors(err);
      throw err;
    }
  }

  /**
   * The people go first, then the rest: a book that becomes an ordinary one again may then take the split by ownership
   * shares, and one that becomes a group book has been given another split by the same step, so neither order of the two
   * requests is refused. What was saved is remembered, so a second request that fails does not repeat the first.
   */
  async function saveEdit(original: CostBook, trimmed: string) {
    let current = saved ?? original;
    const change = participantsChange(peopleDraft, current);
    if (change !== undefined) {
      current = await api.call(endpoints.costBooksParticipantsPut, {
        params: { id: original.id },
        body: { participants: change },
      });
      saved = current;
      peopleDraft = bookPeopleDraft(current);
    }
    const patch: UpdateCostBookRequest = {};
    if (trimmed !== current.name) patch.name = trimmed;
    if (icon !== current.icon) patch.icon = icon;
    if (defaultSplitMode !== current.defaultSplitMode) {
      patch.defaultSplitMode = defaultSplitMode;
    }
    if (taxRelevant !== current.taxRelevant) patch.taxRelevant = taxRelevant;
    if (Object.keys(patch).length > 0) {
      current = await api.call(endpoints.costBooksUpdate, {
        params: { id: original.id },
        body: patch,
      });
      saved = current;
    }
    toast.success(m.costbook_saved_toast({ name: current.name }));
    return current;
  }
</script>

<FormDialog
  bind:open
  title={editing ? m.costbook_edit_title() : m.costbook_create_title()}
  description={editing
    ? m.costbook_edit_description()
    : m.costbook_create_description()}
  submitLabel={editing ? m.common_save() : m.common_create()}
  onsubmit={submit}
  dirty={changed}
  class="sm:max-w-lg"
>
  <Field id="costbook-name" label={m.costbook_name()} error={errors.name}>
    {#snippet children({ describedby, invalid })}
      <Input
        id="costbook-name"
        class="h-10"
        autocomplete="off"
        required
        maxlength={COST_BOOK_NAME_MAX}
        placeholder={m.costbook_name_placeholder()}
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={name}
      />
    {/snippet}
  </Field>

  <BookPeopleEditor
    id="costbook-people"
    bind:draft={peopleDraft}
    bind:pending={pendingPerson}
    directory={people}
    errors={shownPeopleErrors}
    {conflicts}
    entryNote={book !== undefined && !book.group && book.entryCount > 0}
    canArchive={book?.group === true}
    onmode={pickMode}
    onarchiveconflicts={archiveInstead}
  />

  <FormMore
    bind:open={moreOpen}
    filled={moreFilled}
    summary={moreSummary}
    invalid={moreInvalid}
  >
    <div class="flex flex-col gap-5">
      <fieldset class="flex min-w-0 flex-col gap-2">
        <legend class="mb-1 text-sm leading-none font-medium">
          {m.costbook_icon()}
        </legend>
        <div
          role="radiogroup"
          aria-label={m.costbook_icon()}
          class="grid grid-cols-6 gap-1.5"
        >
          {#each bookIconNames as iconName (iconName)}
            {@const entry = bookIcons[iconName]}
            {@const selected = icon === iconName}
            {#if entry}
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={entry.label()}
                title={entry.label()}
                class={cn(
                  "text-muted-foreground hover:bg-accent focus-visible:ring-ring/50 flex aspect-square items-center justify-center rounded-md border transition-colors outline-none focus-visible:ring-[3px]",
                  selected &&
                    "border-brand bg-brand/10 text-brand hover:bg-brand/15",
                )}
                onclick={() => (icon = selected ? null : iconName)}
              >
                <entry.icon class="size-5" aria-hidden="true" />
              </button>
            {/if}
          {/each}
        </div>
      </fieldset>

      <div class="flex min-w-0 flex-col gap-2">
        <span class="text-sm leading-none font-medium">
          {m.costbook_default_split()}
        </span>
        <Segmented
          options={splitOptions}
          bind:value={defaultSplitMode}
          label={m.costbook_default_split()}
        />
        <p class="text-muted-foreground text-xs text-pretty">
          {splitHints[defaultSplitMode]()}
        </p>
      </div>

      <SwitchField
        id="costbook-tax"
        bind:checked={taxRelevant}
        label={m.costbook_tax_relevant()}
        hint={m.costbook_tax_relevant_hint()}
      />
    </div>
  </FormMore>
</FormDialog>
