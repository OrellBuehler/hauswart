<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import XIcon from "@lucide/svelte/icons/x";
  import { onMount, tick, untrack } from "svelte";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import {
    COST_DEDUCTIBLE,
    COST_RECURRENCE_FREQUENCIES,
  } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { CostTag } from "#lib/api/schemas/cost-tags.ts";
  import { COST_NOTES_MAX, COST_TITLE_MAX } from "#lib/api/schemas/costs.ts";
  import type { CostRecurrence } from "#lib/api/schemas/cost-recurrences.ts";
  import type { Room } from "#lib/api/schemas/rooms.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import LeaveGuard from "#lib/components/app/leave-guard.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import SwitchField from "#lib/components/app/switch-field.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import {
    PAYMENT_FIELDS,
    RECURRENCE_MORE_FIELDS,
    hasMoreError,
    recurrenceMoreFilled,
    recurrenceMoreSummary,
    type PaymentMoreContext,
  } from "#lib/costs/more.ts";
  import { loadRememberedBook } from "#lib/costs/book-memory.ts";
  import { memberBookChoices, memberBooks } from "#lib/costs/books.ts";
  import { isGroupBook } from "#lib/costs/people.ts";
  import {
    countsByDefault,
    parseDraftAmount,
    splitAfterBook,
    taxClassApplies,
  } from "#lib/costs/form.ts";
  import { deductibleLabels } from "#lib/costs/labels.ts";
  import {
    buildRecurrenceCreateBody,
    buildRecurrenceUpdateBody,
    changesRule,
    draftFromRecurrence,
    newRecurrenceDraft,
    recurrenceBookClosed,
    ruleOfDraft,
    withStartDate,
    type RecurrenceDraft,
  } from "#lib/costs/recurrences.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatOrdinalDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import { cn } from "#lib/utils.ts";
  import AmountField from "./amount-field.svelte";
  import BookPicker from "./book-picker.svelte";
  import CategorySelect from "./category-select.svelte";
  import GroupBooksNote from "./group-books-note.svelte";
  import RecurrencePreview from "./recurrence-preview.svelte";
  import SplitEditor from "./split-editor.svelte";
  import TagPicker from "./tag-picker.svelte";

  let {
    recurrence,
    rooms,
    assets,
    people,
    books,
    tags,
    currency,
    today,
    currentUserId,
    defaults = {},

    /** The recurring cost to change; undefined sets up a new one. */
    /** Every cost book, archived ones included. */
    /** The household's currency. */
  }: {
    recurrence?: CostRecurrence | undefined;
    rooms: Room[];
    assets: Asset[];
    people: DirectoryUser[];
    books: CostBook[];
    tags: CostTag[];
    currency: string;
    today: string;
    currentUserId: string;
    defaults?: { bookId?: string | undefined };
  } = $props();

  const userIds = untrack(() => people.map((p) => p.id));

  let draft = $state<RecurrenceDraft>(
    untrack(() =>
      recurrence
        ? draftFromRecurrence(recurrence, userIds)
        : newRecurrenceDraft({
            today,
            currency,
            paidByUserId: people.some((p) => p.id === currentUserId)
              ? currentUserId
              : "",
            userIds,
            books: memberBooks(books),
            ...defaults,
          }),
    ),
  );

  let errors = $state<Record<string, string>>({});
  let formError = $state<string | undefined>();
  let pending = $state(false);
  let formEl = $state<HTMLFormElement | null>(null);
  /** The form as it opened, to tell whether anything was typed; `leaving` is set before the form navigates itself. */
  let opened = $state(untrack(() => JSON.stringify(draft)));
  let leaving = $state(false);
  const dirty = $derived(!leaving && JSON.stringify(draft) !== opened);

  /** A recurring cost books for the household's members: a group book has people of its own and is not offered. */
  const selectableBooks = $derived(
    memberBookChoices(books, recurrence?.bookId),
  );
  const inGroupBook = $derived(
    isGroupBook(books.find((book) => book.id === draft.bookId)),
  );
  const taxApplies = $derived(taxClassApplies(draft, books));
  const amount = $derived(
    parseDraftAmount(draft.amount, draft.refund, draft.currency),
  );
  const otherCurrency = $derived(
    /^[A-Z]{3}$/.test(draft.currency) && draft.currency !== currency,
  );
  const rule = $derived(ruleOfDraft(draft));
  /** A paused or finished recurring cost books nothing when it is saved. */
  const booking = $derived(
    !recurrence || (recurrence.active && recurrence.nextDate !== null),
  );

  const ruleHint = $derived(
    recurrence && changesRule(draft, recurrence)
      ? m.recurrence_edit_rule_hint()
      : undefined,
  );
  const deductibleOptions = $derived(
    COST_DEDUCTIBLE.map((d) => ({ value: d, label: deductibleLabels[d]() })),
  );

  const frequencyOptions = $derived(
    COST_RECURRENCE_FREQUENCIES.map((value) => ({
      value,
      label:
        value === "monthly"
          ? m.recurrence_frequency_monthly()
          : value === "quarterly"
            ? m.recurrence_frequency_quarterly()
            : m.recurrence_frequency_yearly(),
    })),
  );
  const intervalCount = $derived(Number(draft.interval) || 1);
  const intervalUnit = $derived(
    draft.frequency === "monthly"
      ? m.recurrence_unit_monthly({ count: intervalCount })
      : draft.frequency === "quarterly"
        ? m.recurrence_unit_quarterly({ count: intervalCount })
        : m.recurrence_unit_yearly({ count: intervalCount }),
  );
  const assetOptions = $derived([
    { value: "", label: m.cost_no_asset() },
    ...assets.map((a) => ({
      value: a.id,
      label: a.roomName ? `${a.name} (${a.roomName})` : a.name,
    })),
  ]);
  const roomOptions = $derived([
    { value: "", label: m.cost_no_room() },
    ...rooms.map((r) => ({ value: r.id, label: r.name })),
  ]);
  const payerOptions = $derived([
    { value: "", label: m.cost_payer_none() },
    ...people.map((p) => ({ value: p.id, label: p.displayName })),
  ]);
  const showPayerHint = $derived(
    draft.splitMode !== "none" && draft.paidByUserId === "",
  );

  const intervalOptions = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1),
    label: String(index + 1),
  }));
  /** 31 books on the last day of a month that has fewer days, so it is the "last day". */
  const dayOptions = Array.from({ length: 31 }, (_, index) => ({
    value: String(index + 1),
    label:
      index + 1 === 31 ? m.recurrence_day_last() : formatOrdinalDay(index + 1),
  }));

  let moreOpen = $state(false);
  /** Payer and split stand above the optional fields as soon as there is more than one person, as in the cost form. */
  const shared = $derived(people.length > 1);
  const moreContext = $derived<PaymentMoreContext>({
    defaultPayer: people.some((p) => p.id === currentUserId)
      ? currentUserId
      : "",
    people,
    bookMode:
      books.find((book) => book.id === draft.bookId)?.defaultSplitMode ??
      "ownership",
    taxApplies,
    paymentAbove: shared,
  });
  const moreFilled = $derived(recurrenceMoreFilled(draft, moreContext));
  const moreSummary = $derived(recurrenceMoreSummary(draft, moreContext));
  const moreInvalid = $derived(
    hasMoreError(errors, RECURRENCE_MORE_FIELDS) ||
      (!shared && hasMoreError(errors, PAYMENT_FIELDS)),
  );

  function pickBook(next: string) {
    const picked = books.find((book) => book.id === next);
    if (!picked) return;
    draft.bookId = picked.id;
    draft.splitMode = splitAfterBook(draft, picked, !recurrence);
  }

  onMount(() => {
    // The page the form opened from could not name a book; the one looked at last on the costs page is the next guess.
    if (recurrence || defaults.bookId) return;
    const remembered = loadRememberedBook(currentUserId);
    const book = memberBooks(books).find((b) => b.id === remembered);
    if (book && book.id !== draft.bookId) pickBook(book.id);
  });
  onMount(() => {
    opened = JSON.stringify(draft);
  });

  function pickCategory() {
    if (!draft.countsTouched) {
      draft.countsAsExpense = countsByDefault(draft.category);
    }
  }

  /** The section opens by its errors (`moreInvalid`), so the field that is wrong is on screen when it is looked for. */
  async function focusFirstError() {
    await tick();
    await tick();
    const invalid = formEl?.querySelector<HTMLElement>("[aria-invalid='true']");
    invalid?.scrollIntoView({ block: "center" });
    invalid?.focus();
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    formError = undefined;
    const built = recurrence
      ? buildRecurrenceUpdateBody(draft, recurrence, userIds, books)
      : buildRecurrenceCreateBody(draft, userIds, books);
    errors = built.errors;
    if (!built.body) {
      formError = m.form_check_fields();
      focusFirstError();
      return;
    }
    if (recurrence && Object.keys(built.body).length === 0) {
      toast.info(m.cost_form_no_changes());
      leaving = true;
      await goto(resolve(`costs/recurring/${recurrence.id}`));
      return;
    }
    pending = true;
    try {
      const saved = recurrence
        ? await api.call(endpoints.costRecurrencesUpdate, {
            params: { id: recurrence.id },
            body: built.body as never,
          })
        : await api.call(endpoints.costRecurrencesCreate, {
            body: built.body as never,
          });
      toast.success(
        recurrence
          ? m.recurrence_saved_toast({ title: saved.title })
          : m.recurrence_created_toast({ title: saved.title }),
      );
      leaving = true;
      await goto(resolve(`costs/recurring/${saved.id}`), {
        refreshAll: true,
      });
    } catch (err) {
      errors = apiFieldErrors(err);
      if (recurrenceBookClosed(err)) {
        errors.bookId = m.recurrence_error_book_closed();
      }
      formError = apiErrorMessage(err);
      focusFirstError();
    } finally {
      pending = false;
    }
  }

  const cancelHref = $derived(
    recurrence
      ? resolve(`costs/recurring/${recurrence.id}`)
      : resolve("costs/recurring"),
  );
