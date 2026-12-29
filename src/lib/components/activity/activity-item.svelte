<script lang="ts">
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import LockIcon from "@lucide/svelte/icons/lock";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import { actionIcons, whatHappened, whoDidIt } from "#lib/activity/labels.ts";
  import { api } from "#lib/api/browser.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { ActivityEntry } from "#lib/api/schemas/activity.ts";
  import { Button } from "#lib/components/ui/button/index.js";
  import { localTimeOf } from "#lib/dates.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";
  import ActivityChange from "./activity-change.svelte";
  import Self from "./activity-item.svelte";

  let {
    entry,
    timeZone,
    nested = false,
  }: {
    entry: ActivityEntry;
    timeZone: string;
    /** Shown below another entry of the same action, which already says who and when. */
    nested?: boolean;
  } = $props();

  /** An edit shows its first changes at once; what a new or deleted entry held is asked for. */
  const SHOWN = 3;
  const tones: Partial<Record<ActivityEntry["action"], string>> = {
    created: "bg-success/12 text-success",
    deleted: "bg-destructive/10 text-destructive",
  };

  let whole = $state.raw<ActivityEntry | null>(null);
  let open = $state(false);
  let loadingWhole = $state(false);
  let related = $state.raw<{
    items: ActivityEntry[];
    cursor: string | null;
  } | null>(null);
  let relatedOpen = $state(false);
  let loadingRelated = $state(false);

  const changes = $derived((whole ?? entry).changes);
  const shown = $derived(
    entry.action === "updated"
      ? changes.length === SHOWN + 1
        ? changes.length
        : SHOWN
      : 0,
  );
  const visible = $derived(open ? changes : changes.slice(0, shown));
  const hidden = $derived(changes.length - shown);
  const Icon = $derived(actionIcons[entry.action]);
  const title = $derived(entry.title ?? entry.parent?.title ?? null);
  const parent = $derived(
    entry.parent?.title && entry.parent.title !== title
      ? entry.parent.title
      : null,
  );

  async function loadWhole() {
    if (loadingWhole) return;
    loadingWhole = true;
    try {
      whole = await api.call(endpoints.activityGet, {
        params: { id: entry.id },
      });
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      loadingWhole = false;
    }
  }

  async function loadRelated() {
    if (loadingRelated) return;
    loadingRelated = true;
    try {
      const page = await api.call(endpoints.activityList, {
        query: {
          batchId: entry.batchId,
          limit: 50,
          ...(related?.cursor ? { cursor: related.cursor } : {}),
        },
      });
      related = {
        items: [
          ...(related?.items ?? []),
          ...page.items.filter((other) => other.id !== entry.id),
        ],
        cursor: page.nextCursor,
      };
      relatedOpen = true;
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      loadingRelated = false;
    }
  }
</script>

<div class={cn("flex min-w-0 gap-3", nested ? "py-2" : "px-4 py-3")}>
  <span
    class={cn(
      "mt-0.5 flex shrink-0 items-center justify-center rounded-lg",
      nested ? "size-6" : "size-8",
      tones[entry.action] ?? "bg-muted text-muted-foreground",
    )}
    aria-hidden="true"
  >
    <Icon class={nested ? "size-3.5" : "size-4"} />
  </span>
  <div class="flex min-w-0 flex-1 flex-col gap-1">
    <div class="flex items-baseline justify-between gap-3">
      <p class="min-w-0 text-sm font-medium wrap-anywhere">
        {#if title && entry.url}
          <a
            href={resolve(entry.url.slice(1))}
            class="tap-area focus-visible:ring-ring/50 rounded-sm outline-none hover:underline focus-visible:ring-[3px]"
          >
            {title}
          </a>
        {:else}
          {title ?? whatHappened(entry)}
        {/if}
      </p>
      {#if !nested}
        <time
          datetime={entry.at}
          class="text-muted-foreground shrink-0 text-xs tabular-nums"
        >
          {localTimeOf(timeZone, new Date(entry.at).getTime())}
        </time>
      {/if}
    </div>
    <p class="text-muted-foreground text-xs wrap-anywhere">
      {[
        title ? whatHappened(entry) : null,
        parent,
        nested ? null : whoDidIt(entry),
      ]
        .filter(Boolean)
        .join(" · ")}
      {#if entry.onlyYou}
        <LockIcon
          class="ms-1 inline size-3 align-[-0.1em]"
          aria-hidden="true"
        />
        {m.activity_only_you()}
      {/if}
    </p>

    {#if visible.length > 0}
      <div class="mt-0.5 flex flex-col gap-1">
        {#each visible as change, i (i)}
          <ActivityChange
            entityType={entry.entityType}
            {change}
            {timeZone}
            crossed={entry.action !== "deleted"}
          />
        {/each}
        {#if visible.some((c) => c.cut)}
          <Button
            variant="link"
            size="sm"
            class="h-auto justify-start self-start px-0"
            disabled={loadingWhole}
            onclick={loadWhole}
          >
            {#if loadingWhole}<LoaderCircleIcon class="animate-spin" />{/if}
            {m.activity_full_text()}
          </Button>
        {/if}
      </div>
    {/if}

    {#if hidden > 0 || (entry.related > 0 && !nested)}
      <div class="flex flex-wrap gap-x-3 gap-y-1 pointer-coarse:gap-y-5">
        {#if hidden > 0}
          <Button
            variant="link"
            size="sm"
            class="text-muted-foreground h-auto gap-1 px-0 py-0.5 text-xs has-[>svg]:px-0"
            aria-expanded={open}
            onclick={() => (open = !open)}
          >
            {m.activity_details({ count: hidden })}
            <ChevronDownIcon
              class={cn("transition-transform", open && "rotate-180")}
            />
          </Button>
        {/if}
        {#if entry.related > 0 && !nested}
          <Button
            variant="link"
            size="sm"
            class="text-muted-foreground h-auto gap-1 px-0 py-0.5 text-xs has-[>svg]:px-0"
            aria-expanded={relatedOpen}
            disabled={loadingRelated}
            onclick={() =>
              related ? (relatedOpen = !relatedOpen) : loadRelated()}
          >
            {m.activity_related({ count: entry.related })}
            {#if loadingRelated}
              <LoaderCircleIcon class="animate-spin" />
            {:else}
              <ChevronDownIcon
                class={cn("transition-transform", relatedOpen && "rotate-180")}
              />
            {/if}
          </Button>
        {/if}
      </div>
    {/if}

    {#if relatedOpen && related}
      <ul class="border-s ps-3">
        {#each related.items as other (other.id)}
          <li><Self entry={other} {timeZone} nested /></li>
        {/each}
      </ul>
      {#if related.cursor}
        <Button
          variant="outline"
          size="sm"
          class="self-start"
          disabled={loadingRelated}
          onclick={loadRelated}
        >
          {#if loadingRelated}<LoaderCircleIcon class="animate-spin" />{/if}
          {m.common_load_more()}
        </Button>
      {/if}
    {/if}
  </div>
</div>
