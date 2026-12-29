<script lang="ts">
  import { cn } from "#lib/utils.ts";

  let {
    certain,
    class: className,
    style,
  }: {
    certain: boolean;
    class?: string;
    style?: string;
  } = $props();
</script>

<!-- What is agreed is filled, what is estimated is hatched: the two differ without the colour as well. -->
<span
  class={cn(
    "block",
    certain
      ? "bg-brand"
      : "border-brand/70 border bg-[repeating-linear-gradient(135deg,hsl(var(--brand)/0.45)_0_2px,transparent_2px_5px)]",
    className,
  )}
  {style}
  aria-hidden="true"
></span>
