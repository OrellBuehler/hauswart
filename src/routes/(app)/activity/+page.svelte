<script lang="ts">
  import HistoryIcon from "@lucide/svelte/icons/history";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import SearchIcon from "@lucide/svelte/icons/search";
  import XIcon from "@lucide/svelte/icons/x";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { toast } from "svelte-sonner";
  import {
    activeFilterCount,
    activityPath,
    parseActivityFilters,
    type ActivityFilters,
  } from "#lib/activity/filters.ts";
  import {
    actionLabels,
    areaLabels,
    sourceLabels,
  } from "#lib/activity/labels.ts";
  import { api } from "#lib/api/browser.ts";
  import {
    ACTIVITY_ACTIONS,
    ACTIVITY_AREAS,
    ACTIVITY_SOURCES,
  } from "#lib/api/enums.ts";
  import { endpoints } from "#lib/api/registry.ts";
  import type { ActivityEntry } from "#lib/api/schemas/activity.ts";
  import { formatDayHeading } from "#lib/appointments/format.ts";
  import ActivityItem from "#lib/components/activity/activity-item.svelte";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import FilterButton from "#lib/components/app/filter-button.svelte";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import OptionSelect from "#lib/components/tasks/option-select.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { localDateOf } from "#lib/dates.ts";
  import { apiErrorMessage } from "#lib/error-message.ts";
  import { m } from "#lib/paraglide/messages.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const filters = $derived(data.filters);
  const activeCount = $derived(activeFilterCount(filters));
  const filtered = $derived(
    activeCount > 0 || filters.q !== "" || filters.entityId !== "",
  );

  let more = $state.raw<{
    base: ActivityEntry[];
    items: ActivityEntry[];
    cursor: string | null;
  } | null>(null);
  let loadingMore = $state(false);
  const loaded = $derived(more && more.base === data.items ? more : null);
  const items = $derived([...data.items, ...(loaded?.items ?? [])]);
  const cursor = $derived(loaded ? loaded.cursor : data.nextCursor);

  const days = $derived.by(() => {
    const out: { date: string; items: ActivityEntry[] }[] = [];
    for (const entry of items) {
      const date = localDateOf(data.timeZone, new Date(entry.at).getTime());
      if (out.at(-1)?.date !== date) out.push({ date, items: [] });
      out.at(-1)!.items.push(entry);
    }
    return out;
  });

  /** What the record is called whose history is shown, by its newest entry. */
  const recordTitle = $derived.by(() => {
    for (const entry of items) {
      if (entry.entityId === filters.entityId) return entry.title;
      if (entry.parent?.entityId === filters.entityId)
        return entry.parent.title;
    }
    return null;
  });

  let filtersOpen = $state(false);
  let search = $state("");
  let lastApplied = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const q = data.filters.q;
    if (q !== lastApplied) {
      search = q;
      lastApplied = q;
    }
  });

  async function apply(patch: Partial<ActivityFilters>, replace = false) {
    const next = {
      ...parseActivityFilters(new URLSearchParams(location.search)),
      ...patch,
    };
    await goto(resolve(activityPath(next)), { reset: false, replace });
  }

  function onSearchInput() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const q = search.trim();
      lastApplied = q;
      void apply({ q }, true);
    }, 300);
  }

  function reset() {
    search = "";
    lastApplied = "";
    void goto(resolve("activity"), { reset: false });
  }

  async function loadMore() {
    if (!cursor || loadingMore) return;
    loadingMore = true;
    try {
      const page = await api.call(endpoints.activityList, {
        query: { ...data.query, cursor },
      });
      more = {
        base: data.items,
        items: [...(loaded?.items ?? []), ...page.items],
        cursor: page.nextCursor,
      };
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      loadingMore = false;
    }
  }

  const all = { value: "", label: m.activity_filter_all() };
  const personOptions = $derived([
    all,
    ...data.users.map((u) => ({ value: u.id, label: u.displayName })),
  ]);
  const areaOptions = [
    all,
    ...ACTIVITY_AREAS.map((v) => ({ value: v, label: areaLabels[v]() })),
  ];
  const actionOptions = [
    all,
    ...ACTIVITY_ACTIONS.map((v) => ({ value: v, label: actionLabels[v]() })),
  ];
  const sourceOptions = [
    all,
    ...ACTIVITY_SOURCES.map((v) => ({ value: v, label: sourceLabels[v]() })),
  ];
