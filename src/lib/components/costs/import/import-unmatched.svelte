<script lang="ts">
  import TagIcon from "@lucide/svelte/icons/tag";
  import { COST_CATEGORIES, type CostCategory } from "#lib/api/enums.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { openBooks } from "#lib/costs/books.ts";
  import {
    mappableText,
    unmatchedOnScreen,
    withMapped,
    type ImportForm,
    type TextCount,
  } from "#lib/costs/import-form.ts";
  import { categoryLabels } from "#lib/costs/labels.ts";
  import { m } from "#lib/paraglide/messages.js";

  /**
   * What the server could not match: category, book and person texts of the sheet, each with a select (`categoryMap`,
   * `bookMap`, `personMap`), and the tags booking will create. A text stays on screen once mapped, so it can be changed.
   */
  let {
    result,
    form,
    books,
    people,
    disabled = false,
    onchange,
  }: {
    result: CostImportResult;
    form: ImportForm;
    books: CostBook[];
    people: DirectoryUser[];
    disabled?: boolean;
    onchange: (next: ImportForm) => void;
  } = $props();

  const categories = $derived(
    unmatchedOnScreen(
      form.seen.categories,
      result.unmatched.categories,
      form.categoryMap,
    ),
  );
  const bookTexts = $derived(
    unmatchedOnScreen(form.seen.books, result.unmatched.books, form.bookMap),
  );
  const personTexts = $derived(
    unmatchedOnScreen(
      form.seen.people,
      result.unmatched.people,
      form.personMap,
    ),
  );
  const any = $derived(
    categories.length + bookTexts.length + personTexts.length > 0 ||
      result.newTags.length > 0,
  );

  const categoryOptions = $derived([
    {
      value: "",
      label: m.costs_import_category_default({
        category:
          categoryLabels[form.defaults.category ?? result.defaults.category](),
      }),
    },
    ...COST_CATEGORIES.map((c) => ({ value: c, label: categoryLabels[c]() })),
  ]);
  const bookOptions = $derived([
    { value: "", label: m.costs_import_unmatched_open() },
    ...openBooks(books).map((book) => ({ value: book.id, label: book.name })),
  ]);
  const personOptions = $derived([
    { value: "", label: m.costs_import_unmatched_open() },
    ...people.map((p) => ({ value: p.id, label: p.displayName })),
  ]);
</script>

{#snippet list(
  key: string,
  title: string,
  hint: string,
  items: TextCount[],
  options: { value: string; label: string }[],
  valueOf: (text: string) => string,
  set: (text: string, value: string) => void,
)}
  {#if items.length > 0}
    <section class="flex flex-col gap-2" aria-labelledby={`import-${key}`}>
      <div>
        <h3 id={`import-${key}`} class="text-sm font-medium">{title}</h3>
        <p class="text-muted-foreground text-xs text-pretty">{hint}</p>
      </div>
      <ul class="flex flex-col gap-3">
        {#each items as item, i (item.text)}
          {@const id = `import-${key}-${i}`}
          <li
            class="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_16rem]"
          >
            <Label for={id} class="block min-w-0 font-normal">
              <span class="wrap-anywhere">«{item.text}»</span>
              <span class="text-muted-foreground ms-1 text-xs tabular-nums"
                >{m.costs_import_rows_count({ count: item.count })}</span
              >
            </Label>
            <OptionSelect
              {id}
              value={valueOf(item.text)}
              {options}
              disabled={disabled || !mappableText(item.text)}
              onchange={(value) => set(item.text, value)}
            />
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

{#if any}
  <Card.Root>
    <Card.Header>
      <Card.Title>{m.costs_import_unmatched_title()}</Card.Title>
      <Card.Description class="text-pretty">
        {m.costs_import_unmatched_description()}
      </Card.Description>
    </Card.Header>
    <Card.Content class="flex flex-col gap-6">
      {@render list(
        "categories",
        m.costs_import_unmatched_categories(),
        m.costs_import_unmatched_categories_hint(),
        categories,
        categoryOptions,
        (text) => form.categoryMap[text] ?? "",
        (text, value) =>
          onchange({
            ...form,
            categoryMap: withMapped(
              form.categoryMap,
              text,
              value as CostCategory | "",
            ),
          }),
      )}
      {@render list(
        "books",
        m.costs_import_unmatched_books(),
        m.costs_import_unmatched_books_hint(),
        bookTexts,
        bookOptions,
        (text) => form.bookMap[text] ?? "",
        (text, value) =>
          onchange({ ...form, bookMap: withMapped(form.bookMap, text, value) }),
      )}
      {@render list(
        "people",
        m.costs_import_unmatched_people(),
        m.costs_import_unmatched_people_hint(),
        personTexts,
        personOptions,
        (text) => form.personMap[text] ?? "",
        (text, value) =>
          onchange({
            ...form,
            personMap: withMapped(form.personMap, text, value),
          }),
      )}
      {#if result.newTags.length > 0}
        <section class="flex flex-col gap-2" aria-labelledby="import-new-tags">
          <div>
            <h3 id="import-new-tags" class="text-sm font-medium">
              {m.costs_import_new_tags()}
            </h3>
            <p class="text-muted-foreground text-xs text-pretty">
              {m.costs_import_new_tags_hint()}
            </p>
          </div>
          <ul class="flex flex-wrap gap-1.5">
            {#each result.newTags as tag (tag.text)}
              <li
                class="bg-muted inline-flex max-w-full min-w-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs"
              >
                <TagIcon class="size-3 shrink-0" aria-hidden="true" />
                <span class="min-w-0 wrap-anywhere">{tag.text}</span>
                <span class="text-muted-foreground tabular-nums"
                  >{m.costs_import_rows_count({ count: tag.count })}</span
                >
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    </Card.Content>
  </Card.Root>
{/if}
