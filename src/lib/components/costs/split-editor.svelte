<script lang="ts">
  import type { CostSplitMode } from "#lib/api/enums.ts";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import {
    customSplitView,
    spread,
    withInput,
    withRest,
    type CustomSplitInputs,
    type SplitBy,
  } from "#lib/costs/custom-split.ts";
  import {
    equalPreview,
    parseShares,
    sharePreview,
    type CostShareItem,
  } from "#lib/costs/form.ts";
  import { splitChoiceLabels, splitModeHints } from "#lib/costs/labels.ts";
  import type { CostPerson } from "#lib/costs/people.ts";
  import { ownershipShareItems } from "#lib/costs/shares.ts";
  import {
    choiceOf,
    splitChoices,
    withChoice,
    type SplitChoice,
  } from "#lib/costs/split-choice.ts";
  import { formatPercent } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let {
    id,
    mode = $bindable("ownership"),
    shares = $bindable({}),
    participants = $bindable([]),
    allowAmounts = false,
    splitBy = $bindable("percent"),
    amounts = $bindable({}),
    parts = $bindable({}),
    typedIn = $bindable(""),
    people,
    frozen,
    amountMinor,
    currency,
    error,
    participantsError,
    onmodechange,
    allowParticipants = true,
    allowOwnership = true,
    class: className,
  }: {
    id: string;
    mode?: CostSplitMode;
    /** Percent as typed, per person id. */
    shares?: Record<string, string>;
    /** Who shares an equal split (person ids). */
    participants?: string[];
    /**
     * A custom split may also be typed as each person's amount, or in parts (2 : 1), which are worked out into amounts.
     * Only where the server stores exact parts (cost entries); recurring costs, the finance inbox and the fuel log take
     * percentages only, so they never offer it.
     */
    allowAmounts?: boolean;
    /** How the custom split is typed. */
    splitBy?: SplitBy;
    /** Amounts as typed (magnitudes), per person id. */
    amounts?: Record<string, string>;
    /** Parts as typed (whole numbers), per person id. */
    parts?: Record<string, string>;
    /** The way the person typed into last ("" for none); see `CustomSplitInputs`. */
    typedIn?: SplitBy | "";
    /** Everybody who can be named: members and, in a group book, people outside the household; archived ones only where kept. */
    people: readonly CostPerson[];
    /** The shares an entry split by ownership was booked with: they stay as long as the split does. */
    frozen?: readonly CostShareItem[] | undefined;
    /** The entry's amount, when it is known and valid; shows each person's part. */
    amountMinor?: number | undefined;
    currency: string;
    error?: string | undefined;
    participantsError?: string | undefined;
    /** The person picked a split mode (not set by code). */
    onmodechange?: (mode: CostSplitMode) => void;
    /** Whether an equal split can be narrowed to some people; where it cannot, it is among everybody. */
    allowParticipants?: boolean;
    /** The split by ownership weighs household members; a group book has none. */
    allowOwnership?: boolean;
    class?: string;
  } = $props();

  const userIds = $derived(people.map((p) => p.id));
  const options = $derived(
    splitChoices({ ownership: allowOwnership, amounts: allowAmounts }).map(
      (value) => ({ value, label: splitChoiceLabels[value]() }),
    ),
  );
  const ctx = $derived({ amountMinor, userIds, currency });
  const inputs = $derived<CustomSplitInputs>({
    splitBy: allowAmounts ? splitBy : "percent",
    percents: shares,
    amounts,
    parts,
    typedIn,
  });
  const view = $derived(customSplitView(inputs, ctx));
  const choice = $derived(choiceOf(mode, view.splitBy));
  const owned = $derived(frozen ?? ownershipShareItems(people));
  const ownedParts = $derived(
    amountMinor !== undefined
      ? sharePreview(amountMinor, owned)
      : new Map<string, number>(),
  );
  const parsed = $derived(parseShares(shares, userIds));
  /** In percent each person's part of the amount; in amount mode the parts are the fields themselves. */
  const preview = $derived(
    view.byParts
      ? view.previews
      : amountMinor !== undefined &&
          !view.byAmount &&
          parsed.invalid.length === 0
        ? sharePreview(amountMinor, parsed.items)
        : new Map<string, number>(),
  );
  const unit = $derived(/^[A-Z]{3}$/.test(currency) ? currency : "");
  const hint = $derived(
    mode === "equal" && !allowParticipants
      ? m.cost_split_equal_everyone_hint()
      : mode === "custom" && view.byParts
        ? m.cost_split_custom_parts_hint()
        : mode === "custom" && view.byAmount
          ? m.cost_split_custom_amount_hint()
          : splitModeHints[mode](),
  );

  const equalParts = $derived(
    amountMinor !== undefined
      ? equalPreview(amountMinor, participants)
      : new Map<string, number>(),
  );

  function apply(next: CustomSplitInputs) {
    splitBy = next.splitBy;
    shares = next.percents;
    amounts = next.amounts;
    parts = next.parts ?? parts;
    typedIn = next.typedIn;
  }

  function pick(next: SplitChoice) {
    const picked = withChoice(
      next,
      { mode, inputs, participants, ownership: owned },
      ctx,
    );
    mode = picked.mode;
    apply(picked.inputs);
    onmodechange?.(picked.mode);
  }

  function toggle(userId: string, on: boolean) {
    participants = on
      ? [...participants.filter((id) => id !== userId), userId]
      : participants.filter((id) => id !== userId);
  }