</script>

<LeaveGuard {dirty} />

{#snippet payer()}
  <Field
    id="rec-payer"
    label={m.cost_paid_by()}
    hint={showPayerHint ? m.cost_payer_missing_hint() : undefined}
    error={errors.paidByUserId}
  >
    {#snippet children({ describedby, invalid })}
      <OptionSelect
        id="rec-payer"
        bind:value={draft.paidByUserId}
        options={payerOptions}
        {invalid}
        {describedby}
      />
    {/snippet}
  </Field>
{/snippet}

{#snippet split()}
  <SplitEditor
    id="rec-split"
    bind:mode={draft.splitMode}
    bind:shares={draft.shares}
    bind:participants={draft.participants}
    {people}
    amountMinor={amount.ok ? amount.amountMinor : undefined}
    currency={draft.currency}
    error={errors.shares}
    participantsError={errors.participantIds}
    onmodechange={() => (draft.splitTouched = true)}
  />
{/snippet}

<form
  bind:this={formEl}
  class="flex flex-col gap-6"
  onsubmit={submit}
  novalidate
>
  <Card.Root>
    <Card.Content class="flex flex-col gap-5">
      <div class="flex min-w-0 flex-col gap-2">
        <AmountField
          id="rec-amount"
          bind:value={draft.amount}
          currency={draft.currency}
          household={currency}
          error={errors.amountMinor}
          currencyError={errors.currency}
          oncurrency={(next) => (draft.currency = next)}
        />
        {#if otherCurrency}
          <p
            class="text-muted-foreground text-xs text-pretty"
            aria-live="polite"
          >
            {m.recurrence_currency_other_hint({ currency })}
          </p>
        {/if}
      </div>

      <Field id="rec-title" label={m.cost_title()} error={errors.title}>
        {#snippet children({ describedby, invalid })}
          <Input
            id="rec-title"
            class="h-10"
            required
            maxlength={COST_TITLE_MAX}
            autocomplete="off"
            placeholder={m.recurrence_title_placeholder()}
            aria-invalid={invalid || undefined}
            aria-describedby={describedby}
            bind:value={draft.title}
          />
        {/snippet}
      </Field>

      <Field
        id="rec-category"
        label={m.cost_category()}
        error={errors.category}
      >
        {#snippet children({ describedby, invalid })}
          <CategorySelect
            id="rec-category"
            bind:value={draft.category}
            bookId={draft.bookId}
            taxRelevant={taxApplies}
            onchange={pickCategory}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>

      <div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Field id="rec-frequency" label={m.recurrence_frequency()}>
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="rec-frequency"
              bind:value={draft.frequency}
              options={frequencyOptions}
              {invalid}
              {describedby}
            />
          {/snippet}
        </Field>
        <Field
          id="rec-start"
          label={m.recurrence_start()}
          hint={m.recurrence_start_hint()}
          error={errors.startDate}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="rec-start"
              class="h-10"
              type="date"
              required
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              value={draft.startDate}
              oninput={(event) =>
                (draft = withStartDate(draft, event.currentTarget.value))}
            />
          {/snippet}
        </Field>
      </div>

      <RecurrencePreview
        {rule}
        {today}
        lastBooked={recurrence?.lastOccurrenceDate ?? null}
        {booking}
        {ruleHint}
      />

      {#if selectableBooks.length > 1 || shared}
        <div
          class={cn(
            "grid grid-cols-1 gap-5",
            selectableBooks.length > 1 && shared && "sm:grid-cols-2",
          )}
        >
          {#if selectableBooks.length > 1}
            <BookPicker
              id="rec-book"
              books={selectableBooks}
              bind:value={draft.bookId}
              error={errors.bookId ??
                (inGroupBook ? m.recurrence_book_became_group() : undefined)}
              onchange={pickBook}
            />
          {/if}
          {#if shared}{@render payer()}{/if}
        </div>
      {/if}
      {#if selectableBooks.length <= 1 && inGroupBook}
        <p class="text-destructive text-xs text-pretty" role="alert">
          {m.recurrence_book_became_group()}
        </p>
      {/if}
      <GroupBooksNote {books} class="-mt-3" />
      {#if shared}{@render split()}{/if}

      <FormMore
        bind:open={moreOpen}
        filled={moreFilled}
        summary={moreSummary}
        invalid={moreInvalid}
      >
        <section class="flex flex-col gap-5" aria-labelledby="rec-more-rule">
          <h3 id="rec-more-rule" class="text-sm font-semibold">
            {m.recurrence_form_rule()}
          </h3>
          <div class="grid gap-5 sm:grid-cols-2">
            <Field
              id="rec-interval"
              label={m.recurrence_interval()}
              error={errors.interval}
            >
              {#snippet children({ describedby, invalid })}
                <div class="flex items-center gap-2">
                  <span class="text-sm" aria-hidden="true">
                    {m.recurrence_every()}
                  </span>
                  <OptionSelect
                    id="rec-interval"
                    class="w-20"
                    bind:value={draft.interval}
                    options={intervalOptions}
                    {invalid}
                    {describedby}
                  />
                  <span class="text-sm" aria-live="polite">{intervalUnit}</span>
                </div>
              {/snippet}
            </Field>
            <Field
              id="rec-day"
              label={m.recurrence_day()}
              error={errors.dayOfMonth}
            >
              {#snippet children({ describedby, invalid })}
                <OptionSelect
                  id="rec-day"
                  bind:value={draft.dayOfMonth}
                  options={dayOptions}
                  onchange={() => (draft.dayTouched = true)}
                  {invalid}
                  {describedby}
                />
              {/snippet}
            </Field>
          </div>

          <Field
            id="rec-end"
            label={m.recurrence_end()}
            optional
            hint={m.recurrence_end_hint()}
            error={errors.endDate}
          >
            {#snippet children({ describedby, invalid })}
              <div class="flex items-center gap-2">
                <Input
                  id="rec-end"
                  class="h-10 min-w-0 flex-1"
                  type="date"
                  aria-invalid={invalid || undefined}
                  aria-describedby={describedby}
                  bind:value={draft.endDate}
                />
                {#if draft.endDate}
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    aria-label={m.recurrence_end_none()}
                    title={m.recurrence_end_none()}
                    onclick={() => (draft.endDate = "")}
                  >
                    <XIcon />
                  </Button>
                {/if}
              </div>
            {/snippet}
          </Field>
        </section>

        <Field
          id="rec-payee"
          label={m.cost_payee()}
          optional
          error={errors.payee}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="rec-payee"
              class="h-10"
              maxlength={200}
              autocomplete="off"
              placeholder={m.cost_payee_placeholder()}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              bind:value={draft.payee}
            />
          {/snippet}
        </Field>

        {#if !shared}
          {@render payer()}
          {@render split()}
        {/if}

        <TagPicker
          id="rec-tags"
          {tags}
          bind:value={draft.tagIds}
          creatable
          disabled={pending}
          error={errors.tagIds}
        />

        <Field
          id="rec-notes"
          hint={m.common_markdown_hint()}
          label={m.cost_notes()}
          optional
          error={errors.notes}
        >
          {#snippet children({ describedby, invalid })}
            <Textarea
              id="rec-notes"
              rows={3}
              maxlength={COST_NOTES_MAX}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              bind:value={draft.notes}
            />
          {/snippet}
        </Field>

        <section class="flex flex-col gap-5" aria-labelledby="rec-more-links">
          <h3 id="rec-more-links" class="text-sm font-semibold">
            {m.cost_form_links()}
          </h3>
          <div class="grid gap-5 sm:grid-cols-2">
            <Field id="rec-asset" label={m.cost_asset()} error={errors.assetId}>
              {#snippet children({ describedby, invalid })}
                <OptionSelect
                  id="rec-asset"
                  bind:value={draft.assetId}
                  options={assetOptions}
                  {invalid}
                  {describedby}
                />
              {/snippet}
            </Field>
            <Field id="rec-room" label={m.cost_room()} error={errors.roomId}>
              {#snippet children({ describedby, invalid })}
                <OptionSelect
                  id="rec-room"
                  bind:value={draft.roomId}
                  options={roomOptions}
                  {invalid}
                  {describedby}
                />
              {/snippet}
            </Field>
          </div>
        </section>

        <section
          class="flex flex-col gap-5"
          aria-labelledby="rec-more-counting"
        >
          <h3 id="rec-more-counting" class="text-sm font-semibold">
            {m.cost_form_counting()}
          </h3>
          <SwitchField
            id="rec-refund"
            bind:checked={draft.refund}
            label={m.cost_kind_refund()}
            hint={m.cost_kind_refund_hint()}
          />
          <SwitchField
            id="rec-counts"
            bind:checked={draft.countsAsExpense}
            label={m.cost_counts_as_expense()}
            hint={m.cost_counts_as_expense_hint()}
            onchange={() => (draft.countsTouched = true)}
          />

          {#if taxApplies}
            <Field
              id="rec-deductible"
              label={m.cost_deductible()}
              hint={m.cost_deductible_hint()}
              error={errors.deductible}
            >
              {#snippet children({ describedby, invalid })}
                <OptionSelect
                  id="rec-deductible"
                  bind:value={draft.deductible}
                  options={deductibleOptions}
                  {invalid}
                  {describedby}
                />
              {/snippet}
            </Field>
          {/if}
        </section>
      </FormMore>
    </Card.Content>
  </Card.Root>

  <div
    class={cn(
      "bg-background/95 sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur",
      "md:mx-0 md:rounded-xl md:border md:pb-3",
    )}
  >
    <FormAlert message={formError} />
    <div class="flex gap-2">
      <Button
        href={cancelHref}
        variant="outline"
        size="lg"
        class={cn("shrink-0", pending && "pointer-events-none opacity-50")}
      >
        {m.common_cancel()}
      </Button>
      <Button type="submit" size="lg" class="min-w-0 flex-1" disabled={pending}>
        {#if pending}
          <LoaderCircleIcon class="animate-spin" />{m.common_saving()}
        {:else if recurrence}
          {m.common_save()}
        {:else}
          {m.common_create()}
        {/if}
      </Button>
    </div>
  </div>
</form>
