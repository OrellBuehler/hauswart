<script lang="ts">
  import type { Assignee } from "#lib/tasks/assignees.ts";
  import { cn } from "#lib/utils.ts";
  import AssigneeAvatar from "./assignee-avatar.svelte";

  let {
    assignees,
    class: className,
  }: {
    assignees: Assignee[];
    class?: string;
  } = $props();

  const shown = $derived(assignees.slice(0, 3));
  const names = $derived(assignees.map((a) => a.name ?? "?").join(", "));
</script>

{#if assignees.length > 0}
  <span
    class={cn(
      "text-muted-foreground inline-flex min-w-0 items-center gap-1.5 text-xs",
      className,
    )}
    title={names}
  >
    <span class="flex shrink-0 -space-x-1.5">
      {#each shown as person (person.id)}
        <AssigneeAvatar
          name={person.name}
          id={person.id}
          class={assignees.length > 1 ? "ring-background ring-2" : ""}
        />
      {/each}
    </span>
    <span class="max-w-40 truncate">{names}</span>
  </span>
{/if}
