<script lang="ts">
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { tick, untrack } from "svelte";
  import { MAX_ODOMETER_VALUE } from "#lib/api/schemas/vehicles.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import { closeRequest } from "#lib/components/app/form-close.ts";
  import SwitchField from "#lib/components/app/switch-field.svelte";
  import NoteChoices from "#lib/components/asset-notes/note-choices.svelte";
  import ServiceLogFields from "#lib/components/assets/service-log-fields.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import {
    addDays,
    addMonths,
    isoWeekStart,
    zonedTimeToInstant,
  } from "#lib/dates.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { householdCurrency } from "#lib/api/household-currency.ts";
  import { formatDateShort, formatNumber } from "#lib/format.ts";
  import { readMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { ServiceLogKind } from "#lib/api/enums.ts";
  import OdometerReadingField from "#lib/components/vehicles/odometer-reading-field.svelte";
  import type { Trigger } from "#lib/tasks/engine/types.ts";
  import {
    refusedMessage,
    refusedReading,
  } from "#lib/vehicles/odometer-error.ts";
  import { knownOdometerAsset } from "#lib/vehicles/odometer.ts";
  import { readingToSend } from "#lib/vehicles/odometer-input.ts";
  import { VehicleReading } from "#lib/vehicles/odometer-state.svelte.ts";
  import {
    completeTask,
    skipTask,
    snoozeTask,
    type CompleteOptions,
  } from "#lib/tasks/actions.ts";
  import { isSettledConflict } from "#lib/tasks/settled.ts";

  let {
    open = $bindable(false),
    mode,
    task,
    today,
    timeZone,
  }: {
    open?: boolean;
    mode: "complete" | "skip" | "snooze";
    task: {
      id: string;
      title: string;
      snoozedUntil?: string | null;
      assetId?: string | null;
      /** Open notes on the task's asset; they can be ticked off with the service log entry. */
      openNoteCount?: number;
      /** A task that counts a vehicle's odometer asks for the reading when it is completed: named here, else read from its trigger. */
      odometerAssetId?: string | null;
      trigger?: Trigger;
    };
    today: string;
    /** The household's zone; needed to backdate a completion. */
    timeZone?: string | undefined;
  } = $props();

  let contentEl = $state<HTMLElement | null>(null);
  let note = $state("");
  let date = $state("");
  let pending = $state(false);
  let error = $state<string | undefined>();
  let logWork = $state(false);
  let logKind = $state<string>("maintenance");
  let logTitle = $state("");
  let logDescription = $state("");
  let logContactId = $state<string | null>(null);
  let logCost = $state("");
  let logNoteIds = $state<string[]>([]);
  let logErrors = $state<Record<string, string>>({});
  let currency = $state("CHF");
  let odometer = $state("");
  let odometerError = $state<string | undefined>();
  const vehicle = new VehicleReading();
  let opened = $state("");
  let asking = $state(false);
  let keepButton = $state<HTMLButtonElement | null>(null);
  let cancelButton = $state<HTMLButtonElement | null>(null);
  let focusBefore: Element | null = null;

  function snapshot() {
    return JSON.stringify([
      note,
      date,
      odometer,
      logWork,
      logKind,
      logTitle,
      logDescription,
      logContactId,
      logCost,
      logNoteIds,
    ]);
  }
  /** Something was typed or chosen that is not sent yet: closing asks first. */
  const dirty = $derived(open && snapshot() !== opened);

  /** The vehicle whose odometer the task counts, if it does. */
  const odometerAssetId = $derived(knownOdometerAsset(task) ?? null);

  const tomorrow = $derived(addDays(today, 1));
  const presets = $derived([
    { label: m.snooze_tomorrow(), date: tomorrow },
    { label: m.snooze_three_days(), date: addDays(today, 3) },
    { label: m.snooze_next_week(), date: addDays(isoWeekStart(today), 7) },
    { label: m.snooze_next_month(), date: addMonths(today, 1) },
  ]);

  $effect(() => {
    if (!open) return;
    note = "";
    date = mode === "snooze" ? addDays(today, 3) : today;
    error = undefined;
    logWork = false;
    logKind = "maintenance";
    logTitle = task.title;
    logDescription = "";
    logContactId = null;
    logCost = "";
    logNoteIds = [];
    logErrors = {};
    odometer = "";
    odometerError = undefined;
    asking = false;
    opened = untrack(snapshot);
  });

  $effect(() => {
    if (asking) keepButton?.focus();
  });

  /** A way to close the dialog other than the action: asks first, or goes back to the form. */
  function requestClose(): void {
    const action = closeRequest({ pending, dirty, asking });
    if (action === "close") open = false;
    else if (action === "keep") void keepEditing();
    else if (action === "ask") {
      focusBefore = document.activeElement;
      asking = true;
    }
  }

  async function keepEditing() {
    asking = false;
    await tick();
    const back = focusBefore instanceof HTMLElement && focusBefore.isConnected;
    (back ? (focusBefore as HTMLElement) : cancelButton)?.focus();
  }

  function discard() {
    asking = false;
    open = false;
  }

  $effect(() => {
    const assetId = odometerAssetId;
    if (!open || mode !== "complete" || !assetId) return;
    return vehicle.load(assetId);
  });

  $effect(() => {
    if (!open || !logWork) return;
    householdCurrency().then(
      (value) => (currency = value),
      (err) => (error = apiErrorMessage(err)),
    );
  });

  const title = $derived(
    mode === "complete"
      ? m.task_complete_dialog_title()
      : mode === "skip"
        ? m.task_skip_dialog_title()
        : m.task_snooze_dialog_title(),
  );
  const description = $derived(
    mode === "complete"
      ? m.task_complete_dialog_description({ title: task.title })
      : mode === "skip"
        ? m.task_skip_dialog_description({ title: task.title })
        : m.task_snooze_dialog_description({ title: task.title }),
  );
  const submitLabel = $derived(
    mode === "complete"
      ? m.task_complete()
      : mode === "skip"
        ? m.task_skip()
        : m.task_snooze_submit(),
  );

  /** On touch screens an autofocused field would raise the keyboard (or the date picker) over the form. */
  function onOpenAutoFocus(event: Event) {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    event.preventDefault();
    contentEl?.focus();
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    asking = false;
    if (mode === "snooze" && (!date || date <= today)) {
      error = m.task_snooze_future();
      return;
    }
    if (mode === "complete" && date > today) {
      error = m.task_complete_future();
      return;
    }
    let counterValue: number | undefined;
    if (mode === "complete" && odometerAssetId) {
      const reading = readingToSend(
        odometer,
        vehicle.known,
        MAX_ODOMETER_VALUE,
      );
      if (!reading.ok) {
        odometerError = m.task_odometer_invalid({
          max: formatNumber(MAX_ODOMETER_VALUE),
        });
        error = m.form_check_fields();
        return;
      }
      odometerError = undefined;
      if (reading.value !== null) counterValue = reading.value;
    }
    let serviceLog: CompleteOptions["serviceLog"];
    if (mode === "complete" && logWork && task.assetId) {
      logErrors = {};
      const cost = readMoney(logCost, currency);
      if (!logTitle.trim()) logErrors.title = m.field_required();
      if (cost === undefined) logErrors.costMinor = m.field_number();
      if (Object.keys(logErrors).length > 0) {
        error = m.form_check_fields();
        return;
      }
      serviceLog = {
        kind: logKind as ServiceLogKind,
        title: logTitle.trim(),
        ...(logDescription.trim() ? { descriptionMd: logDescription } : {}),
        ...(logContactId ? { contactId: logContactId } : {}),
        ...(cost ? { costMinor: cost } : {}),
        ...(logNoteIds.length > 0 ? { resolvedNoteIds: [...logNoteIds] } : {}),
      };
    }
    pending = true;
    error = undefined;
    try {
      if (mode === "complete") {
        const backdated = date && date < today && timeZone;
        await completeTask(task, {
          note: note.trim() || null,
          ...(serviceLog ? { serviceLog } : {}),
          ...(counterValue === undefined ? {} : { counterValue }),
          ...(backdated
            ? {
                completedAt: new Date(
                  zonedTimeToInstant(date, "12:00", timeZone),
                ).toISOString(),
              }
            : {}),
        });
      } else if (mode === "skip") {
        await skipTask(task, note.trim() || null);
      } else {
        await snoozeTask(task, date, task.snoozedUntil ?? null);
      }
      open = false;
    } catch (err) {
      const refused = refusedReading(err, "counterValue");
      if (refused) {
        odometerError = refusedMessage(refused, vehicle.unit);
        error = m.form_check_fields();
      } else {
        error = isSettledConflict(err)
          ? m.task_already_settled()
          : apiErrorMessage(err);
      }
    } finally {
      pending = false;
    }
  }
</script>

<Dialog.Root
  bind:open={
    () => open,
    (value) => {
      if (value) open = true;
      else requestClose();
    }
  }
  closeOnBack={!pending}
  holdBack={() => {
    if (closeRequest({ pending, dirty, asking }) === "close") return false;
    requestClose();
    return true;
  }}
>
  <Dialog.Content
    bind:ref={contentEl}
    tabindex={-1}
    class="max-h-[calc(100svh-2rem)] grid-cols-[minmax(0,1fr)] gap-0 overflow-y-auto p-0! wrap-anywhere outline-none"
    {onOpenAutoFocus}
  >
    <Dialog.Header class="px-6 pt-6 pb-4">
      <Dialog.Title>{title}</Dialog.Title>
      <Dialog.Description>{description}</Dialog.Description>
    </Dialog.Header>
    <form class="flex flex-col" onsubmit={submit}>
      <div class="flex flex-col gap-5 px-6 pb-6">
        {#if mode === "snooze"}
          <div class="flex flex-col gap-2">
            <span class="text-sm font-medium" id="snooze-presets">
              {m.task_snooze_quick()}
            </span>
            <div
              class="flex flex-wrap gap-2"
              role="group"
              aria-labelledby="snooze-presets"
            >
              {#each presets as preset (preset.label)}
                <Button
                  type="button"
                  size="lg"
                  variant={date === preset.date ? "default" : "outline"}
                  aria-pressed={date === preset.date}
                  onclick={() => (date = preset.date)}
                >
                  {preset.label}
                </Button>
              {/each}
            </div>
          </div>
          <div class="flex flex-col gap-2">
            <Label for="action-date">{m.task_snooze_until()}</Label>
            <Input
              id="action-date"
              type="date"
              required
              min={tomorrow}
              bind:value={date}
              class="h-10"
            />
            {#if date && date >= tomorrow}
              <p class="text-muted-foreground text-xs">
                {formatDateShort(date, { today })}
              </p>
            {/if}
          </div>
        {:else}
          {#if mode === "complete"}
            <div class="flex flex-col gap-2">
              <Label for="action-date">{m.task_complete_date()}</Label>
              <Input
                id="action-date"
                type="date"
                required
                max={today}
                bind:value={date}
                class="h-10"
              />
            </div>
          {/if}
          {#if mode === "complete" && odometerAssetId}
            <OdometerReadingField
              id="action-odometer"
              vehicle={vehicle.state}
              bind:value={odometer}
              error={odometerError}
            />
          {/if}
          <div class="flex flex-col gap-2">
            <Label for="action-note">
              {m.task_note()}
              <span class="text-muted-foreground font-normal">
                ({m.common_optional()})
              </span>
            </Label>
            <Textarea
              id="action-note"
              rows={3}
              maxlength={2000}
              bind:value={note}
            />
          </div>
          {#if mode === "complete" && task.assetId}
            <div class="flex flex-col gap-4 rounded-lg border p-3">
              <SwitchField
                id="action-log"
                bind:checked={logWork}
                label={m.task_service_log_toggle()}
                hint={(task.openNoteCount ?? 0) > 0
                  ? `${m.task_service_log_hint()} ${m.task_service_log_notes_hint({ count: task.openNoteCount ?? 0 })}`
                  : m.task_service_log_hint()}
              />
              {#if logWork}
                <ServiceLogFields
                  idPrefix="action-log"
                  bind:kind={logKind}
                  bind:title={logTitle}
                  bind:description={logDescription}
                  bind:contactId={logContactId}
                  bind:cost={logCost}
                  {currency}
                  errors={logErrors}
                />
                {#if task.assetId && (task.openNoteCount ?? 0) > 0}
                  <NoteChoices
                    assetId={task.assetId}
                    bind:selected={logNoteIds}
                    idPrefix="action-notes"
                  />
                {/if}
              {/if}
            </div>
          {/if}
        {/if}
      </div>
      <div
        class="bg-background sticky bottom-0 flex flex-col gap-3 border-t px-6 py-4"
      >
        {#if asking}
          <p role="alert" class="text-sm font-medium">
            {m.form_discard_title()}
          </p>
          <Dialog.Footer class="flex-row gap-2">
            <Button
              bind:ref={keepButton}
              type="button"
              variant="outline"
              size="lg"
              class="max-sm:flex-1"
              onclick={keepEditing}
            >
              {m.form_discard_keep()}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="lg"
              class="max-sm:flex-1"
              onclick={discard}
            >
              {m.form_discard_confirm()}
            </Button>
          </Dialog.Footer>
        {:else}
          <FormAlert message={error} />
          <Dialog.Footer class="flex-row gap-2">
            <Button
              bind:ref={cancelButton}
              type="button"
              variant="outline"
              size="lg"
              class="max-sm:flex-1"
              disabled={pending}
              onclick={requestClose}
            >
              {m.common_cancel()}
            </Button>
            <Button
              type="submit"
              size="lg"
              class="max-sm:flex-1"
              disabled={pending}
            >
              {#if pending}
                <LoaderCircleIcon class="animate-spin" />
              {/if}
              {submitLabel}
            </Button>
          </Dialog.Footer>
        {/if}
      </div>
    </form>
  </Dialog.Content>
</Dialog.Root>
