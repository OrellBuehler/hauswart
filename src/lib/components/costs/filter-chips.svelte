<script lang="ts">
  import XIcon from "@lucide/svelte/icons/x";
  import { Button } from "#lib/components/ui/button/index.js";
  import type { FilterChip } from "#lib/costs/filter-chips.ts";
  import { m } from "#lib/paraglide/messages.js";

  /** The filters that are set, each to be taken off with a tap, while the panel that sets them is closed. */
  let {
    chips,
    onclear,
    onreset,
  }: {
    chips: readonly FilterChip[];
    onclear: (chip: FilterChip) => void;
    onreset: () => void;
  } = $props();
</script>

{#if chips.length > 0}
  <ul
    class="flex flex-wrap items-center gap-2"
    aria-label={m.costs_filters_active()}
  >
    {#each chips as chip (chip.key)}
      <li class="max-w-full min-w-0">
        <Button
          variant="secondary"
          size="sm"
          class="h-auto min-h-8 max-w-full rounded-full whitespace-normal"
          aria-label={m.costs_filter_remove({ filter: chip.text })}
          onclick={() => onclear(chip)}
        >
          <span class="min-w-0 text-start wrap-anywhere">{chip.text}</span>
          <XIcon class="size-3.5" />
        </Button>
      </li>
    {/each}
    {#if chips.length > 1}
      <li>
        <Button variant="ghost" size="sm" onclick={onreset}>
          {m.tasks_filter_reset()}
        </Button>
      </li>
    {/if}
  </ul>
{/if}
