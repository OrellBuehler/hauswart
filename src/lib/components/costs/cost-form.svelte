<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { onMount, untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import {
    COST_CATEGORIES,
    COST_CATEGORY_COUNTS_AS_EXPENSE,
    COST_DEDUCTIBLE,
    type CostCategory,
  } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { CostTag } from "#lib/api/schemas/cost-tags.ts";
  import type { CostEntry } from "#lib/api/schemas/costs.ts";
  import type { Defect } from "#lib/api/schemas/defects.ts";
  import type { Room } from "#lib/api/schemas/rooms.ts";
  import type { ServiceLogEntry } from "#lib/api/schemas/service-log.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import SwitchField from "#lib/components/app/switch-field.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import Segmented from "#lib/components/tasks/segmented.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { loadRememberedBook } from "#lib/costs/book-memory.ts";
  import { openBooks } from "#lib/costs/books.ts";
  import {
    buildCreateBody,
    buildUpdateBody,
    draftFromEntry,
    newDraft,
    parseDraftAmount,
    taxClassApplies,
    withBook,
    type CostDraft,
  } from "#lib/costs/form.ts";
  import { fuelLogOfConflict } from "#lib/costs/fuel-owner.ts";
  import { categoryLabels, deductibleLabels } from "#lib/costs/labels.ts";
  import { matchQuery, tieFailure } from "#lib/costs/matches.ts";
  import { COST_NOTES_MAX, COST_TITLE_MAX } from "#lib/api/schemas/costs.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDay } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import { fuelLogHref } from "#lib/vehicles/links.ts";
  import { cn } from "#lib/utils.ts";
  import BookPicker from "./book-picker.svelte";
  import FinanceMatches from "./finance-matches.svelte";
  import SplitEditor from "./split-editor.svelte";
  import TagPicker from "./tag-picker.svelte";

  let {
    entry,
    rooms,
    assets,
    defects,
    people,
    books,
    tags,
    financeConnected = false,
    currency,
    today,
    currentUserId,
    defaults = {},

    /** Every cost book, archived ones included. */
    /** Every cost tag of the household. */
    /** The person has a working finance connection: the form looks for bank transactions that fit the entry. */
    /** The household's currency. */
    /** The book on screen on the costs page. */
  }: {
    entry?: CostEntry | undefined;
    rooms: Room[];
    assets: Asset[];
    defects: Defect[];
    people: DirectoryUser[];
    books: CostBook[];
    tags: CostTag[];
    financeConnected?: boolean;
    currency: string;
    today: string;
    currentUserId: string;
    defaults?: {
      bookId?: string | undefined;
      assetId?: string | undefined;
      roomId?: string | undefined;
      defectId?: string | undefined;
    };
  } = $props();

  const userIds = untrack(() => people.map((p) => p.id));

  let draft = $state<CostDraft>(
    untrack(() =>
      entry
        ? draftFromEntry(entry, userIds)
        : newDraft({
            today,
            currency,
            paidByUserId: people.some((p) => p.id === currentUserId)
              ? currentUserId
              : "",
            userIds,
            books,
            ...defaults,
          }),
    ),
  );

  let errors = $state<Record<string, string>>({});
  let formError = $state<string | undefined>();
  let pending = $state(false);
  let formEl = $state<HTMLFormElement | null>(null);
  /** Counts up when the bank transactions are to be asked for again (the chosen one was refused). */
  let matchRefresh = $state(0);

  let serviceEntries = $state.raw<ServiceLogEntry[]>([]);
  let serviceLoading = $state(false);
  let serviceError = $state<string | undefined>();
  let serviceRun = 0;
  /** Every service log entry the form has seen, to tell which device an entry belongs to. */
  const knownServiceEntries = new SvelteMap<string, ServiceLogEntry>();

  /** The books an entry can be booked into: those that take entries, and the one it is in already. */
  const selectableBooks = $derived(
    books.filter(
      (book) => book.archivedAt === null || book.id === entry?.bookId,
    ),
  );
  const taxApplies = $derived(taxClassApplies(draft, books));

  const categoryOptions = $derived(
    COST_CATEGORIES.map((c) => ({ value: c, label: categoryLabels[c]() })),
  );
  const deductibleOptions = $derived(
    COST_DEDUCTIBLE.map((d) => ({ value: d, label: deductibleLabels[d]() })),
  );
  const kindOptions = $derived([
    { value: "expense" as const, label: m.cost_kind_expense() },
    { value: "refund" as const, label: m.cost_kind_refund() },
  ]);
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
  const defectOptions = $derived([
    { value: "", label: m.cost_no_defect() },
    ...defects.map((d) => ({ value: d.id, label: `#${d.number} ${d.title}` })),
    ...(entry?.defectId && !defects.some((d) => d.id === entry.defectId)
      ? [
          {
            value: entry.defectId,
            label:
              `#${entry.defectNumber ?? ""} ${entry.defectTitle ?? ""}`.trim(),
          },
        ]
      : []),
  ]);
  const serviceOptions = $derived([
    { value: "", label: m.cost_no_service_entry() },
    ...serviceEntries.map((s) => ({
      value: s.id,
      label: [
        formatDay(s.date),
        s.title,
        draft.assetId ? null : `(${s.assetName})`,
      ]
        .filter(Boolean)
        .join(" · "),
    })),

    ...(draft.serviceLogId &&
    !serviceEntries.some((s) => s.id === draft.serviceLogId)
      ? [
          {
            value: draft.serviceLogId,
            label:
              (draft.serviceLogId === entry?.serviceLogId
                ? entry.serviceLogTitle
                : knownServiceEntries.get(draft.serviceLogId)?.title) ??
              m.cost_service_entry_linked(),
          },
        ]
      : []),
  ]);
  const payerOptions = $derived([
    { value: "", label: m.cost_payer_none() },
    ...people.map((p) => ({ value: p.id, label: p.displayName })),
  ]);
  /** A fuel log entry booked this entry and owns its amount, currency, date and device. */
  const owned = $derived(Boolean(entry?.fuelLogId));
  /** The vehicle whose fuel log holds the entry's fill (the entry's device). */
  const ownerAssetId = $derived(entry?.fuelLogId ? entry.assetId : null);

  const amount = $derived(
    parseDraftAmount(draft.amount, draft.refund, draft.currency),
  );
  const showPayerHint = $derived(
    draft.splitMode !== "none" && draft.paidByUserId === "",
  );
  const otherCurrency = $derived(
    /^[A-Z]{3}$/.test(draft.currency) && draft.currency !== currency,
  );

  /** An entry that is tied to a finance item already, or a fuel fill's, is not offered a transaction. */
  const matchable = $derived(
    financeConnected && !owned && !entry?.financeLinked,
  );
  const matchFor = $derived(
    matchable
      ? matchQuery({
          amountMinor: amount.ok ? amount.amountMinor : undefined,
          currency: draft.currency,
          date: draft.date,
        })
      : null,
  );

  $effect(() => {
    const asset = draft.assetId;
    const run = ++serviceRun;
    untrack(() => {
      serviceLoading = true;
      serviceError = undefined;
    });

    api
      .call(endpoints.serviceLogList, {
        query: { limit: 100, ...(asset ? { assetId: asset } : {}) },
      })
      .then((page) => {
        if (run !== serviceRun) return;
        serviceEntries = page.items;
        for (const s of page.items) knownServiceEntries.set(s.id, s);
      })
      .catch((err: unknown) => {
        if (run !== serviceRun) return;
        serviceEntries = [];
        serviceError = apiErrorMessage(err);
      })
      .finally(() => {
        if (run === serviceRun) serviceLoading = false;
      });
  });

  function pickBook(next: string) {
    const picked = withBook(
      draft,
      books.find((book) => book.id === next),
      !entry,
    );
    draft.bookId = picked.bookId;
    draft.splitMode = picked.splitMode;
  }

  onMount(() => {
    // The page the form opened from could not name a book; the one looked at last on the costs page is the next guess.
    if (entry || defaults.bookId) return;
    const remembered = loadRememberedBook(currentUserId);
    const book = openBooks(books).find((b) => b.id === remembered);
    if (book && book.id !== draft.bookId) pickBook(book.id);
  });

  function pickCategory(next: string) {
    if (!draft.countsTouched) {
      draft.countsAsExpense =
        COST_CATEGORY_COUNTS_AS_EXPENSE[next as CostCategory];
    }
  }

  function pickAsset(next: string) {
    const linked = knownServiceEntries.get(draft.serviceLogId);
    if (linked && linked.assetId !== next) draft.serviceLogId = "";
  }

  function pickServiceEntry(next: string) {
    const picked = knownServiceEntries.get(next);
    if (picked && !draft.assetId) draft.assetId = picked.assetId;
  }

  function onCurrencyInput(event: Event & { currentTarget: HTMLInputElement }) {
    draft.currency = event.currentTarget.value
      .toUpperCase()
      .replace(/[^A-Z]/g, "");
  }

  function focusFirstError() {
    queueMicrotask(() => {
      const invalid = formEl?.querySelector<HTMLElement>(
        "[aria-invalid='true']",
      );
      invalid?.scrollIntoView({ block: "center" });
      invalid?.focus();
    });
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    formError = undefined;
    const built = entry
      ? buildUpdateBody(draft, entry, userIds, books)
      : buildCreateBody(draft, userIds, books);
    errors = built.errors;
    if (!built.body) {
      formError = m.form_check_fields();
      focusFirstError();
      return;
    }
    if (entry && Object.keys(built.body).length === 0) {
      toast.info(m.cost_form_no_changes());
      await goto(resolve(`costs/${entry.id}`));
      return;
    }
    pending = true;
    const sentTie = draft.financeSuggestionId !== "";
    try {
      const saved = entry
        ? await api.call(endpoints.costsUpdate, {
            params: { id: entry.id },
            body: built.body as never,
          })
        : await api.call(endpoints.costsCreate, {
            body: built.body as never,
          });
      toast.success(
        entry
          ? m.cost_saved_toast({ title: saved.title })
          : m.cost_created_toast({ title: saved.title }),
      );
      await goto(resolve(`costs/${saved.id}`), {
        refreshAll: true,
      });
    } catch (err) {
      errors = apiFieldErrors(err);
      const tie = tieFailure(err, sentTie);
      if (tie) {
        // The transaction was refused: let go of it, ask again, and say so under the list.
        errors.financeSuggestionId = tie;
        draft.financeSuggestionId = "";
        matchRefresh += 1;
        formError = m.form_check_fields();
      } else {
        formError = apiErrorMessage(
          err,
          fuelLogOfConflict(err) ? { conflict: m.cost_fuel_conflict() } : {},
        );
      }
      focusFirstError();
    } finally {
      pending = false;
    }
  }

  const cancelHref = $derived(
    entry ? resolve(`costs/${entry.id}`) : resolve("costs"),
  );
</script>

<form
  bind:this={formEl}
  class="flex flex-col gap-6"
  onsubmit={submit}
  novalidate
>
  <Card.Root>
    <Card.Header>
      <Card.Title>{m.cost_form_basics()}</Card.Title>
    </Card.Header>
    <Card.Content class="flex flex-col gap-5">
      {#if selectableBooks.length > 1}
        <BookPicker
          id="cost-book"
          books={selectableBooks}
          bind:value={draft.bookId}
          error={errors.bookId}
          onchange={pickBook}
        />
      {/if}

      <Field id="cost-title" label={m.cost_title()} error={errors.title}>
        {#snippet children({ describedby, invalid })}
          <Input
            id="cost-title"
            class="h-10"
            required
            maxlength={COST_TITLE_MAX}
            autocomplete="off"
            placeholder={m.cost_title_placeholder()}
            aria-invalid={invalid || undefined}
            aria-describedby={describedby}
            bind:value={draft.title}
          />
        {/snippet}
      </Field>

      <div class="flex flex-col gap-2">
        <span class="text-sm leading-none font-medium">{m.cost_kind()}</span>
        <Segmented
          options={kindOptions}
          bind:value={
            () => (draft.refund ? "refund" : "expense"),
            (value) => (draft.refund = value === "refund")
          }
          label={m.cost_kind()}
          disabled={owned}
        />
        {#if draft.refund}
          <p class="text-muted-foreground text-xs text-pretty">
            {m.cost_kind_refund_hint()}
          </p>
        {/if}
      </div>

      <div class="grid grid-cols-[minmax(0,1fr)_6rem] gap-4">
        <Field
          id="cost-amount"
          label={m.cost_amount()}
          error={errors.amountMinor}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="cost-amount"
              class="h-10 text-end tabular-nums"
              type="text"
              inputmode="decimal"
              required
              autocomplete="off"
              placeholder="0.00"
              disabled={owned}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              bind:value={draft.amount}
            />
          {/snippet}
        </Field>
        <Field
          id="cost-currency"
          label={m.cost_currency()}
          error={errors.currency}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="cost-currency"
              class="h-10 uppercase"
              maxlength={3}
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              disabled={owned}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              value={draft.currency}
              oninput={onCurrencyInput}
            />
          {/snippet}
        </Field>
      </div>
      {#if owned}
        <p
          class="text-muted-foreground bg-muted/50 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-xs text-pretty"
        >
          <span class="min-w-0">{m.cost_fuel_owned_note()}</span>
          {#if ownerAssetId}
            <!-- eslint-disable svelte/no-navigation-without-resolve -- the path is resolved in fuelLogHref, only the fragment is appended -->
            <a
              href={fuelLogHref(ownerAssetId)}
              class="text-foreground focus-visible:ring-ring/50 rounded font-medium underline underline-offset-4 outline-none focus-visible:ring-[3px]"
              >{m.cost_fuel_owned_link()}</a
            >
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
          {/if}
        </p>
      {/if}
      {#if otherCurrency && !owned}
        <p
          class="text-muted-foreground -mt-2 text-xs text-pretty"
          aria-live="polite"
        >
          {m.cost_currency_other_hint({ currency })}
        </p>
      {/if}

      <div class="grid gap-5 sm:grid-cols-2">
        <Field id="cost-date" label={m.cost_date()} error={errors.date}>
          {#snippet children({ describedby, invalid })}
            <Input
              id="cost-date"
              class="h-10"
              type="date"
              required
              disabled={owned}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              bind:value={draft.date}
            />
          {/snippet}
        </Field>
        <Field
          id="cost-category"
          label={m.cost_category()}
          error={errors.category}
        >
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="cost-category"
              bind:value={draft.category}
              options={categoryOptions}
              onchange={pickCategory}
              {invalid}
              {describedby}
            />
          {/snippet}
        </Field>
      </div>

      {#if matchable}
        <FinanceMatches
          id="cost-matches"
          query={matchFor}
          bind:value={draft.financeSuggestionId}
          refresh={matchRefresh}
          disabled={pending}
          error={errors.financeSuggestionId}
        />
      {:else if entry?.financeLinked}
        <p
          class="text-muted-foreground bg-muted/50 rounded-lg border px-3 py-2 text-xs text-pretty"
        >
          {m.cost_bank_linked_note()}
        </p>
      {/if}

      <TagPicker
        id="cost-tags"
        {tags}
        bind:value={draft.tagIds}
        creatable
        disabled={pending}
        error={errors.tagIds}
      />

      <Field
        id="cost-notes"
        label={m.cost_notes()}
        optional
        error={errors.notes}
      >
        {#snippet children({ describedby, invalid })}
          <Textarea
            id="cost-notes"
            rows={3}
            maxlength={COST_NOTES_MAX}
            aria-invalid={invalid || undefined}
            aria-describedby={describedby}
            bind:value={draft.notes}
          />
        {/snippet}
      </Field>
      {#if !entry}
        <p class="text-muted-foreground -mt-2 text-xs text-pretty">
          {m.cost_receipts_after_create()}
        </p>
      {/if}
    </Card.Content>
  </Card.Root>

  <Card.Root>
    <Card.Header>
      <Card.Title>{m.cost_form_payment()}</Card.Title>
    </Card.Header>
    <Card.Content class="flex flex-col gap-5">
      <div class="grid gap-5 sm:grid-cols-2">
        <Field
          id="cost-payer"
          label={m.cost_paid_by()}
          hint={showPayerHint ? m.cost_payer_missing_hint() : undefined}
          error={errors.paidByUserId}
        >
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="cost-payer"
              bind:value={draft.paidByUserId}
              options={payerOptions}
              {invalid}
              {describedby}
            />
          {/snippet}
        </Field>
        <Field
          id="cost-payee"
          label={m.cost_payee()}
          optional
          error={errors.payee}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="cost-payee"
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
      </div>

      <SplitEditor
        id="cost-split"
        bind:mode={draft.splitMode}
        bind:shares={draft.shares}
        bind:participants={draft.participants}
        allowAmounts
        bind:splitBy={draft.customSplitBy}
        bind:amounts={draft.shareAmounts}
        bind:typedIn={draft.sharesTypedIn}
        {people}
        amountMinor={amount.ok ? amount.amountMinor : undefined}
        currency={draft.currency}
        error={errors.shareAmounts ?? errors.shares}
        participantsError={errors.participantIds}
        onmodechange={() => (draft.splitTouched = true)}
      />
      {#if entry && draft.splitMode === entry.splitMode && draft.splitMode !== "custom"}
        <p class="text-muted-foreground -mt-2 text-xs text-pretty">
          {m.cost_split_frozen_hint()}
        </p>
      {/if}

      <SwitchField
        id="cost-counts"
        bind:checked={draft.countsAsExpense}
        label={m.cost_counts_as_expense()}
        hint={m.cost_counts_as_expense_hint()}
        onchange={() => (draft.countsTouched = true)}
      />

      {#if taxApplies}
        <Field
          id="cost-deductible"
          label={m.cost_deductible()}
          hint={m.cost_deductible_hint()}
          error={errors.deductible}
        >
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="cost-deductible"
              bind:value={draft.deductible}
              options={deductibleOptions}
              {invalid}
              {describedby}
            />
          {/snippet}
        </Field>
      {/if}
    </Card.Content>
  </Card.Root>

  <Card.Root>
    <Card.Header>
      <Card.Title>{m.cost_form_links()}</Card.Title>
      <Card.Description>{m.cost_form_links_description()}</Card.Description>
    </Card.Header>
    <Card.Content class="grid gap-5 sm:grid-cols-2">
      <Field
        id="cost-asset"
        label={m.cost_asset()}
        hint={owned ? m.cost_fuel_asset_locked() : undefined}
        error={errors.assetId}
      >
        {#snippet children({ describedby, invalid })}
          <OptionSelect
            id="cost-asset"
            bind:value={draft.assetId}
            options={assetOptions}
            onchange={pickAsset}
            disabled={owned}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>
      <Field id="cost-room" label={m.cost_room()} error={errors.roomId}>
        {#snippet children({ describedby, invalid })}
          <OptionSelect
            id="cost-room"
            bind:value={draft.roomId}
            options={roomOptions}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>
      <Field
        id="cost-defect"
        label={m.cost_defect()}
        hint={m.cost_defect_hint()}
        error={errors.defectId}
      >
        {#snippet children({ describedby, invalid })}
          <OptionSelect
            id="cost-defect"
            bind:value={draft.defectId}
            options={defectOptions}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>
      <Field
        id="cost-service"
        label={m.cost_service_entry()}
        hint={serviceLoading ? m.common_loading() : m.cost_service_entry_hint()}
        error={errors.serviceLogId ?? serviceError}
      >
        {#snippet children({ describedby, invalid })}
          <OptionSelect
            id="cost-service"
            bind:value={draft.serviceLogId}
            options={serviceOptions}
            onchange={pickServiceEntry}
            {invalid}
            {describedby}
          />
        {/snippet}
      </Field>
    </Card.Content>
  </Card.Root>

  <div
    class="bg-background/90 sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:-mx-8 md:px-8"
  >
    <FormAlert message={formError} />
    <div class="flex justify-end gap-2">
      <Button
        href={cancelHref}
        variant="outline"
        size="lg"
        class={cn(
          "flex-1 sm:flex-none",
          pending && "pointer-events-none opacity-50",
        )}
      >
        {m.common_cancel()}
      </Button>
      <Button
        type="submit"
        size="lg"
        class="flex-1 sm:flex-none"
        disabled={pending}
      >
        {#if pending}
          <LoaderCircleIcon class="animate-spin" />{m.common_saving()}
        {:else if entry}
          {m.common_save()}
        {:else}
          {m.common_create()}
        {/if}
      </Button>
    </div>
  </div>
</form>