</script>

<div class={cn("flex flex-col gap-3", className)}>
  <Field id={`${id}-mode`} label={m.cost_split()} {hint}>
    {#snippet children({ describedby })}
      <OptionSelect
        id={`${id}-mode`}
        value={choice}
        {options}
        onchange={(next) => pick(next as SplitChoice)}
        {describedby}
      />
    {/snippet}
  </Field>

  {#if mode === "ownership"}
    <ul class="divide-y rounded-lg border">
      {#each people as person (person.id)}
        {@const bps =
          owned.find((share) => share.userId === person.id)?.shareBps ?? 0}
        {@const part = ownedParts.get(person.id)}
        <li class="flex items-center gap-3 px-3 py-2.5 text-sm">
          <span class="min-w-0 flex-1 truncate">{person.displayName}</span>
          <span class="text-muted-foreground text-xs tabular-nums">
            {m.cost_percent({ value: formatPercent(bps) })}
          </span>
          {#if part !== undefined}
            <span class="min-w-20 text-end tabular-nums">
              {formatMoney(part, currency)}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if mode === "equal" && allowParticipants}
    <div
      role="group"
      aria-labelledby={`${id}-whom`}
      aria-describedby={participantsError ? `${id}-whom-error` : undefined}
      class="flex flex-col gap-2"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span id={`${id}-whom`} class="text-sm leading-none font-medium">
          {m.cost_for_whom()}
        </span>
        {#if participants.length < people.length}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onclick={() => (participants = [...userIds])}
          >
            {m.cost_for_whom_everyone()}
          </Button>
        {/if}
      </div>
      <ul class="divide-y overflow-hidden rounded-lg border">
        {#each people as person (person.id)}
          {@const part = equalParts.get(person.id)}
          <li>
            <label
              class="hover:bg-accent/50 flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1"
            >
              <Checkbox
                checked={participants.includes(person.id)}
                onCheckedChange={(checked) => toggle(person.id, checked)}
                aria-invalid={Boolean(participantsError) || undefined}
              />
              <span class="min-w-0 flex-1 truncate text-sm">
                {person.displayName}
                {#if person.outside}
                  <span class="text-muted-foreground text-xs">
                    {m.cost_person_outside()}
                  </span>
                {/if}
                {#if person.archived}
                  <span class="text-muted-foreground text-xs">
                    {m.cost_person_archived()}
                  </span>
                {/if}
              </span>
              {#if part !== undefined}
                <span class="text-sm tabular-nums">
                  {formatMoney(part, currency)}
                </span>
              {/if}
            </label>
          </li>
        {/each}
      </ul>
      {#if participantsError}
        <p id={`${id}-whom-error`} class="text-destructive text-xs text-pretty">
          {participantsError}
        </p>
      {/if}
    </div>
  {/if}

  {#if mode === "custom"}
    <fieldset
      class="flex flex-col gap-3 rounded-lg border p-3"
      aria-describedby={error ? `${id}-error` : `${id}-total`}
    >
      <legend class="sr-only">{m.cost_shares_title()}</legend>
      <ul class="flex flex-col gap-3">
        {#each view.fields as field (field.userId)}
          {@const person = people.find((p) => p.id === field.userId)}
          {@const name = person?.displayName ?? m.cost_person_unknown()}
          {@const part = preview.get(field.userId)}
          {@const bps = view.bps.get(field.userId)}
          <li class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3">
            <div class="flex min-w-0 flex-col items-start">
              <Label
                id={`${id}-${field.userId}-name`}
                for={`${id}-${field.userId}`}
                class="block max-w-full truncate leading-snug font-normal"
              >
                {name}
                {#if person?.outside}
                  <span class="text-muted-foreground text-xs">
                    {m.cost_person_outside()}
                  </span>
                {/if}
                {#if person?.archived}
                  <span class="text-muted-foreground text-xs">
                    {m.cost_person_archived()}
                  </span>
                {/if}
              </Label>
              {#if part !== undefined}
                <span class="text-muted-foreground text-xs tabular-nums">
                  {formatMoney(part, currency)}
                </span>
              {:else if bps !== undefined}
                <span class="text-muted-foreground text-xs tabular-nums">
                  {m.cost_percent({ value: formatPercent(bps) })}
                </span>
              {/if}
            </div>
            <div
              class={cn(
                "relative",
                view.byAmount ? "w-36" : view.byParts ? "w-24" : "w-28",
              )}
            >
              <Input
                id={`${id}-${field.userId}`}
                type="text"
                inputmode={view.byParts ? "numeric" : "decimal"}
                autocomplete="off"
                class={cn(
                  "h-10 text-end tabular-nums",
                  view.byParts
                    ? ""
                    : view.byAmount
                      ? unit
                        ? "pe-12"
                        : ""
                      : "pe-8",
                )}
                aria-invalid={field.invalid || Boolean(error) || undefined}
                aria-label={view.byParts
                  ? m.cost_share_parts_person({ name })
                  : view.byAmount
                    ? m.cost_share_amounts_person({ name })
                    : m.cost_shares_person({ name })}
                bind:value={
                  () => field.value,
                  (value) => apply(withInput(inputs, field.userId, value, ctx))
                }
              />
              {#if !view.byParts}
                <span
                  class="text-muted-foreground pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-sm"
                  aria-hidden="true"
                >
                  {view.byAmount ? unit : "%"}
                </span>
              {/if}
            </div>
            {#if field.restMinor !== undefined}
              <div class="col-span-2 flex justify-end">
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  class="px-0 tabular-nums"
                  aria-describedby={`${id}-${field.userId}-name`}
                  onclick={() => apply(withRest(inputs, field.userId, ctx))}
                >
                  {m.cost_share_amounts_rest({
                    amount: formatMoney(field.restMinor, currency),
                  })}
                </Button>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      <div
        class="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
      >
        <p
          id={`${id}-total`}
          class={cn(
            "min-w-0 text-sm font-medium tabular-nums",
            view.status?.tone === "ok" ? "text-success" : "text-destructive",
          )}
          aria-live="polite"
        >
          {view.status?.text ?? ""}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!view.canSpread}
          onclick={() => apply(spread(inputs, ctx))}
        >
          {m.cost_shares_equalize()}
        </Button>
      </div>
    </fieldset>
    {#if view.note}
      <p
        class="text-muted-foreground bg-muted/50 rounded-lg border px-3 py-2 text-xs text-pretty"
        aria-live="polite"
      >
        {m.cost_share_amounts_not_convertible()}
      </p>
    {/if}
    {#if error}
      <p id={`${id}-error`} class="text-destructive text-xs text-pretty">
        {error}
      </p>
    {/if}
  {/if}
</div>
