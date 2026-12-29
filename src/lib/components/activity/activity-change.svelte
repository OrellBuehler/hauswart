<script lang="ts">
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import { fieldLabel, isLongText, valueText } from "#lib/activity/values.ts";
  import type { ActivityChange } from "#lib/api/schemas/activity.ts";
  import { m } from "#lib/paraglide/messages.js";

  /** One field of an entry: what it held, crossed out, and what it holds now. */
  let {
    entityType,
    change,
    timeZone,
    crossed = true,
  }: {
    entityType: string;
    change: ActivityChange;
    timeZone: string;
    /** Off for a deleted entry, all of which is gone: there it only makes the values hard to read. */
    crossed?: boolean;
  } = $props();

  const side = (values: ActivityChange["before"]) =>
    values.map((v) => valueText(entityType, change, v, timeZone)).join(", ");
  const before = $derived(side(change.before));
  const after = $derived(side(change.after));
</script>

<div class="min-w-0 text-sm">
  {#if change.type === "changed"}
    <span class="text-muted-foreground">{fieldLabel(change.field)}:</span>
    {m.activity_value_changed()}
  {:else if isLongText(change)}
    <p class="text-muted-foreground">{fieldLabel(change.field)}</p>
    <div class="mt-1 flex flex-col gap-1">
      {#if before}
        <p
          class="border-destructive/40 text-muted-foreground max-h-60 overflow-y-auto border-s-2 ps-2 wrap-anywhere whitespace-pre-wrap"
        >
          <span class="sr-only">{m.activity_before()}: </span>{before}
        </p>
      {/if}
      {#if after}
        <p
          class="border-success/50 max-h-60 overflow-y-auto border-s-2 ps-2 wrap-anywhere whitespace-pre-wrap"
        >
          <span class="sr-only">{m.activity_after()}: </span>{after}
        </p>
      {/if}
    </div>
  {:else}
    <p class="wrap-anywhere">
      <span class="text-muted-foreground">{fieldLabel(change.field)}:</span>
      {#if before && crossed}
        <span class="sr-only">{m.activity_before()}: </span>
        <del class="text-muted-foreground decoration-muted-foreground/60">
          {before}
        </del>
      {:else if before}
        {before}
      {/if}
      {#if before && after}
        <ArrowRightIcon
          class="text-muted-foreground inline size-3.5 align-[-0.15em]"
          aria-hidden="true"
        />
      {/if}
      {#if after}
        {#if before}<span class="sr-only">{m.activity_after()}: </span>{/if}
        <ins class="no-underline">{after}</ins>
      {/if}
    </p>
  {/if}
</div>
