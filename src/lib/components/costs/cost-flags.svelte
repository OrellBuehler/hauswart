<script lang="ts">
  import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
  import EyeIcon from "@lucide/svelte/icons/eye";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import { hasCostFlags, noRate, type CostFlagFields } from "./cost-flags";

  let {
    cost,
    household,
    recurrenceHref,
    class: className,
  }: {
    cost: CostFlagFields;
    /** The household currency: an entry in another currency without a rate is marked (it counts in no balance). */
    household?: string | undefined;
    /** Where the recurring cost that booked the entry is; the badge is a link then (not in a row that is a link itself). */
    recurrenceHref?: string | undefined;
    class?: string;
  } = $props();
</script>

{#if hasCostFlags(cost, household)}
  <span class={cn("flex flex-wrap items-center gap-1.5", className)}>
    {#if cost.reviewNeeded}
      <Badge variant="outline" class="border-warning/50 text-warning">
        <EyeIcon aria-hidden="true" />{m.cost_badge_review()}
      </Badge>
    {/if}
    {#if noRate(cost, household)}
      <Badge variant="outline" class="border-warning/50 text-warning">
        <CircleAlertIcon aria-hidden="true" />{m.cost_badge_no_rate()}
      </Badge>
    {/if}
    {#if cost.amountMinor < 0}
      <Badge variant="outline" class="border-success/40 text-success">
        {m.cost_badge_refund()}
      </Badge>
    {/if}
    {#if !cost.countsAsExpense}
      <Badge variant="secondary">{m.cost_badge_equity()}</Badge>
    {/if}
    {#if cost.source === "recurring"}
      <Badge variant="outline" href={recurrenceHref}>
        {m.cost_badge_recurring()}
      </Badge>
    {:else if cost.source !== "manual"}
      <Badge variant="outline">{m.cost_badge_imported()}</Badge>
    {/if}
  </span>
{/if}
