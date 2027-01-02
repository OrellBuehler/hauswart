<script lang="ts">
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { bookIconFor } from "#lib/costs/books.ts";
  import { m } from "#lib/paraglide/messages.js";

  let {
    id,
    books,
    value = $bindable(""),
    label = m.cost_book(),
    hint,
    error,
    disabled = false,
    class: className,
    onchange,
  }: {
    id: string;
    /** The books to choose from; a book that is archived is labelled as such. */
    books: CostBook[];
    value?: string;
    label?: string;
    hint?: string | undefined;
    error?: string | undefined;
    disabled?: boolean;
    class?: string | undefined;
    onchange?: (bookId: string) => void;
  } = $props();

  const options = $derived(
    books.map((book) => ({
      value: book.id,
      label: book.archivedAt
        ? m.cost_book_archived_option({ name: book.name })
        : book.group
          ? m.cost_book_group_option({ name: book.name })
          : book.name,
      icon: bookIconFor(book.icon),
    })),
  );
</script>

<Field {id} {label} {hint} {error} class={className}>
  {#snippet children({ describedby, invalid })}
    <OptionSelect
      {id}
      bind:value
      {options}
      {disabled}
      {invalid}
      {describedby}
      onchange={(next) => onchange?.(next)}
    />
  {/snippet}
</Field>
