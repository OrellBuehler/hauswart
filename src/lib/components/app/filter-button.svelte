<script lang="ts">
  import FilterIcon from "@lucide/svelte/icons/list-filter";
  import { Button } from "#lib/components/ui/button/index.js";
  import { m } from "#lib/paraglide/messages.js";

  /** Opens and closes the filters of a list, which stay out of the way until somebody wants them. */
  let {
    open = $bindable(false),
    count = 0,
    controls,
  }: {
    open?: boolean;
    /** How many filters are set; shown on the button, so a closed panel never hides that the list is filtered. */
    count?: number;
    /** The id of the panel. */
    controls: string;
  } = $props();
</script>

<Button
  variant="outline"
  size="lg"
  aria-expanded={open}
  aria-controls={controls}
  onclick={() => (open = !open)}
>
  <FilterIcon />
  {m.tasks_filters()}
  {#if count > 0}
    <span
      class="bg-brand text-brand-foreground rounded-full px-1.5 text-xs tabular-nums"
    >
      {count}
    </span>
  {/if}
</Button>
