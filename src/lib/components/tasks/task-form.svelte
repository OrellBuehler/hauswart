<script lang="ts">
  import InfoIcon from "@lucide/svelte/icons/info";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import { onMount, tick, untrack } from "svelte";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import {
    FINANCE_BILL_TASK_SOURCE,
    NOTIFY_MODES,
    TASK_CATEGORIES,
    TASK_PRIORITIES,
    type AssignMode,
    type NotifyMode,
    type RotationStrategy,
    type TaskCategory,
    type TaskPriority,
  } from "#lib/api/enums.ts";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Asset } from "#lib/api/schemas/assets.ts";
  import type { Room } from "#lib/api/schemas/rooms.ts";
  import {
    TASK_TITLE_MAX,
    createTaskRequestSchema,
    updateTaskRequestSchema,
    type CreateTaskRequest,
    type TaskDetail,
    type UpdateTaskRequest,
  } from "#lib/api/schemas/tasks.ts";
  import type { DirectoryUser } from "#lib/api/schemas/users.ts";
  import FormAlert from "#lib/components/app/form-alert.svelte";
  import FormMore from "#lib/components/app/form-more.svelte";
  import LeaveGuard from "#lib/components/app/leave-guard.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { priceText, readPrice } from "#lib/costs/forecast-values.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { taskHref } from "#lib/links.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { assigneeIdsOf } from "#lib/tasks/assignees.ts";
  import type { PreparationDraft } from "#lib/tasks/draft.ts";
  import {
    taskMoreFilled,
    taskMoreInvalid,
    taskMoreSummary,
    triggerHasMore,
  } from "#lib/tasks/form-more.ts";
  import {
    apiFieldErrors,
    errorsUnder,
    issuesToErrors,
  } from "#lib/tasks/field-errors.ts";
  import {
    categoryLabels,
    notifyModeLabels,
    priorityLabels,
  } from "#lib/tasks/labels.ts";
  import AssignmentEditor from "./assignment-editor.svelte";
  import Field from "./field.svelte";
  import NumberField from "./number-field.svelte";
  import OptionSelect from "./option-select.svelte";
  import PreparationEditor from "./preparation-editor.svelte";
  import Segmented from "./segmented.svelte";
  import TriggerBuilder from "./trigger-builder/trigger-builder.svelte";
  import {
    defaultTrigger,
    draftOf,
    type TriggerDraft,
  } from "./trigger-builder/types";
  import TriggerPreview from "./trigger-preview.svelte";

  let {
    task,
    people,
    rooms,
    assets,
    today,
    dueSoonDefault,
    currency,
    defaults = {},
  }: {
    task?: TaskDetail | undefined;
    people: DirectoryUser[];
    rooms: Room[];
    assets: Asset[];
    today: string;
    dueSoonDefault: number;
    /** The household's. */
    currency: string;
    defaults?: {
      assetId?: string | undefined;
      roomId?: string | undefined;
      title?: string | undefined;
      description?: string | undefined;
    };
  } = $props();

  const init = untrack(() => ({
    title: task?.title ?? defaults.title ?? "",
    description: task?.descriptionMd ?? defaults.description ?? "",
    category: (task?.category ?? "maintenance") as TaskCategory,
    priority: (task?.priority ?? "normal") as TaskPriority,
    effort: task?.effortMinutes ?? undefined,
    costCurrency: task?.expectedCostCurrency ?? currency,
    expectedCost: priceText(
      task?.expectedCostMinor,
      task?.expectedCostCurrency ?? currency,
    ),
    assetId: task?.assetId ?? defaults.assetId ?? "",
    roomId: task?.roomId ?? defaults.roomId ?? "",
    trigger: task ? draftOf(task.trigger) : defaultTrigger("interval", today),
    assignMode: (task?.assignMode ?? "none") as AssignMode,
    assigneeUserIds: task ? assigneeIdsOf(task) : ([] as string[]),
    rotationOrder: task ? [...task.rotationOrder] : ([] as string[]),
    rotationStrategy: (task?.rotationStrategy ??
      "alternate") as RotationStrategy,
    notifyMode: (task?.notifyMode ?? "assignee") as NotifyMode,
    graceDays: task?.graceDays ?? 0,
    dueSoonDays: task?.dueSoonDays ?? undefined,
    preparations: (task?.preparations ?? []).map((p): PreparationDraft => ({
      key: p.id,
      id: p.id,
      title: p.title,
      kind: p.kind,
      leadDays: p.leadDays ?? undefined,
    })),
  }));

  let title = $state(init.title);
  let description = $state(init.description);
  let category = $state<TaskCategory>(init.category);
  let priority = $state<TaskPriority>(init.priority);
  let effort = $state<number | undefined>(init.effort);
  let expectedCost = $state(init.expectedCost);
  let assetId = $state(init.assetId);
  let roomId = $state(init.roomId);
  let trigger = $state<TriggerDraft>(init.trigger);
  let assignMode = $state<AssignMode>(init.assignMode);
  let assigneeUserIds = $state<string[]>(init.assigneeUserIds);
  let rotationOrder = $state<string[]>(init.rotationOrder);
  let rotationStrategy = $state<RotationStrategy>(init.rotationStrategy);
  let notifyMode = $state<NotifyMode>(init.notifyMode);
  let graceDays = $state<number | undefined>(init.graceDays);
  let dueSoonDays = $state<number | undefined>(init.dueSoonDays);
  let preparations = $state<PreparationDraft[]>(init.preparations);

  let errors = $state<Record<string, string>>({});
  let formError = $state<string | undefined>();
  let pending = $state(false);
  let formEl = $state<HTMLFormElement | null>(null);

  const triggerErrors = $derived(errorsUnder(errors, "trigger"));

  let moreOpen = $state(false);
  const moreInput = $derived({
    description,
    category,
    priority,
    effort,
    expectedCost,
    roomId,
    notifyMode,
    graceDays,
    dueSoonDays,
    preparations: preparations.length,
    assignMode,
    trigger,
  });
  const moreFilled = $derived(taskMoreFilled(moreInput, today));
  const moreSummary = $derived(taskMoreSummary(moreInput, today));
  const moreInvalid = $derived(taskMoreInvalid(errors));

  /** What a bill costs comes from the finance app. */
  const isBill = $derived(task?.externalSource === FINANCE_BILL_TASK_SOURCE);

  /** The chosen asset when it is a vehicle: a counter task can count its odometer. */
  const vehicle = $derived.by(() => {
    const found = assets.find((a) => a.id === assetId && a.kind === "vehicle");
    return found
      ? {
          id: found.id,
          name: found.name,
          unit: found.vehicle?.odometer?.unit ?? "km",
        }
      : undefined;
  });

  const categoryOptions = $derived(
    TASK_CATEGORIES.map((c) => ({ value: c, label: categoryLabels[c]() })),
  );
  const priorityOptions = $derived(
    TASK_PRIORITIES.map((p) => ({ value: p, label: priorityLabels[p]() })),
  );
  const notifyOptions = $derived(
    NOTIFY_MODES.map((n) => ({ value: n, label: notifyModeLabels[n]() })),
  );
  const assetOptions = $derived([
    { value: "", label: m.task_no_asset() },
    ...assets.map((a) => ({
      value: a.id,
      label: a.roomName ? `${a.name} (${a.roomName})` : a.name,
    })),
  ]);
  const roomOptions = $derived([
    { value: "", label: m.task_no_room() },
    ...rooms.map((r) => ({ value: r.id, label: r.name })),
  ]);

  function requestBody() {
    const cost = readPrice(expectedCost, init.costCurrency).minor ?? null;
    return {
      title: title.trim(),
      descriptionMd: description,
      category,
      priority,
      effortMinutes: effort ?? null,
      ...(isBill
        ? {}
        : {
            expectedCostMinor: cost,
            expectedCostCurrency: cost === null ? null : init.costCurrency,
          }),
      assetId: assetId || null,
      roomId: roomId || null,
      trigger: $state.snapshot(trigger),
      assignMode,
      assigneeUserIds: assignMode === "fixed" ? [...assigneeUserIds] : [],
      rotationOrder: assignMode === "rotate" ? [...rotationOrder] : [],
      rotationStrategy,
      notifyMode,
      graceDays: graceDays ?? 0,
      dueSoonDays: dueSoonDays ?? null,
    };
  }

  function snapshot() {
    return JSON.stringify([
      requestBody(),
      expectedCost,
      $state.snapshot(preparations),
    ]);
  }

  /** The form as it opened (taken again once the editors have normalised their parts), to tell whether anything was typed. */
  let opened = $state(untrack(snapshot));
  let submitted = $state(false);
  const dirty = $derived(!submitted && snapshot() !== opened);
  onMount(async () => {
    await tick();
    opened = untrack(snapshot);
  });

  function validate(body: ReturnType<typeof requestBody>) {
    const schema = task ? updateTaskRequestSchema : createTaskRequestSchema;
    const result = schema.safeParse(body);
    const found = result.success
      ? {}
      : issuesToErrors(result.error.issues, body);
    const cost = readPrice(expectedCost, init.costCurrency);
    if (cost.error !== undefined) found.expectedCostMinor = cost.error;
    if (assignMode === "fixed" && assigneeUserIds.length === 0) {
      found.assigneeUserIds = m.field_choose_one();
    }
    if (assignMode === "rotate" && rotationOrder.length === 0) {
      found.rotationOrder = m.field_choose_one();
    }
    for (const prep of preparations) {
      if (!prep.title.trim()) {
        found[`prep.${prep.key}.title`] = m.field_required();
      }
      if (
        prep.leadDays !== undefined &&
        (!Number.isInteger(prep.leadDays) ||
          prep.leadDays < 0 ||
          prep.leadDays > 3650)
      ) {
        found[`prep.${prep.key}.leadDays`] = m.field_min({ min: 0 });
      }
    }
    return result.success && Object.keys(found).length === 0
      ? { data: result.data, errors: found }
      : { data: undefined, errors: found };
  }

  /** The section is opened by its errors first (`invalid`), so the field that is wrong is on screen when it is looked for. */
  async function focusFirstError() {
    await tick();
    await tick();
    const invalid = formEl?.querySelector<HTMLElement>("[aria-invalid='true']");
    invalid?.scrollIntoView({ block: "center" });
    invalid?.focus();
  }

  async function savePreparations(taskId: string): Promise<boolean> {
    const existing = new Map((task?.preparations ?? []).map((p) => [p.id, p]));
    let failed = false;
    const run = async (call: () => Promise<unknown>) => {
      try {
        await call();
      } catch (err) {
        failed = true;
        toast.error(apiErrorMessage(err));
      }
    };
    for (const id of existing.keys()) {
      if (!preparations.some((p) => p.id === id)) {
        await run(() =>
          api.call(endpoints.preparationsDelete, {
            params: { id: taskId, prepId: id },
          }),
        );
      }
    }
    for (const [index, prep] of preparations.entries()) {
      const body = {
        title: prep.title.trim(),
        kind: prep.kind,
        leadDays: prep.leadDays ?? null,
      };
      const before = prep.id ? existing.get(prep.id) : undefined;
      if (before) {
        if (
          before.title !== body.title ||
          before.kind !== body.kind ||
          before.leadDays !== body.leadDays
        ) {
          await run(() =>
            api.call(endpoints.preparationsUpdate, {
              params: { id: taskId, prepId: before.id },
              body,
            }),
          );
        }
      } else {
        await run(() =>
          api.call(endpoints.preparationsCreate, {
            params: { id: taskId },
            body: { ...body, sortOrder: index },
          }),
        );
      }
    }
    return !failed;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (pending) return;
    formError = undefined;
    const body = requestBody();
    const { data, errors: found } = validate(body);
    errors = found;
    if (!data) {
      formError = m.task_form_fix_errors();
      focusFirstError();
      return;
    }
    pending = true;
    try {
      let saved: { id: string; title: string };
      if (task) {
        saved = await api.call(endpoints.tasksUpdate, {
          params: { id: task.id },
          body: data as UpdateTaskRequest,
        });
      } else {
        saved = await api.call(endpoints.tasksCreate, {
          body: data as CreateTaskRequest,
        });
      }
      const prepsOk = await savePreparations(saved.id);
      toast.success(
        task
          ? m.task_saved_toast({ title: saved.title })
          : m.task_created_toast({ title: saved.title }),
      );
      if (!prepsOk) toast.warning(m.task_form_preparations_failed());
      submitted = true;
      await goto(taskHref(saved.id), { refreshAll: true });
    } catch (err) {
      errors = apiFieldErrors(err);
      formError = apiErrorMessage(err);
      focusFirstError();
    } finally {
      pending = false;
    }
  }
