<script lang="ts">
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import type { Snippet } from "svelte";
  import * as Collapsible from "#lib/components/ui/collapsible/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let {
    filled = 0,
    summary = "",
    invalid = false,
    open = $bindable(false),
    class: className,
    children,
  }: {
    /** How many of the fields inside hold something other than their default. */
    filled?: number;
    /** One short line for a default inside that changes the meaning of the entry ("Paid by you, split equally"). */
    summary?: string;
    /** A field inside has an error: the section opens, and stays open when the error is corrected. */
    invalid?: boolean;
    open?: boolean;
    class?: string;
    children: Snippet;
  } = $props();

  $effect(() => {
    if (invalid) open = true;
  });
</script>

<!--
  The optional part of a form, below the fields everybody needs (.claude/rules/ui.md, "Forms"). What is inside stays mounted
  while it is closed, so nothing typed is lost.
-->
<Collapsible.Root
  bind:open={() => open || invalid, (value) => (open = value || invalid)}
  class={cn("flex min-w-0 flex-col border-t", className)}
>
  <Collapsible.Trigger
    type="button"
    class="hover:text-foreground focus-visible:ring-ring/50 flex min-h-12 w-full min-w-0 items-center gap-2 rounded-md py-2 text-start text-sm outline-none focus-visible:ring-[3px] [&[data-state=open]>svg]:rotate-180"
  >
    <span class="flex min-w-0 flex-1 flex-col gap-0.5">
      <span class="flex flex-wrap items-baseline gap-x-2 font-medium">
        {m.form_more()}
        {#if filled > 0}
          <span class="text-muted-foreground text-xs font-normal">
            {m.form_more_filled({ count: filled })}
          </span>
        {/if}
      </span>
      {#if summary}
        <span class="text-muted-foreground text-xs text-pretty">{summary}</span>
      {/if}
    </span>
    <ChevronDownIcon
      class="text-muted-foreground size-4 shrink-0 transition-transform motion-reduce:transition-none"
      aria-hidden="true"
    />
  </Collapsible.Trigger>
  <Collapsible.Content class="flex min-w-0 flex-col gap-5 pt-3 pb-1">
    {@render children()}
  </Collapsible.Content>
</Collapsible.Root>
