<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { onMount, tick, untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { goto, refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { COST_DEDUCTIBLE } from "#lib/api/enums.ts";
  import { isApiError } from "#lib/api/errors.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import type { CostTag } from "#lib/api/schemas/cost-tags.ts";
  import type {
    CostEntry,
    CreateCostRequest,
    ExchangeRates,
  } from "#lib/api/schemas/costs.ts";
  import type { Defect } from "#lib/api/schemas/defects.ts";
  import type { Room } from "#lib/api/schemas/rooms.ts";
  import type { ServiceLogEntry } from "#lib/api/schemas/service-log.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import { uploadErrorMessage } from "#lib/attachments/errors.ts";
  import { uploadAttachment } from "#lib/attachments/upload.ts";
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
    COST_MORE_FIELDS,
    PAYMENT_FIELDS,
    costMoreFilled,
    costMoreSummary,
    hasMoreError,
    type PaymentMoreContext,
  } from "#lib/costs/more.ts";
  import { reconcilePeople } from "#lib/costs/book-change.ts";
  import {
    loadLastBook,
    loadRememberedBook,
    rememberLastBook,
  } from "#lib/costs/book-memory.ts";
  import { chooseEntryBook } from "#lib/costs/books.ts";
  import {
    exchangeForCurrency,
    exchangeView,
    storedExchange,
  } from "#lib/costs/exchange-form.ts";
  import {
    buildCreateBody,
    buildUpdateBody,
    countsByDefault,
    draftFromEntry,
    entryShareItems,
    newDraft,
    parseDraftAmount,
    savedCostsQuery,
    startingBook,
    taxClassApplies,
    withBook,
    type CostDraft,
  } from "#lib/costs/form.ts";
  import { fuelLogOfConflict } from "#lib/costs/fuel-owner.ts";
  import { deductibleLabels } from "#lib/costs/labels.ts";
  import { matchQuery, tieFailure } from "#lib/costs/matches.ts";
  import { SEVERAL_PAYERS, severalFrom } from "#lib/costs/payers.ts";
  import {
    choosablePeople,
    entryPersonIds,
    isGroupBook,
    nameOfPerson,
    outsideIds,
    peopleOf,
    personLabel,
    type CostPerson,
  } from "#lib/costs/people.ts";
  import { isKeyConflict, saveErrorMessage } from "#lib/costs/save-errors.ts";
  import { COST_NOTES_MAX, COST_TITLE_MAX } from "#lib/api/schemas/costs.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { formatDay } from "#lib/format.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { newIdempotencyKey } from "#lib/idempotency.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { apiFieldErrors } from "#lib/tasks/field-errors.ts";
  import { fuelLogHref } from "#lib/vehicles/links.ts";
  import { cn } from "#lib/utils.ts";
  import AmountField from "./amount-field.svelte";
  import BookPicker from "./book-picker.svelte";
  import CategorySelect from "./category-select.svelte";
  import ExchangeFields from "./exchange-fields.svelte";
  import FinanceMatches from "./finance-matches.svelte";
  import PayersEditor from "./payers-editor.svelte";
  import ReceiptPicker from "./receipt-picker.svelte";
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
    rates = null,
    currency,
    today,
    currentUserId,
    defaults = {},

    /** Every cost book, archived ones included. */
    /** Every cost tag of the household. */
    /** The person has a working finance connection: the form looks for bank transactions that fit the entry. */
    /** The rates the household converted with, to prefill the rate of a foreign amount. */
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
    /** The rates the household converted with (`GET /costs/exchange-rates`); null when they could not be read. */
    rates?: ExchangeRates | null;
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

  /** The people the entry names already stay offered although they are archived now. */
  const keep = untrack(() =>
    entry ? entryPersonIds(entry) : new Set<string>(),
  );
  /** The people of the book the form is for: its own in a group book, every member otherwise. Changed by `pickBook`. */
  let formPeople = $state.raw<CostPerson[]>(
    untrack(() =>
      choosablePeople(
        peopleOf(
          entry
            ? books.find((book) => book.id === entry.bookId)
            : startingBook(books, defaults.bookId),
          people,
        ),
        keep,
      ),
    ),
  );
  const userIds = $derived(formPeople.map((p) => p.id));
  const outside = $derived(outsideIds(formPeople));
  const archivedIds = $derived(
    new Set(formPeople.filter((p) => p.archived).map((p) => p.id)),
  );
  const buildOptions = $derived({
    outside,
    archived: archivedIds,
    household: currency,
  });

  /** The form before anything was typed. */
  const start = untrack(() =>
    entry
      ? draftFromEntry(
          entry,
          formPeople.map((p) => p.id),
          currency,
        )
      : newDraft({
          today,
          currency,
          paidByUserId: formPeople.some((p) => p.id === currentUserId)
            ? currentUserId
            : "",
          userIds: formPeople.map((p) => p.id),
          books,
          ...defaults,
        }),
  );

  let draft = $state<CostDraft>(start);
  /** The receipt of a new entry, uploaded once the entry is booked. */
  let file = $state<File | null>(null);
  /**
   * Names the save of a new entry. The same save sent again (a request that got no answer) returns the entry the first one
   * booked; a new key is taken after the entry is booked, and when the server says another entry has this one.
   */
  let idempotencyKey = $state(newIdempotencyKey());
  /** A save with this key got no answer: the entry may be booked already, as it was typed then. */
  let unanswered = $state(false);
  /** The entry is booked but its receipt did not arrive: the person decides what happens next. */
  let orphan = $state<{ cost: CostEntry; file: File; error: string } | null>(
    null,
  );
  let orphanBusy = $state<"retry" | "skip" | "undo" | null>(null);
  /** What the entry had for another currency, to come back to when the currency is typed back. */
  const originalExchange = untrack(() =>
    entry && entry.currency !== currency
      ? {
          currency: entry.currency,
          exchange: storedExchange(entry, currency),
        }
      : undefined,
  );

  let errors = $state<Record<string, string>>({});
  let formError = $state<string | undefined>();
  let pending = $state(false);
  /** How much of the receipt is uploaded; null while nothing is. */
  let progress = $state<number | null>(null);
  let formEl = $state<HTMLFormElement | null>(null);
  let amountEl = $state<HTMLInputElement | null>(null);
  /** The form as it opened, to tell whether anything was typed; `leaving` is set before the form navigates itself. */
  let opened = $state(JSON.stringify(start));
  let leaving = $state(false);
  const dirty = $derived(
    !leaving && (JSON.stringify(draft) !== opened || file !== null),
  );
  /** Counts up when the bank transactions are to be asked for again (the chosen one was refused). */
  let matchRefresh = $state(0);
  /** What changing the book did to the people of the form: who was dropped, that the split by ownership went. */
  let bookNote = $state<string | undefined>();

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

  const deductibleOptions = $derived(
    COST_DEDUCTIBLE.map((d) => ({ value: d, label: deductibleLabels[d]() })),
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
    ...formPeople.map((p) => ({ value: p.id, label: personLabel(p) })),
    ...(formPeople.length > 1
      ? [{ value: SEVERAL_PAYERS, label: m.cost_paid_by_several() }]
      : []),
  ]);
  const payerValue = $derived(
    draft.payerMode === "several" ? SEVERAL_PAYERS : draft.paidByUserId,
  );
  const group = $derived(
    isGroupBook(books.find((book) => book.id === draft.bookId)),
  );
  /** An entry split by ownership shares before its book became a group book keeps that split (history) while it stays there. */
  const keepsOwnership = $derived(
    entry?.splitMode === "ownership" && entry.bookId === draft.bookId,
  );
  /** A fuel log entry booked this entry and owns its amount, currency, date and device. */
  const owned = $derived(Boolean(entry?.fuelLogId));
  /** The vehicle whose fuel log holds the entry's fill (the entry's device). */
  const ownerAssetId = $derived(entry?.fuelLogId ? entry.assetId : null);

  const amount = $derived(
    parseDraftAmount(draft.amount, draft.refund, draft.currency),
  );
  const showPayerHint = $derived(
    draft.splitMode !== "none" &&
      draft.payerMode === "one" &&
      draft.paidByUserId === "",
  );
  const exchange = $derived(
    exchangeView(draft.exchange, {
      amountMinor: amount.ok ? amount.amountMinor : undefined,
      currency: draft.currency,
      household: currency,
    }),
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

  let moreOpen = $state(false);
  /** Who paid and how it is split matters as soon as there is more than one person; it stands above the optional fields then. */
  const shared = $derived(formPeople.length > 1);
  const moreContext = $derived<PaymentMoreContext>({
    defaultPayer: formPeople.some((p) => p.id === currentUserId)
      ? currentUserId
      : "",
    people: formPeople,
    bookMode:
      books.find((book) => book.id === draft.bookId)?.defaultSplitMode ??
      "ownership",
    taxApplies,
    paymentAbove: shared,
  });
  const moreFilled = $derived(
    costMoreFilled(draft, { ...moreContext, receipt: file !== null }),
  );
  const moreSummary = $derived(costMoreSummary(draft, moreContext));
  const moreInvalid = $derived(
    hasMoreError(errors, COST_MORE_FIELDS) ||
      (!shared && hasMoreError(errors, PAYMENT_FIELDS)),
  );

  function pickBook(next: string) {
    const nextBook = books.find((book) => book.id === next);
    if (!nextBook) return;
    const picked = withBook(draft, nextBook, !entry);
    const from = formPeople;
    const nextPeople = choosablePeople(peopleOf(nextBook, people), keep);
    const change = reconcilePeople(
      { ...draft, bookId: picked.bookId, splitMode: picked.splitMode },
      {
        from,
        to: nextPeople,
        group: isGroupBook(nextBook),
        fallbackPayer: currentUserId,
        isNew: !entry,
      },
    );
    formPeople = nextPeople;
    draft = change.draft;
    const notes: string[] = [];
    if (change.dropped.length > 0) {
      notes.push(
        m.cost_book_change_dropped({
          book: nextBook.name,
          names: change.dropped.map((id) => nameOfPerson(from, id)).join(", "),
        }),
      );
    }
    if (change.ownershipLost) notes.push(m.cost_book_change_ownership());
    bookNote = notes.length > 0 ? notes.join(" ") : undefined;
  }

  function pickPayer(next: string) {
    if (next === SEVERAL_PAYERS) {
      draft.payers = severalFrom(draft.paidByUserId);
      draft.payerMode = "several";
      return;
    }
    draft.payerMode = "one";
    draft.paidByUserId = next;
  }

  onMount(() => {
    if (entry) return;
    amountEl?.focus();
    // The address did not name a book: the last entry's book, then the one the costs page showed last.
    if (!defaults.bookId) {
      const book = chooseEntryBook({
        lastUsed: loadLastBook(currentUserId),
        remembered: loadRememberedBook(currentUserId),
        books,
      });
      if (book && book.id !== draft.bookId) pickBook(book.id);
    }
    opened = JSON.stringify(draft);
  });

  /** A mistake that was pointed out goes away as soon as the person works on that field. */
  function clearErrors(fields: readonly string[]) {
    const rest = Object.entries(errors).filter(
      ([key]) => !fields.includes(key),
    );
    if (rest.length === Object.keys(errors).length) return;
    errors = Object.fromEntries(rest);
    if (rest.length === 0) formError = undefined;
  }
  const CORRECTED_BY: [read: () => unknown, fields: string[]][] = [
    [() => draft.bookId, ["bookId"]],
    [() => draft.title, ["title"]],
    [() => draft.amount, ["amountMinor", "shareAmounts", "payers"]],
    [() => draft.currency, ["currency", "amountMinor"]],
    [
      () => JSON.stringify(draft.exchange),
      ["exchangeRate", "convertedAmountMinor"],
    ],
    [() => draft.date, ["date"]],
    [() => draft.category, ["category"]],
    [
      () => `${draft.payerMode} ${draft.paidByUserId}`,
      ["paidByUserId", "paidByParticipantId", "payers"],
    ],
    [() => JSON.stringify(draft.payers), ["payers"]],
    [
      () =>
        JSON.stringify([
          draft.splitMode,
          draft.customSplitBy,
          draft.shares,
          draft.shareAmounts,
          draft.shareParts,
        ]),
      ["splitMode", "shares", "shareAmounts"],
    ],
    [
      () => `${draft.splitMode} ${draft.participants.join()}`,
      ["participantIds", "outsideParticipantIds"],
    ],
    [() => draft.payee, ["payee"]],
    [() => draft.deductible, ["deductible"]],
    [() => draft.assetId, ["assetId"]],
    [() => draft.roomId, ["roomId"]],
    [() => draft.defectId, ["defectId"]],
    [() => draft.serviceLogId, ["serviceLogId"]],
    [() => draft.tagIds.join(), ["tagIds"]],
    [() => draft.notes, ["notes"]],
    [() => draft.financeSuggestionId, ["financeSuggestionId"]],
  ];
  for (const [read, fields] of CORRECTED_BY) {
    $effect(() => {
      void read();
      untrack(() => clearErrors(fields));
    });
  }

  function pickCategory() {
    if (!draft.countsTouched) {
      draft.countsAsExpense = countsByDefault(draft.category);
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

  function pickCurrency(next: string) {
    const changed = next !== draft.currency;
    draft.currency = next;
    // Another currency starts with the rate the household used last for it; the household's own needs none.
    if (changed) {
      draft.exchange = exchangeForCurrency({
        currency: next,
        household: currency,
        rates,
        original: originalExchange,
      });
    }
  }

  /** The section is opened by its errors first (`invalid`), so the field that is wrong is on screen when it is looked for. */
  async function focusFirstError() {
    await tick();
    await tick();
    const invalid = formEl?.querySelector<HTMLElement>("[aria-invalid='true']");
    invalid?.scrollIntoView({ block: "center" });
    invalid?.focus();
  }

  /**
   * Books a new entry. A save that is sent again after no answer returns the entry the first one booked, as it was typed
   * then: what was changed since is saved on it.
   */
  async function create(body: CreateCostRequest): Promise<CostEntry> {
    const saved = await api.call(endpoints.costsCreate, {
      body: { ...body, idempotencyKey },
    });
    if (!unanswered) return saved;
    const { body: changes } = buildUpdateBody(
      { ...draft, financeSuggestionId: "" },
      saved,
      userIds,
      books,
      buildOptions,
    );
    if (!changes || Object.keys(changes).length === 0) return saved;
    return api.call(endpoints.costsUpdate, {
      params: { id: saved.id },
      body: changes,
    });
  }

  async function undo(saved: CostEntry) {
    try {
      await api.call(endpoints.costsDelete, { params: { id: saved.id } });
      toast.success(m.quick_undone_toast({ title: saved.title }));
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  }

  /** The new entry is booked: say so, offer to undo it or add another, and show it in the list. */
  async function finish(saved: CostEntry, withoutReceipt = false) {
    toast.success(
      m.quick_saved_toast({
        title: saved.title,
        amount: formatMoney(saved.amountMinor, saved.currency),
      }),
      {
        description: withoutReceipt ? m.quick_saved_no_receipt() : undefined,
        duration: 10_000,
        action: { label: m.common_undo(), onClick: () => void undo(saved) },
        cancel: {
          label: m.quick_another(),
          onClick: () =>
            void goto(
              resolve(`costs/new?book=${encodeURIComponent(saved.bookId)}`),
            ),
        },
      },
    );
    leaving = true;
    await goto(resolve(`costs${savedCostsQuery(saved, today)}`), {
      refreshAll: true,
    });
  }

  /** The entry is booked; a receipt that does not arrive leaves the choice to the person (`orphan`). */
  async function attach(saved: CostEntry, receipt: File): Promise<boolean> {
    progress = 0;
    try {
      await uploadAttachment(
        { file: receipt, ownerType: "cost", ownerId: saved.id },
        (fraction) => (progress = fraction),
      );
      return true;
    } catch (err) {
      orphan = { cost: saved, file: receipt, error: uploadErrorMessage(err) };
      return false;
    } finally {
      progress = null;
    }
  }

  async function retryReceipt() {
    if (!orphan || orphanBusy) return;
    orphanBusy = "retry";
    try {
      const { cost, file: receipt } = orphan;
      if (await attach(cost, receipt)) await finish(cost);
    } finally {
      orphanBusy = null;
    }
  }

  async function skipReceipt() {
    if (!orphan || orphanBusy) return;
    orphanBusy = "skip";
    try {
      await finish(orphan.cost, true);
    } finally {
      orphanBusy = null;
    }
  }

  async function undoOrphan() {
    if (!orphan || orphanBusy) return;
    orphanBusy = "undo";
    const { cost } = orphan;
    try {
      await api.call(endpoints.costsDelete, { params: { id: cost.id } });
      orphan = null;
      // the form is the person's again, unsaved
      leaving = false;
      toast.success(m.quick_undone_toast({ title: cost.title }));
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      orphanBusy = null;
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    formError = undefined;
    const update = entry
      ? buildUpdateBody(draft, entry, userIds, books, buildOptions)
      : null;
    const creation = entry
      ? null
      : buildCreateBody(draft, userIds, books, buildOptions);
    errors = (update ?? creation)?.errors ?? {};
    if (!update?.body && !creation?.body) {
      formError = m.form_check_fields();
      focusFirstError();
      return;
    }
    if (entry && update?.body && Object.keys(update.body).length === 0) {
      toast.info(m.cost_form_no_changes());
      leaving = true;
      await goto(resolve(`costs/${entry.id}`));
      return;
    }
    pending = true;
    const sentTie = draft.financeSuggestionId !== "";
    try {
      const saved =
        entry && update?.body
          ? await api.call(endpoints.costsUpdate, {
              params: { id: entry.id },
              body: update.body,
            })
          : await create(creation?.body as CreateCostRequest);
      if (!entry) {
        idempotencyKey = newIdempotencyKey();
        unanswered = false;
        leaving = true;
        rememberLastBook(currentUserId, saved.bookId);
        if (!file || (await attach(saved, file))) await finish(saved);
        return;
      }
      toast.success(m.cost_saved_toast({ title: saved.title }));
      leaving = true;
      await goto(resolve(`costs/${saved.id}`), {
        refreshAll: true,
      });
    } catch (err) {
      if (isKeyConflict(err)) {
        idempotencyKey = newIdempotencyKey();
        unanswered = false;
      } else if (!isApiError(err)) {
        unanswered = true;
      }
      errors = apiFieldErrors(err);
      const tie = tieFailure(err, sentTie);
      if (tie) {
        // The transaction was refused: let go of it, ask again, and say so under the list.
        errors.financeSuggestionId = tie;
        draft.financeSuggestionId = "";
        matchRefresh += 1;
        formError = m.form_check_fields();
      } else {
        formError = entry
          ? apiErrorMessage(
              err,
              fuelLogOfConflict(err)
                ? { conflict: m.cost_fuel_conflict() }
                : {},
            )
          : saveErrorMessage(err);
      }
      focusFirstError();
    } finally {
      pending = false;
    }
  }

  const cancelHref = $derived(
    entry ? resolve(`costs/${entry.id}`) : resolve("costs"),
  );
  const saveLabel = $derived(
    entry
      ? m.common_save()
      : amount.ok
        ? m.quick_save_amount({
            amount: formatMoney(amount.amountMinor, draft.currency),
          })
        : m.quick_save(),
  );
</script>

<LeaveGuard {dirty} />

{#snippet payment()}
  <Field
    id="cost-payer"
    label={m.cost_paid_by()}
    hint={showPayerHint ? m.cost_payer_missing_hint() : undefined}
    error={errors.paidByUserId ?? errors.paidByParticipantId}
  >
    {#snippet children({ describedby, invalid })}
      <OptionSelect
        id="cost-payer"
        value={payerValue}
        options={payerOptions}
        onchange={pickPayer}
        {invalid}
        {describedby}
      />
    {/snippet}
  </Field>
{/snippet}

{#snippet split()}
  {#if draft.payerMode === "several"}
    <PayersEditor
      id="cost-payers"
      bind:inputs={draft.payers}
      people={formPeople}
      amountMinor={amount.ok ? amount.amountMinor : undefined}
      currency={draft.currency}
      error={errors.payers}
    />
  {/if}
  <div class="flex min-w-0 flex-col gap-2">
    <SplitEditor
      id="cost-split"
      bind:mode={draft.splitMode}
      bind:shares={draft.shares}
      bind:participants={draft.participants}
      allowAmounts
      allowOwnership={!group || keepsOwnership}
      bind:splitBy={draft.customSplitBy}
      bind:amounts={draft.shareAmounts}
      bind:parts={draft.shareParts}
      bind:typedIn={draft.sharesTypedIn}
      people={formPeople}
      frozen={entry?.splitMode === "ownership"
        ? entryShareItems(entry)
        : undefined}
      amountMinor={amount.ok ? amount.amountMinor : undefined}
      currency={draft.currency}
      error={errors.shareAmounts ?? errors.shares}
      participantsError={errors.participantIds ?? errors.outsideParticipantIds}
      onmodechange={() => (draft.splitTouched = true)}
    />
    {#if entry && draft.splitMode === entry.splitMode && (draft.splitMode === "ownership" || draft.splitMode === "equal")}
      <p class="text-muted-foreground text-xs text-pretty">
        {m.cost_split_frozen_hint()}
      </p>
    {/if}
  </div>
{/snippet}

{#if orphan}
  <div
    class="border-destructive/40 bg-card flex flex-col gap-3 rounded-xl border p-4"
    role="alert"
  >
    <h2 class="text-destructive text-base font-semibold">
      {m.quick_orphan_title()}
    </h2>
    <p class="text-sm text-pretty">
      {m.quick_orphan_body({
        title: orphan.cost.title,
        amount: formatMoney(orphan.cost.amountMinor, orphan.cost.currency),
      })}
    </p>
    <p class="text-destructive text-sm text-pretty">{orphan.error}</p>
    <div class="flex flex-col gap-2">
      <Button size="lg" disabled={orphanBusy !== null} onclick={retryReceipt}>
        {#if orphanBusy === "retry"}
          <LoaderCircleIcon class="animate-spin" />{m.quick_receipt_sending()}
        {:else}
          {m.common_retry()}
        {/if}
      </Button>
      <Button
        size="lg"
        variant="outline"
        disabled={orphanBusy !== null}
        onclick={skipReceipt}
      >
        {m.quick_orphan_skip()}
      </Button>
      <Button
        size="lg"
        variant="ghost"
        class="text-destructive hover:text-destructive"
        disabled={orphanBusy !== null}
        onclick={undoOrphan}
      >
        {#if orphanBusy === "undo"}
          <LoaderCircleIcon class="animate-spin" />{m.common_deleting()}
        {:else}
          {m.quick_orphan_undo()}
        {/if}
      </Button>
    </div>
  </div>
{:else}
  <form
    bind:this={formEl}
    class="flex flex-col gap-6"
    onsubmit={submit}
    novalidate
  >
    <Card.Root>
      <Card.Content class="flex flex-col gap-5">
        <div class="flex min-w-0 flex-col gap-3">
          <AmountField
            id="cost-amount"
            bind:value={draft.amount}
            bind:ref={amountEl}
            currency={draft.currency}
            household={currency}
            disabled={owned}
            error={errors.amountMinor}
            currencyError={errors.currency}
            oncurrency={pickCurrency}
          />
          {#if owned}
            <p
              class="text-muted-foreground bg-muted/50 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-xs text-pretty"
            >
              <span class="min-w-0">{m.cost_fuel_owned_note()}</span>
              {#if ownerAssetId}
                <a
                  href={fuelLogHref(ownerAssetId)}
                  class="text-foreground focus-visible:ring-ring/50 rounded font-medium underline underline-offset-4 outline-none focus-visible:ring-[3px]"
                >
                  {m.cost_fuel_owned_link()}
                </a>
              {/if}
            </p>
          {/if}
          {#if exchange.applies}
            <ExchangeFields
              id="cost-exchange"
              bind:draft={draft.exchange}
              view={exchange}
              from={draft.currency}
              to={currency}
              amountMinor={amount.ok ? amount.amountMinor : undefined}
              {rates}
            />
          {/if}
        </div>

        <Field
          id="cost-title"
          label={m.cost_title()}
          optional
          hint={m.quick_title_hint()}
          error={errors.title}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="cost-title"
              class="h-10"
              maxlength={COST_TITLE_MAX}
              autocomplete="off"
              placeholder={m.cost_title_placeholder()}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
              bind:value={draft.title}
            />
          {/snippet}
        </Field>

        <div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <Field
            id="cost-category"
            label={m.cost_category()}
            error={errors.category}
          >
            {#snippet children({ describedby, invalid })}
              <CategorySelect
                id="cost-category"
                bind:value={draft.category}
                bookId={draft.bookId}
                taxRelevant={taxApplies}
                onchange={pickCategory}
                {invalid}
                {describedby}
              />
            {/snippet}
          </Field>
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

        {#if selectableBooks.length > 1 || shared}
          <div
            class={cn(
              "grid grid-cols-1 gap-5",
              selectableBooks.length > 1 && shared && "sm:grid-cols-2",
            )}
          >
            {#if selectableBooks.length > 1}
              <BookPicker
                id="cost-book"
                books={selectableBooks}
                bind:value={draft.bookId}
                error={errors.bookId}
                onchange={pickBook}
              />
            {/if}
            {#if shared}{@render payment()}{/if}
          </div>
        {/if}
        {#if bookNote}
          <p
            class="text-muted-foreground bg-muted/50 -mt-2 rounded-lg border px-3 py-2 text-xs text-pretty"
            aria-live="polite"
          >
            {bookNote}
          </p>
        {/if}
        {#if shared}{@render split()}{/if}

        <FormMore
          bind:open={moreOpen}
          filled={moreFilled}
          summary={moreSummary}
          invalid={moreInvalid}
        >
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

          {#if !shared}
            {@render payment()}
            {@render split()}
          {/if}

          {#if !entry}
            <div class="flex min-w-0 flex-col gap-2">
              <span class="text-sm leading-none font-medium">
                {m.quick_receipt_file()}
                <span class="text-muted-foreground font-normal">
                  ({m.common_optional()})
                </span>
              </span>
              <ReceiptPicker id="cost-receipt" bind:file disabled={pending} />
            </div>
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
            hint={m.common_markdown_hint()}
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

          <section
            class="flex flex-col gap-5"
            aria-labelledby="cost-more-links"
          >
            <h3 id="cost-more-links" class="text-sm font-semibold">
              {m.cost_form_links()}
            </h3>
            <div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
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
                hint={serviceLoading
                  ? m.common_loading()
                  : m.cost_service_entry_hint()}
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
            </div>
          </section>

          <section
            class="flex flex-col gap-5"
            aria-labelledby="cost-more-counting"
          >
            <h3 id="cost-more-counting" class="text-sm font-semibold">
              {m.cost_form_counting()}
            </h3>
            <SwitchField
              id="cost-refund"
              bind:checked={draft.refund}
              label={m.cost_kind_refund()}
              hint={m.cost_kind_refund_hint()}
              disabled={owned}
            />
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
        <Button
          type="submit"
          size="lg"
          class="min-w-0 flex-1"
          disabled={pending}
        >
          {#if progress !== null}
            <LoaderCircleIcon class="animate-spin" />{m.quick_receipt_uploading(
              { percent: Math.round(progress * 100) },
            )}
          {:else if pending}
            <LoaderCircleIcon class="animate-spin" />{m.common_saving()}
          {:else}
            <span class="truncate">{saveLabel}</span>
          {/if}
        </Button>
      </div>
    </div>
  </form>
{/if}
