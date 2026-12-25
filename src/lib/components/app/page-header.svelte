<script lang="ts">
  import type { Snippet } from "svelte";
  import { cn } from "#lib/utils.ts";

  let {
    title,
    description,
    keepDescription = false,
    actions,
    class: className,
  }: {
    title: string;
    /** One sentence about the page. A phone leaves it out: the list below is what people came for. */
    description?: string;
    /** The description says something the page does not show otherwise, so a phone shows it too. */
    keepDescription?: boolean;
    actions?: Snippet;
    class?: string;
  } = $props();
</script>

<header
  class={cn(
    "flex flex-wrap items-end justify-between gap-x-4 gap-y-3",
    className,
  )}
>
  <div class="min-w-0">
    <h1
      class="text-2xl font-semibold tracking-tight text-balance wrap-anywhere md:text-3xl"
    >
      {title}
    </h1>
    {#if description}
      <p
        class={cn(
          "text-muted-foreground mt-1 text-sm text-pretty",
          !keepDescription && "max-md:hidden",
        )}
      >
        {description}
      </p>
    {/if}
  </div>
  {#if actions}
    <div class="flex flex-wrap items-center gap-2">{@render actions()}</div>
  {/if}
</header>
