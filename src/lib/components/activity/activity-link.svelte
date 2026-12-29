<script lang="ts">
  import HistoryIcon from "@lucide/svelte/icons/history";
  import { resolve } from "$app/paths";
  import { activityPath } from "#lib/activity/filters.ts";
  import type { ActivityEntityType } from "#lib/api/enums.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import { m } from "#lib/paraglide/messages.js";

  /** At the end of a detail page: who changed this entry and what belongs to it. */
  let {
    entityType,
    entityId,
  }: { entityType: ActivityEntityType; entityId: string } = $props();
</script>

<Button
  variant="ghost"
  class="text-muted-foreground self-start print:hidden"
  href={resolve(activityPath({ entityType, entityId }))}
>
  <HistoryIcon />
  {m.activity_show()}
</Button>
