<script lang="ts">
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import InfoIcon from "@lucide/svelte/icons/info";
  import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
  import SwitchField from "#lib/components/app/switch-field.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import {
    allAlreadyImported,
    type ImportForm,
  } from "#lib/costs/import-form.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  /** What booking would do over the whole sheet: the counts, the totals per currency, and the switches that change it. */
  let {
    result,
    form,
    currency,
    disabled = false,
    onchange,
  }: {
    result: CostImportResult;
    form: ImportForm;
    /** The household's currency: rows in another one count in no balance. */
    currency: string;
    disabled?: boolean;
    onchange: (next: ImportForm) => void;
  } = $props();

  const counts = $derived(result.counts);
  const stats = $derived([
    {
      key: "entries",
      label: m.costs_import_count_entries(),
      value: counts.entries,
      tone: "good",
    },
    {
      key: "payments",
      label: m.costs_import_count_payments(),
      value: counts.payments,
      tone: "good",
    },
    {
      key: "skipped",
      label: m.costs_import_count_skipped(),
      value: counts.skipped,
      tone: "plain",
    },
    {
      key: "duplicates",
      label: m.costs_import_count_duplicates(),
      value: counts.duplicates,
      tone: "warn",
    },
    {
      key: "already",
      label: m.costs_import_count_already(),
      value: counts.alreadyImported,
      tone: "plain",
    },
    {
      key: "invalid",
      label: m.costs_import_count_invalid(),
      value: counts.invalid,
      tone: "bad",
    },
    {
      key: "currency",
      label: m.costs_import_count_other_currency(),
      value: counts.otherCurrency,
      tone: "warn",
    },
  ]);
  const already = $derived(allAlreadyImported(result));
  const notes = $derived(
    [
      counts.duplicates > 0 && !form.includeDuplicates
        ? m.costs_import_duplicates_note({ count: counts.duplicates })
        : null,
      counts.severalPayers > 0
        ? m.costs_import_several_payers_note({ count: counts.severalPayers })
        : null,
      counts.otherCurrency > 0
        ? m.costs_import_other_currency_note({
            count: counts.otherCurrency,
            currency,
          })
        : null,
    ].filter((note) => note !== null) as string[],
  );
  /** The switch for payments is offered while the sheet has some (or they are left out already). */
  const hasPayments = $derived(counts.payments > 0 || form.payments === "skip");
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.costs_import_summary_title()}</Card.Title>
    <Card.Description>
      {m.costs_import_summary_rows({ count: counts.rows })}
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    <dl class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
      {#each stats as stat (stat.key)}
        <div
          class={cn(
            "flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2",
            stat.value === 0 && "text-muted-foreground",
          )}
        >
          <dt class="text-xs text-pretty">{stat.label}</dt>
          <dd
            class={cn(
              "text-lg font-semibold tabular-nums",
              stat.value > 0 && stat.tone === "bad" && "text-destructive",
              stat.value > 0 && stat.tone === "warn" && "text-warning",
            )}
          >
            {stat.value}
          </dd>
        </div>
      {/each}
    </dl>

    {#if result.totals.length > 0}
      <ul class="flex flex-col gap-1 text-sm">
        {#each result.totals as total (total.currency)}
          <li class="flex flex-wrap justify-between gap-x-4 gap-y-0.5">
            <span class="text-muted-foreground">
              {total.payments > 0
                ? m.costs_import_total_both({
                    entries: total.entries,
                    payments: total.payments,
                  })
                : m.costs_import_total_entries({ entries: total.entries })}
            </span>
            <span class="font-medium tabular-nums">
              {formatMoney(total.amountMinor, total.currency)}
              {#if total.payments > 0}
                <span class="text-muted-foreground font-normal">
                  · {m.costs_import_total_payments_amount({
                    amount: formatMoney(total.paymentsMinor, total.currency),
                  })}
                </span>
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    {/if}

    {#if already}
      <p
        class="bg-success/10 text-success flex items-start gap-2 rounded-lg px-3 py-2 text-sm text-pretty"
      >
        <CircleCheckIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span
          >{m.costs_import_already_all({ count: counts.alreadyImported })}</span
        >
      </p>
    {/if}
    {#each notes as note (note)}
      <p
        class="bg-muted/50 text-muted-foreground flex items-start gap-2 rounded-lg px-3 py-2 text-sm text-pretty"
      >
        <InfoIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{note}</span>
      </p>
    {/each}

    <div class="flex flex-col gap-3 border-t pt-4">
      <SwitchField
        id="import-duplicates"
        checked={form.includeDuplicates}
        label={m.costs_import_include_duplicates()}
        hint={m.costs_import_include_duplicates_hint()}
        {disabled}
        onchange={(checked) =>
          onchange({ ...form, includeDuplicates: checked })}
      />
      {#if hasPayments}
        <SwitchField
          id="import-payments"
          checked={form.payments === "skip"}
          label={m.costs_import_skip_payments_switch()}
          hint={m.costs_import_skip_payments_hint()}
          {disabled}
          onchange={(checked) =>
            onchange({ ...form, payments: checked ? "skip" : "settlement" })}
        />
      {/if}
    </div>
  </Card.Content>
</Card.Root>
