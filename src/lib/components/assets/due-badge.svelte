<script lang="ts">
  import type { TaskState } from "#lib/api/schemas/tasks.ts";
  import StatusDot from "#lib/components/tasks/status-dot.svelte";
  import { statusTones } from "#lib/components/tasks/tones.ts";
  import { formatDateShort } from "#lib/format.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { shownDate, shownDateIsEstimate } from "#lib/tasks/engine/shown.ts";
  import { statusLabels } from "#lib/tasks/labels.ts";
  import { cn } from "#lib/utils.ts";

  /** The status and date of a task, worded and coloured like the task list. */
  let {
    state,
    today,
    class: className,
  }: {
    state: TaskState | null;
    /** Leaves the year out of a date in the current one. */
    today?: string;
    class?: string;
  } = $props();

  const status = $derived(state?.status ?? "unknown");
  const shown = $derived(state ? shownDate(state) : null);
  const date = $derived(
    state && shown
      ? shownDateIsEstimate(state)
        ? m.due_estimated_date({ date: formatDateShort(shown, { today }) })
        : formatDateShort(shown, { today })
      : undefined,
  );
</script>

<span
  class={cn(
    "inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-xs",
    className,
  )}
>
  <span
    class={cn(
      "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium",
      statusTones[status].pill,
    )}
  >
    <StatusDot {status} />
    {statusLabels[status]()}
  </span>
  {#if date}
    <span class="text-muted-foreground tabular-nums">{date}</span>
  {/if}
</span>
