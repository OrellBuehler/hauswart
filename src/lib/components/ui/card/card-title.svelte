<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { cn, type WithElementRef } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    level = 2,
    class: className,
    children,
    ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    /** The heading level a screen reader announces: 2, a section of the page. */
    level?: number;
  } = $props();
</script>

<div
  bind:this={ref}
  data-slot="card-title"
  role="heading"
  aria-level={level}
  class={cn("leading-none font-semibold [overflow-wrap:anywhere]", className)}
  {...restProps}
>
  {@render children?.()}
</div>
