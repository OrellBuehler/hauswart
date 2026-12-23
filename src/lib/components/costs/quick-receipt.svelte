<script lang="ts">
  import BatteryChargingIcon from "@lucide/svelte/icons/battery-charging";
  import CarIcon from "@lucide/svelte/icons/car";
  import FuelIcon from "@lucide/svelte/icons/fuel";
  import InfoIcon from "@lucide/svelte/icons/info";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import ReceiptTextIcon from "@lucide/svelte/icons/receipt-text";
  import { tick, untrack } from "svelte";
  import { goto, refreshAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { AI_TASK_NOTE_MAX, type AiTask } from "#lib/api/schemas/ai-tasks.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { CostBook } from "#lib/api/schemas/cost-books.ts";
  import { uploadErrorMessage } from "#lib/attachments/errors.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import LeaveGuard from "#lib/components/app/leave-guard.svelte";
  import SwitchField from "#lib/components/app/switch-field.svelte";
  import Field from "#lib/components/tasks/field.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import OdometerReadingField from "#lib/components/vehicles/odometer-reading-field.svelte";
  import { bookIconFor, memberBooks } from "#lib/costs/books.ts";
  import {
    FUEL_RECEIPT_MORE_FIELDS,
    fuelReceiptMoreFilled,
    hasMoreError,
  } from "#lib/costs/more.ts";
  import {
    buildReceiptTaskBody,
    isKeyConflict,
    newReceiptDraft,
    quickErrorMessage,
    receiptKeyFor,
    receiptTaskErrors,
    type ReceiptDraft,
    type ReceiptKey,
    type ReceiptKind,
  } from "#lib/costs/quick.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { isApiError } from "#lib/api/errors.ts";
  import { hasBattery } from "#lib/garage/parts.ts";
  import { newIdempotencyKey } from "#lib/idempotency.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import { fuelLogHref } from "#lib/vehicles/links.ts";
  import { VehicleReading } from "#lib/vehicles/odometer-state.svelte.ts";
  import ChoiceChips from "./choice-chips.svelte";
  import GroupBooksNote from "./group-books-note.svelte";
  import ReceiptPicker from "./receipt-picker.svelte";

  let {
    books,
    assets,
    today,
    requestedKind = "receipt",
    fromCarId = null,
    active = true,
  }: {
    /** Every cost book, archived ones included (only open ones are offered). */
    books: CostBook[];
    /** The devices and vehicles that are not archived. */
    assets: Asset[];
    /** The household's calendar date: a fuel receipt is of this day unless the person says otherwise. */
    today: string;
    /** The kind the address asks for (`?kind=fuel`). */
    requestedKind?: ReceiptKind;
    /** The car whose page the form was opened from: it is chosen, and the form leads back to its fuel log. */
    fromCarId?: string | null;
    /** The form is on screen: the page keeps it mounted next to the expense form, which must not load a car for it. */
    active?: boolean;
  } = $props();

  /** The choice that leaves the book to whoever reads the receipt. */
  const OPEN = "__open__";
  /** Chips up to this many books or cars, a select beyond. */
  const CHIPS_MAX = 5;

  const cars = $derived(assets.filter((asset) => asset.kind === "vehicle"));

  const initial = untrack(() =>
    newReceiptDraft({
      today,
      cars,
      kind: requestedKind,
      carId: fromCarId,
    }),
  );
  let draft = $state<ReceiptDraft>({ ...initial });
  /** The form as it opened; the kind of receipt is a choice, not something typed. */
  const opened = JSON.stringify({ ...initial, kind: undefined });
  let bookChoice = $state<string>(OPEN);
  let file = $state<File | null>(null);
  /** Set once the receipt is sent: the form then navigates by itself and must not ask about what it just sent. */
  let leaving = $state(false);
  const dirty = $derived(
    !leaving &&
      (file !== null ||
        bookChoice !== OPEN ||
        JSON.stringify({ ...draft, kind: undefined }) !== opened),
  );
  /**
   * Names this receipt's upload. The same receipt sent again (a request that got no answer) returns the task the first one
   * queued; another one takes a new key (`receiptKeyFor`), as does the next receipt after this one is queued and the
   * answer that the key stands for another receipt.
   */
  let upload: ReceiptKey = { key: newIdempotencyKey(), sent: null };
  let errors = $state<Record<string, string>>({});
  let formError = $state<string | undefined>();
  /** The upload got no answer: nothing is known about the task, and the receipt list is where to look. */
  let noAnswer = $state(false);
  let busy = $state(false);
  let moreOpen = $state(false);

  const fuel = $derived(draft.kind === "fuel_receipt");
  const car = $derived(cars.find((c) => c.id === draft.vehicleId));
  const carId = $derived(car?.id);
  /**
   * The unit, the newest reading and the kind of fuel of the chosen car, read before the fuel receipt is picked too: the
   * choice says "Ladebeleg" for an electric one.
   */
  const reading = new VehicleReading();
  $effect(() => {
    if (!active || !carId) return;
    const id = carId;
    return untrack(() => reading.load(id));
  });
  const electric = $derived(
    reading.state.phase === "ready" && hasBattery(reading.state.fuelType),
  );
  const unit = $derived(
    reading.state.phase === "ready"
      ? reading.state.unit
      : (car?.vehicle?.odometer?.unit ?? "km"),
  );

  /** A mistake that was pointed out goes away as soon as the person works on that field. */
  function clearError(...fields: string[]) {
    const found = fields.filter((field) => field in errors);
    if (found.length === 0) return;
    const rest = { ...errors };
    for (const field of found) delete rest[field];
    errors = rest;
    if (Object.keys(rest).length === 0) formError = undefined;
  }
  $effect(() => {
    void file;
    untrack(() => clearError("file"));
  });
  $effect(() => {
    void draft.note;
    untrack(() => clearError("note"));
  });
  $effect(() => {
    void bookChoice;
    untrack(() => clearError("bookId"));
  });
  $effect(() => {
    void draft.assetId;
    void draft.vehicleId;
    untrack(() => clearError("assetId"));
  });
  // A reading is refused against the car and the date, so changing either takes the words away too.
  $effect(() => {
    void draft.odometer;
    void draft.vehicleId;
    void draft.fuelDate;
    untrack(() => clearError("odometer"));
  });
  $effect(() => {
    void draft.fuelDate;
    untrack(() => clearError("fuelDate"));
  });
  $effect(() => {
    void draft.kind;
    untrack(() => {
      errors = {};
      formError = undefined;
    });
  });

  const kindOptions = $derived([
    {
      value: "receipt",
      label: m.quick_receipt_kind_receipt(),
      icon: ReceiptTextIcon,
    },
    {
      value: "fuel_receipt",
      label: electric ? m.fuel_receipt_kind_charge() : m.fuel_receipt_kind(),
      icon: electric ? BatteryChargingIcon : FuelIcon,
    },
  ]);
  const open = $derived(memberBooks(books));
  const bookOptions = $derived([
    { value: OPEN, label: m.quick_receipt_book_open() },
    ...open.map((b) => ({
      value: b.id,
      label: b.name,
      icon: bookIconFor(b.icon),
    })),
  ]);
  const carOptions = $derived(
    cars.map((c) => ({ value: c.id, label: c.name, icon: CarIcon })),
  );
  const assetOptions = $derived([
    { value: "", label: m.cost_no_asset() },
    ...assets.map((a) => ({
      value: a.id,
      label: a.roomName ? `${a.name} (${a.roomName})` : a.name,
    })),
  ]);
  const moreFilled = $derived(
    fuelReceiptMoreFilled({
      bookId: bookChoice === OPEN ? "" : bookChoice,
      note: draft.note,
    }),
  );
  let formEl = $state<HTMLFormElement | null>(null);

  /** The section opens by its errors, so the field that is wrong is on screen when it is looked for. */
  async function focusFirstError() {
    await tick();
    await tick();
    // The photo's error is a line under its buttons, which it describes; the camera button is hidden without touch.
    const invalid = [
      ...(formEl?.querySelectorAll<HTMLElement>(
        "[aria-invalid='true'], [aria-describedby~='queue-receipt-error']",
      ) ?? []),
    ].find((element) => element.offsetParent !== null);
    invalid?.scrollIntoView({ block: "center" });
    (invalid?.matches("input, button, select, textarea")
      ? invalid
      : invalid?.querySelector<HTMLElement>("button")
    )?.focus();
  }

  async function undo(id: string) {
    try {
      await api.call(endpoints.aiTasksDelete, { params: { id } });
      toast.success(m.quick_receipt_undone_toast());
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  }

  /**
   * The receipt is in the queue: say so and offer to take it back. Opened from a car's page, the person is returned to its
   * fuel log (the form's entry in the history is replaced, so Back does not lead into an empty form); else to the queue.
   */
  async function finish(task: AiTask, charge: boolean) {
    const isFuel = task.kind === "fuel_receipt";
    const text = !isFuel
      ? m.quick_receipt_sent_toast()
      : charge
        ? m.fuel_receipt_sent_toast_charge()
        : m.fuel_receipt_sent_toast();
    toast.success(text, {
      duration: 10_000,
      action: { label: m.common_undo(), onClick: () => void undo(task.id) },
      // Two buttons leave little room on a phone: the queue is named by its title only.
      cancel: fromCarId
        ? {
            label: m.receipts_title(),
            onClick: () => void goto(resolve("costs/receipts")),
          }
        : {
            label: m.quick_receipt_another(),
            onClick: () =>
              void goto(
                isFuel
                  ? resolve("costs/quick?mode=receipt&kind=fuel")
                  : resolve("costs/quick?mode=receipt"),
              ),
          },
    });
    if (fromCarId) {
      await goto(fuelLogHref(fromCarId), { replace: true, refreshAll: true });
    } else {
      await goto(resolve("costs/receipts"), { refreshAll: true });
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    formError = undefined;
    noAnswer = false;
    const built = buildReceiptTaskBody(
      { ...draft, bookId: bookChoice === OPEN ? "" : bookChoice },
      file,
      { today },
    );
    errors = built.errors;
    if (!built.body) {
      formError = m.form_check_fields();
      void focusFirstError();
      return;
    }
    upload = receiptKeyFor(upload, built.body);
    const charge = electric;
    busy = true;
    try {
      let task: AiTask;
      try {
        task = await api.call(endpoints.aiTasksCreate, {
          body: { ...built.body, idempotencyKey: upload.key },
        });
      } catch (err) {
        errors = receiptTaskErrors(err, { kind: draft.kind, unit });
        noAnswer = !isApiError(err) && err instanceof TypeError;
        formError =
          Object.keys(errors).length > 0
            ? m.form_check_fields()
            : isApiError(err) && !isKeyConflict(err)
              ? uploadErrorMessage(err)
              : quickErrorMessage(err, "receipt");
        // Only a key that stands for another receipt is spent; for every other failure the same key is right for the retry.
        if (isKeyConflict(err)) {
          upload = { key: newIdempotencyKey(), sent: null };
        }
        void focusFirstError();
        return;
      }
      upload = { key: newIdempotencyKey(), sent: null };
      leaving = true;
      await finish(task, charge);
    } finally {
      busy = false;
    }
  }
</script>

<LeaveGuard {dirty} />

{#snippet bookField()}
  {#if open.length > 1}
    <div class="flex min-w-0 flex-col gap-2">
      <span class="text-sm leading-none font-medium">
        {m.cost_book()}
        <span class="text-muted-foreground font-normal">
          ({m.common_optional()})
        </span>
      </span>
      {#if open.length <= CHIPS_MAX}
        <ChoiceChips
          options={bookOptions}
          label={m.cost_book()}
          bind:value={bookChoice}
          disabled={busy}
          invalid={Boolean(errors.bookId)}
          describedby={errors.bookId ? "queue-book-error" : undefined}
        />
      {:else}
        <OptionSelect
          id="queue-book"
          bind:value={bookChoice}
          options={bookOptions}
          disabled={busy}
          invalid={Boolean(errors.bookId)}
          describedby={errors.bookId ? "queue-book-error" : undefined}
        />
      {/if}
      <p class="text-muted-foreground text-xs text-pretty">
        {m.quick_receipt_book_hint()}
      </p>
      {#if errors.bookId}
        <p id="queue-book-error" class="text-destructive text-xs text-pretty">
          {errors.bookId}
        </p>
      {/if}
    </div>
  {/if}
  <GroupBooksNote {books} form={!fuel} />
{/snippet}

{#snippet noteField()}
  <Field
    id="queue-note"
    label={m.quick_receipt_note()}
    optional
    hint={m.quick_receipt_note_hint()}
    error={errors.note}
  >
    {#snippet children({ describedby, invalid })}
      <Textarea
        id="queue-note"
        rows={3}
        maxlength={AI_TASK_NOTE_MAX}
        disabled={busy}
        aria-invalid={invalid || undefined}
        aria-describedby={describedby}
        bind:value={draft.note}
      />
    {/snippet}
  </Field>
{/snippet}

<form
  bind:this={formEl}
  class="flex flex-col gap-6"
  onsubmit={submit}
  novalidate
>
  {#if cars.length > 0}
    <ChoiceChips
      options={kindOptions}
      label={m.quick_receipt_kind_label()}
      value={draft.kind}
      disabled={busy}
      onchange={(next) => (draft.kind = next as ReceiptKind)}
    />
  {/if}

  <p
    class="bg-muted/50 text-muted-foreground flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm text-pretty"
  >
    <InfoIcon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span class="min-w-0">{m.quick_receipt_explainer()}</span>
  </p>

  <div class="flex min-w-0 flex-col gap-2">
    <span class="text-sm leading-none font-medium">
      {m.quick_receipt_file()}
    </span>
    <ReceiptPicker
      id="queue-receipt"
      bind:file
      disabled={busy}
      error={errors.file}
      warnLargePdf
    />
  </div>

  {#if fuel}
    <div class="flex min-w-0 flex-col gap-2">
      <span class="text-sm leading-none font-medium">
        {m.asset_kind_vehicle()}
      </span>
      {#if cars.length <= CHIPS_MAX}
        <ChoiceChips
          options={carOptions}
          label={m.asset_kind_vehicle()}
          bind:value={draft.vehicleId}
          disabled={busy}
          invalid={Boolean(errors.assetId)}
          describedby={errors.assetId ? "queue-vehicle-error" : undefined}
        />
      {:else}
        <OptionSelect
          id="queue-vehicle"
          bind:value={draft.vehicleId}
          options={carOptions}
          placeholder={m.fuel_receipt_vehicle_required()}
          disabled={busy}
          invalid={Boolean(errors.assetId)}
          describedby={errors.assetId ? "queue-vehicle-error" : undefined}
        />
      {/if}
      {#if errors.assetId}
        <p
          id="queue-vehicle-error"
          class="text-destructive text-xs text-pretty"
        >
          {errors.assetId}
        </p>
      {/if}
    </div>

    <OdometerReadingField
      id="queue-odometer"
      bind:value={draft.odometer}
      vehicle={reading.state}
      label={m.vehicle_odometer_value({ unit })}
      hint={car ? undefined : m.fuel_receipt_vehicle_first()}
      error={errors.odometer}
      optional={false}
      prefill={false}
      enterkeyhint="done"
      disabled={busy}
      inputClass="h-12 text-lg md:h-10 md:text-sm"
    />

    <SwitchField
      id="queue-full-tank"
      bind:checked={draft.fullTank}
      label={electric ? m.fuel_receipt_full_charge() : m.fuel_full_tank()}
      hint={electric
        ? m.fuel_receipt_full_charge_hint()
        : m.fuel_full_tank_hint()}
      disabled={busy}
    />

    <Field id="queue-fuel-date" label={m.fuel_date()} error={errors.fuelDate}>
      {#snippet children({ describedby, invalid })}
        <Input
          id="queue-fuel-date"
          class="h-11"
          type="date"
          max={today}
          disabled={busy}
          aria-invalid={invalid || undefined}
          aria-describedby={describedby}
          bind:value={draft.fuelDate}
        />
      {/snippet}
    </Field>

    <FormMore
      bind:open={moreOpen}
      filled={moreFilled}
      invalid={hasMoreError(errors, FUEL_RECEIPT_MORE_FIELDS)}
    >
      {@render bookField()}
      {@render noteField()}
    </FormMore>
  {:else}
    {@render noteField()}
    {@render bookField()}

    <div class="flex min-w-0 flex-col gap-2">
      <Label for="queue-asset">
        {m.cost_asset()}
        <span class="text-muted-foreground font-normal">
          ({m.common_optional()})
        </span>
      </Label>
      <OptionSelect
        id="queue-asset"
        bind:value={draft.assetId}
        options={assetOptions}
        disabled={busy}
        invalid={Boolean(errors.assetId)}
        describedby={errors.assetId ? "queue-asset-error" : undefined}
      />
      {#if errors.assetId}
        <p id="queue-asset-error" class="text-destructive text-xs text-pretty">
          {errors.assetId}
        </p>
      {/if}
    </div>
  {/if}

  <div
    class={cn(
      "bg-background/90 sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur",
      "md:mx-0 md:rounded-xl md:border md:pb-3",
    )}
  >
    <FormAlert message={formError} />
    {#if noAnswer}
      <a
        href={resolve("costs/receipts?status=pending")}
        class="text-foreground focus-visible:ring-ring/50 inline-flex min-h-10 w-fit items-center rounded text-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-[3px]"
      >
        {m.quick_receipt_check_list()}
      </a>
    {/if}
    <div class="flex gap-2">
      <Button
        href={fromCarId ? fuelLogHref(fromCarId) : resolve("costs")}
        variant="outline"
        size="lg"
        class={cn(
          "h-12 shrink-0 pointer-coarse:h-12",
          busy && "pointer-events-none opacity-50",
        )}
      >
        {m.common_cancel()}
      </Button>
      <Button
        type="submit"
        size="lg"
        class="h-12 min-w-0 flex-1 text-base pointer-coarse:h-12"
        disabled={busy}
      >
        {#if busy}
          <LoaderCircleIcon class="animate-spin" />{m.quick_receipt_sending()}
        {:else}
          {m.quick_receipt_submit()}
        {/if}
      </Button>
    </div>
  </div>
</form>