</script>

<svelte:head>
  <title>{m.nav_activity()} · {m.app_name()}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader title={m.nav_activity()} description={m.activity_description()} />

  <div class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center gap-2">
      <div class="relative min-w-0 flex-1 basis-56">
        <SearchIcon
          class="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
          aria-hidden="true"
        />
        <Input
          type="search"
          class="h-10 ps-9"
          placeholder={m.activity_search_placeholder()}
          aria-label={m.activity_search_label()}
          autocomplete="off"
          bind:value={search}
          oninput={onSearchInput}
        />
      </div>
      <FilterButton
        bind:open={filtersOpen}
        count={activeCount}
        controls="activity-filters"
      />
    </div>

    {#if filters.entityId}
      <div class="flex">
        <Button
          variant="secondary"
          class="h-auto min-h-9 min-w-0 shrink py-1.5 whitespace-normal"
          title={m.activity_of_clear()}
          onclick={() => apply({ entityId: "", entityType: "" })}
        >
          <span class="min-w-0 text-start wrap-anywhere">
            {recordTitle
              ? m.activity_of({ title: recordTitle })
              : m.activity_of_unnamed()}
          </span>
          <XIcon aria-hidden="true" />
          <span class="sr-only">{m.activity_of_clear()}</span>
        </Button>
      </div>
    {/if}

    {#if filtersOpen}
      <div
        id="activity-filters"
        class="bg-card shadow-card grid grid-cols-1 gap-4 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="f-person">{m.activity_filter_person()}</Label>
          <OptionSelect
            id="f-person"
            value={filters.actorId}
            options={personOptions}
            onchange={(actorId) => apply({ actorId })}
          />
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="f-area">{m.activity_filter_area()}</Label>
          <OptionSelect
            id="f-area"
            value={filters.area}
            options={areaOptions}
            onchange={(v) => apply({ area: v as ActivityFilters["area"] })}
          />
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="f-action">{m.activity_filter_action()}</Label>
          <OptionSelect
            id="f-action"
            value={filters.action}
            options={actionOptions}
            onchange={(v) => apply({ action: v as ActivityFilters["action"] })}
          />
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="f-source">{m.activity_filter_source()}</Label>
          <OptionSelect
            id="f-source"
            value={filters.source}
            options={sourceOptions}
            onchange={(v) => apply({ source: v as ActivityFilters["source"] })}
          />
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="f-from">{m.activity_filter_from()}</Label>
          <Input
            id="f-from"
            type="date"
            class="h-10"
            value={filters.from}
            max={filters.to || data.today}
            onchange={(e) => apply({ from: e.currentTarget.value })}
          />
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="f-to">{m.activity_filter_to()}</Label>
          <Input
            id="f-to"
            type="date"
            class="h-10"
            value={filters.to}
            min={filters.from}
            max={data.today}
            onchange={(e) => apply({ to: e.currentTarget.value })}
          />
        </div>
        {#if filtered}
          <div class="sm:col-span-2 lg:col-span-3">
            <Button variant="ghost" size="lg" onclick={reset}>
              {m.activity_filter_reset()}
            </Button>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  {#if items.length === 0}
    <EmptyState
      icon={HistoryIcon}
      title={filtered
        ? m.activity_empty_filtered_title()
        : m.activity_empty_title()}
      description={filtered
        ? m.activity_empty_filtered_body()
        : m.activity_empty_body()}
    >
      {#snippet actions()}
        {#if filtered}
          <Button variant="outline" onclick={reset}>
            {m.activity_filter_reset()}
          </Button>
        {/if}
      {/snippet}
    </EmptyState>
  {:else}
    {#each days as day (day.date)}
      <section class="flex flex-col gap-2">
        <h2 class="text-muted-foreground text-sm font-medium">
          {formatDayHeading(day.date, { today: data.today })}
        </h2>
        <Card.Root class="gap-0 py-0">
          <ul class="divide-y">
            {#each day.items as entry (entry.id)}
              <li><ActivityItem {entry} timeZone={data.timeZone} /></li>
            {/each}
          </ul>
        </Card.Root>
      </section>
    {/each}
    {#if cursor}
      <div class="flex justify-center">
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
  {/if}
</div>
