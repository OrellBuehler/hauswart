<script lang="ts">
  import AlarmClockIcon from "@lucide/svelte/icons/alarm-clock";
  import AlarmClockOffIcon from "@lucide/svelte/icons/alarm-clock-off";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import ArchiveRestoreIcon from "@lucide/svelte/icons/archive-restore";
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import CheckIcon from "@lucide/svelte/icons/check";
  import EllipsisIcon from "@lucide/svelte/icons/ellipsis";
  import ExternalLinkIcon from "@lucide/svelte/icons/external-link";
  import HistoryIcon from "@lucide/svelte/icons/history";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import MessageSquarePlusIcon from "@lucide/svelte/icons/message-square-plus";
  import PencilIcon from "@lucide/svelte/icons/pencil";
  import SkipForwardIcon from "@lucide/svelte/icons/skip-forward";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { refreshAll } from "$app/navigation";
  import { gotoFromOverlay } from "#lib/overlays/use-overlay-history.svelte.ts";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { api } from "#lib/api/browser.ts";
  import { FINANCE_BILL_TASK_SOURCE } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { Completion } from "#lib/api/schemas/tasks.ts";
  import { pinnableOccurrenceKey } from "#lib/appointments/occurrence.ts";
  import ActivityLink from "#lib/components/activity/activity-link.svelte";
  import AppointmentBadge from "#lib/components/appointments/appointment-badge.svelte";
  import AppointmentsCard from "#lib/components/appointments/appointments-card.svelte";
  import ConfirmDialog from "#lib/components/app/confirm-dialog.svelte";
  import EmptySection from "#lib/components/app/empty-section.svelte";
  import OpenNotesBadge from "#lib/components/asset-notes/open-notes-badge.svelte";
  import Comments from "#lib/components/comments/comments.svelte";
  import LinkedDocuments from "#lib/components/documents/linked-documents.svelte";
  import NoteText from "#lib/components/markdown/note-text.svelte";
  import AssigneeAvatar from "#lib/components/tasks/assignee-avatar.svelte";
  import CompleteButton from "#lib/components/tasks/complete-button.svelte";
  import CompletionItem from "#lib/components/tasks/completion-item.svelte";
  import DueBadge from "#lib/components/tasks/due-badge.svelte";
  import ProgressBar from "#lib/components/tasks/progress-bar.svelte";
  import TaskPartsCard from "#lib/components/tasks/task-parts-card.svelte";
  import TaskActionDialog from "#lib/components/tasks/task-action-dialog.svelte";
  import TriggerSummary from "#lib/components/tasks/trigger-summary.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import {
    formatDate,
    formatDateShort,
    formatDateTime,
    formatList,
  } from "#lib/format.ts";
  import { assetHref, roomHref, taskEditHref } from "#lib/links.ts";
  import { formatMoney } from "#lib/format-money.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { snoozeTask } from "#lib/tasks/actions.ts";
  import {
    categoryLabels,
    notifyModeLabels,
    preparationKindLabels,
    preparationStateLabels,
    priorityLabels,
    reasonLabels,
    rotationLabels,
  } from "#lib/tasks/labels.ts";
  import { assigneeIdsOf, assigneesFromIds } from "#lib/tasks/assignees.ts";
  import { rowFromTask } from "#lib/tasks/row.ts";
  import { cn } from "#lib/utils.ts";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const task = $derived(data.task);
  const taskState = $derived(task.state);
  const today = $derived(data.today);
  const people = $derived(
    new Map(data.people.map((p) => [p.id, p.displayName])),
  );
  const place = $derived({
    roomId: task.roomId ?? data.asset?.roomId ?? null,
    roomName: task.roomName ?? data.asset?.roomName ?? null,
  });
  const row = $derived(rowFromTask(task, people));
  const archived = $derived(task.archivedAt !== null);
  const canComplete = $derived(!archived && !row.done);
  const canSkip = $derived(!archived && !row.settled);
  const isBill = $derived(task.externalSource === FINANCE_BILL_TASK_SOURCE);
  /** Only the person whose finance app it is gets the address (the server leaves it out for everybody else). */
  const billUrl = $derived(
    isBill && task.externalUrl && /^https?:\/\//i.test(task.externalUrl)
      ? task.externalUrl
      : null,
  );

  const now = Date.now();
  const canWrite = $derived(data.scopes.includes("write"));

  let dialog = $state<"complete" | "skip" | "snooze" | null>(null);
  let dialogOpen = $state(false);
  let deleteOpen = $state(false);
  let archiving = $state(false);
  let preparing = $state<string | null>(null);

  function openDialog(mode: "complete" | "skip" | "snooze") {
    dialog = mode;
    dialogOpen = true;
  }

  async function toggleArchive() {
    if (archiving) return;
    archiving = true;
    try {
      await api.call(endpoints.tasksUpdate, {
        params: { id: task.id },
        body: { archived: !archived },
      });
      toast.success(
        archived
          ? m.task_restored_toast({ title: task.title })
          : m.task_archived_toast({ title: task.title }),
      );
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      archiving = false;
    }
  }

  async function unsnooze() {
    try {
      await snoozeTask(task, null, task.snoozedUntil);
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
  }

  async function remove() {
    await api.call(endpoints.tasksDelete, { params: { id: task.id } });
    toast.success(m.task_deleted_toast({ title: task.title }));
    await gotoFromOverlay(resolve("tasks"), { refreshAll: true });
  }

  async function completePreparation(prepId: string, title: string) {
    if (preparing) return;
    preparing = prepId;
    try {
      await api.call(endpoints.preparationsComplete, {
        params: { id: task.id, prepId },
        body: {},
      });
      toast.success(m.toast_prep_done({ title }));
      await refreshAll();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      preparing = null;
    }
  }

  let more = $state.raw<{
    base: Completion[];
    items: Completion[];
    cursor: string | null;
  } | null>(null);
  let loadingMore = $state(false);
  const loaded = $derived(
    more && more.base === data.history.items ? more : null,
  );
  const history = $derived([...data.history.items, ...(loaded?.items ?? [])]);
  const cursor = $derived(loaded ? loaded.cursor : data.history.nextCursor);

  async function loadMore() {
    if (!cursor || loadingMore) return;
    loadingMore = true;
    try {
      const page = await api.call(endpoints.completionsList, {
        query: { taskId: task.id, limit: 20, cursor },
      });
      more = {
        base: data.history.items,
        items: [...(loaded?.items ?? []), ...page.items],
        cursor: page.nextCursor,
      };
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      loadingMore = false;
    }
  }

  const rotation = $derived(
    task.rotationOrder.map((id) => people.get(id) ?? "?"),
  );

  const currentAssignee = $derived(
    taskState?.currentAssigneeUserId
      ? (people.get(taskState.currentAssigneeUserId) ?? null)
      : null,
  );

  const reasons = $derived(
    (taskState?.reasons ?? []).filter(
      (r) => r !== "never_completed" || history.length === 0,
    ),
  );
</script>

<svelte:head>
  <title>{task.title} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="max-md:hidden">
    <a
      href={resolve("tasks")}
      class="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 -ms-1 inline-flex min-h-10 items-center gap-1.5 rounded px-1 text-sm outline-none focus-visible:ring-[3px]"
    >
      <ArrowLeftIcon class="size-4" aria-hidden="true" />
      {m.task_back()}
    </a>
  </div>

  <header class="flex flex-col gap-4">
    <div class="flex flex-col gap-2">
      <h1
        class="text-2xl font-semibold tracking-tight text-balance wrap-anywhere md:text-3xl"
      >
        {task.title}
      </h1>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <DueBadge
          status={row.status}
          date={row.date}
          estimated={row.estimated}
          {today}
          class="text-sm"
        />
        <Badge variant="outline">{categoryLabels[task.category]()}</Badge>
        {#if task.priority !== "normal"}
          <Badge variant={task.priority === "high" ? "default" : "secondary"}>
            {priorityLabels[task.priority]()}
          </Badge>
        {/if}
        {#if task.assetId && task.openNoteCount > 0}
          <OpenNotesBadge
            count={task.openNoteCount}
            assetId={task.assetId}
            assetName={task.assetName ?? ""}
            class="text-sm"
          />
        {/if}
        {#if task.nextAppointment}
          <AppointmentBadge
            appointment={task.nextAppointment}
            timeZone={data.timeZone}
            {today}
            class="text-sm"
          />
        {/if}
        {#if archived}
          <Badge variant="secondary">{m.task_archived()}</Badge>
        {/if}
        {#if task.snoozedUntil && task.snoozedUntil > today}
          <Badge variant="secondary">
            {m.task_snoozed_until({ date: formatDate(task.snoozedUntil) })}
          </Badge>
        {/if}
      </div>
    </div>

    <div class="flex items-center gap-2 sm:flex-wrap">
      {#if canComplete}
        <CompleteButton {task} variant="default" class="max-sm:flex-1" />

        <Button
          size="lg"
          variant="outline"
          class="max-sm:hidden"
          onclick={() => openDialog("complete")}
        >
          <MessageSquarePlusIcon />
          {m.task_complete_with_note()}
        </Button>
      {/if}
      <Button
        size="lg"
        variant="outline"
        class="max-sm:hidden"
        href={taskEditHref(task.id)}
      >
        <PencilIcon />
        {m.common_edit()}
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon-lg"
              aria-label={m.task_more_actions()}
            >
              <EllipsisIcon />
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="min-w-52">
          {#if canComplete}
            <DropdownMenu.Item
              class="min-h-10 sm:hidden"
              onSelect={() => openDialog("complete")}
            >
              <MessageSquarePlusIcon />
              {m.task_complete_with_note()}
            </DropdownMenu.Item>
          {/if}
          <DropdownMenu.Item class="min-h-10 sm:hidden">
            {#snippet child({ props })}
              <a href={taskEditHref(task.id)} {...props}>
                <PencilIcon />
                {m.common_edit()}
              </a>
            {/snippet}
          </DropdownMenu.Item>
          <DropdownMenu.Separator class="sm:hidden" />
          {#if canSkip}
            <DropdownMenu.Item
              class="min-h-10"
              onSelect={() => openDialog("skip")}
            >
              <SkipForwardIcon />
              {m.task_skip()}
            </DropdownMenu.Item>
            {#if task.snoozedUntil && task.snoozedUntil > today}
              <DropdownMenu.Item class="min-h-10" onSelect={unsnooze}>
                <AlarmClockOffIcon />
                {m.task_unsnooze()}
              </DropdownMenu.Item>
            {:else}
              <DropdownMenu.Item
                class="min-h-10"
                onSelect={() => openDialog("snooze")}
              >
                <AlarmClockIcon />
                {m.task_snooze()}
              </DropdownMenu.Item>
            {/if}
            <DropdownMenu.Separator />
          {/if}
          <DropdownMenu.Item
            class="min-h-10"
            disabled={archiving}
            onSelect={toggleArchive}
          >
            {#if archived}
              <ArchiveRestoreIcon />
              {m.task_restore()}
            {:else}
              <ArchiveIcon />
              {m.task_archive()}
            {/if}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            class="text-destructive focus:text-destructive min-h-10"
            onSelect={() => (deleteOpen = true)}
          >
            <Trash2Icon />
            {m.common_delete()}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  </header>

  <div
    class="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"
  >
    <div class="flex min-w-0 flex-col gap-6">
      {#if task.descriptionMd.trim()}
        <Card.Root>
          <Card.Header>
            <Card.Title class="text-base">{m.task_description()}</Card.Title>
          </Card.Header>
          <Card.Content>
            <NoteText html={task.descriptionHtml} text={task.descriptionMd} />
          </Card.Content>
        </Card.Root>
      {/if}

      {#if task.preparations.length > 0}
        <Card.Root>
          <Card.Header>
            <Card.Title class="text-base">{m.task_preparations()}</Card.Title>
          </Card.Header>
          <Card.Content>
            <ul class="divide-y">
              {#each task.preparations as prep (prep.id)}
                {@const open = prep.state === "now" || prep.state === "not_yet"}
                <li class="flex items-center gap-3 py-3">
                  <div class="min-w-0 flex-1">
                    <p
                      class={cn(
                        "text-sm font-medium wrap-anywhere",
                        !open && "text-muted-foreground line-through",
                      )}
                    >
                      {prep.title}
                    </p>
                    <p
                      class="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 text-xs"
                    >
                      <span>{preparationKindLabels[prep.kind]()}</span>
                      {#if prep.leadDays !== null}
                        <span>{m.prep_lead_days({ days: prep.leadDays })}</span>
                      {/if}
                      <span
                        class={cn(
                          "rounded-full px-2 py-0.5 font-medium",
                          prep.state === "now"
                            ? "bg-warning/15 text-warning"
                            : "bg-muted",
                        )}
                      >
                        {preparationStateLabels[prep.state]()}
                      </span>
                    </p>
                  </div>
                  {#if open}
                    <Button
                      variant="outline"
                      size="lg"
                      disabled={preparing !== null}
                      aria-label={m.dashboard_prep_done_aria({
                        title: prep.title,
                      })}
                      onclick={() => completePreparation(prep.id, prep.title)}
                    >
                      {#if preparing === prep.id}
                        <LoaderCircleIcon class="animate-spin" />
                      {:else}
                        <CheckIcon />
                      {/if}
                      {m.task_complete()}
                    </Button>
                  {/if}
                </li>
              {/each}
            </ul>
          </Card.Content>
        </Card.Root>
      {/if}

      <TaskPartsCard taskId={task.id} parts={data.parts} />

      <LinkedDocuments ownerType="task" ownerId={task.id} />

      {#if history.length === 0}
        <EmptySection title={m.task_history()} note={m.task_history_empty()} />
      {:else}
        <Card.Root>
          <Card.Header>
            <Card.Title class="flex items-center gap-2 text-base">
              <HistoryIcon
                class="text-muted-foreground size-4"
                aria-hidden="true"
              />
              {m.task_history()}
            </Card.Title>
            <Card.Description>{m.task_history_description()}</Card.Description>
          </Card.Header>
          <Card.Content>
            <ul class="divide-y">
              {#each history as completion (completion.id)}
                <li>
                  <CompletionItem
                    {completion}
                    undoable
                    timeZone={data.timeZone}
                    {now}
                    onundone={() => refreshAll()}
                  />
                </li>
              {/each}
            </ul>
            {#if cursor}
              <div class="mt-3 flex justify-center">
                <Button
                  variant="outline"
                  size="lg"
                  disabled={loadingMore}
                  onclick={loadMore}
                >
                  {#if loadingMore}
                    <LoaderCircleIcon class="animate-spin" />
                  {/if}
                  {m.common_load_more()}
                </Button>
              </div>
            {/if}
          </Card.Content>
        </Card.Root>
      {/if}

      <Comments entityType="task" entityId={task.id} timeZone={data.timeZone} />
    </div>

    <div class="flex min-w-0 flex-col gap-6 max-lg:order-first">
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{m.task_schedule()}</Card.Title>
        </Card.Header>
        <Card.Content class="flex flex-col gap-4 text-sm">
          <p class="font-medium text-pretty">
            <TriggerSummary trigger={task.trigger} />
          </p>
          <dl class="grid gap-3">
            {#if taskState}
              <div>
                <dt class="text-muted-foreground text-xs">{m.task_due()}</dt>
                <dd class="mt-0.5 tabular-nums">
                  {#if taskState.dueKind === "estimated" && taskState.estimate}
                    ~ {formatDateShort(taskState.estimate.date, { today })}
                    <span class="text-muted-foreground">
                      ({taskState.estimate.confidence === "medium"
                        ? m.task_estimate_medium()
                        : m.task_estimate_low()})
                    </span>
                    {#if taskState.dueDate}
                      <span class="text-muted-foreground block">
                        {m.task_due_limit({
                          date: formatDateShort(taskState.dueDate, { today }),
                        })}
                      </span>
                    {/if}
                  {:else if taskState.dueDate}
                    {formatDateShort(taskState.dueDate, { today })}
                  {:else if taskState.estimate}
                    ~ {formatDateShort(taskState.estimate.date, { today })}
                    <span class="text-muted-foreground">
                      ({taskState.estimate.confidence === "medium"
                        ? m.task_estimate_medium()
                        : m.task_estimate_low()})
                    </span>
                  {:else}
                    {m.task_due_none()}
                  {/if}
                </dd>
              </div>
              {#if taskState.progress}
                <div>
                  <dt class="text-muted-foreground text-xs">
                    {m.task_progress()}
                  </dt>
                  <dd class="mt-1">
                    <ProgressBar
                      current={taskState.progress.current}
                      target={taskState.progress.target}
                      unit={taskState.progress.unit}
                    />
                  </dd>
                </div>
              {/if}
            {/if}
            {#if task.graceDays > 0}
              <div>
                <dt class="text-muted-foreground text-xs">
                  {m.task_grace_days()}
                </dt>
                <dd class="mt-0.5">{m.task_days({ days: task.graceDays })}</dd>
              </div>
            {/if}
            {#if task.dueSoonDays !== null}
              <div>
                <dt class="text-muted-foreground text-xs">
                  {m.task_due_soon_days()}
                </dt>
                <dd class="mt-0.5">
                  {m.task_days({ days: task.dueSoonDays })}
                </dd>
              </div>
            {/if}
          </dl>
          {#if reasons.length > 0}
            <ul class="text-muted-foreground list-disc ps-4 text-xs">
              {#each reasons as reason (reason)}
                <li>{reasonLabels[reason]()}</li>
              {/each}
            </ul>
          {/if}
        </Card.Content>
      </Card.Root>

      <AppointmentsCard
        appointments={data.appointments}
        timeZone={data.timeZone}
        {today}
        canWrite={canWrite && !archived}
        addLabel={m.appointment_schedule()}
        defaults={{
          title: task.title,
          taskId: task.id,
          taskTitle: task.title,
          assetId: task.assetId,
          assetName: task.assetName,
          occurrenceKey: pinnableOccurrenceKey(task.state?.occurrenceKey),
        }}
      />

      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{m.task_assignment()}</Card.Title>
        </Card.Header>
        <Card.Content class="flex flex-col gap-3 text-sm">
          {#if task.assignMode === "none"}
            <p class="text-muted-foreground">{m.task_assignment_none()}</p>
          {:else if task.assignMode === "fixed"}
            {@const assignees = assigneesFromIds(assigneeIdsOf(task), people)}
            {@const names = assignees.map((a) => a.name ?? "?")}
            <p class="flex items-center gap-2">
              <span class="flex shrink-0 -space-x-2">
                {#each assignees as person (person.id)}
                  <AssigneeAvatar
                    name={person.name}
                    id={person.id}
                    size="md"
                    class={assignees.length > 1 ? "ring-background ring-2" : ""}
                  />
                {/each}
              </span>
              <span class="min-w-0 wrap-anywhere">
                {assignees.length > 1
                  ? m.task_assignment_shared({ names: formatList(names) })
                  : m.task_assignment_fixed({ name: names[0] ?? "?" })}
              </span>
            </p>
            {#if assignees.length > 1}
              <p class="text-muted-foreground -mt-1 text-xs text-pretty">
                {m.task_assignees_hint()}
              </p>
            {/if}
          {:else}
            <p class="text-pretty">
              {m.task_assignment_rotate({ names: rotation.join(" → ") })}
              <span class="text-muted-foreground">
                ({rotationLabels[task.rotationStrategy]()})
              </span>
            </p>
            {#if currentAssignee && taskState?.currentAssigneeUserId}
              <p class="flex items-center gap-2">
                <AssigneeAvatar
                  name={currentAssignee}
                  id={taskState.currentAssigneeUserId}
                  size="md"
                />
                {m.task_assignment_current({ name: currentAssignee })}
              </p>
            {/if}
          {/if}
          <p class="text-muted-foreground text-xs">
            {m.task_notify()}: {notifyModeLabels[task.notifyMode]()}
          </p>
        </Card.Content>
      </Card.Root>

      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">{m.task_details()}</Card.Title>
        </Card.Header>
        <Card.Content>
          <dl class="grid gap-3 text-sm">
            {#if place.roomName || task.assetName}
              <div>
                <dt class="text-muted-foreground text-xs">
                  {m.task_location()}
                </dt>
                <dd class="mt-0.5 wrap-anywhere">
                  {#if place.roomName && place.roomId}
                    <a
                      href={roomHref(place.roomId)}
                      class="focus-visible:ring-ring/50 rounded underline-offset-4 outline-none hover:underline focus-visible:ring-[3px]"
                    >
                      {place.roomName}
                    </a>
                  {/if}
                  {#if place.roomName && task.assetName}
                    <span class="mx-1" aria-hidden="true">·</span>
                  {/if}
                  {#if task.assetName && task.assetId}
                    <a
                      href={assetHref(task.assetId)}
                      class="focus-visible:ring-ring/50 rounded underline-offset-4 outline-none hover:underline focus-visible:ring-[3px]"
                    >
                      {task.assetName}
                    </a>
                  {/if}
                </dd>
              </div>
            {/if}
            {#if billUrl}
              <div>
                <dt class="text-muted-foreground text-xs">
                  {m.task_bill_label()}
                </dt>
                <dd class="mt-0.5">
                  <Button
                    variant="link"
                    href={billUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="h-auto min-h-10 gap-1.5 p-0 text-sm text-inherit"
                  >
                    <ExternalLinkIcon aria-hidden="true" />
                    {m.finance_open_in_app()}
                  </Button>
                </dd>
              </div>
            {/if}
            {#if task.effortMinutes}
              <div>
                <dt class="text-muted-foreground text-xs">{m.task_effort()}</dt>
                <dd class="mt-0.5">
                  {m.task_minutes({ minutes: task.effortMinutes })}
                </dd>
              </div>
            {/if}
            {#if task.expectedCostMinor != null && task.expectedCostCurrency}
              <div>
                <dt class="text-muted-foreground text-xs">
                  {m.task_expected_cost_label()}
                </dt>
                <dd class="mt-0.5 tabular-nums">
                  {formatMoney(
                    task.expectedCostMinor,
                    task.expectedCostCurrency,
                  )}
                </dd>
              </div>
            {/if}
            <div>
              <dt class="text-muted-foreground text-xs">{m.task_created()}</dt>
              <dd class="mt-0.5">
                {formatDateTime(task.createdAt, { timeZone: data.timeZone })}
              </dd>
            </div>
          </dl>
        </Card.Content>
      </Card.Root>
    </div>
  </div>

  <ActivityLink entityType="task" entityId={task.id} />
</div>

{#if dialog}
  <TaskActionDialog
    bind:open={dialogOpen}
    mode={dialog}
    {task}
    {today}
    timeZone={data.timeZone}
  />
{/if}

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.task_delete_title()}
  description={isBill
    ? `${m.task_delete_description({ title: task.title })} ${m.task_bill_delete_note()}`
    : m.task_delete_description({ title: task.title })}
  confirmLabel={m.common_delete()}
  pendingLabel={m.common_deleting()}
  destructive
  onconfirm={remove}
/>