</script>

<LeaveGuard {dirty} />

<form
  bind:this={formEl}
  class="flex flex-col gap-6"
  onsubmit={submit}
  novalidate
>
  {#if isBill}
    <Alert.Root>
      <InfoIcon />
      <Alert.Description class="text-pretty">
        {m.task_bill_managed()}
      </Alert.Description>
    </Alert.Root>
  {/if}
  <div
    class="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"
  >
    <Card.Root class="lg:col-start-1">
      <Card.Content>
        <Field
          id="task-title"
          label={m.task_title_label()}
          error={errors.title}
        >
          {#snippet children({ describedby, invalid })}
            <Input
              id="task-title"
              class="h-10"
              required
              maxlength={TASK_TITLE_MAX}
              autocomplete="off"
              placeholder={m.task_title_placeholder()}
              bind:value={title}
              aria-invalid={invalid || undefined}
              aria-describedby={describedby}
            />
          {/snippet}
        </Field>
      </Card.Content>
    </Card.Root>

    <Card.Root class="lg:col-start-1">
      <Card.Header>
        <Card.Title>{m.task_form_schedule()}</Card.Title>
        <Card.Description>
          {m.task_form_schedule_description()}
        </Card.Description>
      </Card.Header>
      <Card.Content>
        <TriggerBuilder bind:trigger errors={triggerErrors} {today} {vehicle} />
      </Card.Content>
    </Card.Root>

    <div
      class="lg:sticky lg:top-16 lg:col-start-2 lg:row-span-5 lg:row-start-1"
    >
      <TriggerPreview {trigger} {graceDays} {dueSoonDays} {today} />
    </div>

    <Card.Root class="lg:col-start-1">
      <Card.Header>
        <Card.Title>{m.task_assignment()}</Card.Title>
      </Card.Header>
      <Card.Content>
        <AssignmentEditor
          bind:mode={assignMode}
          bind:assigneeUserIds
          bind:rotationOrder
          bind:strategy={rotationStrategy}
          {people}
          {errors}
        />
      </Card.Content>
    </Card.Root>

    <Card.Root class="lg:col-start-1">
      <Card.Content>
        <Field
          id="task-asset"
          label={m.task_asset()}
          optional
          error={errors.assetId}
        >
          {#snippet children({ describedby, invalid })}
            <OptionSelect
              id="task-asset"
              bind:value={assetId}
              options={assetOptions}
              {invalid}
              {describedby}
            />
          {/snippet}
        </Field>
      </Card.Content>
    </Card.Root>

    <Card.Root class="lg:col-start-1">
      <Card.Content>
        <FormMore
          class="border-t-0"
          bind:open={moreOpen}
          filled={moreFilled}
          summary={moreSummary}
          invalid={moreInvalid}
        >
          <div class="flex flex-col gap-5">
            <h3 class="text-sm font-semibold">{m.task_more_details()}</h3>
            <Field
              id="task-description"
              label={m.task_description()}
              hint={m.common_markdown_hint()}
              optional
              error={errors.descriptionMd}
            >
              {#snippet children({ describedby, invalid })}
                <Textarea
                  id="task-description"
                  rows={4}
                  maxlength={50000}
                  bind:value={description}
                  aria-invalid={invalid || undefined}
                  aria-describedby={describedby}
                />
              {/snippet}
            </Field>
            <div class="grid gap-5 sm:grid-cols-2">
              <Field
                id="task-category"
                label={m.task_category()}
                error={errors.category}
              >
                {#snippet children({ describedby, invalid })}
                  <OptionSelect
                    id="task-category"
                    bind:value={category}
                    options={categoryOptions}
                    {invalid}
                    {describedby}
                  />
                {/snippet}
              </Field>
              <Field
                id="task-effort"
                label={m.task_effort()}
                hint={m.task_effort_hint()}
                optional
                error={errors.effortMinutes}
              >
                {#snippet children({ describedby, invalid })}
                  <NumberField
                    id="task-effort"
                    bind:value={effort}
                    placeholder="15"
                    {invalid}
                    {describedby}
                  />
                {/snippet}
              </Field>
              {#if !isBill}
                <Field
                  id="task-expected-cost"
                  label={m.task_expected_cost({ currency: init.costCurrency })}
                  hint={m.task_expected_cost_hint()}
                  optional
                  error={errors.expectedCostMinor}
                >
                  {#snippet children({ describedby, invalid })}
                    <Input
                      id="task-expected-cost"
                      class="h-10 tabular-nums"
                      inputmode="decimal"
                      autocomplete="off"
                      bind:value={expectedCost}
                      aria-invalid={invalid || undefined}
                      aria-describedby={describedby}
                    />
                  {/snippet}
                </Field>
              {/if}
            </div>
            <div class="flex flex-col gap-2">
              <span class="text-sm font-medium">{m.task_priority()}</span>
              <Segmented
                label={m.task_priority()}
                options={priorityOptions}
                bind:value={priority}
              />
            </div>
            <Field
              id="task-room"
              label={m.task_room()}
              optional
              error={errors.roomId}
            >
              {#snippet children({ describedby, invalid })}
                <OptionSelect
                  id="task-room"
                  bind:value={roomId}
                  options={roomOptions}
                  {invalid}
                  {describedby}
                />
              {/snippet}
            </Field>
          </div>

          {#if triggerHasMore(trigger)}
            <div class="flex flex-col gap-5">
              <h3 class="text-sm font-semibold">{m.task_more_rhythm()}</h3>
              <TriggerBuilder
                bind:trigger
                errors={triggerErrors}
                {today}
                {vehicle}
                part="more"
              />
            </div>
          {/if}

          <div class="flex flex-col gap-5">
            <h3 class="text-sm font-semibold">{m.task_form_notifications()}</h3>
            <div class="grid gap-5 sm:grid-cols-3">
              <Field
                id="task-notify"
                label={m.task_notify()}
                error={errors.notifyMode}
              >
                {#snippet children({ describedby, invalid })}
                  <OptionSelect
                    id="task-notify"
                    bind:value={notifyMode}
                    options={notifyOptions}
                    {invalid}
                    {describedby}
                  />
                {/snippet}
              </Field>
              <Field
                id="task-grace"
                label={m.task_grace_days()}
                hint={m.task_grace_days_hint()}
                error={errors.graceDays}
              >
                {#snippet children({ describedby, invalid })}
                  <NumberField
                    id="task-grace"
                    bind:value={graceDays}
                    {invalid}
                    {describedby}
                  />
                {/snippet}
              </Field>
              <Field
                id="task-soon"
                label={m.task_due_soon_days()}
                hint={m.task_due_soon_days_hint({ days: dueSoonDefault })}
                optional
                error={errors.dueSoonDays}
              >
                {#snippet children({ describedby, invalid })}
                  <NumberField
                    id="task-soon"
                    bind:value={dueSoonDays}
                    placeholder={String(dueSoonDefault)}
                    {invalid}
                    {describedby}
                  />
                {/snippet}
              </Field>
            </div>
          </div>

          <div class="flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <h3 class="text-sm font-semibold">{m.task_preparations()}</h3>
              <p class="text-muted-foreground text-xs text-pretty">
                {m.task_preparations_description()}
              </p>
            </div>
            <PreparationEditor bind:preparations {errors} />
          </div>
        </FormMore>
      </Card.Content>
    </Card.Root>
  </div>

  <div
    class="bg-background/90 sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:-mx-8 md:px-8"
  >
    <FormAlert message={formError} />
    <div class="flex justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        size="lg"
        class="flex-1 sm:flex-none"
        disabled={pending}
        href={task ? taskHref(task.id) : resolve("tasks")}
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
          <LoaderCircleIcon class="animate-spin" />
          {m.common_saving()}
        {:else if task}
          {m.common_save()}
        {:else}
          {m.common_create()}
        {/if}
      </Button>
    </div>
  </div>
</form>
