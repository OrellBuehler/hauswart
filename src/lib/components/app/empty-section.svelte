<script lang="ts">
  import type { Snippet } from "svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import { cn } from "#lib/utils.ts";

  /**
   * A section of a detail page that holds nothing yet: one row with its name, what is missing and the way to add it.
   * The big `EmptyState` is for pages and panels that are empty as a whole.
   */
  let {
    title,
    note,
    actions,
    class: className,
  }: {
    title: string;
    note: string;
    actions?: Snippet;
    class?: string;
  } = $props();
</script>

<Card.Root class={cn("[--card-py:--spacing(3)]", className)}>
  <div
    class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-(--card-px)"
  >
    <div class="min-w-0 flex-1 basis-32">
      <Card.Title class="text-base leading-tight">{title}</Card.Title>
      <p class="text-muted-foreground mt-1 text-sm text-pretty">{note}</p>
    </div>
    {#if actions}
      <div class="flex flex-wrap items-center gap-2">{@render actions()}</div>
    {/if}
  </div>
</Card.Root>
