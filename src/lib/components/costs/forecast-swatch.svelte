<script lang="ts">
  import type { Certainty } from "#lib/costs/forecast.ts";
  import ForecastFill from "./forecast-fill.svelte";

  let { certainty }: { certainty: Certainty } = $props();
</script>

<span class="flex size-3 shrink-0 gap-px overflow-hidden rounded-[3px]">
  {#if certainty !== "estimated"}
    <ForecastFill certain class="h-full flex-1" />
  {/if}
  {#if certainty !== "certain"}
    <ForecastFill certain={false} class="h-full flex-1" />
  {/if}
</span>
