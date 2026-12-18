<script lang="ts">
  import ArrowLeftRightIcon from "@lucide/svelte/icons/arrow-left-right";
  import { untrack } from "svelte";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { ExchangeRates } from "#lib/api/schemas/costs.ts";
  import {
    SETTLEMENT_NOTE_MAX,
    type Settlement,
  } from "#lib/api/schemas/settlements.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import CurrencySelect from "#lib/components/app/currency-select.svelte";
  import FormDialog from "#lib/components/app/form-dialog.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import {
    SETTLEMENT_MORE_FIELDS,
    hasMoreError,
    settlementMoreFilled,
    settlementMoreSummary,
  } from "#lib/costs/more.ts";
  import {
    exchangeForCurrency,
    exchangeView,
    storedExchange,
  } from "#lib/costs/exchange-form.ts";
  import {
    nameOfPerson,
    outsideIds,
    peopleOf,
    personLabel,
  } from "#lib/costs/people.ts";
  import {
    buildSettlementBody,
    buildSettlementUpdate,
    canSwapParties,
    draftFromSettlement,
    emptySettlementDraft,
    isReceiverOnlyRefusal,
    parseSettlementAmount,
    swapParties,
    type SettlementDefaults,
    type SettlementDraft,
  } from "#lib/costs/settlements.ts";
  import type { PaymentCaller } from "#lib/costs/settlement-rights.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import ExchangeFields from "./exchange-fields.svelte";

  let {
    open = $bindable(false),
    settlement,
    prefill,
    people,
    books,
    rates = null,
    defaults,
    caller,
    onsaved,
  }: {
    open?: boolean;
    /** The payment to edit; undefined records a new one. */
    settlement?: Settlement | undefined;
    /** What a new payment starts with (a suggested payment); without it the form starts empty. */
    prefill?: SettlementDraft | undefined;
    people: DirectoryUser[];
    /** Every book: a payment may name an archived one. */
    books: CostBook[];
    /** The rates the household converted with (`GET /costs/exchange-rates`); null when they could not be read. */
    rates?: ExchangeRates | null;
    /** `currency` is the household's: a payment in another one is converted into it. `toUserId` is who is recording: the receiver does. */
    defaults: SettlementDefaults & { toUserId?: string };
    /** Who is recording: a payment somebody else receives is refused in the form, as the server would. */
    caller?: PaymentCaller;
    onsaved: (saved: Settlement) => void | Promise<void>;
  } = $props();

  /* Seeded each time the dialog opens, and only then: the page hands over a new `defaults` object whenever its data is
     loaded again, which must not start the form over while somebody is typing. */
  let draft = $state<SettlementDraft>(
    untrack(() => emptySettlementDraft(defaults)),
  );
  let errors = $state<Record<string, string>>({});
  let moreOpen = $state(false);
  /** The form as it opened, to tell whether anything was typed. */
  let opened = $state("");
  const changed = $derived(JSON.stringify(draft) !== opened);

  const editing = $derived(settlement !== undefined);

  $effect(() => {
    if (!open) return;
    untrack(() => {
      draft = settlement
        ? draftFromSettlement(settlement, defaults.currency)
        : (prefill ?? emptySettlementDraft(defaults));
      errors = {};
      moreOpen = false;
      opened = JSON.stringify(draft);
    });
  });

  /** The people of the book the payment is in: a group's own (archived ones may still be paid), else every member. */
  const bookPeople = $derived(
    peopleOf(
      books.find((book) => book.id === draft.bookId),
      people,
    ),
  );
  const outside = $derived(outsideIds(bookPeople));
  const personOptions = $derived(
    bookPeople.map((p) => ({ value: p.id, label: personLabel(p) })),
  );
  const bookOptions = $derived([
    { value: "", label: m.costbook_all() },
    ...books.map((book) => ({
      value: book.id,
      label: book.archivedAt
        ? m.cost_book_archived_option({ name: book.name })
        : book.group
          ? m.cost_book_group_option({ name: book.name })
          : book.name,
    })),
  ]);
  const amount = $derived(parseSettlementAmount(draft.amount, draft.currency));
  const exchange = $derived(
    exchangeView(draft.exchange, {
      amountMinor: amount.ok ? amount.amountMinor : undefined,
      currency: draft.currency,
      household: defaults.currency,
    }),
  );
  const originalExchange = $derived(
    settlement && settlement.currency !== defaults.currency
      ? {
          currency: settlement.currency,
          exchange: storedExchange(settlement, defaults.currency),
        }
      : undefined,
  );

  const moreFilled = $derived(
    settlementMoreFilled(draft, {
      household: defaults.currency,
      today: defaults.today,
      bookId: settlement ? (settlement.bookId ?? "") : defaults.bookId,
      books,
    }),
  );
  const moreSummary = $derived(settlementMoreSummary(draft, { books }));
  const moreInvalid = $derived(hasMoreError(errors, SETTLEMENT_MORE_FIELDS));

  const nameOf = (id: string) => nameOfPerson(bookPeople, id);

  /** A person the new book does not have is let go, so the form never names somebody the server would refuse. */
  function pickBook(bookId: string) {
    const next = peopleOf(
      books.find((book) => book.id === bookId),
      people,
    );
    const has = (id: string) => next.some((p) => p.id === id);
    if (!has(draft.fromUserId)) draft.fromUserId = "";
    if (!has(draft.toUserId)) draft.toUserId = "";
  }

  function pickCurrency(next: string) {
    draft.exchange = exchangeForCurrency({
      currency: next,
      household: defaults.currency,
      rates,
      original: originalExchange,
    });
  }

  const options = $derived({
    outside,
    household: defaults.currency,
    caller,
  });

  const swappable = $derived(canSwapParties(draft, options));

  async function submit(): Promise<string | void> {
    errors = {};
    const built = settlement
      ? buildSettlementUpdate(draft, settlement, options)
      : buildSettlementBody(draft, options);
    errors = built.errors;
    if (!built.body) return m.form_check_fields();
    try {
      if (settlement) {
        if (Object.keys(built.body).length === 0) return;
        const saved = await api.call(endpoints.settlementsUpdate, {
          params: { id: settlement.id },
          body: built.body,
        });
        toast.success(m.settlement_saved_toast());
        await onsaved(saved);
      } else {
        const saved = await api.call(endpoints.settlementsCreate, {
          body: built.body as never,
        });
        toast.success(
          m.settlement_created_toast({
            from: saved.fromName ?? nameOf(saved.fromUserId),
            to: saved.toName ?? nameOf(saved.toUserId),
            amount: formatMoney(saved.amountMinor, saved.currency),
          }),
        );
        await onsaved(saved);
      }
    } catch (err) {
      errors = apiFieldErrors(err);
      if (isReceiverOnlyRefusal(err)) return m.settlement_receiver_only();
      throw err;
    }
  }
