<script lang="ts">
  import { resolve } from "$app/paths";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import { isGroupBook } from "#lib/costs/people.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let {
    books,
    form = false,
    class: className,
  }: {
    books: readonly Pick<CostBook, "group" | "archivedAt">[];
    /** Also say where an entry for a group book is made, with a link to the cost form. */
    form?: boolean;
    class?: string;
  } = $props();

  const any = $derived(books.some((b) => isGroupBook(b) && !b.archivedAt));
</script>

{#if any}
  <p class={cn("text-muted-foreground text-xs text-pretty", className)}>
    {m.costbook_group_not_offered()}
    {#if form}
      {m.costbook_group_use_form()}
      <a
        href={resolve("costs/new")}
        class="text-foreground focus-visible:ring-ring/50 rounded font-medium underline underline-offset-4 outline-none focus-visible:ring-[3px]"
      >
        {m.costbook_group_open_form()}
      </a>
    {/if}
  </p>
{/if}
