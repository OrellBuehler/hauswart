<script lang="ts">
  import { resolve } from "$app/paths";
  import type { CostEntry } from "#lib/api/schemas/costs.ts";
  import CommentCount from "#lib/components/comments/comment-count.svelte";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";
  import {
    conversionOf,
    payerLine,
    payerSummary,
  } from "#lib/costs/entry-display.ts";
  import { categoryLabels } from "#lib/costs/labels.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import CostAmount from "./cost-amount.svelte";
  import { hasCostFlags } from "./cost-flags";
  import CostFlags from "./cost-flags.svelte";
  import TagChips from "./tag-chips.svelte";

  let {
    cost,
    showBook = false,
    household,
    selecting = false,
    selected = false,
    ontoggle,
  }: {
    cost: CostEntry;
    /** The household currency: names what an entry in another currency came to, and marks one without a rate. */
    household?: string | undefined;
    /** Names the book: useful where entries of several books are listed together. */
    showBook?: boolean;
    /** The list is being picked from: the row is ticked instead of opened. */
    selecting?: boolean;
    selected?: boolean;
    ontoggle?: () => void;
  } = $props();

  const meta = $derived(
    [formatDay(cost.date), categoryLabels[cost.category](), cost.payee]
      .filter(Boolean)
      .join(" · "),
  );
  const converted = $derived(household ? conversionOf(cost, household) : null);
  const paidByLine = $derived(payerLine(cost));
  const place = $derived(
    [showBook ? cost.bookName : "", cost.assetName, cost.roomName]
      .filter(Boolean)
      .join(" · "),
  );
</script>

{#snippet body()}
  <span class="flex items-start gap-3">
    <span class="min-w-0 flex-1">
      <span class="block text-sm font-medium text-pretty break-words">
        {cost.title}
      </span>
      <span class="text-muted-foreground mt-0.5 block text-xs break-words">
        {meta}
      </span>
      {#if place}
        <span class="text-muted-foreground block text-xs break-words">
          {place}
        </span>
      {/if}
      {#if paidByLine}
        <span class="text-muted-foreground block text-xs break-words">
          {m.cost_paid_by()}: {paidByLine}
        </span>
      {/if}
      <TagChips tags={cost.tags} class="mt-1.5" />
    </span>
    <span class="shrink-0 text-end">
      <CostAmount
        amountMinor={cost.amountMinor}
        currency={cost.currency}
        class="block text-sm font-medium"
      />
      {#if converted}
        <span
          class="text-muted-foreground block text-xs whitespace-nowrap tabular-nums"
        >
          {formatMoney(converted.amountMinor, converted.currency)}
        </span>
      {/if}
      <span class="text-muted-foreground block max-w-28 truncate text-xs">
        {paidByLine
          ? m.cost_payers_several()
          : (payerSummary(cost) ?? cost.paidByName ?? m.cost_payer_open())}
      </span>
    </span>
  </span>
  {#if hasCostFlags(cost, household) || cost.commentCount > 0}
    <span class="flex flex-wrap items-center justify-between gap-2">
      <CostFlags {cost} {household} />
      <CommentCount count={cost.commentCount} class="ms-auto" />
    </span>
  {/if}
{/snippet}

<li>
  {#if selecting}
    <label
      class="hover:bg-accent/50 flex cursor-pointer items-start gap-3 px-4 py-3.5 transition-colors first:rounded-t-xl last:rounded-b-xl"
    >
      <Checkbox
        class="mt-0.5"
        checked={selected}
        onCheckedChange={() => ontoggle?.()}
        aria-label={m.costs_select_row({ title: cost.title })}
      />
      <span class="flex min-w-0 flex-1 flex-col gap-2">{@render body()}</span>
    </label>
  {:else}
    <a
      href={resolve(`costs/${cost.id}`)}
      class="hover:bg-accent/50 focus-visible:ring-ring/50 flex flex-col gap-2 px-4 py-3.5 transition-colors outline-none first:rounded-t-xl last:rounded-b-xl focus-visible:ring-[3px]"
    >
      {@render body()}
    </a>
  {/if}
</li>