</script>

<FormDialog
  bind:open
  title={editing ? m.settlement_edit_title() : m.settlement_create_title()}
  description={m.settlement_dialog_description()}
  submitLabel={editing ? m.common_save() : m.settlement_submit()}
  onsubmit={submit}
  dirty={changed}
  class="sm:max-w-lg"
>
  <div
    class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-x-2 gap-y-5 max-sm:grid-cols-1"
  >
    <Field
      id="settlement-from"
      label={m.settlement_from()}
      error={errors.fromUserId}
    >
      {#snippet children({ describedby, invalid })}
        <OptionSelect
          id="settlement-from"
          bind:value={draft.fromUserId}
          options={personOptions}
          placeholder={m.settlement_person_placeholder()}
          {invalid}
          {describedby}
        />
      {/snippet}
    </Field>
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      class="mt-[1.625rem] max-sm:mt-0 max-sm:rotate-90 max-sm:justify-self-center"
      aria-label={m.settlement_swap()}
      title={m.settlement_swap()}
      disabled={!swappable}
      onclick={() => (draft = swapParties(draft))}
    >
      <ArrowLeftRightIcon />
    </Button>
    <Field id="settlement-to" label={m.settlement_to()} error={errors.toUserId}>
      {#snippet children({ describedby, invalid })}
        <OptionSelect
          id="settlement-to"
          bind:value={draft.toUserId}
          options={personOptions}
          placeholder={m.settlement_person_placeholder()}
          {invalid}
          {describedby}
        />
      {/snippet}
    </Field>
  </div>

  <Field
    id="settlement-amount"
    label={m.cost_amount_in({ currency: draft.currency })}
    error={errors.amountMinor}
  >
    {#snippet children({ describedby, invalid })}
      <Input
        id="settlement-amount"
        class="h-10 text-end tabular-nums"
        type="text"
        inputmode="decimal"
        required
        autocomplete="off"
        placeholder="0.00"
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={draft.amount}
      />
    {/snippet}
  </Field>

  <FormMore
    bind:open={moreOpen}
    filled={moreFilled}
    summary={moreSummary}
    invalid={moreInvalid}
  >
    <div class="flex flex-col gap-5">
      <Field id="settlement-book" label={m.cost_book()} error={errors.bookId}>
        {#snippet children({ describedby, invalid })}
          <OptionSelect
            id="settlement-book"
            bind:value={draft.bookId}
            options={bookOptions}
            onchange={pickBook}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>

      <Field
        id="settlement-currency"
        label={m.cost_currency()}
        error={errors.currency}
      >
        {#snippet children({ describedby, invalid })}
          <CurrencySelect
            id="settlement-currency"
            value={draft.currency}
            household={defaults.currency}
            onchange={pickCurrency}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>

      {#if exchange.applies}
        <ExchangeFields
          id="settlement-exchange"
          bind:draft={draft.exchange}
          view={exchange}
          from={draft.currency}
          to={defaults.currency}
          amountMinor={amount.ok ? amount.amountMinor : undefined}
          {rates}
          payment
        />
      {/if}

      <Field id="settlement-date" label={m.cost_date()} error={errors.date}>
        {#snippet children({ describedby, invalid })}
          <Input
            id="settlement-date"
            class="h-10"
            type="date"
            required
            aria-invalid={invalid || undefined}
            aria-describedby={describedby}
            bind:value={draft.date}
          />
        {/snippet}
      </Field>

      <Field
        id="settlement-note"
        label={m.settlement_note()}
        optional
        error={errors.note}
      >
        {#snippet children({ describedby, invalid })}
          <Input
            id="settlement-note"
            class="h-10"
            autocomplete="off"
            maxlength={SETTLEMENT_NOTE_MAX}
            placeholder={m.settlement_note_placeholder()}
            aria-invalid={invalid || undefined}
            aria-describedby={describedby}
            bind:value={draft.note}
          />
        {/snippet}
      </Field>
    </div>
  </FormMore>
</FormDialog>
