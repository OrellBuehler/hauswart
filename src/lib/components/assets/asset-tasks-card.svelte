<script lang="ts">
  import CalendarCheckIcon from "@lucide/svelte/icons/calendar-check";
  import ListChecksIcon from "@lucide/svelte/icons/list-checks";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import type { Task } from "#lib/api/schemas/tasks.ts";
  import { newTaskHref } from "#lib/assets/links.ts";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import TaskRows from "./task-rows.svelte";

  let {
    assetId,
    tasks,
    timeZone,
    today,
    onsetup,
  }: {
    assetId: string;
    /** The asset's tasks, most urgent first. */
    tasks: Task[];
    /** The household's time zone and today's date, for the appointment of a task. */
    timeZone: string;
    today: string;
    /** Offers "set up appointments" (the task templates of a vehicle); without it the button is left out. */
    onsetup?: () => void;
  } = $props();
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>{m.asset_tasks_title()}</Card.Title>
    <Card.Action>
      <Button href={newTaskHref(assetId)} size="sm" variant="outline">
        <PlusIcon />{m.asset_add_task()}
      </Button>
    </Card.Action>
  </Card.Header>
  <Card.Content>
    {#if tasks.length === 0}
      <EmptyState
        icon={ListChecksIcon}
        title={m.asset_tasks_empty_title()}
        description={m.asset_tasks_empty_body()}
        class="py-8"
      >
        {#snippet actions()}
          <Button href={newTaskHref(assetId)}>
            <PlusIcon />{m.asset_add_task()}
          </Button>
          {#if onsetup}
            <Button variant="outline" onclick={onsetup}>
              <CalendarCheckIcon />{m.vehicle_setup_open()}
            </Button>
          {/if}
        {/snippet}
      </EmptyState>
    {:else}
      <TaskRows {tasks} {timeZone} {today} />
      {#if onsetup}
        <div class="mt-3">
          <Button variant="outline" onclick={onsetup}>
            <CalendarCheckIcon />{m.vehicle_setup_open()}
          </Button>
        </div>
      {/if}
    {/if}
  </Card.Content>
</Card.Root>
